//! Tauri 进程内轻量级 Automation 调度器（spec 086）。
//!
//! 仅在 Loom 运行期间（含最小化到系统托盘）生效，不向操作系统计划任务写入任何外部条目；
//! 启动时清理上次异常退出遗留的 `running` 记录，且默认不补跑已错过的历史触发时刻。

use crate::notification::{show_agent_toast, AgentNotificationPayload};
use loom_core::automation_hub::{
    self, AutomationRule, AutomationRunStatus, ConflictPolicy,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const AUTOMATIONS_CHANGED_EVENT: &str = "automations-changed";

struct ActiveRun {
    token: u64,
    cancel: Arc<AtomicBool>,
    #[cfg(target_os = "windows")]
    job: Option<Arc<crate::pty::JobObject>>,
}

struct SchedulerState {
    started: AtomicBool,
    shutting_down: AtomicBool,
    next_token: AtomicU64,
    active: Mutex<HashMap<String, ActiveRun>>,
    last_fired_minute: Mutex<HashMap<String, i64>>,
}

impl SchedulerState {
    fn new() -> Self {
        Self {
            started: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            next_token: AtomicU64::new(1),
            active: Mutex::new(HashMap::new()),
            last_fired_minute: Mutex::new(HashMap::new()),
        }
    }
}

static SCHEDULER: OnceLock<SchedulerState> = OnceLock::new();

fn state() -> &'static SchedulerState {
    SCHEDULER.get_or_init(SchedulerState::new)
}

/// 返回当前进程内正在运行的自动化规则 ID 列表。
pub fn running_rule_ids() -> Vec<String> {
    state()
        .active
        .lock()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default()
}

/// 通知前端刷新自动化面板。
pub fn emit_changed(app: &AppHandle) {
    let _ = app.emit(AUTOMATIONS_CHANGED_EVENT, ());
}

/// 启动后台调度线程（幂等，仅启动一次）。
pub fn start_scheduler(app: AppHandle) {
    let st = state();
    if st.started.swap(true, Ordering::SeqCst) {
        return;
    }

    automation_hub::recover_stale_running_records();
    let _ = automation_hub::ensure_hub_layout();

    std::thread::spawn(move || {
        // 启动当分钟不追溯历史遗漏，避免开机/重启雪崩补跑。
        let boot_minute = automation_hub::now_unix_secs().div_euclid(60);
        while !state().shutting_down.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_secs(15));
            if state().shutting_down.load(Ordering::Relaxed) {
                break;
            }
            let now = automation_hub::now_unix_secs();
            let current_minute = now.div_euclid(60);
            if current_minute < boot_minute {
                continue;
            }
            let Ok(hub) = automation_hub::load_hub_file() else {
                continue;
            };
            if !hub.feature_enabled || hub.global_paused {
                continue;
            }
            for rule in hub.automations {
                if !rule.enabled {
                    continue;
                }
                let already_fired = state()
                    .last_fired_minute
                    .lock()
                    .map(|m| m.get(&rule.id).copied() == Some(current_minute))
                    .unwrap_or(false);
                if already_fired {
                    continue;
                }
                let due = automation_hub::is_cron_due(&rule.cron, &rule.timezone, now)
                    .unwrap_or(false);
                if !due {
                    continue;
                }
                if let Ok(mut map) = state().last_fired_minute.lock() {
                    map.insert(rule.id.clone(), current_minute);
                }
                let _ = trigger_rule_async(app.clone(), rule, "schedule");
            }
        }
    });
}

/// 终止所有正在执行的自动化子进程树（用于应用退出清理）。
pub fn shutdown_all_runs() {
    let st = state();
    st.shutting_down.store(true, Ordering::Relaxed);
    if let Ok(mut active) = st.active.lock() {
        for (_, run) in active.drain() {
            run.cancel.store(true, Ordering::Relaxed);
            #[cfg(target_os = "windows")]
            drop(run.job);
        }
    }
}

/// 取消指定正在运行的自动化规则。
pub fn cancel_rule_run(rule_id: &str) -> bool {
    let st = state();
    if let Ok(mut active) = st.active.lock() {
        if let Some(run) = active.remove(rule_id) {
            run.cancel.store(true, Ordering::Relaxed);
            #[cfg(target_os = "windows")]
            drop(run.job);
            return true;
        }
    }
    false
}

