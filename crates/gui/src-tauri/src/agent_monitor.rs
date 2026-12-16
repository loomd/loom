use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, UserAttentionType};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotificationTrigger {
    Completed,
    Question,
    Error,
}

impl NotificationTrigger {
    /// 通知载荷中的稳定标识，前端据此决定提示文案。
    pub fn as_str(&self) -> &'static str {
        match self {
            NotificationTrigger::Completed => "completed",
            NotificationTrigger::Question => "question",
            NotificationTrigger::Error => "error",
        }
    }
}

pub fn is_working_state(state: &AgentState) -> bool {
    matches!(state, AgentState::Running | AgentState::Thinking | AgentState::AgentCall)
}

pub fn should_notify_transition(prev: &AgentState, current: &AgentState) -> Option<NotificationTrigger> {
    if !is_working_state(prev) {
        return None;
    }
    match current {
        AgentState::Waiting => Some(NotificationTrigger::Completed),
        AgentState::Question => Some(NotificationTrigger::Question),
        AgentState::Error => Some(NotificationTrigger::Error),
        _ => None,
    }
}

/// 上一次轮询时记录的 Agent 状态，用于检测运行结束迁移 (pty_session_id -> last_state)
static PREV_AGENT_STATES: OnceLock<Mutex<HashMap<String, AgentState>>> = OnceLock::new();

/// 清理已关闭 PTY 的状态追踪记录
pub fn clear_pty_agent_state(pty_session_id: &str) {
    if let Some(mutex) = PREV_AGENT_STATES.get() {
        if let Ok(mut map) = mutex.lock() {
            map.remove(pty_session_id);
        }
    }
}

/// opencode 早期会话在库里存的 title 是 `New session - <时间戳>` 这类自动占位串，
/// 不是真正的会话名。与前端历史面板的过滤规则保持一致（`ProjectWorkspace.tsx` 中同款判断），
/// 否则通知会原样显示 `New session - 2026-10-07T08:55:43.651Z 任务已执行完毕`。
const PLACEHOLDER_TITLE_PREFIX: &str = "New session - ";

/// 按当前界面语言返回系统通知的标题事件名与正文尾部提示。
///
/// 文案统一取自 `loom_core::i18n` 的 `notify.*` 词典，与前端提示保持同一套措辞。
pub fn notification_texts(
    trigger: NotificationTrigger,
    lang: loom_core::i18n::Language,
) -> (&'static str, &'static str) {
    let (title_key, body_key) = match trigger {
        NotificationTrigger::Completed => ("notify.completed.title", "notify.completed.body"),
        NotificationTrigger::Question => ("notify.question.title", "notify.question.body"),
        NotificationTrigger::Error => ("notify.error.title", "notify.error.body"),
    };
    (
        loom_core::i18n::msg_lang(lang, title_key),
        loom_core::i18n::msg_lang(lang, body_key),
    )
}

/// 组装通知标题，形如 `项目名 - 任务已完成`；项目名为空时只保留事件描述。
pub fn build_notification_title(project_name: &str, event: &str) -> String {
    let project = project_name.trim();
    if project.is_empty() {
        event.to_string()
    } else {
        format!("{} - {}", project, event)
    }
}

/// 组装通知正文，形如 `会话标题 任务已执行完毕`。
///
/// 标题优先取 Agent 会话库的 `session_title`；库中无标题时退回 Loom 终端标签标题。
/// 这一层回退是必需的：本地库里相当比例的会话 title 为 NULL，opencode 早期会话
/// 的 title 还是 `New session - <时间戳>` 这类占位串，只看库会导致通知缺少会话标识。
pub fn build_notification_body(
    terminal_title: &str,
    session_title: Option<&str>,
    tail: &str,
) -> String {
    let label = session_title
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with(PLACEHOLDER_TITLE_PREFIX))
        .or_else(|| {
            let t = terminal_title.trim();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        });

    match label {
        Some(label) => format!("{} {}", label, tail),
        None => tail.to_string(),
    }
}

/// 检查当前 Windows 系统的活动前台窗口是否属于当前进程。
///
/// 在 Windows 平台上，嵌入 WebView2 的主窗口在焦点进入网页内容时，
/// 宿主 Tao 窗口可能收到 WM_KILLFOCUS 导致 `is_focused()` 变为 false。
/// 通过 Win32 原生 API 查询当前系统的 Foreground Window，
/// 若该顶层窗口或其根窗口的进程 PID 等于当前进程 PID，则表明用户当前正聚焦或操作 Loom。
#[cfg(windows)]
pub fn is_native_foreground_window() -> bool {
    unsafe {
        let fg_hwnd = winapi::um::winuser::GetForegroundWindow();
        if fg_hwnd.is_null() {
            return false;
        }

        let mut fg_pid = 0u32;
        winapi::um::winuser::GetWindowThreadProcessId(fg_hwnd, &mut fg_pid);
        let current_pid = std::process::id();
        if fg_pid == current_pid {
            return true;
        }

        // 顶层根窗口检查（应对子窗口或由子进程托管的控件等特殊情况）
        let root_hwnd = winapi::um::winuser::GetAncestor(fg_hwnd, winapi::um::winuser::GA_ROOT);
        if !root_hwnd.is_null() {
            let mut root_pid = 0u32;
            winapi::um::winuser::GetWindowThreadProcessId(root_hwnd, &mut root_pid);
            if root_pid == current_pid {
                return true;
            }
        }
    }
    false
}

#[cfg(not(windows))]
pub fn is_native_foreground_window() -> bool {
    false
}

/// 遮挡阈值：如果被遮挡的面积大于该阈值（0.5 即 50%），则触发通知；
/// 若 <= 50%（如分屏左右各占一半时遮挡为 0%，或者大面积露在外面），视为肉眼可见，保持静默不通知。
pub const OCCLUSION_NOTIFICATION_THRESHOLD: f64 = 0.5;

/// 获取主窗口的 Win32 原生 HWND 句柄。
#[cfg(windows)]
pub fn get_window_hwnd(window: &tauri::WebviewWindow) -> Option<winapi::shared::windef::HWND> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    if let Ok(handle) = window.window_handle() {
        if let RawWindowHandle::Win32(win32) = handle.as_raw() {
            return Some(win32.hwnd.get() as winapi::shared::windef::HWND);
        }
    }
    None
}

/// 计算当前窗口被其上方其他顶层窗口遮挡的面积比例（0.0 代表完全无遮挡，1.0 代表完全遮挡）。
///
/// 算法原理：
/// 1. 获取主窗口的屏幕矩形，使用 GDI 创建其初始区域（Region）。
/// 2. 利用 EnumWindows 按 Z-Order 从顶到底遍历所有层级高于主窗口的顶层窗口。
/// 3. 对每一个有交集的上方可见窗口，调用 CombineRgn(RGN_DIFF) 从主窗口区域中依次扣除。
/// 4. 遍历完成后，调用 GetRegionData 解析裁剪后剩余的所有不相交矩形，累加出真实未遮挡的像素面积。
#[cfg(windows)]
pub fn calculate_window_occlusion_ratio(hwnd: winapi::shared::windef::HWND) -> Option<f64> {
    use winapi::shared::minwindef::HRGN;
    use winapi::shared::windef::RECT;
    use winapi::um::wingdi::{
        CombineRgn, CreateRectRgn, DeleteObject, GetRegionData, NULLREGION, RGN_DIFF, RGNDATA,
        RGNDATAHEADER,
    };
    use winapi::um::winuser::{
        EnumWindows, GetWindowLongW, GetWindowRect, IntersectRect, IsIconic, IsWindowVisible,
        GWL_EXSTYLE, WS_EX_TRANSPARENT,
    };

    unsafe {
        if hwnd.is_null() || IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return Some(1.0);
        }

        let mut main_rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut main_rect) == 0 {
            return None;
        }

        let width = main_rect.right - main_rect.left;
        let height = main_rect.bottom - main_rect.top;
        if width <= 0 || height <= 0 {
            return Some(1.0);
        }
        let total_area = (width as i64) * (height as i64);

        let main_rgn = CreateRectRgn(
            main_rect.left,
            main_rect.top,
            main_rect.right,
            main_rect.bottom,
        );
        if main_rgn.is_null() {
            return None;
        }

        struct EnumContext {
            target_hwnd: winapi::shared::windef::HWND,
            target_rect: RECT,
            target_rgn: HRGN,
            fully_covered: bool,
        }

        let mut ctx = EnumContext {
            target_hwnd: hwnd,
            target_rect: main_rect,
            target_rgn: main_rgn,
            fully_covered: false,
        };

        unsafe extern "system" fn enum_proc(
            top_hwnd: winapi::shared::windef::HWND,
            lparam: winapi::shared::minwindef::LPARAM,
        ) -> winapi::shared::minwindef::BOOL {
            let ctx = &mut *(lparam as *mut EnumContext);

            // 当遍历到目标窗口自身时，说明所有 Z 序高于目标的窗口均已处理完毕，结束枚举
            if top_hwnd == ctx.target_hwnd {
                return 0;
            }

            if IsWindowVisible(top_hwnd) != 0 && IsIconic(top_hwnd) == 0 {
                let ex_style = GetWindowLongW(top_hwnd, GWL_EXSTYLE) as u32;
                // 忽略纯鼠标穿透透明窗口
                if (ex_style & WS_EX_TRANSPARENT) == 0 {
                    let mut top_rect: RECT = std::mem::zeroed();
                    if GetWindowRect(top_hwnd, &mut top_rect) != 0 {
                        let mut intersect_rect: RECT = std::mem::zeroed();
                        if IntersectRect(&mut intersect_rect, &ctx.target_rect, &top_rect) != 0 {
                            let top_rgn = CreateRectRgn(
                                intersect_rect.left,
                                intersect_rect.top,
                                intersect_rect.right,
                                intersect_rect.bottom,
                            );
                            if !top_rgn.is_null() {
                                let res = CombineRgn(
                                    ctx.target_rgn,
                                    ctx.target_rgn,
                                    top_rgn,
                                    RGN_DIFF,
                                );
                                DeleteObject(top_rgn as _);
                                if res == NULLREGION {
                                    ctx.fully_covered = true;
                                    return 0;
                                }
                            }
                        }
                    }
                }
            }

            1
        }

        EnumWindows(Some(enum_proc), &mut ctx as *mut EnumContext as _);

        if ctx.fully_covered {
            DeleteObject(main_rgn as _);
            return Some(1.0);
        }

        let size = GetRegionData(main_rgn, 0, std::ptr::null_mut());
        if size == 0 {
            DeleteObject(main_rgn as _);
            return Some(1.0);
        }

        let mut buffer: Vec<u8> = vec![0; size as usize];
        let rgn_data = buffer.as_mut_ptr() as *mut RGNDATA;
        let read_size = GetRegionData(main_rgn, size, rgn_data);
        DeleteObject(main_rgn as _);

        if read_size == 0 {
            return None;
        }

        let count = (*rgn_data).rdh.nCount;
        let rects_ptr = (rgn_data as *const u8).add(std::mem::size_of::<RGNDATAHEADER>()) as *const RECT;
        let rects_slice = std::slice::from_raw_parts(rects_ptr, count as usize);

        let mut visible_area: i64 = 0;
        for r in rects_slice {
            let w = (r.right - r.left) as i64;
            let h = (r.bottom - r.top) as i64;
            if w > 0 && h > 0 {
                visible_area += w * h;
            }
        }

        let visible_ratio = (visible_area as f64) / (total_area as f64);
        let occlusion_ratio = (1.0 - visible_ratio).clamp(0.0, 1.0);
        Some(occlusion_ratio)
    }
}

/// 纯逻辑判断：窗口与应用是否处于前台。
///
/// 判定规则：
/// 1. 最小化（is_minimized）或不可见（is_visible 为 false，例如隐藏到托盘）时，绝对不处于前台；
/// 2. 窗口可见且未最小化时，以下任一条件满足即代表处于前台：
///    - 前端页面汇报 `document.hasFocus() && document.visibilityState === 'visible'`
///    - Tauri 原生 `is_focused` 为 true
///    - 操作系统原生检测到当前活动前台窗口属于本应用进程
pub fn is_window_state_in_foreground(
    is_focused: bool,
    is_minimized: bool,
    is_visible: bool,
    frontend_focused: Option<bool>,
    native_in_foreground: bool,
) -> bool {
    if is_minimized || !is_visible {
        return false;
    }

    if frontend_focused == Some(true) {
        return true;
    }

    if is_focused || native_in_foreground {
        return true;
    }

    false
}

/// 纯逻辑判断：是否应压制通知（不打扰用户）。
///
/// 判定规则：
/// 1. 最小化或不可见：绝对不压制（必须通知提醒）；
/// 2. 处于前台（用户正在操作 Loom）：压制通知；
/// 3. 处于后台（焦点在其他应用，如分屏）：
///    - 若被遮挡面积比例 <= 50%（用户看得到）：压制通知；
///    - 若被遮挡面积比例 > 50%（被大部分或全屏遮盖）：不压制（触发通知）。
pub fn should_suppress_notification_decision(
    is_focused: bool,
    is_minimized: bool,
    is_visible: bool,
    frontend_focused: Option<bool>,
    native_in_foreground: bool,
    occlusion_ratio: Option<f64>,
) -> bool {
    if is_minimized || !is_visible {
        return false;
    }

    // 处于前台交互中，不通知
    if frontend_focused == Some(true) || is_focused || native_in_foreground {
        return true;
    }

    // 处于后台，但若遮挡比例 <= 50%（如左右分屏时遮挡为 0%，或大面积露在外面），视为肉眼可见，压制通知
    if let Some(ratio) = occlusion_ratio {
        if ratio <= OCCLUSION_NOTIFICATION_THRESHOLD {
            return true;
        }
    }

    false
}

/// 判断 Loom 主窗口是否应压制 Agent 任务完成通知。
pub fn should_suppress_agent_notification(
    window: &tauri::WebviewWindow,
    frontend_focused: Option<bool>,
) -> bool {
    let is_focused = window.is_focused().unwrap_or(false);
    let is_minimized = window.is_minimized().unwrap_or(false);
    let is_visible = window.is_visible().unwrap_or(false);
    let native_in_foreground = is_native_foreground_window();

    let mut occlusion_ratio = None;
    #[cfg(windows)]
    {
        if let Some(hwnd) = get_window_hwnd(window) {
            occlusion_ratio = calculate_window_occlusion_ratio(hwnd);
        }
    }

    should_suppress_notification_decision(
        is_focused,
        is_minimized,
        is_visible,
        frontend_focused,
        native_in_foreground,
        occlusion_ratio,
    )
}

/// 判断 Loom 主窗口是否处于前台且激活（保留兼容）。
#[allow(dead_code)]
pub fn is_app_in_foreground(
    window: &tauri::WebviewWindow,
    frontend_focused: Option<bool>,
) -> bool {
    let is_focused = window.is_focused().unwrap_or(false);
    let is_minimized = window.is_minimized().unwrap_or(false);
    let is_visible = window.is_visible().unwrap_or(false);
    let native_in_foreground = is_native_foreground_window();

    is_window_state_in_foreground(
        is_focused,
        is_minimized,
        is_visible,
        frontend_focused,
        native_in_foreground,
    )
}

/// 检查 Agent 状态是否由“运行中”跃迁为“完成/待命/异常”，若符合条件且窗口未聚焦，则触发系统原生 Toast 与任务栏闪烁。
/// 点击该 Toast 时会唤醒主窗口，并派发事件让前端跳转到 `workspace_dir` 对应的项目。
pub fn check_and_notify_agent_completion(
    app: &AppHandle,
    pty_session_id: &str,
    workspace_dir: &str,
    project_name: &str,
    terminal_title: &str,
    info: &AgentStateInfo,
    frontend_focused: Option<bool>,
) {
    let states_lock = PREV_AGENT_STATES.get_or_init(|| Mutex::new(HashMap::new()));
    let prev_state = {
        let mut map = match states_lock.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        map.insert(pty_session_id.to_string(), info.state.clone())
    };

    let Some(prev) = prev_state else {
        // 首次记录该 PTY 状态，不触发跨越事件通知（避免刚挂载或打开应用时伪触发）
        return;
    };

    if prev == info.state {
        return;
    }

    let Some(trigger) = should_notify_transition(&prev, &info.state) else {
        return;
    };

    // 检查用户是否开启了 Agent 系统通知设置
    if !loom_core::storage::get_agent_notification_enabled().unwrap_or(true) {
        return;
    }

    let lang = loom_core::i18n::current_language();
    let (event, tail) = notification_texts(trigger, lang);
    let title = build_notification_title(project_name, event);
    let body = build_notification_body(terminal_title, info.session_title.as_deref(), tail);

    // 检查窗口前台与视觉遮挡状态：若处于前台，或处于后台但在桌面上暴露可见面积 >= 50%（分屏/多显示器），不产生系统级打扰
    if let Some(window) = app.get_webview_window("main") {
        if should_suppress_agent_notification(&window, frontend_focused) {
            return;
        }

        // 1. 发送系统原生 Toast 通知（在 Windows 右下角弹通知 bar，数秒后自动淡出并收归通知中心）
        //    点击通知会唤醒主窗口并把 project_root / pty_session_id 回传给前端用于跳转。
        if let Err(e) = crate::notification::show_agent_toast(
            app,
            &title,
            &body,
            crate::notification::AgentNotificationPayload {
                project_root: workspace_dir.to_string(),
                pty_session_id: pty_session_id.to_string(),
                trigger: trigger.as_str().to_string(),
                title: title.to_string(),
            },
        ) {
            eprintln!("[Notification] 发送系统通知失败: {}", e);
        }

        // 2. Windows 任务栏高亮/闪烁提醒
        if let Err(e) = window.request_user_attention(Some(UserAttentionType::Informational)) {
            eprintln!("[Notification] 请求任务栏关注提示失败: {}", e);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentState {
    Thinking,
    Running,
    Waiting,
    Error,
    AgentCall,
    Question,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentStateInfo {
    pub state: AgentState,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
}

/// 全局持久化缓存的只读 SQLite 数据库连接，避免每次轮询高频打开与销毁连接导致系统堆碎片与损坏
static OPENCODE_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static MCODE_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static AGY_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static ZCODE_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static TRAECLI_STATE_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static TRAECLI_HISTORY_CACHED_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();

/// traecli 活跃回合超过该时长没有任何新写入即视为宿主进程已消亡（强杀不会写结束事件）。
const TRAECLI_ACTIVE_STALE_MS: i64 = 30 * 60 * 1000;
/// traecli rollout 文件尾部读取窗口，用于判定在飞回合的细分灯态。
const TRAECLI_ROLLOUT_TAIL_BYTES: u64 = 1024 * 1024;

/// zcode 会话 ID 前缀（形如 `sess_<uuid>`）。
/// 与 opencode 的 `ses_` / `session_` 不冲突，可据此区分会话来源。
const ZCODE_SESSION_PREFIX: &str = "sess_";

/// 判断是否为 zcode 会话 ID。
pub fn is_zcode_session_id(session_id: &str) -> bool {
    session_id.starts_with(ZCODE_SESSION_PREFIX)
}

/// zcode 会话超过该时长没有写出**任何**日志行（含非回合事件）即视为宿主进程已消亡：
/// 进程被强杀时不会写 `turn.completed`，需要兜底清理幽灵回合。实机统计显示存活
/// 进程即使阻塞在长工具调用上，会话内部静默也不超过约 5 分钟（工具执行期间仍有
/// 其它事件落日志），因此 30 分钟阈值不会误伤真实在飞回合。
const ZCODE_TURN_STALE_MS: i64 = 30 * 60 * 1000;

/// 读取 zcode 运行时日志目录（`~/.zcode/cli/log`）。
fn get_zcode_log_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::var("ZCODE_DATA_BASE_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed).join("cli").join("log"));
        }
    }
    if let Ok(h) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(&h).join(".zcode").join("cli").join("log"));
    }
    if let Ok(h) = std::env::var("HOME") {
        candidates.push(PathBuf::from(&h).join(".zcode").join("cli").join("log"));
    }
    candidates.into_iter().find(|p| p.is_dir())
}

/// 解析 zcode 运行时日志里的 ISO-8601 UTC 时间戳（形如 `2026-11-17T12:03:56.353Z`），返回 Unix 毫秒。
/// 只支持运行时实际使用的 `Z` 后缀格式，避免为此引入额外依赖。
fn parse_iso8601_utc_ms(ts: &str) -> Option<i64> {
    let bytes = ts.as_bytes();
    if bytes.len() < 19 {
        return None;
    }
    let year: i64 = ts.get(0..4)?.parse().ok()?;
    let month: i64 = ts.get(5..7)?.parse().ok()?;
    let day: i64 = ts.get(8..10)?.parse().ok()?;
    let hour: i64 = ts.get(11..13)?.parse().ok()?;
    let minute: i64 = ts.get(14..16)?.parse().ok()?;
    let second: i64 = ts.get(17..19)?.parse().ok()?;
    let millis: i64 = if bytes.len() > 20 && bytes[19] == b'.' {
        let frac: String = ts[20..].chars().take_while(|c| c.is_ascii_digit()).collect();
        let padded = format!("{:0<3}", frac);
        padded.get(0..3)?.parse().ok()?
    } else {
        0
    };

    // days_from_civil（Howard Hinnant）：计算距 1970-01-01 的天数
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some((days * 86400 + hour * 3600 + minute * 60 + second) * 1000 + millis)
}

/// 从日志行里轻量提取 `"timestamp":"..."` 字段（不做整行 JSON 解析）。
/// 仅用于观察名单会话的非回合事件时间戳采集，这部分行数量大且无须结构化。
fn extract_log_timestamp_ms(line: &str) -> Option<i64> {
    const KEY: &str = "\"timestamp\":\"";
    let idx = line.find(KEY)?;
    let rest = &line[idx + KEY.len()..];
    let end = rest.find('"')?;
    parse_iso8601_utc_ms(&rest[..end])
}

/// 回合对宿主 PTY 的新鲜度闸门：回合最后一次事件时间早于本 PTY 的创建时间，
/// 说明它是别的（很可能已被强杀的）进程留下的残影，不应以本终端视角点亮绿灯。
/// 否则新开的终端会因为认领到幽灵回合而「还没对话就绿灯」，旧卡片则绿灯凝固。
/// `spawn_time` 为 None（无 PTY 上下文的工作区级轮询）时保持旧行为不设闸。
fn zcode_turn_alive_for_pty(last_event_at: i64, spawn_time: Option<i64>) -> bool {
    match spawn_time {
        Some(spawn) => last_event_at >= spawn,
        None => true,
    }
}

/// zcode 回合生命周期事件分类。
#[derive(Clone, Copy, PartialEq)]
enum ZcodeTurnEvent {
    /// 回合开始（`turn.started`）
    Started,
    /// 回合进行中（`turn.phase.started` / `turn.phase.completed`）
    Phase,
    /// 回合结束（`turn.completed` / `turn.failed`）
    Completed,
}

/// 判断运行时日志里的事件是否为回合生命周期事件。
fn classify_zcode_turn_event(event: &str) -> Option<ZcodeTurnEvent> {
    match event {
        "turn.started" => Some(ZcodeTurnEvent::Started),
        "turn.phase.started" | "turn.phase.completed" => Some(ZcodeTurnEvent::Phase),
        "turn.completed" | "turn.failed" => Some(ZcodeTurnEvent::Completed),
        _ => None,
    }
}

/// zcode 会话 -> (回合起始时间戳, 最近一次回合事件时间戳)。
///
/// zcode 运行时日志按天累积，且被本机所有 zcode 进程共享（Loom 里的终端与独立客户端
/// 写同一份日志），单次轮询只看文件尾部 2MB 窗口，长回合的 `turn.started`
/// 会被后续输出挤出窗口，导致灯态在回合中途误回落为「停顿中」。
/// 这里跨轮询保留在飞回合，直到日志里出现对应的 `turn.completed` / `turn.failed`。
static ZCODE_TURN_ACTIVITY: OnceLock<Mutex<HashMap<String, (i64, i64)>>> = OnceLock::new();

