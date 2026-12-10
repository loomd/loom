import React from "react";
import { render, fireEvent, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import LoomAgentPanel from "../components/LoomAgentPanel";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LoomAgentStateSnapshot } from "../types";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

function TestWrapper({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>{children}</ToastProvider>
    </I18nProvider>
  );
}

describe("LoomAgentPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("未配置主脑时保留纯净对话界面，进入配置页可通过深色下拉框选择主脑并保存", async () => {
    let savedPayload: unknown = null;
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_loom_agent_config") {
        return {
          leader_ref: "",
          system_prompt: null,
          worker_timeout_secs: 300,
        };
      }
      if (cmd === "list_loom_agent_leaders") {
        return [
          {
            ref_id: "tool:t1",
            display_name: "agy",
            kind: "tool",
            cli_name: "agy",
            acp_args: ["acp"],
          },
          {
            ref_id: "tpl:agy-gemini",
            display_name: "agy-gemini",
            kind: "template",
            cli_name: "agy",
            acp_args: ["acp", "--model", "gemini-2.5-pro"],
          },
        ];
      }
      if (cmd === "get_loom_agent_state") {
        return {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [],
          workers: [],
          pending_permission: null,
        };
      }
      if (cmd === "save_loom_agent_config") {
        const payload = args as { config: Record<string, unknown> };
        savedPayload = payload.config;
        return payload.config;
      }
      return undefined;
    });

    const { getByLabelText, getByRole, getByText, findByText, queryByLabelText, getAllByText } = render(
      <TestWrapper>
        <LoomAgentPanel
          projectId="p1"
          projectName="loom"
          isVisible={true}
          onOpenWorkerTerminal={vi.fn()}
        />
      </TestWrapper>
    );

    // 主界面不显示旧版 API Key / Base URL 配置表单
    await findByText("未选择主脑");
    expect(queryByLabelText("主脑 Agent")).toBeNull();

    // 点击配置主脑按钮进入独立配置页
    const cfgButtons = getAllByText("配置主脑");
    fireEvent.click(cfgButtons[0]);

    // 通过自定义主题下拉框展开并切换第二个主脑模板
    const combobox = await waitFor(() => getByRole("combobox", { name: "主脑 Agent" }));
    fireEvent.click(combobox);
    const secondOption = await findByText("agy-gemini");
    fireEvent.click(secondOption);

    // 验证高级调度选项默认收起、点击后可展开调整超时与附加指令
    expect(document.getElementById("loom-agent-worker-timeout")).toBeNull();
    fireEvent.click(getByText("高级调度选项（可选）"));
    fireEvent.change(getByLabelText("Worker 超时（秒）"), { target: { value: "420" } });
    fireEvent.change(getByLabelText("附加调度指令（可选）"), { target: { value: "修改前先跑单测" } });

    fireEvent.click(getByText("保存配置"));
    await waitFor(() => {
      expect(savedPayload).toEqual({
        leader_ref: "tpl:agy-gemini",
        system_prompt: "修改前先跑单测",
        worker_timeout_secs: 420,
      });
    });

    // 保存后自动回到交互界面并显示当前主脑标识
    await findByText("agy-gemini");
    expect(queryByLabelText("Worker 超时（秒）")).toBeNull();
  });

  it("支持向主脑下发任务、展示 Thinking/Working 状态、渲染 Markdown 与合并工具卡片并处理权限请求", async () => {
    let eventHandler: ((e: { payload: LoomAgentStateSnapshot }) => void) | null = null;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === "loom-agent-state-p1") {
        eventHandler = cb as (e: { payload: LoomAgentStateSnapshot }) => void;
      }
      return () => {};
    });

    const runCalls: unknown[] = [];
    const permCalls: unknown[] = [];
    const onOpenTerminal = vi.fn();
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_loom_agent_config") {
        return {
          leader_ref: "tpl:agy-gemini",
          system_prompt: null,
          worker_timeout_secs: 300,
        };
      }
      if (cmd === "list_loom_agent_leaders") {
        return [
          {
            ref_id: "tpl:agy-gemini",
            display_name: "agy-gemini",
            kind: "template",
            cli_name: "agy",
            acp_args: ["acp"],
          },
        ];
      }
      if (cmd === "get_loom_agent_state") {
        return {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [],
          workers: [],
          pending_permission: null,
        };
      }
      if (cmd === "run_loom_agent_task") {
        runCalls.push(args);
      }
      if (cmd === "resolve_loom_agent_permission") {
        permCalls.push(args);
      }
      return undefined;
    });

    const { getByLabelText, getByText, findByText, getAllByText, queryByText } = render(
      <TestWrapper>
        <LoomAgentPanel
          projectId="p1"
          projectName="loom"
          isVisible={true}
          onOpenWorkerTerminal={onOpenTerminal}
        />
      </TestWrapper>
    );

    await findByText("agy-gemini");

    const textarea = getByLabelText("Loom Agent");
    fireEvent.change(textarea, { target: { value: "派 codex 修复构建" } });
    fireEvent.click(getByText("发送指令"));

    await waitFor(() => {
      expect(runCalls).toHaveLength(1);
      expect(runCalls[0]).toEqual({ projectId: "p1", prompt: "派 codex 修复构建" });
    });

    // 1. 主脑思考阶段 -> 显示 Thinking...
    act(() => {
      eventHandler?.({
        payload: {
          project_id: "p1",
          running: true,
          thinking: true,
          messages: [
            {
              id: "m1",
              role: "user",
              content: "派 codex 修复构建",
              timestamp_ms: 1,
            },
          ],
          workers: [],
          pending_permission: null,
        },
      });
    });

    expect(getAllByText("Thinking...").length).toBeGreaterThanOrEqual(1);

    // 2. 主脑派发子 Agent + 返回 Markdown + 请求权限 + 已终止 worker 被隐藏
    act(() => {
      eventHandler?.({
        payload: {
          project_id: "p1",
          running: true,
          thinking: false,
          messages: [
            {
              id: "m1",
              role: "user",
              content: "派 codex 修复构建",
              timestamp_ms: 1,
            },
            {
              id: "m2",
              role: "assistant",
              content: "## 调度方案\n\n已使用 **codex-review** 检查 `src/main.rs`：\n- 执行测试\n\n```rust\nfn main() {}\n```",
              tool_calls: [
                { id: "tc1", name: "dispatch_agent", arguments: { template: "codex-review" } },
              ],
              timestamp_ms: 2,
            },
            {
              id: "m3",
              role: "tool",
              tool_name: "dispatch_agent",
              tool_call_id: "tc1",
              content: "{\"worker_id\":\"w_1\",\"status\":\"waiting\"}",
              timestamp_ms: 3,
            },
          ],
          workers: [
            {
              worker_id: "w_1",
              project_id: "p1",
              template_name: "codex-review",
              cli_name: "codex",
              driver: "pty",
              pty_session_id: "loom-worker-123",
              status: "running",
              read_only: false,
              output_preview: "",
              created_at_ms: 2,
            },
            {
              worker_id: "w_stopped",
              project_id: "p1",
              template_name: "stopped-worker-hidden",
              cli_name: "agy",
              driver: "acp",
              pty_session_id: null,
              status: "stopped",
              read_only: true,
              output_preview: "",
              created_at_ms: 1,
            },
          ],
          pending_permission: {
            request_id: "perm-1",
            tool_name: "run_command",
            title: "Run cargo test",
            description: "cargo test --workspace",
            options: [
              { option_id: "opt-once", name: "Allow once", kind: "allow_once" },
              { option_id: "opt-always", name: "Allow always", kind: "allow_always" },
            ],
          },
        },
      });
    });

    const openTermBtn = await findByText("查看终端");
    fireEvent.click(openTermBtn);
    expect(onOpenTerminal).toHaveBeenCalledWith("loom-worker-123");

    // 已终止 worker 自动从展示列表移除
    expect(queryByText("stopped-worker-hidden")).toBeNull();

    // 校验 Markdown 渲染、Working... 状态与结构化合并工具卡片
    expect(await findByText("调度方案")).toBeTruthy();
    expect(await findByText("codex-review", { selector: "strong" })).toBeTruthy();
    expect(await findByText("src/main.rs", { selector: "code" })).toBeTruthy();
    expect(await findByText("执行测试")).toBeTruthy();
    expect(await findByText("fn main() {}")).toBeTruthy();
    expect(getAllByText("Working...").length).toBeGreaterThanOrEqual(1);

    // 验证合并卡片展开后的输入与输出在同一容器
    const mergedCardBtn = await findByText("派发 Agent");
    fireEvent.click(mergedCardBtn);
    expect(await findByText("Input · dispatch_agent")).toBeTruthy();
    expect(await findByText("Output")).toBeTruthy();
    expect(await findByText(/"worker_id": "w_1"/)).toBeTruthy();

    // 验证内联权限审批交互
    expect(await findByText("Run cargo test")).toBeTruthy();
    fireEvent.click(getByText("允许一次"));
    await waitFor(() => {
      expect(permCalls).toHaveLength(1);
      expect(permCalls[0]).toEqual({
        projectId: "p1",
        requestId: "perm-1",
        decision: "allow_once",
        optionId: undefined,
      });
    });

    fireEvent.click(getByText("停止执行"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("cancel_loom_agent_run", { projectId: "p1" });
    });
  });

  it("新增模板触发 loom-refresh-data 或 config-changed 后，主脑配置页实时更新候选列表", async () => {
    let configChangedHandler: (() => void) | null = null;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === "config-changed") {
        configChangedHandler = cb as () => void;
      }
      return () => {};
    });

    let leaderPool = [
      {
        ref_id: "tool:t1",
        display_name: "agy",
        kind: "tool",
        cli_name: "agy",
        acp_args: ["acp"],
      },
    ];

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_loom_agent_config") {
        return {
          leader_ref: "tool:t1",
          system_prompt: null,
          worker_timeout_secs: 300,
        };
      }
      if (cmd === "list_loom_agent_leaders") {
        return leaderPool;
      }
      if (cmd === "get_loom_agent_state") {
        return {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [],
          workers: [],
          pending_permission: null,
        };
      }
      return undefined;
    });

    const { getByRole, findByText, getAllByText, queryByText } = render(
      <TestWrapper>
        <LoomAgentPanel
          projectId="p1"
          projectName="loom"
          isVisible={true}
          onOpenWorkerTerminal={vi.fn()}
        />
      </TestWrapper>
    );

    await findByText("agy");
    fireEvent.click(getAllByText("配置主脑")[0]);

    const combobox = await waitFor(() => getByRole("combobox", { name: "主脑 Agent" }));
    fireEvent.click(combobox);
    expect(queryByText("opencode-architect")).toBeNull();

    // 模拟新增模板并通过全局刷新事件通知
    leaderPool = [
      ...leaderPool,
      {
        ref_id: "tpl:opencode-arch",
        display_name: "opencode-architect",
        kind: "template",
        cli_name: "opencode",
        acp_args: ["acp"],
      },
    ];
    act(() => {
      window.dispatchEvent(new Event("loom-refresh-data"));
    });

    expect(await findByText("opencode-architect")).toBeTruthy();

    // 模拟外部 CLI 修改 loom.json 触发 Tauri config-changed 事件再新增一个模板
    leaderPool = [
      ...leaderPool,
      {
        ref_id: "tpl:agy-fast",
        display_name: "agy-fast",
        kind: "template",
        cli_name: "agy",
        acp_args: ["acp", "--model", "gemini-2.5-flash"],
      },
    ];
    act(() => {
      configChangedHandler?.();
    });

    expect(await findByText("agy-fast")).toBeTruthy();
  });

  it("支持展示后台 Worker 完成自动唤醒主脑的系统回调条与后续主脑总结", async () => {
    let eventHandler: ((e: { payload: LoomAgentStateSnapshot }) => void) | null = null;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === "loom-agent-state-p1") {
        eventHandler = cb as (e: { payload: LoomAgentStateSnapshot }) => void;
      }
      return () => {};
    });

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_loom_agent_config") {
        return {
          leader_ref: "tpl:agy-gemini",
          system_prompt: null,
          worker_timeout_secs: 300,
        };
      }
      if (cmd === "list_loom_agent_leaders") {
        return [
          {
            ref_id: "tpl:agy-gemini",
            display_name: "agy-gemini",
            kind: "template",
            cli_name: "agy",
            acp_args: ["acp"],
          },
        ];
      }
      if (cmd === "get_loom_agent_state") {
        return {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [],
          workers: [],
          pending_permission: null,
        };
      }
      return undefined;
    });

    const { findByText } = render(
      <TestWrapper>
        <LoomAgentPanel
          projectId="p1"
          projectName="loom"
          isVisible={true}
          onOpenWorkerTerminal={vi.fn()}
        />
      </TestWrapper>
    );

    await findByText("agy-gemini");

    act(() => {
      eventHandler?.({
        payload: {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [
            {
              id: "m1",
              role: "user",
              content: "并行试下 mcode 和 codex",
              timestamp_ms: 1,
            },
            {
              id: "m2",
              role: "assistant",
              content: "已异步派发两个任务，完成后将自动汇报。",
              timestamp_ms: 2,
            },
            {
              id: "sys1",
              role: "system",
              content: "mcode qwen3.8-flash-next (w_1) 已完成 · waiting",
              timestamp_ms: 3,
            },
            {
              id: "m3",
              role: "assistant",
              content: "收到 mcode 执行结果，已完成根因检查。",
              timestamp_ms: 4,
            },
          ],
          workers: [
            {
              worker_id: "w_1",
              project_id: "p1",
              template_name: "mcode qwen3.8-flash-next",
              cli_name: "mcode",
              driver: "pty",
              pty_session_id: "loom-worker-1",
              status: "waiting",
              read_only: true,
              output_preview: "done",
              created_at_ms: 2,
            },
          ],
          pending_permission: null,
        },
      });
    });

    expect(await findByText("mcode qwen3.8-flash-next (w_1) 已完成 · waiting")).toBeTruthy();
    expect(await findByText("收到 mcode 执行结果，已完成根因检查。")).toBeTruthy();
  });

  it("不会把读取 MCP schema 文件误识别为派发/终止 Worker，并能解包 call_mcp_tool 参数", async () => {
    let eventHandler: ((e: { payload: LoomAgentStateSnapshot }) => void) | null = null;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      if (eventName === "loom-agent-state-p1") {
        eventHandler = cb as (e: { payload: LoomAgentStateSnapshot }) => void;
      }
      return () => {};
    });

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_loom_agent_config") {
        return { leader_ref: "tpl:agy-gemini", system_prompt: null, worker_timeout_secs: 300 };
      }
      if (cmd === "list_loom_agent_leaders") {
        return [{ ref_id: "tpl:agy-gemini", display_name: "agy-gemini", kind: "template", cli_name: "agy", acp_args: ["acp"] }];
      }
      if (cmd === "get_loom_agent_state") {
        return { project_id: "p1", running: false, thinking: false, messages: [], workers: [], pending_permission: null };
      }
      return undefined;
    });

    const { findByText, queryByText } = render(
      <TestWrapper>
        <LoomAgentPanel projectId="p1" projectName="loom" isVisible={true} onOpenWorkerTerminal={vi.fn()} />
      </TestWrapper>
    );

    await findByText("agy-gemini");

    act(() => {
      eventHandler?.({
        payload: {
          project_id: "p1",
          running: false,
          thinking: false,
          messages: [
            {
              id: "m1",
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "tc-read-dispatch",
                  name: "File C:/Users/u/.gemini/antigravity-cli/mcp/loom-orchestrator/dispatch_agent.json",
                  arguments: { Path: "C:\\Users\\u\\.gemini\\antigravity-cli\\mcp\\loom-orchestrator\\dispatch_agent.json" },
                },
                {
                  id: "tc-read-stop",
                  name: "File C:/Users/u/.gemini/antigravity-cli/mcp/loom-orchestrator/stop_worker.json",
                  arguments: { Path: "C:\\Users\\u\\.gemini\\antigravity-cli\\mcp\\loom-orchestrator\\stop_worker.json" },
                },
                {
                  id: "tc-real-dispatch",
                  name: "call_mcp_tool",
                  arguments: {
                    ServerName: "loom-orchestrator",
                    ToolName: "dispatch_agent",
                    Arguments: JSON.stringify({ template: "test", driver: "auto", read_only: true, prompt: "hi" }),
                  },
                },
              ],
              timestamp_ms: 1,
            },
          ],
          workers: [],
          pending_permission: null,
        },
      });
    });

    expect(await findByText("dispatch_agent.json")).toBeTruthy();
    expect(await findByText("stop_worker.json")).toBeTruthy();
    expect(await findByText("test (auto · 只读)")).toBeTruthy();
    expect(queryByText("终止 Worker")).toBeNull();
  });
});