/// 异步触发一次自动化执行（支持 `skip` / `replace` 冲突策略与 Windows Job Object 托管）。
pub fn trigger_rule_async(
    app: AppHandle,
    rule: AutomationRule,
    trigger: &str,
) -> Result<bool, String> {
    let st = state();
    let token = st.next_token.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));
    #[cfg(target_os = "windows")]
    let job_arc = crate::pty::JobObject::new().ok().map(Arc::new);

    {
        let mut active = st
            .active
            .lock()
            .map_err(|_| "调度器锁不可用".to_string())?;
        if let Some(prev) = active.get(&rule.id) {
            match rule.conflict_policy {
                ConflictPolicy::Skip => {
                    return Ok(false);
                }
                ConflictPolicy::Replace => {
                    prev.cancel.store(true, Ordering::Relaxed);
                    // 移出旧任务并立即 drop 旧 JobObject 销毁其进程树，再放入新任务槽位。
                    if let Some(old) = active.remove(&rule.id) {
                        #[cfg(target_os = "windows")]
                        drop(old.job);
                        let _ = old;
                    }
                }
            }
        }
        active.insert(
            rule.id.clone(),
            ActiveRun {
                token,
                cancel: cancel.clone(),
                #[cfg(target_os = "windows")]
                job: job_arc.clone(),
            },
        );
    }

    emit_changed(&app);

    let trigger_owned = trigger.to_string();
    let rule_id = rule.id.clone();
    std::thread::spawn(move || {
        #[cfg(target_os = "windows")]
        let on_spawn = job_arc.clone().map(|job| {
            move |child: &std::process::Child| {
                use std::os::windows::io::AsRawHandle;
                let handle = child.as_raw_handle() as _;
                if let Err(e) = job.assign_process(handle) {
                    eprintln!("[Automation] assign_process to JobObject failed: {}", e);
                }
            }
        });
        #[cfg(not(target_os = "windows"))]
        let on_spawn: Option<fn(&std::process::Child)> = None;

        let result = automation_hub::execute_rule_sync(&rule, &trigger_owned, cancel, on_spawn);

        // 仅当槽位仍属于当前 token 时才移除，避免被 Replace 的旧线程误删新实例记录。
        if let Ok(mut active) = state().active.lock() {
            if active
                .get(&rule_id)
                .map(|r| r.token == token)
                .unwrap_or(false)
            {
                active.remove(&rule_id);
            }
        }

        emit_changed(&app);

        if state().shutting_down.load(Ordering::Relaxed) {
            return;
        }

        match result {
            Ok(run) => {
                let should_notify = run.status.is_attention()
                    || (run.status == AutomationRunStatus::Success && rule.notify_on_success);
                if should_notify {
                    let (title, body, trigger_tag) =
                        build_notification_copy(&rule.name, run.status);
                    let _ = show_agent_toast(
                        &app,
                        &title,
                        body,
                        AgentNotificationPayload {
                            project_root: String::new(),
                            pty_session_id: format!("automation:{}", rule.id),
                            trigger: trigger_tag.to_string(),
                            title: title.clone(),
                        },
                    );
                }
            }
            Err(_) => {
                let (title, body, trigger_tag) =
                    build_notification_copy(&rule.name, AutomationRunStatus::Failed);
                let _ = show_agent_toast(
                    &app,
                    &title,
                    body,
                    AgentNotificationPayload {
                        project_root: String::new(),
                        pty_session_id: format!("automation:{}", rule.id),
                        trigger: trigger_tag.to_string(),
                        title: title.clone(),
                    },
                );
            }
        }
    });

    Ok(true)
}

/// 构造系统通知文案：仅显示「自动任务 <名称> <状态>」，不携带运行日志内容。
fn build_notification_copy(
    rule_name: &str,
    status: AutomationRunStatus,
) -> (String, &'static str, &'static str) {
    match status {
        AutomationRunStatus::Success => (
            format!("自动任务 {rule_name} 已完成"),
            "",
            "automation_success",
        ),
        AutomationRunStatus::Timeout => (
            format!("自动任务 {rule_name} 已超时"),
            "",
            "automation_failed",
        ),
        AutomationRunStatus::Blocked => (
            format!("自动任务 {rule_name} 被拦截"),
            "",
            "automation_failed",
        ),
        _ => (
            format!("自动任务 {rule_name} 执行失败"),
            "",
            "automation_failed",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_notification_copy_contains_only_status_and_rule_name() {
        let (title, body, tag) = build_notification_copy("禅道晚间巡检", AutomationRunStatus::Success);
        assert_eq!(title, "自动任务 禅道晚间巡检 已完成");
        assert_eq!(body, "");
        assert_eq!(tag, "automation_success");

        let (title, body, tag) = build_notification_copy("测试", AutomationRunStatus::Timeout);
        assert_eq!(title, "自动任务 测试 已超时");
        assert_eq!(body, "");
        assert_eq!(tag, "automation_failed");

        let (title, body, tag) = build_notification_copy("测试", AutomationRunStatus::Blocked);
        assert_eq!(title, "自动任务 测试 被拦截");
        assert_eq!(body, "");
        assert_eq!(tag, "automation_failed");

        let (title, body, tag) = build_notification_copy("测试", AutomationRunStatus::Failed);
        assert_eq!(title, "自动任务 测试 执行失败");
        assert_eq!(body, "");
        assert_eq!(tag, "automation_failed");
    }
}