/// 扫描 zcode 运行时日志，返回「已开始但未结束」的回合：
/// `session_id -> (回合起始时间戳ms, 最近一次活动ms)`。
///
/// zcode 的 `turn_usage` / `model_usage` / `tool_usage` 都是回合结束后才落库，
/// 回合进行中数据库没有任何 running 记录；真正能实时反映工作状态的是运行时日志里
/// 成对出现的 `turn.started` 与 `turn.completed` / `turn.failed` 事件。
/// 对已在观察名单里的会话，还会采集其**任意**日志事件（model/tool/phase 之外的行）
/// 来推进活动时间戳：被强杀的进程此后不再写任何行，静默超过阈值即可即时判死，
/// 无需等漫长的兜底时限。
/// 日志不可用时返回 None，由调用方退化为按会话更新时间判断。
fn zcode_busy_turns() -> Option<HashMap<String, (i64, i64)>> {
    let log_dir = get_zcode_log_dir()?;

    let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in std::fs::read_dir(&log_dir).ok()? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => continue,
        };
        if !name.starts_with("zcode-") || !name.ends_with(".jsonl") {
            continue;
        }
        let modified = match entry.metadata().and_then(|m| m.modified()) {
            Ok(t) => t,
            Err(_) => continue,
        };
        // 只看最近两小时内写过的日志文件，避免扫描历史大文件
        let stale = std::time::SystemTime::now()
            .duration_since(modified)
            .map(|d| d.as_secs() > 7200)
            .unwrap_or(false);
        if stale {
            continue;
        }
        files.push((modified, path));
    }
    files.sort_by_key(|f| f.0);

    // 跨轮询持久表在扫描前先取锁：其键集合作为「观察名单」，
    // 名单内会话的任意日志事件都用于推进活动时间戳（幽灵即时判死的输入）。
    let mut activity = ZCODE_TURN_ACTIVITY
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let watch_ids: Vec<String> = activity.keys().cloned().collect();
    let mut last_any: HashMap<String, i64> = HashMap::new();

    // 每个会话在尾部窗口内最后一次出现的回合生命周期事件
    let mut last_event: HashMap<String, (ZcodeTurnEvent, i64)> = HashMap::new();

    for (_, path) in files {
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        // 只解析尾部：回合的 start/complete 事件相邻，窗口外的旧事件不影响判定
        let tail = if content.len() > 2 * 1024 * 1024 {
            let start = content.len() - 2 * 1024 * 1024;
            let start = content
                .char_indices()
                .map(|(i, _)| i)
                .find(|i| *i >= start)
                .unwrap_or(start);
            &content[start..]
        } else {
            &content[..]
        };

        for line in tail.lines() {
            // 观察名单会话的非回合事件也要记账（廉价子串预筛，仅名单非空时）
            if !watch_ids.is_empty() && line.contains("sess_") {
                for wid in &watch_ids {
                    if line.contains(wid.as_str()) {
                        if let Some(ts) = extract_log_timestamp_ms(line) {
                            let e = last_any.entry(wid.clone()).or_insert(ts);
                            if ts > *e {
                                *e = ts;
                            }
                        }
                        break;
                    }
                }
            }
            // 先做廉价的字符串预筛，避免对绝大多数行做 JSON 解析
            if !line.contains("turn.") {
                continue;
            }
            let value: serde_json::Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let event = value.get("event").and_then(|v| v.as_str()).unwrap_or("");
            let kind = match classify_zcode_turn_event(event) {
                Some(k) => k,
                None => continue,
            };
            let session_id = value.get("sessionId").and_then(|v| v.as_str()).unwrap_or("");
            if session_id.is_empty() {
                continue;
            }
            let ts = value
                .get("timestamp")
                .and_then(|v| v.as_str())
                .and_then(parse_iso8601_utc_ms)
                .unwrap_or_else(now_ms);
            let entry = last_event.entry(session_id.to_string()).or_insert((kind, ts));
            if ts >= entry.1 {
                *entry = (kind, ts);
            }
        }
    }

    // 跨轮询合并：回合开始的记为在飞，回合结束的清除，
    // 进行中（阶段事件）的刷新最近活动时间。
    for (session_id, (kind, ts)) in last_event {
        match kind {
            ZcodeTurnEvent::Completed => {
                activity.remove(&session_id);
            }
            ZcodeTurnEvent::Started => {
                activity.insert(session_id, (ts, ts));
            }
            ZcodeTurnEvent::Phase => {
                activity
                    .entry(session_id)
                    .and_modify(|e| e.1 = e.1.max(ts))
                    .or_insert((ts, ts));
            }
        }
    }

    // 任意日志事件推进活动时间：只要会话仍在写日志，宿主进程就活着，
    // 长时间没有阶段事件的回合（如卡在超大工具输出）不算幽灵、也不该被兜底误清。
    for (sid, entry) in activity.iter_mut() {
        if let Some(any_ts) = last_any.get(sid) {
            if *any_ts > entry.1 {
                entry.1 = *any_ts;
            }
        }
    }

    // 兜底清理：进程被强杀时不会写结束事件，此后该会话日志完全静默；
    // 静默超过阈值即视为宿主已死，立刻摘除条目。
    let now = now_ms();
    activity.retain(|_, (_, last_at)| now - *last_at <= ZCODE_TURN_STALE_MS);

    Some(activity.clone())
}

/// 判断 agent_type 是否指向 traecli。
fn is_traecli_agent_type(agent_type: &str) -> bool {
    let t = agent_type.trim();
    t.eq_ignore_ascii_case("traecli")
        || t.eq_ignore_ascii_case("trae-cli")
        || t.eq_ignore_ascii_case("trae")
        || t.eq_ignore_ascii_case("traex")
}

/// 归一化工作区路径用于匹配 traecli threads.cwd（Windows 可能带 `\\?\` 前缀）。
fn normalize_traecli_workspace_path(path: &str) -> String {
    let mut s = path.trim().replace('\\', "/").to_lowercase();
    if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

/// 归一化工具名：仅保留 ASCII 字母数字并转小写，避免 `AskUserQuestion` / `ask_user_question` 差异。
fn traecli_normalize_tool_name(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn is_traecli_question_tool(name: &str) -> bool {
    let n = traecli_normalize_tool_name(name);
    if n.is_empty() {
        return false;
    }
    matches!(n.as_str(), "question" | "askuser" | "askquestion" | "askuserquestion" | "requestuserinput")
        || n.ends_with("askuserquestion")
        || n.ends_with("requestuserinput")
        || n.ends_with("askuser")
        || n.ends_with("askquestion")
}

fn is_traecli_agent_tool(name: &str) -> bool {
    let n = traecli_normalize_tool_name(name);
    if n.is_empty() {
        return false;
    }
    matches!(
        n.as_str(),
        "agent"
            | "task"
            | "subagent"
            | "wait"
            | "waitforagent"
            | "spawnagent"
            | "waitagent"
            | "sendmessage"
            | "followuptask"
            | "closeagent"
            | "resumeagent"
            | "callagent"
            | "collabagent"
    ) || n.ends_with("agent")
        || n.ends_with("sendmessage")
        || n.ends_with("followuptask")
}

fn is_traecli_question_event(ev_type: &str) -> bool {
    let t = ev_type.to_ascii_lowercase();
    matches!(
        t.as_str(),
        "request_user_input"
            | "exec_approval_request"
            | "request_permissions"
            | "apply_patch_approval_request"
            | "elicitation_request"
    ) || t.ends_with("_approval_request")
        || t.ends_with("_permission_request")
        || t.ends_with("_user_input_request")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TraeLifecycle {
    Unknown,
    Active,
    Completed,
    Aborted,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TraeActivity {
    None,
    Thinking,
    Running,
}

struct TraeRolloutSummary {
    last_event_ts: Option<i64>,
    last_activity: TraeActivity,
    lifecycle: TraeLifecycle,
    pending_question_calls: HashSet<String>,
    pending_agent_calls: HashSet<String>,
    pending_question_event: bool,
    pending_agent_events: i32,
    saw_activity: bool,
}

impl TraeRolloutSummary {
    fn new() -> Self {
        Self {
            last_event_ts: None,
            last_activity: TraeActivity::None,
            lifecycle: TraeLifecycle::Unknown,
            pending_question_calls: HashSet::new(),
            pending_agent_calls: HashSet::new(),
            pending_question_event: false,
            pending_agent_events: 0,
            saw_activity: false,
        }
    }

    fn has_pending_question(&self) -> bool {
        self.pending_question_event || !self.pending_question_calls.is_empty()
    }

    fn has_pending_agent(&self) -> bool {
        self.pending_agent_events > 0 || !self.pending_agent_calls.is_empty()
    }

    fn mark_event_activity(&mut self, kind: TraeActivity) {
        self.saw_activity = true;
        self.last_activity = kind;
        if matches!(self.lifecycle, TraeLifecycle::Unknown | TraeLifecycle::Error) {
            self.lifecycle = TraeLifecycle::Active;
        }
    }

    /// item_completed 可能是批量落盘补发的旧 item（如 reasoning 在 function_call 之后才落盘），
    /// 只在尚无活动类型时补位，避免把已进入工具执行的 Running 覆盖回 Thinking；
    /// 且绝不把已进入终态（Completed / Aborted / Error）的回合重新翻活。
    fn mark_passive_activity(&mut self, kind: TraeActivity) {
        self.saw_activity = true;
        if self.last_activity == TraeActivity::None {
            self.last_activity = kind;
        }
        if self.lifecycle == TraeLifecycle::Unknown {
            self.lifecycle = TraeLifecycle::Active;
        }
    }
}

fn parse_traecli_rollout_lines(lines: &[String]) -> Option<TraeRolloutSummary> {
    let mut summary = TraeRolloutSummary::new();
    let mut parsed_signal = false;
    let mut anon_counter: u64 = 0;

    for raw in lines {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(ts) = val
            .get("timestamp")
            .and_then(|v| v.as_str())
            .and_then(parse_iso8601_utc_ms)
        {
            summary.last_event_ts = Some(summary.last_event_ts.map_or(ts, |prev| prev.max(ts)));
        }
        let line_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let Some(payload) = val.get("payload").filter(|p| p.is_object()) else {
            continue;
        };

        match line_type {
            "event_msg" => {
                parsed_signal = true;
                let ev_type = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match ev_type {
                    "task_started" => {
                        summary.pending_question_calls.clear();
                        summary.pending_agent_calls.clear();
                        summary.pending_question_event = false;
                        summary.pending_agent_events = 0;
                        summary.mark_event_activity(TraeActivity::Thinking);
                        summary.lifecycle = TraeLifecycle::Active;
                    }
                    "task_complete" => {
                        summary.lifecycle = TraeLifecycle::Completed;
                        summary.last_activity = TraeActivity::None;
                        summary.pending_question_calls.clear();
                        summary.pending_agent_calls.clear();
                        summary.pending_question_event = false;
                        summary.pending_agent_events = 0;
                    }
                    "turn_aborted" => {
                        let reason = payload.get("reason").and_then(|v| v.as_str()).unwrap_or("");
                        summary.lifecycle = if reason.eq_ignore_ascii_case("interrupted") {
                            TraeLifecycle::Aborted
                        } else {
                            TraeLifecycle::Error
                        };
                        summary.last_activity = TraeActivity::None;
                        summary.pending_question_calls.clear();
                        summary.pending_agent_calls.clear();
                        summary.pending_question_event = false;
                        summary.pending_agent_events = 0;
                    }
                    "stream_error" => {
                        summary.lifecycle = TraeLifecycle::Error;
                        summary.last_activity = TraeActivity::None;
                    }
                    "item_completed" => {
                        let item_type = payload
                            .get("item")
                            .and_then(|i| i.get("type"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let kind = if item_type.eq_ignore_ascii_case("reasoning") {
                            TraeActivity::Thinking
                        } else {
                            TraeActivity::Running
                        };
                        summary.mark_passive_activity(kind);
                    }
                    _ if is_traecli_question_event(ev_type) => {
                        summary.pending_question_event = true;
                        summary.mark_event_activity(TraeActivity::Running);
                    }
                    _ if ev_type.starts_with("collab_") => {
                        if ev_type.ends_with("_begin") {
                            summary.pending_agent_events += 1;
                            summary.pending_question_event = false;
                        } else if ev_type.ends_with("_end") {
                            summary.pending_agent_events = (summary.pending_agent_events - 1).max(0);
                        }
                        summary.mark_event_activity(TraeActivity::Running);
                    }
                    _ => {}
                }
            }
            "response_item" => {
                parsed_signal = true;
                let ptype = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match ptype {
                    "reasoning" => {
                        summary.pending_question_event = false;
                        summary.mark_event_activity(TraeActivity::Thinking);
                    }
                    "message" => {
                        let role = payload.get("role").and_then(|v| v.as_str()).unwrap_or("");
                        summary.pending_question_event = false;
                        if role.eq_ignore_ascii_case("assistant") {
                            summary.mark_event_activity(TraeActivity::Running);
                        }
                    }
                    "function_call" => {
                        let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let call_id = payload
                            .get("call_id")
                            .and_then(|v| v.as_str())
                            .or_else(|| payload.get("id").and_then(|v| v.as_str()))
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| {
                                anon_counter += 1;
                                format!("anon-{}", anon_counter)
                            });
                        if is_traecli_question_tool(name) {
                            summary.pending_question_calls.insert(call_id);
                        } else if is_traecli_agent_tool(name) {
                            summary.pending_agent_calls.insert(call_id);
                        }
                        summary.pending_question_event = false;
                        summary.mark_event_activity(TraeActivity::Running);
                    }
                    "function_call_output" => {
                        if let Some(cid) = payload.get("call_id").and_then(|v| v.as_str()) {
                            summary.pending_question_calls.remove(cid);
                            summary.pending_agent_calls.remove(cid);
                        }
                        summary.pending_question_event = false;
                        summary.saw_activity = true;
                        summary.last_activity = TraeActivity::Thinking;
                        if summary.lifecycle == TraeLifecycle::Unknown {
                            summary.lifecycle = TraeLifecycle::Active;
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    if parsed_signal {
        Some(summary)
    } else {
        None
    }
}

fn read_traecli_rollout_tail(path: &Path) -> Option<(Vec<String>, Option<i64>)> {
    let metadata = std::fs::metadata(path).ok()?;
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);
    let len = metadata.len();
    let mut file = std::fs::File::open(path).ok()?;
    let start = len.saturating_sub(TRAECLI_ROLLOUT_TAIL_BYTES);
    if start > 0 {
        file.seek(SeekFrom::Start(start)).ok()?;
    }
    let mut buf = Vec::with_capacity((len - start) as usize);
    file.read_to_end(&mut buf).ok()?;
    let content = String::from_utf8_lossy(&buf);
    let mut lines: Vec<String> = Vec::new();
    for (idx, line) in content.split('\n').enumerate() {
        if idx == 0 && start > 0 {
            continue;
        }
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    Some((lines, mtime_ms))
}

struct TraeHistoryInfo {
    active: bool,
    latest_status: String,
    latest_error: Option<String>,
}

struct TraeThreadMeta {
    session_title: Option<String>,
    rollout_path: String,
    updated_ms: i64,
}

fn query_traecli_history(history_conn: &Connection, session_id: &str) -> Option<TraeHistoryInfo> {
    let mut active_from_projection: Option<bool> = None;
    if let Ok(mut stmt) = history_conn.prepare(
        "SELECT active_turn_id FROM thread_history_projection_state WHERE thread_id = ?1 LIMIT 1",
    ) {
        if let Ok(active_turn) = stmt.query_row(rusqlite::params![session_id], |row| {
            row.get::<_, Option<String>>(0)
        }) {
            active_from_projection = Some(
                active_turn
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false),
            );
        }
    }

    let latest_turn = (|| -> Option<(String, Option<String>)> {
        let mut stmt = history_conn
            .prepare(
                "SELECT status, error_json FROM thread_turns WHERE thread_id = ?1 \
                 ORDER BY rollout_ordinal DESC, started_at DESC LIMIT 1",
            )
            .ok()?;
        stmt.query_row(rusqlite::params![session_id], |row| {
            let status: String = row
                .get::<_, Option<String>>(0)
                .ok()
                .flatten()
                .unwrap_or_default();
            let error: Option<String> = row.get(1).ok();
            Ok((status, error))
        })
        .ok()
    })();

    if active_from_projection.is_none() && latest_turn.is_none() {
        return None;
    }

    let active = match active_from_projection {
        Some(a) => a,
        None => latest_turn
            .as_ref()
            .map(|(status, _)| {
                let s = status.to_ascii_lowercase();
                matches!(s.as_str(), "inprogress" | "in_progress" | "running" | "started")
            })
            .unwrap_or(false),
    };

    let (latest_status, latest_error) = latest_turn.unwrap_or((String::new(), None));
    Some(TraeHistoryInfo {
        active,
        latest_status,
        latest_error,
    })
}

fn traecli_turn_is_error(status: &str, error_json: Option<&str>) -> bool {
    if let Some(ej) = error_json {
        let trimmed = ej.trim();
        if !trimmed.is_empty()
            && trimmed != "null"
            && trimmed != "{}"
            && trimmed != "[]"
            && trimmed != "\"\""
        {
            return true;
        }
    }
    let s = status.to_ascii_lowercase();
    s.contains("error") || s.contains("fail")
}

fn traecli_pick_title(
    title: Option<String>,
    name: Option<String>,
    preview: Option<String>,
    first_user_message: Option<String>,
) -> Option<String> {
    for t in [title, name].into_iter().flatten() {
        let trimmed = t.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    for t in [preview, first_user_message].into_iter().flatten() {
        let trimmed = t.trim().chars().take(30).collect::<String>();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    None
}

fn query_traecli_thread_title(conn: &Connection, session_id: &str) -> Option<String> {
    let mut stmt = conn
        .prepare(
            "SELECT title, name, preview, first_user_message FROM threads WHERE id = ?1 LIMIT 1",
        )
        .ok()?;
    stmt.query_row(rusqlite::params![session_id], |row| {
        let title: Option<String> = row.get(0).ok();
        let name: Option<String> = row.get(1).ok();
        let preview: Option<String> = row.get(2).ok();
        let first_user_message: Option<String> = row.get(3).ok();
        Ok((title, name, preview, first_user_message))
    })
    .ok()
    .and_then(|(title, name, preview, first_user_message)| {
        traecli_pick_title(title, name, preview, first_user_message)
    })
}

fn traecli_thread_exists(conn: &Connection, session_id: &str) -> bool {
    if let Ok(mut stmt) = conn.prepare("SELECT 1 FROM threads WHERE id = ?1 LIMIT 1") {
        if let Ok(mut rows) = stmt.query(rusqlite::params![session_id]) {
            return matches!(rows.next(), Ok(Some(_)));
        }
    }
    false
}

/// 从 opencode、mcode 或 agy 本地数据库查询指定 session 的真实标题
pub fn get_session_title(agent_type: &str, session_id: &str) -> Option<String> {
    if session_id.is_empty() {
        return None;
    }
    let explicit_trae = is_traecli_agent_type(agent_type);
    let explicit_zcode = agent_type.eq_ignore_ascii_case("zcode");
    let explicit_mcode = agent_type.eq_ignore_ascii_case("mcode");
    let explicit_opencode = agent_type.eq_ignore_ascii_case("opencode");
    let explicit_agy = agent_type.eq_ignore_ascii_case("agy")
        || agent_type.eq_ignore_ascii_case("antigravity");

    let use_filtered = explicit_trae || explicit_zcode || explicit_mcode || explicit_opencode || explicit_agy;
    AgentMonitor::with_cached_conns_for(use_filtered.then_some(agent_type), |op_conn, mc_conn, agy_conn, zcode_conn, trae_state_conn, _trae_history_conn| {
        let is_zcode = !explicit_trae && !explicit_agy && (explicit_zcode || is_zcode_session_id(session_id));
        let is_mcode = !explicit_trae
            && !explicit_agy
            && !is_zcode
            && (explicit_mcode || session_id.starts_with("mvs_"));
        let is_opencode = !explicit_trae
            && !explicit_agy
            && !is_zcode
            && !is_mcode
            && (explicit_opencode
                || session_id.starts_with("ses_")
                || session_id.starts_with("session_"));
        let is_trae = explicit_trae
            || (!explicit_agy
                && !explicit_zcode
                && !explicit_mcode
                && !explicit_opencode
                && !is_zcode_session_id(session_id)
                && !session_id.starts_with("mvs_")
                && !session_id.starts_with("ses_")
                && !session_id.starts_with("session_")
                && trae_state_conn
                    .is_some_and(|conn| traecli_thread_exists(conn, session_id)));
        let is_agy = !is_trae && (explicit_agy || is_uuid_format(session_id));

        if is_trae {
            if let Some(conn) = trae_state_conn {
                if let Some(t) = query_traecli_thread_title(conn, session_id) {
                    return Some(t);
                }
            }
        }

        if is_agy {
            if let Some(conn) = agy_conn {
                if let Ok(mut stmt) = conn.prepare("SELECT title, preview FROM conversation_summaries WHERE conversation_id = ?1 LIMIT 1") {
                    if let Ok((title, preview)) = stmt.query_row(rusqlite::params![session_id], |row| {
                        let t: Option<String> = row.get(0).ok();
                        let p: Option<String> = row.get(1).ok();
                        Ok((t, p))
                    }) {
                        if let Some(t) = title {
                            let tr = t.trim().to_string();
                            if !tr.is_empty() {
                                return Some(tr);
                            }
                        }
                        if let Some(p) = preview {
                            let tr = p.trim().chars().take(30).collect::<String>();
                            if !tr.is_empty() {
                                return Some(tr);
                            }
                        }
                    }
                }
            }
        }

        if is_zcode {
            if let Some(conn) = zcode_conn {
                if let Ok(mut stmt) = conn.prepare("SELECT title FROM session WHERE id = ?1 LIMIT 1") {
                    if let Ok(Some(t)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                        let trimmed = t.trim().to_string();
                        if !trimmed.is_empty() {
                            return Some(trimmed);
                        }
                    }
                }
                // 标题为空时回退到该会话最早的一条输入
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT text FROM input_history WHERE session_id = ?1 ORDER BY time_created ASC LIMIT 1"
                ) {
                    if let Ok(Some(t)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                        let trimmed = t.trim().chars().take(30).collect::<String>();
                        if !trimmed.is_empty() {
                            return Some(trimmed);
                        }
                    }
                }
            }
        }

        if is_mcode {
            if let Some(conn) = mc_conn {
                if let Ok(mut stmt) = conn.prepare("SELECT title FROM local_runtime_sessions WHERE session_id = ?1 LIMIT 1") {
                    if let Ok(Some(t)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                        let trimmed = t.trim().to_string();
                        if !trimmed.is_empty() {
                            return Some(trimmed);
                        }
                    }
                }
            }
        }

        if is_opencode {
            if let Some(conn) = op_conn {
                if let Ok(mut stmt) = conn.prepare("SELECT title FROM session WHERE id = ?1 LIMIT 1") {
                    if let Ok(Some(t)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                        let trimmed = t.trim().to_string();
                        if !trimmed.is_empty() {
                            return Some(trimmed);
                        }
                    }
                }
            }
        }

        None
    })
}

/// Monotonic counter to resolve sub-millisecond input ordering.
static ACTIVE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Global tracking of active PTY and session ownership.
///
/// Multi-PTY resolution rules:
/// 1. PTY must be registered via `register_pty(pty_session_id)` at spawn time.
/// 2. PTY is marked active on user input via `mark_pty_active(pty_session_id)`.
/// 3. A session is claimed by the first active PTY whose spawn timestamp <= session's last activity.
/// 4. Once claimed, a session is locked to that PTY until ownership is transferred.
/// 5. When a PTY receives input and the latest session is active after its spawn time,
///    it can CLAIM the session or TRANSFER ownership from another PTY.
/// 6. A PTY that lost its claimed session automatically drops back to Waiting.
/// 7. Sessions created before a PTY was spawned cannot be claimed by that PTY.
static LAST_ACTIVE_PTY: OnceLock<Mutex<Option<(String, i64)>>> = OnceLock::new();
/// Maps pty_session_id -> (last_input_timestamp_ms, seq)
static PTY_LAST_ACTIVE: OnceLock<Mutex<HashMap<String, (i64, u64)>>> = OnceLock::new();
/// Maps pty_session_id -> agent_type (e.g. "opencode" or "mcode")
static PTY_AGENT_TYPE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
/// Maps pty_session_id -> (claimed_session_id, last_polled_ts)
static SESSION_CACHE: OnceLock<Mutex<HashMap<String, (String, i64)>>> = OnceLock::new();
/// Maps session_id -> owning_pty_session_id (exclusive ownership)
static SESSION_OWNER: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
/// Maps pty_session_id -> spawn_timestamp_ms
static PTY_SPAWNS: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
/// Maps session_id -> latest valid AgentStateInfo (protects against transient SQLite lock / busy timeouts)
static SESSION_LAST_KNOWN_STATE: OnceLock<Mutex<HashMap<String, AgentStateInfo>>> = OnceLock::new();

pub fn get_last_known_state(session_id: &str) -> Option<AgentStateInfo> {
    SESSION_LAST_KNOWN_STATE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .get(session_id)
        .cloned()
}

pub fn set_last_known_state(session_id: &str, info: &AgentStateInfo) {
    SESSION_LAST_KNOWN_STATE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .insert(session_id.to_string(), info.clone());
}

pub fn clear_last_known_state(session_id: &str) {
    if let Some(cell) = SESSION_LAST_KNOWN_STATE.get() {
        cell.lock().unwrap().remove(session_id);
    }
}

/// Time window (ms) during which a PTY's input is considered "active".
/// 30 seconds covers user thinking time between prompt submissions.
const ACTIVE_WINDOW_MS: i64 = 30_000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Call when a new PTY session is spawned. Records its creation time.
pub fn register_pty(pty_session_id: &str) {
    let now = now_ms();
    let spawns = PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()));
    spawns.lock().unwrap().insert(pty_session_id.to_string(), now);
    eprintln!("[AgentPoll:register_pty] {} at {}", pty_session_id, now);
}

/// Alias for register_pty used by pty spawning logic
pub fn record_pty_spawn(pty_session_id: &str) {
    register_pty(pty_session_id);
}

/// Call when user sends input to a PTY session.
pub fn mark_pty_active(pty_session_id: &str) {
    let now = now_ms();
    let seq = ACTIVE_SEQ.fetch_add(1, Ordering::SeqCst);
    let cell = LAST_ACTIVE_PTY.get_or_init(|| Mutex::new(None));
    *cell.lock().unwrap() = Some((pty_session_id.to_string(), now));

    let active_map = PTY_LAST_ACTIVE.get_or_init(|| Mutex::new(HashMap::new()));
    active_map.lock().unwrap().insert(pty_session_id.to_string(), (now, seq));

    // Also ensure it's registered in PTY_SPAWNS if not already
    let spawns = PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut spawns_guard = spawns.lock().unwrap();
    spawns_guard.entry(pty_session_id.to_string()).or_insert(now);
}

/// Call when a PTY session is closed to clean up its ownership.
pub fn cleanup_pty(pty_session_id: &str) {
    clear_pty_agent_state(pty_session_id);
    if let Some(spawns) = PTY_SPAWNS.get() {
        spawns.lock().unwrap().remove(pty_session_id);
    }
    if let Some(active_map) = PTY_LAST_ACTIVE.get() {
        active_map.lock().unwrap().remove(pty_session_id);
    }
    if let Some(types) = PTY_AGENT_TYPE.get() {
        types.lock().unwrap().remove(pty_session_id);
    }
    if let Some(cache) = SESSION_CACHE.get() {
        if let Some((sess_id, _)) = cache.lock().unwrap().remove(pty_session_id) {
            let mut owned_by_this_pty = true;
            if let Some(owners) = SESSION_OWNER.get() {
                let mut owners_guard = owners.lock().unwrap();
                match owners_guard.get(&sess_id).map(|s| s.as_str()) {
                    Some(id) if id == pty_session_id => {
                        owners_guard.remove(&sess_id);
                    }
                    Some(_) => owned_by_this_pty = false,
                    None => {}
                }
            }
            // PTY 关闭即其子进程消亡（Job Object / ConPTY 回收），但强杀不会写
            // turn.completed —— 本 PTY 持有的会话在飞回合立刻摘除，避免镜像卡片
            // 绿灯凝固到兜底时限才自愈。
            if owned_by_this_pty && is_zcode_session_id(&sess_id) {
                if let Some(activity) = ZCODE_TURN_ACTIVITY.get() {
                    activity
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&sess_id);
                }
            }
            clear_last_known_state(&sess_id);
        }
    }
    if let Some(cell) = LAST_ACTIVE_PTY.get() {
        let mut guard = cell.lock().unwrap();
        if let Some((id, _)) = &*guard {
            if id == pty_session_id {
                *guard = None;
            }
        }
    }
}

pub struct AgentMonitor;

/// 校验是否为 36 位的标准 UUID 格式（如 agy 会话 ID：b9bd2863-8cfb-45ce-a019-959bf2024c1a）
pub fn is_uuid_format(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, &ch) in b.iter().enumerate() {
        if i == 8 || i == 13 || i == 18 || i == 23 {
            if ch != b'-' {
                return false;
            }
        } else if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionSource {
    OpenCode,
    Mcode,
    Agy,
    Zcode,
    Trae,
}

impl AgentMonitor {
    pub fn new() -> Self {
        Self
    }

    fn get_db_path() -> Option<PathBuf> {
        if let Ok(h) = std::env::var("HOME") {
            let p = PathBuf::from(&h).join(".local/share/opencode/opencode.db");
            if p.exists() { return Some(p); }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(&h).join(".local/share/opencode/opencode.db");
            if p.exists() { return Some(p); }
            let p2 = PathBuf::from(&h).join("AppData/Local/opencode/opencode.db");
            if p2.exists() { return Some(p2); }
        }
        if let Ok(l) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(&l).join("opencode/opencode.db");
            if p.exists() { return Some(p); }
        }
        None
    }

    fn get_mcode_db_path() -> Option<PathBuf> {
        if let Ok(dir) = std::env::var("MINIMAX_DATA_DIR") {
            let p = PathBuf::from(dir).join("v2").join("sqlite").join("runtime-state.sqlite");
            if p.exists() { return Some(p); }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(&h).join(".minimax").join("v2").join("sqlite").join("runtime-state.sqlite");
            if p.exists() { return Some(p); }
        }
        if let Ok(h) = std::env::var("HOME") {
            let p = PathBuf::from(&h).join(".minimax").join("v2").join("sqlite").join("runtime-state.sqlite");
            if p.exists() { return Some(p); }
        }
        None
    }

    fn get_agy_db_path() -> Option<PathBuf> {
        if let Ok(dir) = std::env::var("AGY_APP_DATA_DIR") {
            let p = PathBuf::from(dir).join("conversation_summaries.db");
            if p.exists() { return Some(p); }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            let p = PathBuf::from(&h).join(".gemini").join("antigravity-cli").join("conversation_summaries.db");
            if p.exists() { return Some(p); }
        }
        if let Ok(h) = std::env::var("HOME") {
            let p = PathBuf::from(&h).join(".gemini").join("antigravity-cli").join("conversation_summaries.db");
            if p.exists() { return Some(p); }
        }
        None
    }

    /// zcode 的会话库位置：`~/.zcode/cli/db/db.sqlite`。
    /// `ZCODE_SESSION_DB_PATH` 可直接指定库文件，`ZCODE_DATA_BASE_DIR` 可改变运行时基目录。
    fn get_zcode_db_path() -> Option<PathBuf> {
        if let Ok(p) = std::env::var("ZCODE_SESSION_DB_PATH") {
            let path = PathBuf::from(p.trim());
            if path.is_file() { return Some(path); }
        }

        let mut base_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(dir) = std::env::var("ZCODE_DATA_BASE_DIR") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                base_dirs.push(PathBuf::from(trimmed));
            }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            base_dirs.push(PathBuf::from(&h).join(".zcode"));
        }
        if let Ok(h) = std::env::var("HOME") {
            base_dirs.push(PathBuf::from(&h).join(".zcode"));
        }

        for base in base_dirs {
            let p = base.join("cli").join("db").join("db.sqlite");
            if p.is_file() { return Some(p); }
        }
        None
    }

    fn open_readonly_conn(db_path: &Path) -> Result<Connection, rusqlite::Error> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI;
        let conn = Connection::open_with_flags(db_path, flags)?;
        let _ = conn.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 3000;");
        Ok(conn)
    }

    /// traecli 数据目录：`TRAECLI_HOME` / `TRAE_HOME/cli` / `~/.trae/cli`。
    fn get_traecli_base_dir() -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(dir) = std::env::var("TRAECLI_HOME") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                candidates.push(PathBuf::from(trimmed));
            }
        }
        if let Ok(dir) = std::env::var("TRAE_HOME") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                candidates.push(PathBuf::from(trimmed).join("cli"));
            }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            candidates.push(PathBuf::from(&h).join(".trae").join("cli"));
        }
        if let Ok(h) = std::env::var("HOME") {
            candidates.push(PathBuf::from(&h).join(".trae").join("cli"));
        }
        candidates.into_iter().find(|p| p.is_dir())
    }

    /// 查找目录下带数字版本后缀的最新 sqlite 文件（如 `state_5.sqlite`）。
    fn find_versioned_sqlite(dir: &Path, prefix: &str) -> Option<PathBuf> {
        let entries = std::fs::read_dir(dir).ok()?;
        let mut best: Option<(u64, PathBuf)> = None;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let Some(rest) = name.strip_prefix(prefix) else {
                continue;
            };
            let Some(num) = rest.strip_suffix(".sqlite") else {
                continue;
            };
            let Ok(version) = num.parse::<u64>() else {
                continue;
            };
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            match &best {
                Some((best_version, _)) if *best_version >= version => {}
                _ => best = Some((version, path)),
            }
        }
        best.map(|(_, path)| path)
    }

    fn get_traecli_state_db_path() -> Option<PathBuf> {
        let dir = Self::get_traecli_base_dir()?;
        Self::find_versioned_sqlite(&dir, "state_")
    }

    fn get_traecli_history_db_path() -> Option<PathBuf> {
        let dir = Self::get_traecli_base_dir()?;
        Self::find_versioned_sqlite(&dir, "thread_history_")
    }

    /// 按需获取缓存的只读 SQLite 数据库连接执行闭包。
    /// 采用连接单例与按 Agent 分离锁，避免高频并发打开/关闭连接造成堆碎片，并避免显式指定单 Agent 时全量锁住 6 个数据源。
    #[allow(clippy::type_complexity)]
    fn with_cached_conns_for<R>(
        agent_type: Option<&str>,
        f: impl FnOnce(
            Option<&Connection>,
            Option<&Connection>,
            Option<&Connection>,
            Option<&Connection>,
            Option<&Connection>,
            Option<&Connection>,
        ) -> R,
    ) -> R {
        let need_opencode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("opencode"));
        let need_mcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("mcode"));
        let need_agy = agent_type
            .is_none_or(|t| t.eq_ignore_ascii_case("agy") || t.eq_ignore_ascii_case("antigravity"));
        let need_zcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("zcode"));
        let need_trae = agent_type.is_none_or(is_traecli_agent_type);

        // 固定加锁顺序以避免死锁：opencode → mcode → agy → zcode → trae_state → trae_history
        let mut opencode_guard = need_opencode.then(|| {
            OPENCODE_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });
        let mut mcode_guard = need_mcode.then(|| {
            MCODE_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });
        let mut agy_guard = need_agy.then(|| {
            AGY_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });
        let mut zcode_guard = need_zcode.then(|| {
            ZCODE_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });
        let mut trae_state_guard = need_trae.then(|| {
            TRAECLI_STATE_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });
        let mut trae_history_guard = need_trae.then(|| {
            TRAECLI_HISTORY_CACHED_CONN
                .get_or_init(|| Mutex::new(None))
                .lock()
                .unwrap()
        });

        // 维护 opencode 连接缓存
        if let Some(guard) = opencode_guard.as_mut() {
            if let Some(path) = Self::get_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        // 维护 mcode 连接缓存
        if let Some(guard) = mcode_guard.as_mut() {
            if let Some(path) = Self::get_mcode_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        // 维护 agy 连接缓存
        if let Some(guard) = agy_guard.as_mut() {
            if let Some(path) = Self::get_agy_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        // 维护 zcode 连接缓存
        if let Some(guard) = zcode_guard.as_mut() {
            if let Some(path) = Self::get_zcode_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        // 维护 traecli state 连接缓存
        if let Some(guard) = trae_state_guard.as_mut() {
            if let Some(path) = Self::get_traecli_state_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        // 维护 traecli history 连接缓存
        if let Some(guard) = trae_history_guard.as_mut() {
            if let Some(path) = Self::get_traecli_history_db_path() {
                let valid = match guard.as_ref() {
                    Some((cached_path, conn)) => cached_path == &path && conn.execute_batch("").is_ok(),
                    None => false,
                };
                if !valid {
                    **guard = Self::open_readonly_conn(&path).ok().map(|c| (path, c));
                }
            } else {
                **guard = None;
            }
        }

        let op_conn = opencode_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));
        let mc_conn = mcode_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));
        let agy_conn = agy_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));
        let zcode_conn = zcode_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));
        let trae_state_conn = trae_state_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));
        let trae_history_conn = trae_history_guard.as_ref().and_then(|g| g.as_ref().map(|(_, c)| c));

        f(
            op_conn,
            mc_conn,
            agy_conn,
            zcode_conn,
            trae_state_conn,
            trae_history_conn,
        )
    }

    fn find_latest_opencode_session(conn: &Connection, workspace_dir: &str) -> Option<(String, i64)> {
        let pattern = format!("{}%", workspace_dir.replace('\\', "/"));
        let mut stmt = conn.prepare(
            "SELECT s.id, COALESCE((SELECT MAX(p.time_created) FROM part p WHERE p.session_id = s.id), s.time_created) AS last_active \
             FROM session s \
             WHERE s.directory LIKE ?1 AND (s.parent_id IS NULL OR s.parent_id = '') \
             ORDER BY s.time_created DESC LIMIT 10"
        ).ok()?;
        let mut rows = stmt.query(rusqlite::params![pattern]).ok()?;
        let mut best: Option<(String, i64)> = None;
        while let Ok(Some(row)) = rows.next() {
            let id: String = match row.get(0) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let ts: i64 = match row.get(1) {
                Ok(v) => v,
                Err(_) => continue,
            };
            match &best {
                Some((_, max_ts)) if ts <= *max_ts => {}
                _ => best = Some((id, ts)),
            }
        }
        best
    }

    fn find_candidate_opencode_sessions(conn: &Connection, workspace_dir: &str) -> Vec<(String, i64, bool)> {
        let pattern = format!("{}%", workspace_dir.replace('\\', "/"));
        let mut stmt = match conn.prepare(
            "SELECT s.id, COALESCE((SELECT MAX(p.time_created) FROM part p WHERE p.session_id = s.id), s.time_created) AS last_active \
             FROM session s \
             WHERE s.directory LIKE ?1 AND (s.parent_id IS NULL OR s.parent_id = '') \
             ORDER BY s.time_created DESC LIMIT 10"
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let mut rows = match stmt.query(rusqlite::params![pattern]) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };
        let mut list = Vec::new();
        while let Ok(Some(row)) = rows.next() {
            if let (Ok(id), Ok(ts)) = (row.get(0), row.get(1)) {
                list.push((id, ts, false));
            }
        }
        list
    }

    fn find_latest_mcode_session(conn: &Connection, workspace_dir: &str) -> Option<(String, i64)> {
        let ws_clean = workspace_dir.trim().to_lowercase();
        let ws_backslash = ws_clean.replace('/', "\\");
        let ws_slash = ws_clean.replace('\\', "/");
        let pattern_slash = format!("{}%", ws_slash);
        let pattern_backslash = format!("{}%", ws_backslash);

        let mut stmt = conn.prepare(
            "SELECT session_id, updated_at_ms \
             FROM local_runtime_sessions \
             WHERE ( \
                 REPLACE(LOWER(workspace_dir), '/', '\\') = ?1 \
                 OR REPLACE(LOWER(project_workspace_dir), '/', '\\') = ?1 \
                 OR REPLACE(LOWER(workspace_dir), '\\', '/') = ?2 \
                 OR REPLACE(LOWER(project_workspace_dir), '\\', '/') = ?2 \
                 OR LOWER(workspace_dir) LIKE ?3 \
                 OR LOWER(project_workspace_dir) LIKE ?3 \
                 OR LOWER(workspace_dir) LIKE ?4 \
                 OR LOWER(project_workspace_dir) LIKE ?4 \
             ) \
             AND (parent_session_id IS NULL OR parent_session_id = '') \
             ORDER BY CASE WHEN status = 'started' THEN 1 ELSE 0 END DESC, updated_at_ms DESC LIMIT 1"
        ).ok()?;

        stmt.query_row(
            rusqlite::params![ws_backslash, ws_slash, pattern_slash, pattern_backslash],
            |row| {
                let id: String = row.get(0)?;
                let ts: i64 = row.get(1)?;
                Ok((id, ts))
            }
        ).ok()
    }

    fn find_candidate_mcode_sessions(conn: &Connection, workspace_dir: &str) -> Vec<(String, i64, bool)> {
        let ws_clean = workspace_dir.trim().to_lowercase();
        let ws_backslash = ws_clean.replace('/', "\\");
        let ws_slash = ws_clean.replace('\\', "/");
        let pattern_slash = format!("{}%", ws_slash);
        let pattern_backslash = format!("{}%", ws_backslash);

        let mut stmt = match conn.prepare(
            "SELECT session_id, updated_at_ms, (status = 'started') \
             FROM local_runtime_sessions \
             WHERE ( \
                 REPLACE(LOWER(workspace_dir), '/', '\\') = ?1 \
                 OR REPLACE(LOWER(project_workspace_dir), '/', '\\') = ?1 \
                 OR REPLACE(LOWER(workspace_dir), '\\', '/') = ?2 \
                 OR REPLACE(LOWER(project_workspace_dir), '\\', '/') = ?2 \
                 OR LOWER(workspace_dir) LIKE ?3 \
                 OR LOWER(project_workspace_dir) LIKE ?3 \
                 OR LOWER(workspace_dir) LIKE ?4 \
                 OR LOWER(project_workspace_dir) LIKE ?4 \
             ) \
             AND (parent_session_id IS NULL OR parent_session_id = '') \
             ORDER BY CASE WHEN status = 'started' THEN 1 ELSE 0 END DESC, updated_at_ms DESC LIMIT 10"
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };

        let mut rows = match stmt.query(rusqlite::params![ws_backslash, ws_slash, pattern_slash, pattern_backslash]) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };

        let mut list = Vec::new();
        while let Ok(Some(row)) = rows.next() {
            if let (Ok(id), Ok(ts), Ok(started)) = (row.get(0), row.get(1), row.get::<_, i64>(2).map(|v| v != 0)) {
                list.push((id, ts, started));
            }
        }
        list
    }

    fn find_latest_agy_session(conn: &Connection, workspace_dir: &str) -> Option<(String, i64)> {
        let ws_clean = workspace_dir.trim().to_lowercase();
        let ws_slash = ws_clean.replace('\\', "/");
        let pattern_slash = format!("%{}%", ws_slash);
        let pattern_backslash = format!("%{}%", ws_clean.replace('/', "\\"));

        let mut stmt = conn.prepare(
            "SELECT conversation_id, (unixepoch(substr(last_modified_time, 1, 19)) * 1000) AS ts_ms \
             FROM conversation_summaries \
             WHERE workspace_uris LIKE ?1 OR workspace_uris LIKE ?2 \
             ORDER BY CASE WHEN status = 'CASCADE_RUN_STATUS_RUNNING' OR not_fully_idle != 0 THEN 1 ELSE 0 END DESC, last_modified_time DESC LIMIT 1"
        ).ok()?;

        stmt.query_row(
            rusqlite::params![pattern_slash, pattern_backslash],
            |row| {
                let id: String = row.get(0)?;
                let ts: i64 = row.get(1)?;
                Ok((id, ts))
            }
        ).ok()
    }

    fn find_candidate_agy_sessions(conn: &Connection, workspace_dir: &str) -> Vec<(String, i64, bool)> {
        let ws_clean = workspace_dir.trim().to_lowercase();
        let ws_slash = ws_clean.replace('\\', "/");
        let pattern_slash = format!("%{}%", ws_slash);
        let pattern_backslash = format!("%{}%", ws_clean.replace('/', "\\"));

        let mut stmt = match conn.prepare(
            "SELECT conversation_id, (unixepoch(substr(last_modified_time, 1, 19)) * 1000) AS ts_ms, \
             (status = 'CASCADE_RUN_STATUS_RUNNING' OR not_fully_idle != 0) \
             FROM conversation_summaries \
             WHERE workspace_uris LIKE ?1 OR workspace_uris LIKE ?2 \
             ORDER BY CASE WHEN status = 'CASCADE_RUN_STATUS_RUNNING' OR not_fully_idle != 0 THEN 1 ELSE 0 END DESC, last_modified_time DESC LIMIT 10"
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };

        let mut rows = match stmt.query(rusqlite::params![pattern_slash, pattern_backslash]) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };

        let mut list = Vec::new();
        while let Ok(Some(row)) = rows.next() {
            if let (Ok(id), Ok(ts), Ok(started)) = (row.get(0), row.get(1), row.get::<_, i64>(2).map(|v| v != 0)) {
                list.push((id, ts, started));
            }
        }
        list
    }

    /// zcode 会话查找：按工作区目录匹配 `session` 表。
    /// 「活跃」判定：`session.time_updated` 在 12 秒内更新，说明会话还在被写入（回合进行中）。
    /// 注意 zcode 的 turn_usage / tool_usage 都是回合结束后才落库，不能用于实时判定。
    fn find_candidate_zcode_sessions(conn: &Connection, workspace_dir: &str) -> Vec<(String, i64, bool)> {
        let ws_clean = workspace_dir.trim().to_lowercase();
        let ws_slash = ws_clean.replace('\\', "/");
        let ws_backslash = ws_clean.replace('/', "\\");
        let pattern_slash = format!("{}%", ws_slash);
        let pattern_backslash = format!("{}%", ws_backslash);

        let mut stmt = match conn.prepare(
            "SELECT s.id, s.time_updated, \
             (s.time_updated > (unixepoch('now') * 1000 - 12000)) \
             FROM session s \
             WHERE (LOWER(s.directory) LIKE ?1 OR LOWER(s.directory) LIKE ?2) \
             AND (s.parent_id IS NULL OR s.parent_id = '') \
             AND (s.time_deleted IS NULL OR s.time_deleted = 0) \
             ORDER BY s.time_updated DESC LIMIT 10"
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };

        let mut rows = match stmt.query(rusqlite::params![pattern_slash, pattern_backslash]) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };

        let mut list = Vec::new();
        while let Ok(Some(row)) = rows.next() {
            if let (Ok(id), Ok(ts), Ok(started)) = (row.get(0), row.get(1), row.get::<_, i64>(2).map(|v| v != 0)) {
                list.push((id, ts, started));
            }
        }
        list
    }

    fn find_latest_zcode_session(conn: &Connection, workspace_dir: &str) -> Option<(String, i64)> {
        Self::find_candidate_zcode_sessions(conn, workspace_dir)
            .into_iter()
            .max_by_key(|(_, ts, _)| *ts)
            .map(|(id, ts, _)| (id, ts))
    }

    /// traecli 会话查找：按工作区目录匹配 `threads.cwd`（归一化 `\\?\` 前缀与斜杠/大小写），
    /// 排除 guardian 等子会话与归档会话，并按 `updated_at_ms` 倒序取候选。
    fn find_candidate_traecli_sessions(
        state_conn: &Connection,
        history_conn: Option<&Connection>,
        workspace_dir: &str,
    ) -> Vec<(String, i64, bool)> {
        let ws_norm = normalize_traecli_workspace_path(workspace_dir);
        if ws_norm.is_empty() {
            return Vec::new();
        }
        let pattern = format!("%{}%", ws_norm);
        let mut stmt = match state_conn.prepare(
            "SELECT id, COALESCE(updated_at_ms, updated_at * 1000) AS ts, LOWER(REPLACE(cwd, '\\', '/')) \
             FROM threads \
             WHERE archived = 0 \
               AND COALESCE(thread_source, '') <> 'subagent' \
               AND source NOT LIKE '{\"subagent\"%' \
               AND LOWER(REPLACE(cwd, '\\', '/')) LIKE ?1 \
             ORDER BY ts DESC LIMIT 200",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let mut rows = match stmt.query(rusqlite::params![pattern]) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };
        let mut list = Vec::new();
        while let Ok(Some(row)) = rows.next() {
            let id: String = match row.get(0) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let ts: i64 = row.get(1).unwrap_or(0);
            let cwd: String = row.get::<_, Option<String>>(2).ok().flatten().unwrap_or_default();
            let cwd_norm = normalize_traecli_workspace_path(&cwd);
            if !(cwd_norm == ws_norm || cwd_norm.starts_with(&format!("{}/", ws_norm))) {
                continue;
            }
            let started = history_conn
                .and_then(|conn| query_traecli_history(conn, &id))
                .is_some_and(|info| info.active);
            list.push((id, ts, started));
            if list.len() >= 20 {
                break;
            }
        }
        list
    }

    fn find_latest_traecli_session(
        state_conn: &Connection,
        history_conn: Option<&Connection>,
        workspace_dir: &str,
    ) -> Option<(String, i64)> {
        Self::find_candidate_traecli_sessions(state_conn, history_conn, workspace_dir)
            .into_iter()
            .max_by_key(|(_, ts, _)| *ts)
            .map(|(id, ts, _)| (id, ts))
    }

    pub fn poll_state(&self, workspace_dir: &str, agent_type: Option<&str>) -> Option<AgentStateInfo> {
        let waiting = || AgentStateInfo {
            state: AgentState::Waiting,
            session_id: String::new(),
            session_title: None,
            agent_type: None,
        };

        Self::with_cached_conns_for(
            agent_type,
            |opencode_conn, mcode_conn, agy_conn, zcode_conn, trae_state_conn, trae_history_conn| {
                if opencode_conn.is_none()
                    && mcode_conn.is_none()
                    && agy_conn.is_none()
                    && zcode_conn.is_none()
                    && trae_state_conn.is_none()
                {
                    eprintln!("[AgentPoll] no DB path, Waiting");
                    return Some(waiting());
                }

                self.poll_state_with_all_conns(
                    opencode_conn,
                    mcode_conn,
                    agy_conn,
                    zcode_conn,
                    trae_state_conn,
                    trae_history_conn,
                    workspace_dir,
                    agent_type,
                )
            },
        )
    }

    pub fn poll_state_with_conns(
        &self,
        opencode_conn: Option<&Connection>,
        mcode_conn: Option<&Connection>,
        agy_conn: Option<&Connection>,
        zcode_conn: Option<&Connection>,
        workspace_dir: &str,
        agent_type: Option<&str>,
    ) -> Option<AgentStateInfo> {
        self.poll_state_with_all_conns(
            opencode_conn,
            mcode_conn,
            agy_conn,
            zcode_conn,
            None,
            None,
            workspace_dir,
            agent_type,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn poll_state_with_all_conns(
        &self,
        opencode_conn: Option<&Connection>,
        mcode_conn: Option<&Connection>,
        agy_conn: Option<&Connection>,
        zcode_conn: Option<&Connection>,
        trae_state_conn: Option<&Connection>,
        trae_history_conn: Option<&Connection>,
        workspace_dir: &str,
        agent_type: Option<&str>,
    ) -> Option<AgentStateInfo> {
        let waiting = || AgentStateInfo {
            state: AgentState::Waiting,
            session_id: String::new(),
            session_title: None,
            agent_type: None,
        };

        let is_agy = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("agy") || t.eq_ignore_ascii_case("antigravity"));
        let is_opencode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("opencode"));
        let is_mcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("mcode"));
        let is_zcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("zcode"));
        let is_trae = agent_type.is_none_or(is_traecli_agent_type);

        let mut latest_agy = None;
        if is_agy {
            if let Some(conn) = agy_conn {
                latest_agy = Self::find_latest_agy_session(conn, workspace_dir);
            }
        }

        let mut latest_opencode = None;
        if is_opencode {
            if let Some(conn) = opencode_conn {
                latest_opencode = Self::find_latest_opencode_session(conn, workspace_dir);
            }
        }

        let mut latest_mcode = None;
        if is_mcode {
            if let Some(conn) = mcode_conn {
                latest_mcode = Self::find_latest_mcode_session(conn, workspace_dir);
            }
        }

        let mut latest_zcode = None;
        if is_zcode {
            if let Some(conn) = zcode_conn {
                latest_zcode = Self::find_latest_zcode_session(conn, workspace_dir);
            }
        }

        let mut latest_trae = None;
        if is_trae {
            if let Some(conn) = trae_state_conn {
                latest_trae = Self::find_latest_traecli_session(conn, trae_history_conn, workspace_dir);
            }
        }

        let mut all_latests: Vec<(String, i64, SessionSource)> = Vec::new();
        if let Some((aid, ats)) = latest_agy {
            all_latests.push((aid, ats, SessionSource::Agy));
        }
        if let Some((oid, ots)) = latest_opencode {
            all_latests.push((oid, ots, SessionSource::OpenCode));
        }
        if let Some((mid, mts)) = latest_mcode {
            all_latests.push((mid, mts, SessionSource::Mcode));
        }
        if let Some((zid, zts)) = latest_zcode {
            all_latests.push((zid, zts, SessionSource::Zcode));
        }
        if let Some((tid, tts)) = latest_trae {
            all_latests.push((tid, tts, SessionSource::Trae));
        }

        all_latests.sort_by_key(|a| std::cmp::Reverse(a.1));
        let chosen = all_latests.into_iter().next().map(|(id, _, src)| (id, src));

        match chosen {
            Some((sid, SessionSource::Agy)) => {
                if let Some(conn) = agy_conn {
                    self.poll_agy_session(conn, &sid)
                } else {
                    Some(waiting())
                }
            }
            Some((sid, SessionSource::OpenCode)) => {
                if let Some(conn) = opencode_conn {
                    self.poll_parts(conn, &sid)
                } else {
                    Some(waiting())
                }
            }
            Some((sid, SessionSource::Mcode)) => {
                if let Some(conn) = mcode_conn {
                    self.poll_mcode_parts(conn, &sid)
                } else {
                    Some(waiting())
                }
            }
            Some((sid, SessionSource::Zcode)) => {
                if let Some(conn) = zcode_conn {
                    self.poll_zcode_session(conn, &sid, None)
                } else {
                    Some(waiting())
                }
            }
            Some((sid, SessionSource::Trae)) => {
                if let Some(conn) = trae_state_conn {
                    self.poll_traecli_session(conn, trae_history_conn, &sid, None)
                } else {
                    Some(waiting())
                }
            }
            None => {
                eprintln!("[AgentPoll] no session for workspace, Waiting");
                Some(waiting())
            }
        }
    }

    /// Legacy single-connection helper (primarily used in tests)
    #[allow(dead_code)]
    pub fn poll_state_with_conn(&self, conn: &Connection, workspace_dir: &str) -> Option<AgentStateInfo> {
        self.poll_state_with_conns(Some(conn), None, None, None, workspace_dir, None)
    }

    /// Poll agent state scoped to a specific PTY terminal.
    pub fn poll_state_for_pty(&self, workspace_dir: &str, pty_session_id: &str, agent_type: Option<&str>) -> Option<AgentStateInfo> {
        let waiting = || AgentStateInfo {
            state: AgentState::Waiting,
            session_id: String::new(),
            session_title: None,
            agent_type: None,
        };

        Self::with_cached_conns_for(
            agent_type,
            |opencode_conn, mcode_conn, agy_conn, zcode_conn, trae_state_conn, trae_history_conn| {
                if opencode_conn.is_none()
                    && mcode_conn.is_none()
                    && agy_conn.is_none()
                    && zcode_conn.is_none()
                    && trae_state_conn.is_none()
                {
                    eprintln!("[AgentPoll:pty={}] no DB path, Waiting", pty_session_id);
                    return Some(waiting());
                }

                self.poll_state_for_pty_with_conns_ext(
                    opencode_conn,
                    mcode_conn,
                    agy_conn,
                    zcode_conn,
                    trae_state_conn,
                    trae_history_conn,
                    workspace_dir,
                    pty_session_id,
                    agent_type,
                )
            },
        )
    }

    #[allow(dead_code, clippy::too_many_arguments)]
    pub fn poll_state_for_pty_with_conns(
        &self,
        opencode_conn: Option<&Connection>,
        mcode_conn: Option<&Connection>,
        agy_conn: Option<&Connection>,
        zcode_conn: Option<&Connection>,
        workspace_dir: &str,
        pty_session_id: &str,
        agent_type: Option<&str>,
    ) -> Option<AgentStateInfo> {
        self.poll_state_for_pty_with_conns_ext(
            opencode_conn,
            mcode_conn,
            agy_conn,
            zcode_conn,
            None,
            None,
            workspace_dir,
            pty_session_id,
            agent_type,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn poll_state_for_pty_with_conns_ext(
        &self,
        opencode_conn: Option<&Connection>,
        mcode_conn: Option<&Connection>,
        agy_conn: Option<&Connection>,
        zcode_conn: Option<&Connection>,
        trae_state_conn: Option<&Connection>,
        trae_history_conn: Option<&Connection>,
        workspace_dir: &str,
        pty_session_id: &str,
        agent_type: Option<&str>,
    ) -> Option<AgentStateInfo> {
        let waiting = || AgentStateInfo {
            state: AgentState::Waiting,
            session_id: String::new(),
            session_title: None,
            agent_type: None,
        };

        let now = now_ms();
        let cache = SESSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let owners = SESSION_OWNER.get_or_init(|| Mutex::new(HashMap::new()));
        let spawns = PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()));

        let is_agy = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("agy") || t.eq_ignore_ascii_case("antigravity"));
        let is_opencode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("opencode"));
        let is_mcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("mcode"));
        let is_zcode = agent_type.is_none_or(|t| t.eq_ignore_ascii_case("zcode"));
        let is_trae = agent_type.is_none_or(is_traecli_agent_type);
        let explicit_trae = agent_type.is_some_and(is_traecli_agent_type);

        // PTY 创建时间提前读取：zcode/traecli 的在飞回合要按它做新鲜度闸门
        let pty_spawn_time = spawns.lock().unwrap().get(pty_session_id).copied();

        let poll_by_sid = |sid: &str| -> Option<AgentStateInfo> {
            if explicit_trae {
                if let Some(conn) = trae_state_conn {
                    return self.poll_traecli_session(conn, trae_history_conn, sid, pty_spawn_time);
                }
                return Some(waiting());
            }
            if is_zcode_session_id(sid) {
                if let Some(conn) = zcode_conn {
                    return self.poll_zcode_session(conn, sid, pty_spawn_time);
                }
            }
            // traecli 会话 ID 与 agy 同为 UUID，存在 traecli threads 表中时优先路由给 traecli
            if agent_type.is_none()
                && !sid.starts_with("mvs_")
                && !sid.starts_with("ses_")
                && !sid.starts_with("session_")
            {
                if let Some(conn) = trae_state_conn {
                    if traecli_thread_exists(conn, sid) {
                        return self.poll_traecli_session(conn, trae_history_conn, sid, pty_spawn_time);
                    }
                }
            }
            if is_uuid_format(sid) || (opencode_conn.is_none() && mcode_conn.is_none()) {
                if let Some(conn) = agy_conn {
                    return self.poll_agy_session(conn, sid);
                }
            }
            if sid.starts_with("mvs_") || opencode_conn.is_none() {
                if let Some(conn) = mcode_conn {
                    return self.poll_mcode_parts(conn, sid);
                }
            }
            if let Some(conn) = opencode_conn {
                return self.poll_parts(conn, sid);
            }
            if let Some(conn) = mcode_conn {
                return self.poll_mcode_parts(conn, sid);
            }
            if let Some(conn) = agy_conn {
                return self.poll_agy_session(conn, sid);
            }
            if let Some(conn) = zcode_conn {
                return self.poll_zcode_session(conn, sid, pty_spawn_time);
            }
            if is_trae {
                if let Some(conn) = trae_state_conn {
                    return self.poll_traecli_session(conn, trae_history_conn, sid, pty_spawn_time);
                }
            }
            Some(waiting())
        };

        // If agent_type is specified, ensure any existing cached session matches that agent type.
        if let Some(at) = agent_type {
            let mut cache_guard = cache.lock().unwrap();
            if let Some((cached, _)) = cache_guard.get(pty_session_id) {
                let cached_is_trae = trae_state_conn
                    .is_some_and(|conn| traecli_thread_exists(conn, cached));
                let cached_is_agy = is_uuid_format(cached) && !cached_is_trae;
                let cached_is_mcode = cached.starts_with("mvs_");
                let cached_is_zcode = is_zcode_session_id(cached);
                let mismatch = if is_traecli_agent_type(at) {
                    !cached_is_trae
                } else if at.eq_ignore_ascii_case("agy") || at.eq_ignore_ascii_case("antigravity") {
                    !cached_is_agy
                } else if at.eq_ignore_ascii_case("opencode") {
                    cached_is_mcode || cached_is_agy || cached_is_zcode || cached_is_trae
                } else if at.eq_ignore_ascii_case("mcode") {
                    !cached_is_mcode
                } else if at.eq_ignore_ascii_case("zcode") {
                    !cached_is_zcode
                } else {
                    false
                };
                if mismatch {
                    let old_sid = cached.clone();
                    cache_guard.remove(pty_session_id);
                    let mut owners_guard = owners.lock().unwrap();
                    if owners_guard.get(&old_sid).map(|s| s.as_str()) == Some(pty_session_id) {
                        owners_guard.remove(&old_sid);
                    }
                }
            }
        }

        // Fast path / Protection: If this PTY already owns a cached session that is currently working,
        // unconditionally keep it so that peer PTY interactions never steal or disrupt its running state.
        {
            let cached_sid_opt = cache.lock().unwrap().get(pty_session_id).map(|(s, _)| s.clone());
            if let Some(ref cached_sid) = cached_sid_opt {
                let is_mine = {
                    let owners_guard = owners.lock().unwrap();
                    owners_guard.get(cached_sid).map(|s| s.as_str()) == Some(pty_session_id)
                };
                if is_mine {
                    if let Some(cached_info) = poll_by_sid(cached_sid) {
                        if is_working_state(&cached_info.state) {
                            eprintln!("[AgentPoll:pty={}] fast-path: retaining working cached session {}", pty_session_id, cached_sid);
                            return Some(cached_info);
                        }
                    }
                }
            }
        }

        // 1. Input gate: check if this PTY is active and is the latest active for this agent type.
        let can_claim = {
            if let Some(at) = agent_type {
                let types = PTY_AGENT_TYPE.get_or_init(|| Mutex::new(HashMap::new()));
                types.lock().unwrap().insert(pty_session_id.to_string(), at.to_string());
            }

            let (pty_last_active, my_seq) = PTY_LAST_ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
                .lock().unwrap()
                .get(pty_session_id)
                .copied()
                .unwrap_or((0, 0));

            let is_recent = now - pty_last_active <= ACTIVE_WINDOW_MS;

            let is_most_recent_for_type = {
                let active_map = PTY_LAST_ACTIVE.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
                let types_map = PTY_AGENT_TYPE.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
                let my_type = agent_type.map(|s| s.to_string()).or_else(|| types_map.get(pty_session_id).cloned());

                let mut more_recent_peer = false;
                for (other_pty, (other_ts, other_seq)) in active_map.iter() {
                    if other_pty != pty_session_id && (*other_ts, *other_seq) > (pty_last_active, my_seq) && now - *other_ts <= ACTIVE_WINDOW_MS {
                        let other_type = types_map.get(other_pty).cloned();
                        let is_peer = match (&my_type, &other_type) {
                            (Some(t1), Some(t2)) => t1.eq_ignore_ascii_case(t2),
                            (None, None) => true,
                            _ => false,
                        };
                        if is_peer {
                            more_recent_peer = true;
                            break;
                        }
                    }
                }
                !more_recent_peer
            };

            is_recent && is_most_recent_for_type
        };

        if !can_claim {
            let cache_guard = cache.lock().unwrap();
            if let Some((cached, _)) = cache_guard.get(pty_session_id) {
                let owners_guard = owners.lock().unwrap();
                if let Some(owner) = owners_guard.get(cached) {
                    if owner != pty_session_id {
                        eprintln!("[AgentPoll:pty={}] cached session {} transferred to {}, reverting to Waiting", pty_session_id, cached, owner);
                        drop(owners_guard);
                        drop(cache_guard);
                        cache.lock().unwrap().remove(pty_session_id);
                        return Some(waiting());
                    }
                }
                eprintln!("[AgentPoll:pty={}] not active, polling cached session {}", pty_session_id, cached);
                return poll_by_sid(cached);
            }
            eprintln!("[AgentPoll:pty={}] not active, Waiting", pty_session_id);
            return Some(waiting());
        }

        // 2. Collect candidate sessions for this workspace
        let mut candidates: Vec<(String, i64, SessionSource, bool)> = Vec::new();
        if is_agy {
            if let Some(conn) = agy_conn {
                for (id, ts, started) in Self::find_candidate_agy_sessions(conn, workspace_dir) {
                    candidates.push((id, ts, SessionSource::Agy, started));
                }
            }
        }
        if is_opencode {
            if let Some(conn) = opencode_conn {
                for (id, ts, started) in Self::find_candidate_opencode_sessions(conn, workspace_dir) {
                    candidates.push((id, ts, SessionSource::OpenCode, started));
                }
            }
        }
        if is_mcode {
            if let Some(conn) = mcode_conn {
                for (id, ts, started) in Self::find_candidate_mcode_sessions(conn, workspace_dir) {
                    candidates.push((id, ts, SessionSource::Mcode, started));
                }
            }
        }
        if is_zcode {
            if let Some(conn) = zcode_conn {
                for (id, ts, started) in Self::find_candidate_zcode_sessions(conn, workspace_dir) {
                    candidates.push((id, ts, SessionSource::Zcode, started));
                }
            }
        }
        if is_trae {
            if let Some(conn) = trae_state_conn {
                for (id, ts, started) in Self::find_candidate_traecli_sessions(conn, trae_history_conn, workspace_dir) {
                    candidates.push((id, ts, SessionSource::Trae, started));
                }
            }
        }

        if candidates.is_empty() {
            let cache_guard = cache.lock().unwrap();
            if let Some((cached, _)) = cache_guard.get(pty_session_id) {
                return poll_by_sid(cached);
            }
            eprintln!("[AgentPoll:pty={}] no candidate session for workspace ({:?}), Waiting", pty_session_id, agent_type);
            return Some(waiting());
        }

        // Sort candidates:
        // 1. Prioritize sessions already owned by this PTY (highest affinity)
        // 2. Prioritize started/working sessions
        // 3. Timestamp descending
        {
            let owners_guard = owners.lock().unwrap();
            candidates.sort_by(|a, b| {
                let a_mine = owners_guard.get(&a.0).map(|s| s.as_str()) == Some(pty_session_id);
                let b_mine = owners_guard.get(&b.0).map(|s| s.as_str()) == Some(pty_session_id);
                b_mine.cmp(&a_mine)
                    .then_with(|| b.3.cmp(&a.3))
                    .then_with(|| b.1.cmp(&a.1))
            });
        }

        let spawn_time = pty_spawn_time.unwrap_or(0);

        // 3. Find the best candidate that can legitimately be claimed by this PTY
        let mut chosen_session: Option<(String, i64, SessionSource, AgentStateInfo)> = None;

        for (cand_sid, cand_ts, cand_source, _) in candidates {
            let cand_info = match poll_by_sid(&cand_sid) {
                Some(info) => info,
                None => continue,
            };
            let is_candidate_working = is_working_state(&cand_info.state);

            let current_owner = {
                let owners_guard = owners.lock().unwrap();
                owners_guard.get(&cand_sid).cloned()
            };

            let other_pty_alive = match &current_owner {
                Some(owner) if owner != pty_session_id => {
                    let spawns_guard = spawns.lock().unwrap();
                    spawns_guard.contains_key(owner)
                }
                _ => false,
            };

            if other_pty_alive {
                let is_isolated = matches!(
                    cand_source,
                    SessionSource::Mcode | SessionSource::Agy | SessionSource::Zcode | SessionSource::Trae
                )
                    || cand_sid.starts_with("mvs_")
                    || is_uuid_format(&cand_sid)
                    || is_zcode_session_id(&cand_sid);

                if is_isolated {
                    // For mcode, agy, zcode, multiple PTYs run distinct instances in their own terminals.
                    // If the original PTY is alive, NEVER steal its session under any circumstances.
                    continue;
                } else {
                    // For opencode, transfer is only allowed if this session had new activity AFTER this PTY spawned.
                    if cand_ts < spawn_time {
                        continue;
                    }
                }

                // If allowed, transfer ownership to this PTY
                chosen_session = Some((cand_sid, cand_ts, cand_source, cand_info));
                break;
            }

            // Unowned session, owned by this PTY, or owned by an already terminated PTY
            if current_owner.as_deref() == Some(pty_session_id) {
                chosen_session = Some((cand_sid, cand_ts, cand_source, cand_info));
                break;
            }

            if cand_ts >= spawn_time {
                chosen_session = Some((cand_sid, cand_ts, cand_source, cand_info));
                break;
            } else if is_candidate_working {
                // Session created before PTY spawn, but currently working and unowned (e.g. single-PTY restore / refresh)
                chosen_session = Some((cand_sid, cand_ts, cand_source, cand_info));
                break;
            }
        }

        // 4. Apply claim / transfer if a candidate was selected
        if let Some((sid, _ts, _src, info)) = chosen_session {
            let prev_owner = {
                let mut owners_guard = owners.lock().unwrap();
                owners_guard.insert(sid.clone(), pty_session_id.to_string())
            };
            if let Some(prev) = prev_owner {
                if prev != pty_session_id {
                    eprintln!("[AgentPoll:pty={}] transferred session {} ownership from {} to {}", pty_session_id, sid, prev, pty_session_id);
                    cache.lock().unwrap().remove(&prev);
                }
            } else {
                eprintln!("[AgentPoll:pty={}] claimed session {}", pty_session_id, sid);
            }

            cache.lock().unwrap().insert(pty_session_id.to_string(), (sid, now));
            return Some(info);
        }

        // 5. Fallback: if no candidate can be claimed, check cached session or return waiting
        {
            let cache_guard = cache.lock().unwrap();
            if let Some((cached, _)) = cache_guard.get(pty_session_id) {
                let owners_guard = owners.lock().unwrap();
                if owners_guard.get(cached).map(|s| s.as_str()) == Some(pty_session_id) {
                    return poll_by_sid(cached);
                }
            }
        }

        eprintln!("[AgentPoll:pty={}] no claimable session, Waiting", pty_session_id);
        Some(waiting())
    }

    /// Legacy single-connection helper (primarily used in tests)
    #[cfg(test)]
    pub fn poll_state_for_pty_with_conn(&self, conn: &Connection, workspace_dir: &str, pty_session_id: &str) -> Option<AgentStateInfo> {
        self.poll_state_for_pty_with_conns(Some(conn), None, None, None, workspace_dir, pty_session_id, None)
    }

    /// 判断会话是否有待用户回答的提问。
    /// zcode 的交互式问答由 `AskUserQuestion` 工具实现：用户回答前，该工具调用在
    /// `part` 表里一直保持 `state.status = "running"`。
    fn zcode_has_pending_question(conn: &Connection, session_id: &str) -> bool {
        // 首选 JSON 提取；SQLite 未启用 JSON 函数时退化为字符串匹配。
        let queries = [
            "SELECT 1 FROM part \
             WHERE session_id = ?1 \
             AND json_extract(data, '$.tool') = 'AskUserQuestion' \
             AND json_extract(data, '$.state.status') = 'running' LIMIT 1",
            "SELECT 1 FROM part \
             WHERE session_id = ?1 \
             AND data LIKE '%\"tool\":\"AskUserQuestion\"%' \
             AND data LIKE '%\"status\":\"running\"%' LIMIT 1",
        ];
        for sql in queries {
            if let Ok(mut stmt) = conn.prepare(sql) {
                if let Ok(mut rows) = stmt.query(rusqlite::params![session_id]) {
                    if matches!(rows.next(), Ok(Some(_))) {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn traecli_has_active_subagent(
        state_conn: &Connection,
        history_conn: Option<&Connection>,
        parent_session_id: &str,
    ) -> bool {
        let Some(history_conn) = history_conn else {
            return false;
        };
        if let Ok(mut stmt) = history_conn.prepare(
            "SELECT child_thread_id, COALESCE(status, '') FROM thread_spawn_edges WHERE parent_thread_id = ?1",
        ) {
            if let Ok(mut rows) = stmt.query(rusqlite::params![parent_session_id]) {
                while let Ok(Some(row)) = rows.next() {
                    let child_id: String = row
                        .get::<_, Option<String>>(0)
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    if child_id.is_empty() {
                        continue;
                    }
                    let status: String = row
                        .get::<_, Option<String>>(1)
                        .ok()
                        .flatten()
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    let terminal = matches!(
                        status.as_str(),
                        "completed" | "failed" | "cancelled" | "canceled" | "closed" | "error" | "interrupted" | "done"
                    );
                    if terminal {
                        continue;
                    }
                    let child_active = match query_traecli_history(history_conn, &child_id) {
                        Some(info) => info.active,
                        None => {
                            status.is_empty()
                                || matches!(
                                    status.as_str(),
                                    "running" | "started" | "active" | "pending" | "in_progress" | "inprogress" | "spawned"
                                )
                        }
                    };
                    if child_active {
                        return true;
                    }
                }
            }
        }
        if let Ok(mut stmt) = state_conn.prepare(
            "SELECT id FROM threads WHERE attached_thread_parent_id = ?1 AND archived = 0",
        ) {
            if let Ok(mut rows) = stmt.query(rusqlite::params![parent_session_id]) {
                while let Ok(Some(row)) = rows.next() {
                    let child_id: String = row
                        .get::<_, Option<String>>(0)
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    if child_id.is_empty() {
                        continue;
                    }
                    if query_traecli_history(history_conn, &child_id).is_some_and(|info| info.active) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// 读取 traecli 会话状态（全部只读）：
    /// - 权威判活：`thread_history_projection_state.active_turn_id`（不可用时回退 `thread_turns` 最新状态 / rollout 生命周期）
    /// - 活跃细分：rollout 尾部 pending Question/AgentCall > 最新活动 Thinking > Running
    /// - 非活跃：历史错误 / rollout stream_error 或非 interrupted 中止 → Error，其余 Waiting
    /// - 强杀兜底：长时间无任何写入或早于本 PTY 创建时间的在飞回合视为幽灵 → Waiting
    fn poll_traecli_session(
        &self,
        state_conn: &Connection,
        history_conn: Option<&Connection>,
        session_id: &str,
        pty_spawn_time: Option<i64>,
    ) -> Option<AgentStateInfo> {
        let query_res = (|| -> Result<Option<TraeThreadMeta>, rusqlite::Error> {
            let mut stmt = state_conn.prepare(
                "SELECT title, name, preview, first_user_message, rollout_path, \
                        updated_at_ms, updated_at, created_at_ms, created_at \
                 FROM threads WHERE id = ?1 LIMIT 1",
            )?;
            let mut rows = stmt.query(rusqlite::params![session_id])?;
            if let Some(row) = rows.next()? {
                let title: Option<String> = row.get(0).ok();
                let name: Option<String> = row.get(1).ok();
                let preview: Option<String> = row.get(2).ok();
                let first_user_message: Option<String> = row.get(3).ok();
                let rollout_path: String = row
                    .get::<_, Option<String>>(4)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                let updated_at_ms: Option<i64> = row.get(5).ok();
                let updated_at: Option<i64> = row.get(6).ok();
                let created_at_ms: Option<i64> = row.get(7).ok();
                let created_at: Option<i64> = row.get(8).ok();
                let to_ms = |v: i64| if v > 100_000_000_000 { v } else { v * 1000 };
                let updated_ms = updated_at_ms
                    .or_else(|| updated_at.map(to_ms))
                    .or(created_at_ms)
                    .or_else(|| created_at.map(to_ms))
                    .unwrap_or(0);
                Ok(Some(TraeThreadMeta {
                    session_title: traecli_pick_title(title, name, preview, first_user_message),
                    rollout_path,
                    updated_ms,
                }))
            } else {
                Ok(None)
            }
        })();

        let meta = match query_res {
            Ok(Some(meta)) => meta,
            Ok(None) => {
                clear_last_known_state(session_id);
                return None;
            }
            Err(e) => {
                eprintln!(
                    "[AgentPoll:traecli] query error for thread {}: {}, using last known state",
                    session_id, e
                );
                if let Some(known) = get_last_known_state(session_id) {
                    return Some(known);
                }
                return None;
            }
        };

        let rollout_path = meta.rollout_path.trim();
        let rollout_data = if rollout_path.is_empty() {
            None
        } else {
            read_traecli_rollout_tail(Path::new(rollout_path))
        };
        let rollout_mtime_ms = rollout_data.as_ref().and_then(|(_, mtime)| *mtime);
        let rollout_summary = rollout_data
            .as_ref()
            .and_then(|(lines, _)| parse_traecli_rollout_lines(lines));

        let fallback_item_type: Option<String> = if rollout_summary.is_none() {
            history_conn.and_then(|conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT item_type FROM thread_items WHERE thread_id = ?1 ORDER BY rollout_ordinal DESC LIMIT 1",
                    )
                    .ok()?;
                stmt.query_row(rusqlite::params![session_id], |row| {
                    row.get::<_, Option<String>>(0)
                })
                .ok()
                .flatten()
            })
        } else {
            None
        };

        let history_info = history_conn.and_then(|conn| query_traecli_history(conn, session_id));
        let mut active = history_info.as_ref().map(|info| info.active).unwrap_or_else(|| {
            match rollout_summary.as_ref().map(|s| s.lifecycle) {
                Some(TraeLifecycle::Active) => true,
                Some(TraeLifecycle::Completed)
                | Some(TraeLifecycle::Aborted)
                | Some(TraeLifecycle::Error) => false,
                Some(TraeLifecycle::Unknown) => {
                    rollout_summary.as_ref().is_some_and(|s| s.saw_activity)
                }
                None => false,
            }
        });

        let tail_ts = rollout_summary.as_ref().and_then(|s| s.last_event_ts);
        let last_activity_ms = meta
            .updated_ms
            .max(rollout_mtime_ms.unwrap_or(0))
            .max(tail_ts.unwrap_or(0));
        let now = now_ms();
        if active {
            if last_activity_ms > 0 && now - last_activity_ms > TRAECLI_ACTIVE_STALE_MS {
                active = false;
            }
            if let Some(spawn) = pty_spawn_time {
                if last_activity_ms > 0 && last_activity_ms < spawn {
                    active = false;
                }
            }
        }

        let fallback_thinking = fallback_item_type
            .as_deref()
            .is_some_and(|t| t.eq_ignore_ascii_case("reasoning"));
        let pending_question = rollout_summary
            .as_ref()
            .is_some_and(|s| s.has_pending_question());
        let pending_agent = rollout_summary
            .as_ref()
            .is_some_and(|s| s.has_pending_agent())
            || (active
                && Self::traecli_has_active_subagent(state_conn, history_conn, session_id));
        let thinking = if rollout_summary.is_some() {
            rollout_summary
                .as_ref()
                .is_some_and(|s| s.last_activity == TraeActivity::Thinking)
        } else {
            fallback_thinking
        };

        let db_error = history_info
            .as_ref()
            .is_some_and(|info| traecli_turn_is_error(&info.latest_status, info.latest_error.as_deref()));
        let rollout_error = rollout_summary
            .as_ref()
            .is_some_and(|s| s.lifecycle == TraeLifecycle::Error);

        let state = if active {
            if pending_question {
                AgentState::Question
            } else if pending_agent {
                AgentState::AgentCall
            } else if thinking {
                AgentState::Thinking
            } else {
                AgentState::Running
            }
        } else if db_error || rollout_error {
            AgentState::Error
        } else {
            AgentState::Waiting
        };

        eprintln!("[AgentPoll:traecli] {:?}, session: {}", state, session_id);
        let info = AgentStateInfo {
            state,
            session_id: session_id.to_string(),
            session_title: meta.session_title,
            agent_type: Some("traecli".to_string()),
        };
        set_last_known_state(session_id, &info);
        Some(info)
    }

    /// 读取 zcode 会话状态。
    /// 状态来源（全部为只读查询）：
    /// - 运行时日志里存在未结束的回合 → 运行中
    /// - `part` 中存在待回答的 `AskUserQuestion` → 等待用户交互
    /// - 最近一次回合为 `error` → 异常
    /// - 其余 → 待命
    ///
    /// `pty_spawn_time` 为宿主终端的创建时间：早于它、且此后没有任何回合事件的
    /// 在飞记录属于别的（很可能已被强杀的）进程的残影，本终端视角不视为运行中。
    fn poll_zcode_session(
        &self,
        conn: &Connection,
        session_id: &str,
        pty_spawn_time: Option<i64>,
    ) -> Option<AgentStateInfo> {
        let mut session_title: Option<String> = None;
        let mut time_updated: i64 = 0;

        if let Ok(mut stmt) = conn.prepare("SELECT title, time_updated FROM session WHERE id = ?1 LIMIT 1") {
            if let Ok(row) = stmt.query_row(rusqlite::params![session_id], |row| {
                let t: Option<String> = row.get(0).ok();
                let u: i64 = row.get(1).unwrap_or(0);
                Ok((t, u))
            }) {
                if let Some(t) = row.0 {
                    let trimmed = t.trim().to_string();
                    if !trimmed.is_empty() {
                        session_title = Some(trimmed);
                    }
                }
                time_updated = row.1;
            }
        }
        if session_title.is_none() {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT text FROM input_history WHERE session_id = ?1 ORDER BY time_created ASC LIMIT 1"
            ) {
                if let Ok(Some(t)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                    let trimmed = t.trim().chars().take(30).collect::<String>();
                    if !trimmed.is_empty() {
                        session_title = Some(trimmed);
                    }
                }
            }
        }

        let exists_row = |sql: &str| -> bool {
            if let Ok(mut stmt) = conn.prepare(sql) {
                if let Ok(mut rows) = stmt.query(rusqlite::params![session_id]) {
                    return matches!(rows.next(), Ok(Some(_)));
                }
            }
            false
        };

        let awaiting_input = exists_row(
            "SELECT 1 FROM session_input WHERE session_id = ?1 AND status = 'admitted' AND delivery = 'guide' LIMIT 1",
        ) || Self::zcode_has_pending_question(conn, session_id);

        let mut last_error = false;
        if let Ok(mut stmt) = conn.prepare(
            "SELECT status FROM turn_usage WHERE session_id = ?1 ORDER BY started_at DESC LIMIT 1"
        ) {
            if let Ok(Some(status)) = stmt.query_row(rusqlite::params![session_id], |row| row.get::<_, Option<String>>(0)) {
                last_error = status == "error";
            }
        }

        // 「正在工作」的判定：zcode 的 turn_usage / tool_usage 都是回合结束后才落库，
        // 回合进行中数据库没有任何 running 记录，因此以运行时日志里
        // 已开始但未结束的回合为准；日志不可用时退化为「会话最近仍在更新」。
        let now = now_ms();
        let busy = match zcode_busy_turns() {
            Some(turns) => turns
                .get(session_id)
                .map(|&(_started_at, last_at)| zcode_turn_alive_for_pty(last_at, pty_spawn_time))
                .unwrap_or(false),
            None => time_updated > 0 && (now - time_updated) <= 10_000,
        };

        // 优先级：等待用户回答 > 运行中 > 异常 > 待命。
        // 等待回答时回合在运行时日志里仍未结束（回合是阻塞在工具调用上的），
        // 若把「运行中」排在前面，问卷等待就只会显示绿灯，永远等不到黄灯。
        let state = if awaiting_input {
            AgentState::Question
        } else if busy {
            AgentState::Running
        } else if last_error {
            AgentState::Error
        } else {
            AgentState::Waiting
        };

        eprintln!("[AgentPoll:zcode] {:?}, session: {}", state, session_id);
        let info = AgentStateInfo {
            state,
            session_id: session_id.to_string(),
            session_title,
            agent_type: Some("zcode".to_string()),
        };
        set_last_known_state(session_id, &info);
        Some(info)
    }

    fn poll_agy_session(&self, conn: &Connection, conversation_id: &str) -> Option<AgentStateInfo> {
        type AgySummaryRow = (Option<String>, Option<String>, String, bool, bool);
        let mut session_title: Option<String> = None;
        let mut status = String::new();
        let mut not_fully_idle = false;
        let mut killed = false;

        let query_res = (|| -> Result<Option<AgySummaryRow>, rusqlite::Error> {
            let mut stmt = conn.prepare(
                "SELECT title, preview, status, not_fully_idle, killed \
                 FROM conversation_summaries WHERE conversation_id = ?1 LIMIT 1"
            )?;
            let mut rows = stmt.query(rusqlite::params![conversation_id])?;
            if let Some(row) = rows.next()? {
                let t: Option<String> = row.get(0).ok();
                let p: Option<String> = row.get(1).ok();
                let st: String = row.get(2).unwrap_or_default();
                let nfi: bool = row.get::<_, i64>(3).map(|v| v != 0).unwrap_or(false);
                let kd: bool = row.get::<_, i64>(4).map(|v| v != 0).unwrap_or(false);
                Ok(Some((t, p, st, nfi, kd)))
            } else {
                Ok(None)
            }
        })();

        match query_res {
            Ok(Some((t, p, st, nfi, kd))) => {
                if let Some(t_val) = t {
                    let tr = t_val.trim().to_string();
                    if !tr.is_empty() {
                        session_title = Some(tr);
                    }
                }
                if session_title.is_none() {
                    if let Some(p_val) = p {
                        let tr = p_val.trim().chars().take(30).collect::<String>();
                        if !tr.is_empty() {
                            session_title = Some(tr);
                        }
                    }
                }
                status = st;
                not_fully_idle = nfi;
                killed = kd;
            }
            Ok(None) => {
                clear_last_known_state(conversation_id);
                return None;
            }
            Err(e) => {
                eprintln!("[AgentPoll:agy] query error for conversation {}: {}, using last known state", conversation_id, e);
                if let Some(known) = get_last_known_state(conversation_id) {
                    return Some(known);
                }
            }
        }

        let state = if killed {
            AgentState::Error
        } else if status == "CASCADE_RUN_STATUS_RUNNING" || not_fully_idle {
            AgentState::Running
        } else {
            AgentState::Waiting
        };

        eprintln!("[AgentPoll:agy] {:?}, conversation: {}", state, conversation_id);
        let info = AgentStateInfo {
            state,
            session_id: conversation_id.to_string(),
            session_title,
            agent_type: Some("agy".to_string()),
        };
        set_last_known_state(conversation_id, &info);
        Some(info)
    }

    fn poll_mcode_parts(&self, conn: &Connection, session_id: &str) -> Option<AgentStateInfo> {
        let session_title: Option<String> = if let Ok(mut stmt) = conn.prepare("SELECT title FROM local_runtime_sessions WHERE session_id = ?1 LIMIT 1") {
            stmt.query_row(rusqlite::params![session_id], |r| r.get::<_, Option<String>>(0))
                .ok()
                .flatten()
                .and_then(|t| {
                    let tr = t.trim().to_string();
                    if tr.is_empty() { None } else { Some(tr) }
                })
        } else {
            None
        };

        // 1. Check questionnaire_requests for pending user interaction (Question state)
        if let Ok(mut stmt) = conn.prepare("SELECT status FROM questionnaire_requests WHERE session_id = ?1 AND status = 'pending' LIMIT 1") {
            if let Ok(mut rows) = stmt.query(rusqlite::params![session_id]) {
                if let Ok(Some(_)) = rows.next() {
                    eprintln!("[AgentPoll:mcode] Question, session: {}", session_id);
                    let info = AgentStateInfo {
                        state: AgentState::Question,
                        session_id: session_id.to_string(),
                        session_title,
                        agent_type: Some("mcode".to_string()),
                    };
                    set_last_known_state(session_id, &info);
                    return Some(info);
                }
            }
        }

        // 2. Check local_runtime_background_tasks for running sub-agents / background tasks (AgentCall state)
        if let Ok(mut stmt) = conn.prepare("SELECT status FROM local_runtime_background_tasks WHERE owner_session_id = ?1 AND status = 'running' LIMIT 1") {
            if let Ok(mut rows) = stmt.query(rusqlite::params![session_id]) {
                if let Ok(Some(_)) = rows.next() {
                    eprintln!("[AgentPoll:mcode] AgentCall, session: {}", session_id);
                    let info = AgentStateInfo {
                        state: AgentState::AgentCall,
                        session_id: session_id.to_string(),
                        session_title,
                        agent_type: Some("mcode".to_string()),
                    };
                    set_last_known_state(session_id, &info);
                    return Some(info);
                }
            }
        }

        // 3. Check local_runtime_sessions for status and error_message
        let query_res = (|| -> Result<Option<(String, Option<String>)>, rusqlite::Error> {
            let mut stmt = conn.prepare("SELECT status, error_message FROM local_runtime_sessions WHERE session_id = ?1 LIMIT 1")?;
            let mut rows = stmt.query(rusqlite::params![session_id])?;
            if let Some(row) = rows.next()? {
                let status: String = row.get(0).unwrap_or_default();
                let err_msg: Option<String> = row.get(1).ok();
                Ok(Some((status, err_msg)))
            } else {
                Ok(None)
            }
        })();

        let state = match query_res {
            Ok(Some((status, err_msg))) => match status.as_str() {
                "started" => AgentState::Running,
                "error" => {
                    if let Some(err) = err_msg.as_deref().filter(|s| !s.is_empty()) {
                        eprintln!("[AgentPoll:mcode] Error: {}, session: {}", err, session_id);
                    }
                    AgentState::Error
                }
                _ => AgentState::Waiting,
            },
            Ok(None) => {
                clear_last_known_state(session_id);
                return None;
            }
            Err(e) => {
                eprintln!("[AgentPoll:mcode] query error for session {}: {}, using last known state", session_id, e);
                if let Some(known) = get_last_known_state(session_id) {
                    return Some(known);
                }
                AgentState::Waiting
            }
        };

        eprintln!("[AgentPoll:mcode] {:?}, session: {}", state, session_id);
        let info = AgentStateInfo {
            state,
            session_id: session_id.to_string(),
            session_title,
            agent_type: Some("mcode".to_string()),
        };
        set_last_known_state(session_id, &info);
        Some(info)
    }

    fn poll_parts(&self, conn: &Connection, session_id: &str) -> Option<AgentStateInfo> {
        let session_title: Option<String> = if let Ok(mut stmt) = conn.prepare("SELECT title FROM session WHERE id = ?1 LIMIT 1") {
            stmt.query_row(rusqlite::params![session_id], |r| r.get::<_, Option<String>>(0))
                .ok()
                .flatten()
                .and_then(|t| {
                    let tr = t.trim().to_string();
                    if tr.is_empty() { None } else { Some(tr) }
                })
        } else {
            None
        };

        let mut stmt = match conn.prepare("SELECT data, time_created FROM part WHERE session_id = ?1 ORDER BY time_created DESC") {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[AgentPoll] parts query prepare failed: {}, using last known state", e);
                if let Some(known) = get_last_known_state(session_id) {
                    return Some(known);
                }
                return Some(AgentStateInfo { state: AgentState::Waiting, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
            }
        };
        let mut rows = match stmt.query(rusqlite::params![session_id]) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[AgentPoll] parts query failed: {}, using last known state", e);
                if let Some(known) = get_last_known_state(session_id) {
                    return Some(known);
                }
                return Some(AgentStateInfo { state: AgentState::Waiting, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
            }
        };

        let mut parts: Vec<(String, i64)> = Vec::new();
        loop {
            match rows.next() {
                Ok(Some(r)) => {
                    let data: String = match r.get(0) { Ok(d) => d, Err(_) => continue };
                    let ts: i64 = match r.get(1) { Ok(t) => t, Err(_) => continue };
                    parts.push((data, ts));
                }
                Ok(None) => break,
                Err(_) => break,
            }
        }

        if parts.is_empty() {
            eprintln!("[AgentPoll] no parts, Waiting, session: {}", session_id);
            return Some(AgentStateInfo { state: AgentState::Waiting, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
        }

        // Scan parts for active tool status
        let (mut task_running, mut question_running) = (false, false);
        for (data, _) in &parts {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(data) {
                if val.get("type").and_then(|v| v.as_str()) != Some("tool") { continue; }
                let status = val.get("state")
                    .and_then(|s| s.get("status"))
                    .and_then(|s| s.as_str()).unwrap_or("");
                let tool_name = val.get("tool").and_then(|t| t.as_str()).unwrap_or("");
                if status == "running" {
                    if tool_name == "task" { task_running = true; }
                    else if tool_name == "question" { question_running = true; }
                }
            }
        }

        if question_running {
            eprintln!("[AgentPoll] Question, session: {}", session_id);
            return Some(AgentStateInfo { state: AgentState::Question, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
        }
        if task_running {
            eprintln!("[AgentPoll] AgentCall, session: {}", session_id);
            return Some(AgentStateInfo { state: AgentState::AgentCall, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
        }

        // Check if latest part is step-finish with reason="stop" -> Waiting
        let (latest_data, _) = &parts[0];
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(latest_data) {
            let part_type = val.get("type").and_then(|t| t.as_str());
            let reason = val.get("reason").and_then(|r| r.as_str());
            if part_type == Some("step-finish") && reason == Some("stop") {
                eprintln!("[AgentPoll] step-finish stop, Waiting, session: {}", session_id);
                return Some(AgentStateInfo { state: AgentState::Waiting, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) });
            }
        }

        let state = Self::parse_state(latest_data);
        eprintln!("[AgentPoll] parse_state: {:?}, parts={}, session: {}", state, parts.len(), session_id);
        let info = AgentStateInfo { state, session_id: session_id.to_string(), session_title, agent_type: Some("opencode".to_string()) };
        set_last_known_state(session_id, &info);
        Some(info)
    }

    pub fn reset_idle(&self) {}

    fn parse_state(data_json: &str) -> AgentState {
        let val: serde_json::Value = match serde_json::from_str(data_json) {
            Ok(v) => v,
            Err(_) => return AgentState::Running,
        };

        let part_type = match val.get("type").and_then(|t| t.as_str()) {
            Some(t) => t,
            None => return AgentState::Running,
        };

        match part_type {
            "reasoning" => AgentState::Running,
            "tool" => {
                let tool = val.get("tool").and_then(|t| t.as_str()).unwrap_or("");
                if tool == "question" {
                    if let Some("running") = val.get("state")
                        .and_then(|s| s.get("status"))
                        .and_then(|s| s.as_str())
                    {
                        return AgentState::Question;
                    }
                }
                let status = val.get("state")
                    .and_then(|s| s.get("status"))
                    .and_then(|s| s.as_str());
                match status {
                    Some("running") => AgentState::Running,
                    Some("error") => AgentState::Error,
                    Some("completed") => AgentState::Waiting,
                    _ => AgentState::Running,
                }
            }
            "step-finish" => AgentState::Running,
            "step-start" => AgentState::Running,
            "agent" => AgentState::AgentCall,
            "text" => AgentState::Running,
            _ => AgentState::Running,
        }
    }
}

impl Default for AgentMonitor {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_MUTEX: Mutex<()> = Mutex::new(());

    #[test]
    fn test_is_window_state_in_foreground() {
        // 1. 窗口最小化时，即使聚焦或前端报告激活，也不处于前台
        assert!(!is_window_state_in_foreground(true, true, true, Some(true), true));
        assert!(!is_window_state_in_foreground(false, true, true, Some(true), false));

        // 2. 窗口不可见（如隐藏在托盘）时，不处于前台
        assert!(!is_window_state_in_foreground(true, false, false, Some(true), true));

        // 3. 窗口可见且未最小化：
        // 前端汇报聚焦 -> 判定处于前台
        assert!(is_window_state_in_foreground(false, false, true, Some(true), false));
        // Tauri 原生聚焦 -> 判定处于前台
        assert!(is_window_state_in_foreground(true, false, true, None, false));
        // 系统原生前台窗口匹配 -> 判定处于前台
        assert!(is_window_state_in_foreground(false, false, true, None, true));

        // 4. 窗口可见但处于失焦后台状态 -> 判定不处于前台（允许通知）
        assert!(!is_window_state_in_foreground(false, false, true, Some(false), false));
        assert!(!is_window_state_in_foreground(false, false, true, None, false));
    }

    #[test]
    fn test_should_suppress_notification_decision() {
        // 1. 窗口被最小化或不可见时：绝对不压制（必须通知）
        assert!(!should_suppress_notification_decision(true, true, true, Some(true), true, Some(0.0)));
        assert!(!should_suppress_notification_decision(false, false, false, None, false, Some(0.0)));

        // 2. 窗口处于前台操作中：直接压制（不通知）
        assert!(should_suppress_notification_decision(true, false, true, None, false, None));
        assert!(should_suppress_notification_decision(false, false, true, Some(true), false, None));
        assert!(should_suppress_notification_decision(false, false, true, None, true, None));

        // 3. 窗口处于后台（用户切到了其他应用，如左右分屏）：
        // 完全无遮挡（例如左边 Loom，右边浏览器分屏，遮挡率 0.0）-> 压制通知（不打扰）
        assert!(should_suppress_notification_decision(false, false, true, Some(false), false, Some(0.0)));
        // 轻度遮挡（例如 30% 遮挡 <= 50%）-> 压制通知（不打扰）
        assert!(should_suppress_notification_decision(false, false, true, Some(false), false, Some(0.3)));
        // 临界值（刚好 50% 遮挡 <= 50%）-> 压制通知（不打扰）
        assert!(should_suppress_notification_decision(false, false, true, Some(false), false, Some(0.5)));

        // 4. 窗口被严重遮挡或全屏覆盖（遮挡率 > 50%）：
        // 遮挡率 51% > 50% -> 不压制（触发通知）
        assert!(!should_suppress_notification_decision(false, false, true, Some(false), false, Some(0.51)));
        // 遮挡率 80% > 50% -> 不压制（触发通知）
        assert!(!should_suppress_notification_decision(false, false, true, Some(false), false, Some(0.8)));
        // 完全遮挡（100% 遮挡）-> 不压制（触发通知）
        assert!(!should_suppress_notification_decision(false, false, true, Some(false), false, Some(1.0)));

        // 5. 无遮挡数据时且在后台 -> 默认不压制（保持原有行为）
        assert!(!should_suppress_notification_decision(false, false, true, Some(false), false, None));
    }

    #[test]
    fn test_is_working_state() {
        assert!(is_working_state(&AgentState::Running));
        assert!(is_working_state(&AgentState::Thinking));
        assert!(is_working_state(&AgentState::AgentCall));
        assert!(!is_working_state(&AgentState::Waiting));
        assert!(!is_working_state(&AgentState::Question));
        assert!(!is_working_state(&AgentState::Error));
    }

    #[test]
    fn test_notification_trigger_as_str() {
        assert_eq!(NotificationTrigger::Completed.as_str(), "completed");
        assert_eq!(NotificationTrigger::Question.as_str(), "question");
        assert_eq!(NotificationTrigger::Error.as_str(), "error");
    }

    #[test]
    fn test_build_notification_title() {
        assert_eq!(build_notification_title("loom", "任务已完成"), "loom - 任务已完成");
        assert_eq!(build_notification_title("  loom  ", "需要确认"), "loom - 需要确认");
        // 项目名为空时只保留事件描述，不产生前导连字符
        assert_eq!(build_notification_title("", "执行异常"), "执行异常");
        assert_eq!(build_notification_title("   ", "执行异常"), "执行异常");
    }

    #[test]
    fn test_build_notification_body() {
        // 库里有会话标题
        assert_eq!(
            build_notification_body("终端A", Some("修复通知"), "任务已执行完毕"),
            "修复通知 任务已执行完毕"
        );

        // 库标题为空/空白：退回终端标签标题
        assert_eq!(
            build_notification_body("终端A", Some("   "), "任务已执行完毕"),
            "终端A 任务已执行完毕"
        );
        assert_eq!(
            build_notification_body("终端A", None, "需要用户输入确认"),
            "终端A 需要用户输入确认"
        );

        // 两边都没有标题：只留尾句
        assert_eq!(
            build_notification_body("  ", None, "执行发生错误"),
            "执行发生错误"
        );
    }

    #[test]
    fn test_build_notification_body_skips_placeholder_title() {
        // opencode 早期会话的占位标题不应显示，退回终端标签标题
        assert_eq!(
            build_notification_body(
                "终端A",
                Some("New session - 2026-10-07T08:55:43.651Z"),
                "任务已执行完毕"
            ),
            "终端A 任务已执行完毕"
        );
        // 只有带该前缀的才算占位串，正常标题不受影响
        assert_eq!(
            build_notification_body("终端A", Some("New session 续写"), "任务已执行完毕"),
            "New session 续写 任务已执行完毕"
        );
        // 占位标题 + 空终端标题：退化成纯状态描述
        assert_eq!(
            build_notification_body("", Some("New session - 2026-10-07T08:55:43.651Z"), "任务已执行完毕"),
            "任务已执行完毕"
        );
    }

    #[test]
    fn test_should_notify_transition() {
        // Working states -> Waiting (completed)
        assert_eq!(
            should_notify_transition(&AgentState::Running, &AgentState::Waiting),
            Some(NotificationTrigger::Completed)
        );
        assert_eq!(
            should_notify_transition(&AgentState::Thinking, &AgentState::Waiting),
            Some(NotificationTrigger::Completed)
        );
        assert_eq!(
            should_notify_transition(&AgentState::AgentCall, &AgentState::Waiting),
            Some(NotificationTrigger::Completed)
        );

        // Working states -> Question
        assert_eq!(
            should_notify_transition(&AgentState::Running, &AgentState::Question),
            Some(NotificationTrigger::Question)
        );

        // Working states -> Error
        assert_eq!(
            should_notify_transition(&AgentState::Running, &AgentState::Error),
            Some(NotificationTrigger::Error)
        );

        // Non-working states should NOT trigger notifications
        assert_eq!(
            should_notify_transition(&AgentState::Waiting, &AgentState::Running),
            None
        );
        assert_eq!(
            should_notify_transition(&AgentState::Waiting, &AgentState::Waiting),
            None
        );
        assert_eq!(
            should_notify_transition(&AgentState::Question, &AgentState::Waiting),
            None
        );

        // Working to working transitions should NOT trigger notifications
        assert_eq!(
            should_notify_transition(&AgentState::Running, &AgentState::Thinking),
            None
        );
        assert_eq!(
            should_notify_transition(&AgentState::Thinking, &AgentState::Running),
            None
        );
    }

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY,
                directory TEXT NOT NULL,
                parent_id TEXT,
                time_created INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE part (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                data TEXT NOT NULL,
                time_created INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn
    }

    fn setup_test_agy_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                title TEXT NOT NULL DEFAULT '',
                preview TEXT NOT NULL DEFAULT '',
                step_count INTEGER NOT NULL DEFAULT 0,
                last_modified_time DATETIME NOT NULL,
                workspace_uris TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT '',
                not_fully_idle NUMERIC NOT NULL DEFAULT 0,
                killed NUMERIC NOT NULL DEFAULT 0,
                last_user_input_time DATETIME
            )",
            [],
        ).unwrap();
        conn
    }

    fn setup_test_mcode_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE local_runtime_sessions (
                session_id TEXT PRIMARY KEY,
                workspace_dir TEXT,
                project_workspace_dir TEXT,
                parent_session_id TEXT,
                status TEXT,
                error_message TEXT,
                updated_at_ms INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE questionnaire_requests (
                request_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                status TEXT NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE local_runtime_background_tasks (
                task_id TEXT PRIMARY KEY,
                owner_session_id TEXT NOT NULL,
                status TEXT NOT NULL
            )",
            [],
        ).unwrap();
        conn
    }

    /// zcode 会话库最小 Schema（只保留灯态读取所需的表与字段）。
    fn setup_test_zcode_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY,
                directory TEXT NOT NULL,
                parent_id TEXT,
                title TEXT NOT NULL DEFAULT '',
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                time_deleted INTEGER
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                data TEXT NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE part (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                data TEXT NOT NULL,
                sequence INTEGER
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE session_runtime_presence (
                session_id TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                process_id INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE turn_usage (
                session_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                completed_at INTEGER,
                PRIMARY KEY(session_id, turn_id)
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE tool_usage (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                tool_call_id TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE session_input (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                delivery TEXT NOT NULL,
                payload TEXT NOT NULL,
                status TEXT NOT NULL,
                time_created INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn.execute(
            "CREATE TABLE input_history (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                session_id TEXT,
                text TEXT NOT NULL,
                kind TEXT NOT NULL,
                time_created INTEGER NOT NULL
            )",
            [],
        ).unwrap();
        conn
    }

    /// 生成当前时刻的 ISO-8601 UTC 时间戳（形如 `2026-11-17T12:03:56.353Z`）。
    fn iso8601_utc_now() -> String {
        let now = now_ms();
        let millis = now.rem_euclid(1000);
        let secs = now.div_euclid(1000);
        let days = secs.div_euclid(86400);
        let sod = secs.rem_euclid(86400);
        // civil_from_days（Howard Hinnant）：由天数反推年月日
        let z = days + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = if m <= 2 { y + 1 } else { y };
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            y,
            m,
            d,
            sod / 3600,
            (sod % 3600) / 60,
            sod % 60,
            millis
        )
    }

    #[test]
    fn test_zcode_session_state_mapping() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let conn = setup_test_zcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "d:/test/zcode-workspace";
        let session_id = "sess_11111111-2222-3333-4444-555555555555";

        // zcode 的「运行中」判定来自运行时日志，需要准备一份日志文件
        let tmp_dir = std::env::temp_dir().join(format!("loom-zcode-state-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let log_dir = tmp_dir.join("cli").join("log");
        std::fs::create_dir_all(&log_dir).unwrap();
        let log_path = log_dir.join("zcode-2026-11-17.jsonl");
        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);

        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES (?1, ?2, '', 'zcode 任务', 100, 100, NULL)",
            rusqlite::params![session_id, ws_dir],
        ).unwrap();

        let write_log = |content: String| {
            std::fs::write(&log_path, content).unwrap();
        };
        let started_event = format!(
            r#"{{"timestamp":"{}","event":"turn.started","sessionId":"{}","turnId":"t1"}}"#,
            iso8601_utc_now(),
            session_id
        );
        let completed_event = format!(
            r#"{{"timestamp":"{}","event":"turn.completed","sessionId":"{}","turnId":"t1"}}"#,
            iso8601_utc_now(),
            session_id
        );

        // 1. 日志里只有 turn.started（没有结束事件）→ 回合进行中
        write_log(format!("{}\n", started_event));
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Running);
        assert_eq!(state.session_id, session_id);
        assert_eq!(state.session_title.as_deref(), Some("zcode 任务"));

        // 2. 回合已结束 → 待命
        write_log(format!("{}\n{}\n", started_event, completed_event));
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Waiting);

        // 3. 存在待引导的输入 → 需要确认
        conn.execute(
            "INSERT INTO session_input (id, session_id, kind, delivery, payload, status, time_created) \
             VALUES ('in_1', ?1, 'text', 'guide', '{}', 'admitted', 600)",
            rusqlite::params![session_id],
        ).unwrap();
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Question);
        conn.execute("DELETE FROM session_input WHERE id = 'in_1'", []).unwrap();

        // 3.1 zcode 的交互式问卷由 AskUserQuestion 工具实现，用户回答前一直是 running。
        // 此时回合在运行时日志里仍未结束，必须优先判为「需要确认」而不是「运行中」。
        conn.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data, sequence) \
             VALUES ('p_q', 'm_1', ?1, 700, 700, \
             '{\"type\":\"tool\",\"tool\":\"AskUserQuestion\",\"state\":{\"status\":\"running\"}}', 1)",
            rusqlite::params![session_id],
        ).unwrap();
        write_log(format!("{}\n", started_event));
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Question);

        // 3.2 问卷被回答后（状态变为 completed）→ 回到运行中
        conn.execute(
            "UPDATE part SET data = '{\"type\":\"tool\",\"tool\":\"AskUserQuestion\",\"state\":{\"status\":\"completed\"}}' \
             WHERE id = 'p_q'",
            [],
        ).unwrap();
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Running);
        conn.execute("DELETE FROM part WHERE id = 'p_q'", []).unwrap();

        // 4. 最近一次回合失败 → 异常（失败的回合在日志里会写终态，因此不再算运行中）
        write_log(format!("{}\n{}\n", started_event, completed_event));
        conn.execute(
            "INSERT INTO turn_usage (session_id, turn_id, status, started_at) VALUES (?1, 't2', 'error', 400)",
            rusqlite::params![session_id],
        ).unwrap();
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Error);

        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_parse_iso8601_utc_ms() {
        // 2026-11-17T12:03:56.353Z
        let ts = parse_iso8601_utc_ms("2026-11-17T12:03:56.353Z").unwrap();
        // 2026-11-17T12:03:56Z（无毫秒）
        let ts2 = parse_iso8601_utc_ms("2026-11-17T12:03:56Z").unwrap();
        assert_eq!(ts2, ts - 353);
        // 纪元起点
        assert_eq!(parse_iso8601_utc_ms("1970-01-01T00:00:00.000Z").unwrap(), 0);
        assert!(parse_iso8601_utc_ms("bad").is_none());
    }

    #[test]
    fn test_zcode_busy_turns_from_runtime_log() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let tmp_dir = std::env::temp_dir().join(format!("loom-zcode-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let log_dir = tmp_dir.join("cli").join("log");
        std::fs::create_dir_all(&log_dir).unwrap();

        let turn_started = format!(
            r#"{{"timestamp":"{}","event":"turn.started","sessionId":"sess_busy","turnId":"turn_1"}}"#,
            iso8601_utc_now()
        );
        let turn_completed = format!(
            r#"{{"timestamp":"{}","event":"turn.completed","sessionId":"sess_done","turnId":"turn_2"}}"#,
            iso8601_utc_now()
        );

        let log_path = log_dir.join("zcode-2026-11-17.jsonl");
        std::fs::write(&log_path, format!("{}\n{}\n", turn_started, turn_completed)).unwrap();

        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);
        let busy = zcode_busy_turns();
        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);

        let busy = busy.expect("应能读取运行时日志");
        // 有 turn.started 但没有 turn.completed → 回合进行中
        assert!(busy.contains_key("sess_busy"));
        // 已经完成 → 不在忙碌集合里
        assert!(!busy.contains_key("sess_done"));
        clear_zcode_turn_activity();
    }

    /// 清空跨轮询缓存的在飞回合状态，避免用例之间互相影响。
    fn clear_zcode_turn_activity() {
        ZCODE_TURN_ACTIVITY
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    /// 构造 zcode 运行时日志目录，返回 (临时根目录, 日志文件路径)。
    fn setup_zcode_log_dir(tag: &str) -> (PathBuf, PathBuf) {
        let tmp_dir = std::env::temp_dir().join(format!("loom-zcode-log-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let log_dir = tmp_dir.join("cli").join("log");
        std::fs::create_dir_all(&log_dir).unwrap();
        let log_path = log_dir.join("zcode-2026-12-10.jsonl");
        (tmp_dir, log_path)
    }

    #[test]
    fn test_zcode_busy_turns_survives_log_window_advance() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let (tmp_dir, log_path) = setup_zcode_log_dir("window");
        let turn_started = format!(
            r#"{{"timestamp":"{}","event":"turn.started","sessionId":"sess_long","turnId":"turn_1"}}"#,
            iso8601_utc_now()
        );
        std::fs::write(&log_path, format!("{}\n", turn_started)).unwrap();

        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);

        // 首轮：turn.started 位于尾部窗口内 → 回合进行中
        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        assert!(busy.contains_key("sess_long"));

        // 追加超过尾部窗口（2MB）的无关输出，把 turn.started 挤出窗口
        let filler = "x".repeat(64 * 1024);
        let mut content = std::fs::read_to_string(&log_path).unwrap();
        for _ in 0..40 {
            content.push_str(&filler);
            content.push('\n');
        }
        std::fs::write(&log_path, content).unwrap();

        // 次轮：即使 turn.started 已滑出窗口，仍在进行的回合也必须保持判定
        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        assert!(busy.contains_key("sess_long"));

        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        clear_zcode_turn_activity();
    }

    #[test]
    fn test_zcode_busy_turns_from_phase_events() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let (tmp_dir, log_path) = setup_zcode_log_dir("phase");
        // turn.started 已滑出窗口，只剩进行中的阶段事件
        let phase = format!(
            r#"{{"timestamp":"{}","event":"turn.phase.started","sessionId":"sess_phase","turnId":"turn_1","context":{{"phase":"context_initialization"}}}}"#,
            iso8601_utc_now()
        );
        std::fs::write(&log_path, format!("{}\n", phase)).unwrap();

        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);

        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        assert!(busy.contains_key("sess_phase"));

        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        clear_zcode_turn_activity();
    }

    #[test]
    fn test_zcode_busy_turns_cleared_after_completion() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let (tmp_dir, log_path) = setup_zcode_log_dir("complete");
        let turn_started = format!(
            r#"{{"timestamp":"{}","event":"turn.started","sessionId":"sess_finish","turnId":"turn_1"}}"#,
            iso8601_utc_now()
        );
        std::fs::write(&log_path, format!("{}\n", turn_started)).unwrap();

        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);

        // 回合进行中
        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        assert!(busy.contains_key("sess_finish"));

        // 回合结束事件写入后应立即解除
        let turn_completed = format!(
            r#"{{"timestamp":"{}","event":"turn.completed","sessionId":"sess_finish","turnId":"turn_1"}}"#,
            iso8601_utc_now()
        );
        let mut content = std::fs::read_to_string(&log_path).unwrap();
        content.push_str(&turn_completed);
        content.push('\n');
        std::fs::write(&log_path, content).unwrap();

        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        assert!(!busy.contains_key("sess_finish"));

        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        clear_zcode_turn_activity();
    }

    /// PTY 新鲜度闸门：回合最后事件早于宿主 PTY 创建时间即视为残影；无 PTY 上下文不设闸。
    #[test]
    fn test_zcode_turn_alive_gate_for_pty() {
        let now = now_ms();
        assert!(zcode_turn_alive_for_pty(now, Some(now)));
        assert!(zcode_turn_alive_for_pty(now, None));
        assert!(!zcode_turn_alive_for_pty(now - 60_000, Some(now)));
    }

    /// 幽灵回合不得让「比它更晚创建的终端」亮绿灯（症状：新终端没对话就运行中）。
    #[test]
    fn test_zcode_ghost_turn_not_green_for_newer_pty() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let conn = setup_test_zcode_db();
        let session_id = "sess_ghost_gate";
        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES (?1, 'd:/test/ghost', '', '幽灵', 100, 100, NULL)",
            rusqlite::params![session_id],
        ).unwrap();

        let monitor = AgentMonitor::new();
        let (tmp_dir, _log_path) = setup_zcode_log_dir("ghost_gate");
        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);

        let now = now_ms();
        // 种子：一条 10 分钟前冻结的在飞回合（未超静默阈值，闸门是唯一防线）
        ZCODE_TURN_ACTIVITY
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id.to_string(), (now - 10 * 60 * 1000, now - 10 * 60 * 1000));

        // 晚于回合冻结时间创建的 PTY → 判定为残影 → 待命
        let state = monitor.poll_zcode_session(&conn, session_id, Some(now)).unwrap();
        assert_eq!(state.state, AgentState::Waiting);
        // 早于回合活动的 PTY → 视为本终端在飞 → 运行中
        let state = monitor
            .poll_zcode_session(&conn, session_id, Some(now - 30 * 60 * 1000))
            .unwrap();
        assert_eq!(state.state, AgentState::Running);
        // 无 PTY 上下文（工作区级轮询）→ 保持旧行为
        let state = monitor.poll_zcode_session(&conn, session_id, None).unwrap();
        assert_eq!(state.state, AgentState::Running);

        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        clear_zcode_turn_activity();
    }

    /// 静默超阈值的会话即判死（不等 2h）；仍有任意日志事件的长回合必须保留。
    #[test]
    fn test_zcode_busy_turns_quiet_session_dropped() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let (tmp_dir, log_path) = setup_zcode_log_dir("quiet");
        let now = now_ms();
        let stale = now - 35 * 60 * 1000;
        {
            let mut activity = ZCODE_TURN_ACTIVITY
                .get_or_init(|| Mutex::new(HashMap::new()))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            activity.insert("sess_quiet_dead".to_string(), (stale, stale));
            activity.insert("sess_quiet_live".to_string(), (stale, stale));
        }
        // sess_quiet_live 刚写过非回合事件（进程仍活着），sess_quiet_dead 彻底静默
        let live_line = format!(
            r#"{{"timestamp":"{}","event":"model.request.completed","sessionId":"sess_quiet_live"}}"#,
            iso8601_utc_now()
        );
        std::fs::write(&log_path, format!("{}\n", live_line)).unwrap();

        let previous = std::env::var("ZCODE_DATA_BASE_DIR").ok();
        std::env::set_var("ZCODE_DATA_BASE_DIR", &tmp_dir);
        let busy = zcode_busy_turns().expect("应能读取运行时日志");
        match previous {
            Some(v) => std::env::set_var("ZCODE_DATA_BASE_DIR", v),
            None => std::env::remove_var("ZCODE_DATA_BASE_DIR"),
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
        assert!(busy.contains_key("sess_quiet_live"), "仍在写日志的长回合不应被误清");
        assert!(!busy.contains_key("sess_quiet_dead"), "完全静默的幽灵回合应及时摘除");
        clear_zcode_turn_activity();
    }

    /// PTY 关闭时立刻摘除本 PTY 持有会话的在飞回合；他人持有的会话不得误清。
    #[test]
    fn test_cleanup_pty_drops_ghost_activity() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        clear_zcode_turn_activity();

        let now = now_ms();
        let my_pty = "pty-cleanup-me";
        let my_sess = "sess_cleanup_mine";
        let other_sess = "sess_cleanup_other";

        {
            let cache = SESSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
            let owners = SESSION_OWNER.get_or_init(|| Mutex::new(HashMap::new()));
            let activity = ZCODE_TURN_ACTIVITY.get_or_init(|| Mutex::new(HashMap::new()));
            let mut cache_guard = cache.lock().unwrap();
            cache_guard.insert(my_pty.to_string(), (my_sess.to_string(), now));
            cache_guard.insert("pty-another".to_string(), (other_sess.to_string(), now));
            drop(cache_guard);
            owners
                .lock()
                .unwrap()
                .insert(my_sess.to_string(), my_pty.to_string());
            owners
                .lock()
                .unwrap()
                .insert(other_sess.to_string(), "pty-another".to_string());
            let mut act_guard = activity.lock().unwrap();
            act_guard.insert(my_sess.to_string(), (now, now));
            act_guard.insert(other_sess.to_string(), (now, now));
        }

        cleanup_pty(my_pty);

        let activity = ZCODE_TURN_ACTIVITY.get().unwrap().lock().unwrap();
        assert!(!activity.contains_key(my_sess), "本 PTY 会话的幽灵回合应被立刻摘除");
        assert!(activity.contains_key(other_sess), "他人持有会话的记录不应被误清");
        drop(activity);
        assert!(!SESSION_OWNER.get().unwrap().lock().unwrap().contains_key(my_sess));

        // 清场，避免影响其它用例
        if let Some(c) = SESSION_CACHE.get() {
            c.lock().unwrap().remove("pty-another");
        }
        if let Some(o) = SESSION_OWNER.get() {
            o.lock().unwrap().remove(other_sess);
        }
        clear_zcode_turn_activity();
    }

    #[test]
    fn test_zcode_candidate_sessions_matching_workspace() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let conn = setup_test_zcode_db();
        let ws_dir = "D:/Test/Zcode-Workspace";

        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES ('sess_aaaa', 'D:/Test/Zcode-Workspace', '', '命中', 100, 100, NULL)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES ('sess_bbbb', 'D:/Other/Workspace', '', '不命中', 100, 100, NULL)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES ('sess_cccc', 'D:/Test/Zcode-Workspace', 'sess_aaaa', '子会话', 100, 100, NULL)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO session (id, directory, parent_id, title, time_created, time_updated, time_deleted) \
             VALUES ('sess_dddd', 'D:/Test/Zcode-Workspace', '', '已删除', 100, 100, 123)",
            [],
        ).unwrap();

        let candidates = AgentMonitor::find_candidate_zcode_sessions(&conn, ws_dir);
        let ids: Vec<&str> = candidates.iter().map(|(id, _, _)| id.as_str()).collect();
        // 大小写与斜杠差异都能命中；子会话与已删除会话被排除
        assert_eq!(ids, vec!["sess_aaaa"]);

        let (id, _) = AgentMonitor::find_latest_zcode_session(&conn, ws_dir).unwrap();
        assert_eq!(id, "sess_aaaa");
    }

    #[test]
    fn test_zcode_session_id_prefix() {
        assert!(is_zcode_session_id("sess_4788964c-e6e7-4c7e-9651-b93ba0fb4c69"));
        assert!(!is_zcode_session_id("ses_opencode_1"));
        assert!(!is_zcode_session_id("session_abc"));
        assert!(!is_zcode_session_id("mvs_123"));
        assert!(!is_zcode_session_id("b9bd2863-8cfb-45ce-a019-959bf2024c1a"));
    }

    #[test]
    fn test_resumed_historical_session_is_claimed_and_tracked() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let conn = setup_test_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace";
        let pty_id = "pty_test_1";

        // 1. 模拟历史会话（创建于 1000 毫秒）
        conn.execute(
            "INSERT INTO session (id, directory, parent_id, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["old_sess_123", ws_dir, "", 1000],
        ).unwrap();
        conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p1", "old_sess_123", r#"{"type":"step-finish","reason":"stop"}"#, 1050],
        ).unwrap();

        // 2. 启动 PTY（时间戳为 2000 毫秒）
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_id.to_string(), 2000);
        mark_pty_active(pty_id);

        // 3. 在没有唤醒前，历史会话 last_active 为 1050 < 2000，不会被认领，返回 Waiting
        let state = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_id).unwrap();
        assert_eq!(state.state, AgentState::Waiting);

        // 4. 用户通过 /session 唤醒了 old_sess_123，产生了新的 reasoning/running part (时间戳 3000 >= 2000)
        conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p2", "old_sess_123", r#"{"type":"reasoning"}"#, 3000],
        ).unwrap();

        // 5. 再次轮询：历史会话被成功识别为最新活跃会话，并认领追踪，状态变为 Running！
        let state2 = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_id).unwrap();
        assert_eq!(state2.state, AgentState::Running);
        assert_eq!(state2.session_id, "old_sess_123");

        // 6. 任务调用了 task 工具 (AgentCall)
        conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p3", "old_sess_123", r#"{"type":"tool","tool":"task","state":{"status":"running"}}"#, 3500],
        ).unwrap();

        let state3 = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_id).unwrap();
        assert_eq!(state3.state, AgentState::AgentCall);

        // 7. 清理
        cleanup_pty(pty_id);
    }

    #[test]
    fn test_mcode_session_lifecycle_and_states() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/mcode_workspace";
        let pty_id = "pty_mcode_test";

        // 1. PTY 注册与激活 (时间戳 2000)
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_id.to_string(), 2000);
        mark_pty_active(pty_id);

        // 2. 插入一个 started 状态的 mcode session (时间戳 2500)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_test_001", ws_dir, ws_dir, "", "started", "", 2500],
        ).unwrap();

        // 3. 轮询 -> 识别为 Running
        let state1 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state1.state, AgentState::Running);
        assert_eq!(state1.session_id, "mvs_test_001");

        // 4. 插入 Question 请求 (pending)
        mcode_conn.execute(
            "INSERT INTO questionnaire_requests (request_id, session_id, status) VALUES (?1, ?2, ?3)",
            rusqlite::params!["req_01", "mvs_test_001", "pending"],
        ).unwrap();
        let state2 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state2.state, AgentState::Question);

        // 5. 问题处理完毕，插入子 Agent 任务 (running)
        mcode_conn.execute(
            "UPDATE questionnaire_requests SET status = 'answered' WHERE request_id = 'req_01'",
            [],
        ).unwrap();
        mcode_conn.execute(
            "INSERT INTO local_runtime_background_tasks (task_id, owner_session_id, status) VALUES (?1, ?2, ?3)",
            rusqlite::params!["task_01", "mvs_test_001", "running"],
        ).unwrap();
        let state3 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state3.state, AgentState::AgentCall);

        // 6. 任务完成，会话变为 idle，即使历史上存在 error_message 报错信息，正常结束后仍应为 Waiting（不亮红灯）
        mcode_conn.execute(
            "UPDATE local_runtime_background_tasks SET status = 'completed' WHERE task_id = 'task_01'",
            [],
        ).unwrap();
        mcode_conn.execute(
            "UPDATE local_runtime_sessions SET status = 'idle', error_message = 'Request timed out' WHERE session_id = 'mvs_test_001'",
            [],
        ).unwrap();
        let state4 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state4.state, AgentState::Waiting);

        // 7. 若会话最终真正发生致命异常终止，status 变为 error 时才显示 Error（红灯）
        mcode_conn.execute(
            "UPDATE local_runtime_sessions SET status = 'error', error_message = 'Fatal crash' WHERE session_id = 'mvs_test_001'",
            [],
        ).unwrap();
        let state5 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state5.state, AgentState::Error);

        cleanup_pty(pty_id);
    }

    #[test]
    fn test_session_transfer_between_ptys() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let conn = setup_test_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace_transfer";
        let pty_a = "pty_transfer_A";
        let pty_b = "pty_transfer_B";

        // 1. PTY A 启动并拥有 session_shared
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_a.to_string(), 1000);
        mark_pty_active(pty_a);

        conn.execute(
            "INSERT INTO session (id, directory, parent_id, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["session_shared", ws_dir, "", 1050],
        ).unwrap();
        conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p_a1", "session_shared", r#"{"type":"reasoning"}"#, 1100],
        ).unwrap();

        // PTY A 轮询 -> 成功拥有 session_shared，状态为 Running
        let state_a = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_a).unwrap();
        assert_eq!(state_a.state, AgentState::Running);
        assert_eq!(state_a.session_id, "session_shared");

        // 2. PTY B 在 2000 毫秒启动
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_b.to_string(), 2000);

        // 3. 用户在 PTY B 里输入 /sessions 切换并发送指令，产生新 part (时间戳 2500)
        mark_pty_active(pty_b);
        conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p_b1", "session_shared", r#"{"type":"reasoning"}"#, 2500],
        ).unwrap();

        // 4. PTY B 轮询 -> 成功转移并接管 session_shared，状态为 Running！
        let state_b = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_b).unwrap();
        assert_eq!(state_b.state, AgentState::Running);
        assert_eq!(state_b.session_id, "session_shared");

        // 5. PTY A 轮询 -> 发现 session_shared 所有权已转移至 PTY B，自动退回到 Waiting！
        let state_a_after = monitor.poll_state_for_pty_with_conn(&conn, ws_dir, pty_a).unwrap();
        assert_eq!(state_a_after.state, AgentState::Waiting);

        cleanup_pty(pty_a);
        cleanup_pty(pty_b);
    }

    #[test]
    fn test_concurrent_opencode_and_mcode_ptys_do_not_preempt() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let opencode_conn = setup_test_db();
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace_dual";
        let pty_opencode = "pty_dual_opencode";
        let pty_mcode = "pty_dual_mcode";

        // 1. 同时注册两个 PTY (时间戳 1000)
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_opencode.to_string(), 1000);
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_mcode.to_string(), 1000);

        // 2. 写入 opencode 会话 (时间戳 1500)
        opencode_conn.execute(
            "INSERT INTO session (id, directory, parent_id, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["ses_opencode_1", ws_dir, "", 1500],
        ).unwrap();
        opencode_conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p_oc_1", "ses_opencode_1", r#"{"type":"reasoning"}"#, 1550],
        ).unwrap();

        // 3. 写入 mcode 会话 (时间戳 2000 > 1500)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_mcode_1", ws_dir, ws_dir, "", "started", "", 2000],
        ).unwrap();

        // 4. 用户在两个终端均触发输入活跃
        mark_pty_active(pty_opencode);
        mark_pty_active(pty_mcode);

        // 5. 轮询 opencode 终端 (限定 agent_type = "opencode")
        // 尽管 mcode 会话时间戳更新 (2000 > 1550)，opencode 终端仍应精准认领 ses_opencode_1
        let state_oc = monitor.poll_state_for_pty_with_conns(
            Some(&opencode_conn),
            Some(&mcode_conn),
            None,
            None,
            ws_dir,
            pty_opencode,
            Some("opencode"),
        ).unwrap();
        assert_eq!(state_oc.state, AgentState::Running);
        assert_eq!(state_oc.session_id, "ses_opencode_1");

        // 6. 轮询 mcode 终端 (限定 agent_type = "mcode")
        let state_mc = monitor.poll_state_for_pty_with_conns(
            Some(&opencode_conn),
            Some(&mcode_conn),
            None,
            None,
            ws_dir,
            pty_mcode,
            Some("mcode"),
        ).unwrap();
        assert_eq!(state_mc.state, AgentState::Running);
        assert_eq!(state_mc.session_id, "mvs_mcode_1");

        // 7. opencode 终端产生新动作 (时间戳 3000)，再次激活并轮询
        mark_pty_active(pty_opencode);
        opencode_conn.execute(
            "INSERT INTO part (id, session_id, data, time_created) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["p_oc_2", "ses_opencode_1", r#"{"type":"tool","tool":"question","state":{"status":"running"}}"#, 3000],
        ).unwrap();

        let state_oc2 = monitor.poll_state_for_pty_with_conns(
            Some(&opencode_conn),
            Some(&mcode_conn),
            None,
            None,
            ws_dir,
            pty_opencode,
            Some("opencode"),
        ).unwrap();
        assert_eq!(state_oc2.state, AgentState::Question);
        assert_eq!(state_oc2.session_id, "ses_opencode_1");

        // 8. 验证 mcode 终端依然稳固拥有 mvs_mcode_1，未被 opencode 抢占或冲刷！
        let state_mc2 = monitor.poll_state_for_pty_with_conns(
            Some(&opencode_conn),
            Some(&mcode_conn),
            None,
            None,
            ws_dir,
            pty_mcode,
            Some("mcode"),
        ).unwrap();
        assert_eq!(state_mc2.state, AgentState::Running);
        assert_eq!(state_mc2.session_id, "mvs_mcode_1");

        cleanup_pty(pty_opencode);
        cleanup_pty(pty_mcode);
    }

    #[test]
    fn test_mcode_running_session_prioritized_over_newer_idle() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace_priority";
        let pty_id = "pty_mcode_priority";

        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_id.to_string(), 1000);
        mark_pty_active(pty_id);

        // 1. 插入一个较旧但在 running (started) 中的会话 (ts: 2000)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_running_old", ws_dir, ws_dir, "", "started", "", 2000],
        ).unwrap();

        // 2. 插入一个较新但已处于 idle (waiting) 的会话 (ts: 3000 > 2000)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_idle_new", ws_dir, ws_dir, "", "idle", "", 3000],
        ).unwrap();

        // 3. 轮询 -> 应优先认领 running 中的会话 mvs_running_old，状态为 Running
        let state = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state.state, AgentState::Running);
        assert_eq!(state.session_id, "mvs_running_old");

        cleanup_pty(pty_id);
    }

    #[test]
    fn test_mcode_running_session_claimed_despite_spawn_after_update() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace_spawn_after";
        let pty_id = "pty_spawn_after";

        // 1. 插入运行中会话 (ts: 2000)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_spawn_after", ws_dir, ws_dir, "", "started", "", 2000],
        ).unwrap();

        // 2. PTY 刷新/创建时间晚于会话更新时间 (spawn: 2500 > 2000)
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_id.to_string(), 2500);
        mark_pty_active(pty_id);

        // 3. 轮询 -> 因为该会话正在运行，应放行认领，状态仍为 Running，而不应被拦截为 Waiting
        let state = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_id, Some("mcode")).unwrap();
        assert_eq!(state.state, AgentState::Running);
        assert_eq!(state.session_id, "mvs_spawn_after");

        cleanup_pty(pty_id);
    }

    #[test]
    fn test_mcode_dual_shells_running_session_not_stolen_by_second_shell() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "C:/test/workspace_mcode_dual";
        let pty_shell_1 = "pty_shell_1";
        let pty_shell_2 = "pty_shell_2";

        // 1. Shell 1 启动并开始 mcode 对话 (ts: 1000)
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_shell_1.to_string(), 1000);
        mark_pty_active(pty_shell_1);

        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_shell_1", ws_dir, ws_dir, "", "started", "", 1200],
        ).unwrap();

        // Shell 1 轮询 -> 正确认领 mvs_shell_1，状态为 Running
        let state_1 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_shell_1, Some("mcode")).unwrap();
        assert_eq!(state_1.state, AgentState::Running);
        assert_eq!(state_1.session_id, "mvs_shell_1");

        // 2. 对话过程中开启新 Shell 2 (spawn 时间: 2000)，并在 Shell 2 启动 mcode 产生输入活跃
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_shell_2.to_string(), 2000);
        mark_pty_active(pty_shell_2);

        // 3. Shell 2 轮询 -> 必须为 Waiting，绝不能抢占 Shell 1 正在运行的会话！
        let state_2 = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_shell_2, Some("mcode")).unwrap();
        assert_eq!(state_2.state, AgentState::Waiting);
        assert_ne!(state_2.session_id, "mvs_shell_1");

        // 4. Shell 1 再次轮询 -> 依然稳定保持为 Running，session_id 依然是 mvs_shell_1
        let state_1_again = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_shell_1, Some("mcode")).unwrap();
        assert_eq!(state_1_again.state, AgentState::Running);
        assert_eq!(state_1_again.session_id, "mvs_shell_1");

        // 5. 随后用户在 Shell 2 发起自己的新对话 (ts: 2500)
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_shell_2", ws_dir, ws_dir, "", "started", "", 2500],
        ).unwrap();

        // 6. Shell 2 轮询 -> 认领自己刚创建的会话 mvs_shell_2，状态为 Running
        let state_2_own = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_shell_2, Some("mcode")).unwrap();
        assert_eq!(state_2_own.state, AgentState::Running);
        assert_eq!(state_2_own.session_id, "mvs_shell_2");

        // 7. Shell 1 轮询 -> 依然保持 mvs_shell_1，各自独立运行，状态均为 Running！
        let state_1_final = monitor.poll_state_for_pty_with_conns(None, Some(&mcode_conn), None, None, ws_dir, pty_shell_1, Some("mcode")).unwrap();
        assert_eq!(state_1_final.state, AgentState::Running);
        assert_eq!(state_1_final.session_id, "mvs_shell_1");

        cleanup_pty(pty_shell_1);
        cleanup_pty(pty_shell_2);
    }

    #[test]
    fn test_agy_session_polling_and_status_mapping() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let agy_conn = setup_test_agy_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "D:/Develop/loom";
        let pty_id = "pty_agy_test_1";

        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_id.to_string(), 1000);
        mark_pty_active(pty_id);

        // 1. 插入 running 状态的会话
        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "b9bd2863-8cfb-45ce-a019-959bf2024c1a",
                "适配agy灯态系统",
                "请实施修改",
                "[\"file:///D:/Develop/loom\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        let state1 = monitor.poll_state_for_pty_with_conns(None, None, Some(&agy_conn), None, ws_dir, pty_id, Some("agy")).unwrap();
        assert_eq!(state1.state, AgentState::Running);
        assert_eq!(state1.session_id, "b9bd2863-8cfb-45ce-a019-959bf2024c1a");
        assert_eq!(state1.session_title.as_deref(), Some("适配agy灯态系统"));

        // 2. 会话执行完毕转为 IDLE
        agy_conn.execute(
            "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE', not_fully_idle = 0 WHERE conversation_id = 'b9bd2863-8cfb-45ce-a019-959bf2024c1a'",
            [],
        ).unwrap();
        let state2 = monitor.poll_state_for_pty_with_conns(None, None, Some(&agy_conn), None, ws_dir, pty_id, Some("agy")).unwrap();
        assert_eq!(state2.state, AgentState::Waiting);

        // 3. 验证 killed 异常会话映射为 Error
        agy_conn.execute(
            "UPDATE conversation_summaries SET killed = 1 WHERE conversation_id = 'b9bd2863-8cfb-45ce-a019-959bf2024c1a'",
            [],
        ).unwrap();
        let state3 = monitor.poll_state_for_pty_with_conns(None, None, Some(&agy_conn), None, ws_dir, pty_id, Some("agy")).unwrap();
        assert_eq!(state3.state, AgentState::Error);

        cleanup_pty(pty_id);
    }

    #[test]
    fn test_concurrent_agy_and_mcode_ptys_do_not_preempt() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let agy_conn = setup_test_agy_db();
        let mcode_conn = setup_test_mcode_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "D:/Develop/loom";

        let pty_agy = "pty_dual_agy";
        let pty_mcode = "pty_dual_mcode";

        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_agy.to_string(), 1000);
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_mcode.to_string(), 1000);

        // 1. 写入 agy 运行中会话
        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "b9bd2863-8cfb-45ce-a019-959bf2024c1a",
                "agy任务",
                "预览",
                "[\"file:///D:/Develop/loom\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        // 2. 写入 mcode 运行中会话
        mcode_conn.execute(
            "INSERT INTO local_runtime_sessions (session_id, workspace_dir, project_workspace_dir, parent_session_id, status, error_message, updated_at_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["mvs_mcode_1", ws_dir, ws_dir, "", "started", "", 2000],
        ).unwrap();

        mark_pty_active(pty_agy);
        mark_pty_active(pty_mcode);

        // 3. 轮询 agy 终端
        let state_agy = monitor.poll_state_for_pty_with_conns(
            None,
            Some(&mcode_conn),
            Some(&agy_conn),
            None,
            ws_dir,
            pty_agy,
            Some("agy"),
        ).unwrap();
        assert_eq!(state_agy.state, AgentState::Running);
        assert_eq!(state_agy.session_id, "b9bd2863-8cfb-45ce-a019-959bf2024c1a");

        // 4. 轮询 mcode 终端
        let state_mc = monitor.poll_state_for_pty_with_conns(
            None,
            Some(&mcode_conn),
            Some(&agy_conn),
            None,
            ws_dir,
            pty_mcode,
            Some("mcode"),
        ).unwrap();
        assert_eq!(state_mc.state, AgentState::Running);
        assert_eq!(state_mc.session_id, "mvs_mcode_1");

        cleanup_pty(pty_agy);
        cleanup_pty(pty_mcode);
    }

    #[test]
    fn test_concurrent_dual_agy_ptys_do_not_preempt_each_other() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let agy_conn = setup_test_agy_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "D:/Develop/loom";

        let pty_agy_1 = "pty_dual_agy_1";
        let pty_agy_2 = "pty_dual_agy_2";

        let spawn_1 = now_ms() - 10_000;
        let spawn_2 = now_ms() + 10_000;

        // 1. PTY 1 启动
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_agy_1.to_string(), spawn_1);
        mark_pty_active(pty_agy_1);

        // 写入 agy 会话 1 (处于运行中)
        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "11111111-1111-1111-1111-111111111111",
                "agy任务1",
                "内容1",
                "[\"file:///D:/Develop/loom\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        // PTY 1 轮询 -> 成功认领会话 1
        let state_1 = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_1, Some("agy")
        ).unwrap();
        assert_eq!(state_1.state, AgentState::Running);
        assert_eq!(state_1.session_id, "11111111-1111-1111-1111-111111111111");

        // 2. 此时同项目启动 PTY 2 (spawn_2 在会话 1 创建之后) 并产生活跃输入
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_agy_2.to_string(), spawn_2);
        mark_pty_active(pty_agy_2);

        // PTY 2 轮询 -> 绝不能抢占 PTY 1 的运行中会话 1，必须呈现 Waiting 态
        let state_2 = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_2, Some("agy")
        ).unwrap();
        assert_eq!(state_2.state, AgentState::Waiting);
        assert_ne!(state_2.session_id, "11111111-1111-1111-1111-111111111111");

        // PTY 1 再次轮询 -> 即使 PTY 2 是最新活跃输入，PTY 1 的会话 1 也依然稳定保留为 Running
        let state_1_again = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_1, Some("agy")
        ).unwrap();
        assert_eq!(state_1_again.state, AgentState::Running);
        assert_eq!(state_1_again.session_id, "11111111-1111-1111-1111-111111111111");

        // 3. 此时 PTY 1 任务完成进入 IDLE 态（非 working）
        agy_conn.execute(
            "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE', not_fully_idle = 0 WHERE conversation_id = '11111111-1111-1111-1111-111111111111'",
            [],
        ).unwrap();

        // 再次轮询 PTY 2 -> 即使会话 1 不在 working 态，因为该会话是在 PTY 2 spawn 之前创建的 (spawn 2000)，PTY 2 绝不可抢占该会话！
        let state_2_after_idle = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_2, Some("agy")
        ).unwrap();
        assert_eq!(state_2_after_idle.state, AgentState::Waiting);
        assert_ne!(state_2_after_idle.session_id, "11111111-1111-1111-1111-111111111111");

        // PTY 1 轮询 -> 依然稳定持有会话 1，正确呈现 Waiting 灯态
        let state_1_idle = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_1, Some("agy")
        ).unwrap();
        assert_eq!(state_1_idle.state, AgentState::Waiting);
        assert_eq!(state_1_idle.session_id, "11111111-1111-1111-1111-111111111111");

        // 4. 用户在 PTY 2 中发起全新任务，落库会话 2（新创建，时间戳为 0001-01-01，通过 fallback 转为当前时间戳 >= spawn_2）
        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, last_user_input_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, '0001-01-01 00:00:00+00:00', datetime('now', '+20 seconds'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "22222222-2222-2222-2222-222222222222",
                "agy任务2",
                "内容2",
                "[\"file:///D:/Develop/loom\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        // PTY 2 轮询 -> 成功识别并认领会话 2 为 Running！
        let state_2_own = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_2, Some("agy")
        ).unwrap();
        assert_eq!(state_2_own.state, AgentState::Running);
        assert_eq!(state_2_own.session_id, "22222222-2222-2222-2222-222222222222");

        // PTY 1 轮询 -> 依然牢牢持有会话 1，不被任何干扰！
        let state_1_final = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_agy_1, Some("agy")
        ).unwrap();
        assert_eq!(state_1_final.state, AgentState::Waiting);
        assert_eq!(state_1_final.session_id, "11111111-1111-1111-1111-111111111111");

        cleanup_pty(pty_agy_1);
        cleanup_pty(pty_agy_2);
    }

    #[test]
    fn test_dual_agy_ptys_spawned_before_sessions_do_not_steal_on_waiting() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let agy_conn = setup_test_agy_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "D:/Develop/loom_dual_spawn";

        let pty_1 = "pty_dual_spawn_1";
        let pty_2 = "pty_dual_spawn_2";

        // 两个 PTY 都在任务开始前很早就创建好了 (spawn_1 与 spawn_2 时间戳均远早于会话创建)
        let t_base = now_ms() - 20_000;
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_1.to_string(), t_base);
        PTY_SPAWNS.get_or_init(|| Mutex::new(HashMap::new()))
            .lock().unwrap()
            .insert(pty_2.to_string(), t_base + 100);

        mark_pty_active(pty_1);

        // 写入任务 1，时间戳在两个 PTY spawn 之后
        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa",
                "任务1",
                "预览1",
                "[\"file:///D:/Develop/loom_dual_spawn\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        // PTY 1 轮询认领任务 1
        let s1 = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_1, Some("agy")
        ).unwrap();
        assert_eq!(s1.state, AgentState::Running);
        assert_eq!(s1.session_id, "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa");

        // 任务 1 回合结束，进入 IDLE 待命态
        agy_conn.execute(
            "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE', not_fully_idle = 0 WHERE conversation_id = 'aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa'",
            [],
        ).unwrap();

        // 此时用户在 PTY 2 中敲击激活 (mark_pty_active)
        mark_pty_active(pty_2);

        // 关键断言：即使任务 1 的时间戳在 PTY 2 spawn 之后，且任务 1 当前不是 working 态，
        // 只要持有任务 1 的原 PTY 1 依然存活，PTY 2 绝不可窃取任务 1！
        let s2 = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_2, Some("agy")
        ).unwrap();
        assert_eq!(s2.state, AgentState::Waiting);
        assert_ne!(s2.session_id, "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa");

        // PTY 1 轮询依然牢牢持有自身任务 1，cache 未被清空
        let s1_again = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty_1, Some("agy")
        ).unwrap();
        assert_eq!(s1_again.state, AgentState::Waiting);
        assert_eq!(s1_again.session_id, "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa");

        cleanup_pty(pty_1);
        cleanup_pty(pty_2);
    }

    #[test]
    fn test_agy_sqlite_transient_error_preserves_running_state() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let agy_conn = setup_test_agy_db();
        let monitor = AgentMonitor::new();
        let ws_dir = "D:/Develop/loom_lock_test";
        let pty = "pty_lock_test";
        let sid = "bbbbbbbb-2222-2222-2222-bbbbbbbbbbbb";

        register_pty(pty);
        mark_pty_active(pty);

        agy_conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle, killed) \
             VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5, ?6, ?7)",
            rusqlite::params![
                sid,
                "锁冲突任务",
                "内容",
                "[\"file:///D:/Develop/loom_lock_test\"]",
                "CASCADE_RUN_STATUS_RUNNING",
                1,
                0
            ],
        ).unwrap();

        // 1. 首次正常轮询 -> 识别为 Running 并缓存 last known state
        let s1 = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty, Some("agy")
        ).unwrap();
        assert_eq!(s1.state, AgentState::Running);
        assert_eq!(s1.session_id, sid);

        // 2. 模拟外部 SQLite 出现错误（例如表被重命名模拟 transient query error）
        agy_conn.execute_batch("ALTER TABLE conversation_summaries RENAME TO conversation_summaries_locked;").unwrap();

        // 再次轮询 -> 因为数据库报错，触发 Last Known State 容灾，依然稳定返回 Running 态，绝不丢灯！
        let s_err = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty, Some("agy")
        ).unwrap();
        assert_eq!(s_err.state, AgentState::Running);
        assert_eq!(s_err.session_id, sid);

        // 3. 恢复数据库表名，并更新为正常 IDLE
        agy_conn.execute_batch("ALTER TABLE conversation_summaries_locked RENAME TO conversation_summaries;").unwrap();
        agy_conn.execute(
            "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE', not_fully_idle = 0 WHERE conversation_id = ?1",
            rusqlite::params![sid],
        ).unwrap();

        // 再次轮询 -> 正常读取到真实完成态 Waiting
        let s_recovered = monitor.poll_state_for_pty_with_conns(
            None, None, Some(&agy_conn), None, ws_dir, pty, Some("agy")
        ).unwrap();
        assert_eq!(s_recovered.state, AgentState::Waiting);
        assert_eq!(s_recovered.session_id, sid);

        cleanup_pty(pty);
    }

    fn setup_test_traecli_dbs() -> (Connection, Connection) {
        let state_conn = Connection::open_in_memory().unwrap();
        state_conn
            .execute_batch(
                "CREATE TABLE threads (
                    id TEXT PRIMARY KEY,
                    rollout_path TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT 'cli',
                    cwd TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    archived INTEGER NOT NULL DEFAULT 0,
                    thread_source TEXT,
                    first_user_message TEXT NOT NULL DEFAULT '',
                    preview TEXT NOT NULL DEFAULT '',
                    name TEXT,
                    updated_at INTEGER NOT NULL DEFAULT 0,
                    updated_at_ms INTEGER,
                    created_at INTEGER NOT NULL DEFAULT 0,
                    created_at_ms INTEGER,
                    attached_thread_parent_id TEXT
                );",
            )
            .unwrap();
        let history_conn = Connection::open_in_memory().unwrap();
        history_conn
            .execute_batch(
                "CREATE TABLE thread_turns (
                    thread_id TEXT NOT NULL,
                    turn_id TEXT NOT NULL,
                    rollout_ordinal INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    error_json TEXT,
                    started_at INTEGER,
                    completed_at INTEGER,
                    PRIMARY KEY (thread_id, turn_id)
                );
                CREATE TABLE thread_history_projection_state (
                    thread_id TEXT PRIMARY KEY,
                    next_rollout_byte_offset INTEGER NOT NULL DEFAULT 0,
                    next_rollout_ordinal INTEGER NOT NULL DEFAULT 0,
                    active_turn_id TEXT
                );
                CREATE TABLE thread_items (
                    thread_id TEXT NOT NULL,
                    turn_id TEXT NOT NULL,
                    item_id TEXT NOT NULL,
                    rollout_ordinal INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    item_json TEXT NOT NULL,
                    started_at_ms INTEGER,
                    completed_at_ms INTEGER,
                    updated_at_ordinal INTEGER NOT NULL DEFAULT 0,
                    item_type TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (thread_id, turn_id, item_id)
                );
                CREATE TABLE thread_spawn_edges (
                    parent_thread_id TEXT NOT NULL,
                    child_thread_id TEXT NOT NULL,
                    status TEXT,
                    completion_delivery_policy TEXT
                );",
            )
            .unwrap();
        (state_conn, history_conn)
    }

    fn trae_line(ts: &str, ordinal: u64, line_type: &str, payload: &str) -> String {
        format!(
            r#"{{"timestamp":"{}","ordinal":{},"type":"{}","payload":{}}}"#,
            ts, ordinal, line_type, payload
        )
    }

    #[test]
    fn test_traecli_rollout_parser_states() {
        let ts = "2026-12-16T06:05:08.000Z";

        let lines = vec![trae_line(
            ts,
            1,
            "event_msg",
            r#"{"type":"task_started","turn_id":"t1"}"#,
        )];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.lifecycle, TraeLifecycle::Active);
        assert_eq!(summary.last_activity, TraeActivity::Thinking);
        assert!(!summary.has_pending_question());
        assert!(!summary.has_pending_agent());

        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "response_item",
                r#"{"type":"function_call","name":"PowerShell","call_id":"call_1","arguments":"{}"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.last_activity, TraeActivity::Running);

        // 批量补发的 item_completed(Reasoning) 不能把已进入工具执行的 Running 覆盖回 Thinking
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(ts, 2, "response_item", r#"{"type":"reasoning","summary":[]}"#),
            trae_line(
                ts,
                3,
                "response_item",
                r#"{"type":"function_call","name":"Read","call_id":"call_2","arguments":"{}"}"#,
            ),
            trae_line(
                ts,
                4,
                "event_msg",
                r#"{"type":"item_completed","item":{"type":"Reasoning"}}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.last_activity, TraeActivity::Running);

        // AskUserQuestion 待回答，function_call_output 配对后闭合
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "response_item",
                r#"{"type":"function_call","name":"AskUserQuestion","call_id":"call_q","arguments":"{}"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert!(summary.has_pending_question());
        let mut closed = lines.clone();
        closed.push(trae_line(
            ts,
            3,
            "response_item",
            r#"{"type":"function_call_output","call_id":"call_q","output":"{}"}"#,
        ));
        let summary = parse_traecli_rollout_lines(&closed).unwrap();
        assert!(!summary.has_pending_question());

        // TaskCreate 属于待办工具，不应误判为 AgentCall；spawn_agent 应判为 AgentCall
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "response_item",
                r#"{"type":"function_call","name":"TaskCreate","call_id":"call_t","arguments":"{}"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert!(!summary.has_pending_agent());
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "response_item",
                r#"{"type":"function_call","name":"spawn_agent","call_id":"call_a","arguments":"{}"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert!(summary.has_pending_agent());

        // request_user_input 事件待回答，后续 reasoning 活动清除
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "event_msg",
                r#"{"type":"request_user_input","request_id":"r1"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert!(summary.has_pending_question());
        let mut cleared = lines.clone();
        cleared.push(trae_line(
            ts,
            3,
            "response_item",
            r#"{"type":"reasoning","summary":[]}"#,
        ));
        let summary = parse_traecli_rollout_lines(&cleared).unwrap();
        assert!(!summary.has_pending_question());

        // 用户 Esc 中断 → Aborted；其他中止原因 → Error
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "event_msg",
                r#"{"type":"turn_aborted","reason":"interrupted"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.lifecycle, TraeLifecycle::Aborted);
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "event_msg",
                r#"{"type":"turn_aborted","reason":"error"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.lifecycle, TraeLifecycle::Error);
    }

    #[test]
    fn test_traecli_session_state_mapping() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let (state_conn, history_conn) = setup_test_traecli_dbs();
        let monitor = AgentMonitor::new();
        let session_id = "01a27d97-8d7b-71e0-87f5-5ab745a84a7f";
        let now = now_ms();
        let tmp_dir =
            std::env::temp_dir().join(format!("loom-traecli-state-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let rollout_path = tmp_dir.join("rollout-test.jsonl");
        let rollout_str = rollout_path.to_string_lossy().to_string();

        state_conn
            .execute(
                "INSERT INTO threads (id, rollout_path, source, cwd, title, archived, thread_source, updated_at, updated_at_ms, created_at, created_at_ms) \
                 VALUES (?1, ?2, 'cli', ?3, 'trae 任务', 0, 'user', ?4, ?5, ?4, ?5)",
                rusqlite::params![
                    session_id,
                    rollout_str,
                    r"\\?\D:\zhanghongxiang\Desktop\loom",
                    now / 1000,
                    now
                ],
            )
            .unwrap();
        history_conn
            .execute(
                "INSERT INTO thread_history_projection_state (thread_id, active_turn_id) VALUES (?1, 'turn_1')",
                rusqlite::params![session_id],
            )
            .unwrap();

        let ts_now = iso8601_utc_now();
        let start = trae_line(&ts_now, 1, "event_msg", r#"{"type":"task_started","turn_id":"turn_1"}"#);
        let reasoning = trae_line(&ts_now, 2, "response_item", r#"{"type":"reasoning","summary":[]}"#);
        let call = trae_line(
            &ts_now,
            3,
            "response_item",
            r#"{"type":"function_call","name":"PowerShell","call_id":"call_1","arguments":"{}"}"#,
        );
        let qcall = trae_line(
            &ts_now,
            4,
            "response_item",
            r#"{"type":"function_call","name":"AskUserQuestion","call_id":"call_q","arguments":"{}"}"#,
        );
        let qout = trae_line(
            &ts_now,
            5,
            "response_item",
            r#"{"type":"function_call_output","call_id":"call_q","output":"ok"}"#,
        );
        let acall = trae_line(
            &ts_now,
            6,
            "response_item",
            r#"{"type":"function_call","name":"spawn_agent","call_id":"call_agent","arguments":"{}"}"#,
        );
        let complete = trae_line(
            &ts_now,
            7,
            "event_msg",
            r#"{"type":"task_complete","turn_id":"turn_1"}"#,
        );

        // 1. 活跃 + 最新活动 reasoning → Thinking
        std::fs::write(&rollout_path, format!("{}\n{}\n", start, reasoning)).unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Thinking);
        assert_eq!(info.session_title.as_deref(), Some("trae 任务"));

        // 2. 工具调用执行中 → Running
        std::fs::write(&rollout_path, format!("{}\n{}\n{}\n", start, reasoning, call)).unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Running);

        // 3. AskUserQuestion 未闭合 → Question；输出后回到 Thinking
        std::fs::write(
            &rollout_path,
            format!("{}\n{}\n{}\n{}\n", start, reasoning, call, qcall),
        )
        .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Question);
        std::fs::write(
            &rollout_path,
            format!("{}\n{}\n{}\n{}\n{}\n", start, reasoning, call, qcall, qout),
        )
        .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Thinking);

        // 4. 子 Agent 调用未闭合 → AgentCall
        std::fs::write(
            &rollout_path,
            format!("{}\n{}\n{}\n{}\n{}\n{}\n", start, reasoning, call, qcall, qout, acall),
        )
        .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::AgentCall);

        // 5. 回合完成 → Waiting
        history_conn
            .execute(
                "UPDATE thread_history_projection_state SET active_turn_id = NULL WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        history_conn
            .execute(
                "INSERT INTO thread_turns (thread_id, turn_id, rollout_ordinal, status) VALUES (?1, 'turn_1', 1, 'completed')",
                rusqlite::params![session_id],
            )
            .unwrap();
        std::fs::write(
            &rollout_path,
            format!(
                "{}\n{}\n{}\n{}\n{}\n{}\n{}\n",
                start, reasoning, call, qcall, qout, acall, complete
            ),
        )
        .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Waiting);

        // 6. 历史错误状态 → Error
        history_conn
            .execute(
                "UPDATE thread_turns SET status = 'failed', error_json = '{\"message\":\"boom\"}' WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Error);

        // 7. rollout stream_error → Error
        history_conn
            .execute(
                "UPDATE thread_turns SET status = 'completed', error_json = NULL WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        let stream_err = trae_line(
            &ts_now,
            8,
            "event_msg",
            r#"{"type":"stream_error","message":"network"}"#,
        );
        std::fs::write(&rollout_path, format!("{}\n{}\n", start, stream_err)).unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Error);

        // 8. 用户 Esc 中断（status=interrupted + turn_aborted reason=interrupted）→ Waiting
        history_conn
            .execute(
                "UPDATE thread_turns SET status = 'interrupted' WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        let aborted = trae_line(
            &ts_now,
            9,
            "event_msg",
            r#"{"type":"turn_aborted","reason":"interrupted"}"#,
        );
        std::fs::write(&rollout_path, format!("{}\n{}\n", start, aborted)).unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Waiting);

        // 9. 无 projection 行 + rollout 不可读：回退 thread_turns.inProgress 与 thread_items 最新类型
        history_conn
            .execute(
                "DELETE FROM thread_history_projection_state WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        history_conn
            .execute(
                "UPDATE thread_turns SET status = 'inProgress', error_json = NULL WHERE thread_id = ?1",
                rusqlite::params![session_id],
            )
            .unwrap();
        history_conn
            .execute(
                "INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_json, item_type) \
                 VALUES (?1, 'turn_1', 'item_1', 1, ?2, '{}', 'reasoning')",
                rusqlite::params![session_id, now],
            )
            .unwrap();
        std::fs::remove_file(&rollout_path).unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Thinking);

        // 10. 活跃但长时间无任何写入 → 幽灵回合，回落 Waiting
        state_conn
            .execute(
                "UPDATE threads SET updated_at_ms = ?1 WHERE id = ?2",
                rusqlite::params![now - TRAECLI_ACTIVE_STALE_MS - 60_000, session_id],
            )
            .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, None)
            .unwrap();
        assert_eq!(info.state, AgentState::Waiting);

        // 11. 活跃时间早于本 PTY 创建时间 → 属于旧进程残影，回落 Waiting
        state_conn
            .execute(
                "UPDATE threads SET updated_at_ms = ?1 WHERE id = ?2",
                rusqlite::params![now, session_id],
            )
            .unwrap();
        let info = monitor
            .poll_traecli_session(&state_conn, Some(&history_conn), session_id, Some(now + 10_000))
            .unwrap();
        assert_eq!(info.state, AgentState::Waiting);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_traecli_candidate_matching_and_filters() {
        let (state_conn, history_conn) = setup_test_traecli_dbs();
        let now = now_ms();
        let insert = |id: &str, cwd: &str, ts: i64, archived: i64, thread_source: &str, source: &str| {
            state_conn
                .execute(
                    "INSERT INTO threads (id, rollout_path, source, cwd, title, archived, thread_source, updated_at, updated_at_ms, created_at, created_at_ms) \
                     VALUES (?1, '', ?2, ?3, ?1, ?4, ?5, ?6, ?7, ?6, ?7)",
                    rusqlite::params![id, source, cwd, archived, thread_source, ts / 1000, ts],
                )
                .unwrap();
        };
        insert("main-1", r"\\?\D:\Work\Loom", now, 0, "user", "cli");
        insert(
            "sub-1",
            r"\\?\D:\Work\Loom",
            now,
            0,
            "subagent",
            r#"{"subagent":{"other":"guardian"}}"#,
        );
        insert("arch-1", r"\\?\D:\Work\Loom", now, 1, "user", "cli");
        insert("main-2", r"D:\Work\Loom2", now, 0, "user", "cli");
        insert("main-3", r"D:\Work\Loom\subdir", now - 1000, 0, "user", "cli");

        let candidates = AgentMonitor::find_candidate_traecli_sessions(
            &state_conn,
            Some(&history_conn),
            r"D:\Work\loom",
        );
        let ids: Vec<&str> = candidates.iter().map(|(id, _, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["main-1", "main-3"]);
    }

    #[test]
    fn test_traecli_uuid_routes_before_agy_and_explicit_type() {
        let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let (state_conn, history_conn) = setup_test_traecli_dbs();
        let agy_conn = setup_test_agy_db();
        let monitor = AgentMonitor::new();
        let ws_dir = r"D:\test\traecli-route";
        let sid = "01a27d97-8d7b-71e0-87f5-5ab745a84a7f";
        let now = now_ms();
        state_conn
            .execute(
                "INSERT INTO threads (id, rollout_path, source, cwd, title, archived, thread_source, updated_at, updated_at_ms, created_at, created_at_ms) \
                 VALUES (?1, '', 'cli', ?2, 'trae route', 0, 'user', ?3, ?4, ?3, ?4)",
                rusqlite::params![sid, r"\\?\D:\test\traecli-route", now / 1000, now],
            )
            .unwrap();
        history_conn
            .execute(
                "INSERT INTO thread_history_projection_state (thread_id, active_turn_id) VALUES (?1, 'turn_1')",
                rusqlite::params![sid],
            )
            .unwrap();
        history_conn
            .execute(
                "INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_json, item_type) \
                 VALUES (?1, 'turn_1', 'i1', 1, ?2, '{}', 'commandExecution')",
                rusqlite::params![sid, now],
            )
            .unwrap();

        // 1. agent_type 为空时，UUID 先命中 traecli threads 表，不应被旧的 UUID→agy 兜底吞掉
        let pty_1 = "pty_trae_route_none";
        PTY_SPAWNS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .insert(pty_1.to_string(), now - 1000);
        mark_pty_active(pty_1);
        let info = monitor
            .poll_state_for_pty_with_conns_ext(
                None,
                None,
                Some(&agy_conn),
                None,
                Some(&state_conn),
                Some(&history_conn),
                ws_dir,
                pty_1,
                None,
            )
            .unwrap();
        assert_eq!(info.session_id, sid);
        assert_eq!(info.state, AgentState::Running);
        assert_eq!(info.agent_type.as_deref(), Some("traecli"));
        cleanup_pty(pty_1);

        // 2. 显式指定 traecli：即使 agy 连接存在也绝不落给 agy
        let pty_2 = "pty_trae_route_explicit";
        PTY_SPAWNS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap()
            .insert(pty_2.to_string(), now - 1000);
        mark_pty_active(pty_2);
        let info = monitor
            .poll_state_for_pty_with_conns_ext(
                None,
                None,
                Some(&agy_conn),
                None,
                Some(&state_conn),
                Some(&history_conn),
                ws_dir,
                pty_2,
                Some("traecli"),
            )
            .unwrap();
        assert_eq!(info.session_id, sid);
        assert_eq!(info.agent_type.as_deref(), Some("traecli"));
        cleanup_pty(pty_2);

        // 3. 工作区级轮询显式 traecli 也能选中 traecli 会话
        let info = monitor
            .poll_state_with_all_conns(
                None,
                None,
                None,
                None,
                Some(&state_conn),
                Some(&history_conn),
                ws_dir,
                Some("traecli"),
            )
            .unwrap();
        assert_eq!(info.session_id, sid);
        assert_eq!(info.state, AgentState::Running);
        assert_eq!(info.agent_type.as_deref(), Some("traecli"));
    }

    #[test]
    fn test_traecli_rollout_delayed_items_and_prefix_limit() {
        let ts = "2026-12-16T06:05:08.000Z";

        // 1. 延迟落盘的 item_completed 不能抹掉刚发出的 request_user_input
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(
                ts,
                2,
                "event_msg",
                r#"{"type":"request_user_input","request_id":"r1"}"#,
            ),
            trae_line(
                ts,
                3,
                "event_msg",
                r#"{"type":"item_completed","item":{"type":"Reasoning"}}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert!(summary.has_pending_question());

        // 2. task_complete / turn_aborted 之后延迟补发的 item_completed / function_call_output 不得把回合翻活
        let lines = vec![
            trae_line(ts, 1, "event_msg", r#"{"type":"task_started"}"#),
            trae_line(ts, 2, "event_msg", r#"{"type":"task_complete"}"#),
            trae_line(
                ts,
                3,
                "event_msg",
                r#"{"type":"item_completed","item":{"type":"Reasoning"}}"#,
            ),
            trae_line(
                ts,
                4,
                "response_item",
                r#"{"type":"function_call_output","call_id":"c1","output":"ok"}"#,
            ),
        ];
        let summary = parse_traecli_rollout_lines(&lines).unwrap();
        assert_eq!(summary.lifecycle, TraeLifecycle::Completed);

        // 3. 超过 20 条同前缀其它工作区记录时，目标工作区仍能命中不被挤掉
        let (state_conn, history_conn) = setup_test_traecli_dbs();
        let now = now_ms();
        for i in 0..25 {
            state_conn
                .execute(
                    "INSERT INTO threads (id, rollout_path, source, cwd, title, archived, thread_source, updated_at, updated_at_ms, created_at, created_at_ms) \
                     VALUES (?1, '', 'cli', ?2, ?1, 0, 'user', ?3, ?4, ?3, ?4)",
                    rusqlite::params![
                        format!("other-{}", i),
                        r"D:\Work\Loom2",
                        (now + i) / 1000,
                        now + i
                    ],
                )
                .unwrap();
        }
        state_conn
            .execute(
                "INSERT INTO threads (id, rollout_path, source, cwd, title, archived, thread_source, updated_at, updated_at_ms, created_at, created_at_ms) \
                 VALUES ('target-1', '', 'cli', ?1, 'target', 0, 'user', ?2, ?3, ?2, ?3)",
                rusqlite::params![r"\\?\D:\Work\Loom", (now - 1000) / 1000, now - 1000],
            )
            .unwrap();
        let candidates = AgentMonitor::find_candidate_traecli_sessions(
            &state_conn,
            Some(&history_conn),
            r"D:\Work\Loom",
        );
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].0, "target-1");
    }
}
