import React from "react";
import { render, act } from "@testing-library/react";
import { screen, fireEvent } from "@testing-library/dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import McpSkillConsolePage from "../pages/McpSkillConsolePage";
import { invoke } from "@tauri-apps/api/core";

const eventHandlers = new Map<string, () => void>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: () => void) => {
    eventHandlers.set(event, cb);
    return Promise.resolve(() => {
      eventHandlers.delete(event);
    });
  }),
}));

vi.mock("../components/TerminalTab", () => ({
  TerminalTab: () => <div data-testid="mock-terminal-tab" />,
}));

vi.mock("../components/FileEditor", () => ({
  FileEditor: ({ filePath }: { filePath: string }) => (
    <div data-testid="mock-file-editor">{filePath}</div>
  ),
}));

function renderConsole(active = true) {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <DialogProvider>
          <McpSkillConsolePage active={active} projects={[]} theme="gray" />
        </DialogProvider>
      </ToastProvider>
    </I18nProvider>,
  );
}

const mockHub = {
  hub_file: "~/.loom/mcp.json",
  ledger_file: "~/.loom/mcp-ledger.json",
  servers: [
    {
      name: "tavily",
      transport: "stdio",
      command: "npx",
      args: ["-y", "tavily-mcp"],
      url: null,
      enabled: true,
      targets: ["zcode"],
      env_keys: ["TAVILY_API_KEY"],
      header_keys: [],
      states: [{ agent: "zcode", state: "conflict", detail: "drifted" }],
    },
    {
      name: "other",
      transport: "http",
      command: null,
      args: [],
      url: "https://example.com/mcp",
      enabled: true,
      targets: ["zcode"],
      env_keys: [],
      header_keys: [],
      states: [{ agent: "zcode", state: "conflict", detail: "drifted" }],
    },
  ],
};

const mockMcp = [
  {
    agent: "zcode",
    capability: "writable",
    toggle_supported: true,
    sources: [
      { path: "~/.zcode/cli/setting.json", role: "primary", read_state: "ok", active: true, writable: true, entry_count: 1 },
    ],
    entries: [
      {
        name: "tavily",
        transport: "stdio",
        target: "npx -y tavily-mcp",
        enabled: true,
        source_path: "~/.zcode/cli/setting.json",
        raw: { type: "stdio", command: "npx", args: ["-y", "tavily-mcp"], env: { API_KEY: "123" }, enabled: true },
      },
    ],
    note_code: null,
    note_detail: null,
  },
];

const mockSkills = [
  {
    agent: "zcode",
    root_path: "~/.agents/skills",
    root_exists: true,
    editable: true,
    skills: [
      {
        name: "my-skill",
        dir_path: "~/.agents/skills/my-skill",
        skill_md_path: "~/.agents/skills/my-skill/SKILL.md",
        state: "enabled",
        description: "Demo skill",
        version: "0.1.0",
      },
    ],
  },
];

const mockSkillHub = {
  hub_file: "~/.loom/skill-hub.json",
  ledger_file: "~/.loom/skill-ledger.json",
  skills_dir: "~/.loom/skills",
  skills: [
    {
      name: "my-skill",
      dir_path: "~/.loom/skills/my-skill",
      skill_md_path: "~/.loom/skills/my-skill/SKILL.md",
      description: "Demo skill",
      version: "0.1.0",
      enabled: true,
      targets: ["zcode"],
      file_count: 2,
      states: [{ agent: "zcode", state: "conflict", detail: "drifted" }],
    },
  ],
};

const mockPluginHub = {
  hub_file: "~/.loom/plugins.json",
  plugins: [
    {
      name: "zcode-async",
      description: "Async ZCode dispatch bundle",
      version: "1.0.0",
      mcps: ["tavily"],
      skills: ["my-skill"],
      missing_mcps: [],
      missing_skills: [],
      enabled: true,
      targets: ["zcode"],
      states: [{ agent: "zcode", state: "pending", detail: "MCP tavily: pending" }],
    },
  ],
};

function setupDefaultInvoke() {
  const mockInvoke = invoke as ReturnType<typeof vi.fn>;
  mockInvoke.mockImplementation((cmd: string) => {
    if (cmd === "get_language") return Promise.resolve("zh");
    if (cmd === "get_cli_tools") return Promise.resolve([]);
    if (cmd === "get_templates") return Promise.resolve([]);
    if (cmd === "get_global_env_vars") return Promise.resolve([]);
    if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
    if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
    if (cmd === "hub_overview") return Promise.resolve(mockHub);
    if (cmd === "skills_overview") return Promise.resolve(mockSkills);
    if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
    if (cmd === "plugin_hub_overview") return Promise.resolve(mockPluginHub);
    if (cmd === "plugin_hub_upsert") return Promise.resolve(undefined);
    if (cmd === "plugin_hub_delete") {
      return Promise.resolve({ removed: true, purged_mcps: ["tavily"], purged_skills: ["my-skill"] });
    }
    if (cmd === "plugin_hub_sync") {
      return Promise.resolve({
        mcp: { actions: [], written: 1, removed: 0, skipped: 0, failed: 0 },
        skill: { actions: [], written: 1, removed: 0, skipped: 0, failed: 0 },
        written: 2,
        removed: 0,
        skipped: 0,
        failed: 0,
      });
    }
    if (cmd === "hub_sync") return Promise.resolve({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
    if (cmd === "skill_hub_sync") return Promise.resolve({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
    if (cmd === "mcp_upsert_entry") return Promise.resolve("~/.zcode/cli/setting.json");
    if (cmd === "hub_upsert") return Promise.resolve(undefined);
    if (cmd === "create_global_env_var") {
      return Promise.resolve({ id: "gv-new", key: "NEW_KEY", value: "secret", description: "" });
    }
    if (cmd === "mcp_registry_get_settings") {
      return Promise.resolve({
        default_source: "curated",
        custom_url: null,
        last_sync_targets: ["all"],
        detected_runtimes: ["npx"],
      });
    }
    if (cmd === "mcp_registry_save_settings") {
      return Promise.resolve({
        default_source: "curated",
        custom_url: null,
        last_sync_targets: ["all"],
        detected_runtimes: ["npx"],
      });
    }
    if (cmd === "mcp_registry_refresh_runtimes") {
      return Promise.resolve(["npx", "uvx"]);
    }
    if (cmd === "mcp_registry_search") {
      return Promise.resolve({
        source: "curated",
        items: [],
        next_cursor: null,
        total_count: 0,
        available_runtimes: ["npx"],
      });
    }
    return Promise.resolve(undefined);
  });
  return mockInvoke;
}

describe("McpSkillConsolePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.clear();
    window.localStorage.clear();
  });

  it("renders MCP & Skill hubs and isolates per-card force sync", async () => {
    const mockInvoke = setupDefaultInvoke();
    renderConsole(true);
    await act(async () => {});

    expect(screen.getByText("tavily")).toBeTruthy();
    expect(screen.getByText("other")).toBeTruthy();

    // 点击 tavily 卡片的「强制覆盖」二次确认，必须只传 server: "tavily"
    const forceButtons = screen.getAllByRole("button", { name: "强制覆盖" });
    await act(async () => {
      fireEvent.click(forceButtons[0]);
    });
    const confirmBtn = screen.getByRole("button", { name: "确认覆盖" });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    expect(mockInvoke).toHaveBeenCalledWith("hub_sync", {
      agent: null,
      server: "tavily",
      force: true,
    });

    // 切换到 Skill 技能栏（默认显示 Skill 中转站）
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skill 技能" }));
    });
    expect(screen.getByText("my-skill")).toBeTruthy();
    expect(screen.getByText("2 个文件")).toBeTruthy();

    const skillForceBtn = screen.getByRole("button", { name: "强制覆盖" });
    await act(async () => {
      fireEvent.click(skillForceBtn);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认覆盖" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_sync", {
      agent: null,
      skill: "my-skill",
      force: true,
    });
  });

  it("supports zcode env/enabled and quoted command paths in McpEntryModal", async () => {
    const mockInvoke = setupDefaultInvoke();
    renderConsole(true);
    await act(async () => {});

    // 切到 zcode 子 tab
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /zcode/ }));
    });
    expect(screen.getByText("中转站托管")).toBeTruthy();

    // 打开新增 MCP 弹窗
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新增MCP" }));
    });
    // zcode 必须显示环境变量输入框和启用复选框
    const inputs = document.querySelectorAll("input, textarea");
    const nameInput = inputs[0] as HTMLInputElement;
    const cmdInput = inputs[1] as HTMLInputElement;
    const envTextarea = inputs[2] as HTMLTextAreaElement;
    const enabledCheckbox = inputs[3] as HTMLInputElement;

    expect(enabledCheckbox.type).toBe("checkbox");
    fireEvent.change(nameInput, { target: { value: "win-srv" } });
    fireEvent.change(cmdInput, { target: { value: '"C:\\Program Files\\nodejs\\node.exe" -y srv' } });
    fireEvent.change(envTextarea, { target: { value: "FOO=bar" } });
    fireEvent.click(enabledCheckbox); // 切换为 false

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });

    expect(mockInvoke).toHaveBeenCalledWith("mcp_upsert_entry", {
      agent: "zcode",
      name: "win-srv",
      entry: {
        command: ["C:\\Program Files\\nodejs\\node.exe", "-y", "srv"],
        env: { FOO: "bar" },
        enabled: false,
      },
    });
  });

  it("reloads hub overviews automatically on hub-changed when active", async () => {
    const mockInvoke = setupDefaultInvoke();
    renderConsole(true);
    await act(async () => {});

    mockInvoke.mockClear();
    const cb = eventHandlers.get("hub-changed");
    expect(cb).toBeDefined();

    await act(async () => {
      cb?.();
    });
    expect(mockInvoke).toHaveBeenCalledWith("hub_overview");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_overview");
    expect(mockInvoke).toHaveBeenCalledWith("mcp_overview");
    expect(mockInvoke).toHaveBeenCalledWith("skills_overview");
  });

  it("renders hub command stats and launches/closes agent template terminal", async () => {
    const mockInvoke = setupDefaultInvoke();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_cli_tools") {
        return Promise.resolve([
          {
            id: "tool-zcode",
            name: "zcode",
            path: "C:\\bin\\zcode.exe",
            category: "agent",
            custom_args: [],
            custom_env: {},
            is_agent: true,
          },
        ]);
      }
      if (cmd === "get_templates") {
        return Promise.resolve([
          {
            id: "tpl-1",
            cli_id: "tool-zcode",
            name: "ZCode Agent",
            args: ["--yolo"],
            env: {},
            env_var_ids: [],
          },
        ]);
      }
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      return Promise.resolve(undefined);
    });

    renderConsole(true);
    await act(async () => {});

    // 中转站指挥条态势统计（mockHub 有 2 个条目，2 处冲突）
    expect(screen.getByText("MCP 中转站")).toBeTruthy();
    expect(screen.getByText("托管 2")).toBeTruthy();
    expect(screen.getByText("2 处异常")).toBeTruthy();

    // 左侧模板卡片点击启动测试台终端，关闭后回到模板列表
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /ZCode Agent/ }));
    });
    expect(screen.getByTestId("mock-terminal-tab")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "关闭终端" }));
    });
    expect(screen.queryByTestId("mock-terminal-tab")).toBeNull();
    expect(screen.getByRole("button", { name: /ZCode Agent/ })).toBeTruthy();
  });

  it("imports folder into skill hub and opens SkillInspectorModal", async () => {
    const mockInvoke = setupDefaultInvoke();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      if (cmd === "select_directory") return Promise.resolve("D:/skills/local-pack");
      if (cmd === "skill_hub_upsert") return Promise.resolve(undefined);
      if (cmd === "skill_inspect_dir") {
        return Promise.resolve({
          name: "my-skill",
          dir_path: "~/.loom/skills/my-skill",
          description: "Demo skill",
          version: "0.1.0",
          state: "enabled",
          files: [
            {
              rel_path: "SKILL.md",
              abs_path: "~/.loom/skills/my-skill/SKILL.md",
              is_main: true,
              size: 42,
            },
          ],
        });
      }
      if (cmd === "read_text_file") return Promise.resolve("---\nname: my-skill\ndescription: Demo skill\n---\n\n# Overview\n\nBody text");
      return Promise.resolve(undefined);
    });

    renderConsole(true);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skill 技能" }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "导入文件夹" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("select_directory");
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_upsert", {
      name: "",
      targets: ["all"],
      enabled: true,
      description: null,
      body: null,
      fromDir: "D:/skills/local-pack",
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "检视" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_inspect_dir", {
      dirPath: "~/.loom/skills/my-skill",
    });
    expect(screen.getByText("Body text")).toBeTruthy();
  });

  it("renders unified window topbar with collapse button and 3 window controls", async () => {
    setupDefaultInvoke();
    const onToggleSidebar = vi.fn();

    const { container, rerender } = render(
      <I18nProvider initialLanguage="zh">
        <ToastProvider>
          <DialogProvider>
            <McpSkillConsolePage
              active={true}
              projects={[]}
              theme="gray"
              isSidebarCollapsed={false}
              onToggleSidebar={onToggleSidebar}
            />
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>,
    );
    await act(async () => {});

    expect(container.querySelectorAll(".window-ctrl-btn").length).toBe(3);
    const collapseBtn = container.querySelector(".sidebar-toggle-mini-btn") as HTMLButtonElement;
    expect(collapseBtn).toBeTruthy();
    expect(collapseBtn.textContent).toBe("◀");
    expect(collapseBtn.title).toBe("折叠侧边栏");

    await act(async () => {
      fireEvent.click(collapseBtn);
    });
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLanguage="zh">
        <ToastProvider>
          <DialogProvider>
            <McpSkillConsolePage
              active={true}
              projects={[]}
              theme="gray"
              isSidebarCollapsed={true}
              onToggleSidebar={onToggleSidebar}
            />
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>,
    );
    expect(collapseBtn.textContent).toBe("▶");
    expect(collapseBtn.title).toBe("展开侧边栏");

    rerender(
      <I18nProvider initialLanguage="zh">
        <ToastProvider>
          <DialogProvider>
            <McpSkillConsolePage active={true} projects={[]} theme="gray" />
          </DialogProvider>
        </ToastProvider>
      </I18nProvider>,
    );
    expect(container.querySelector(".sidebar-toggle-mini-btn")).toBeNull();
    expect(container.querySelectorAll(".window-ctrl-btn").length).toBe(3);
  });

  it("pushes right pane into MCP Store without modals, creates inline $LOOM var, installs and pops back", async () => {
    const mockInvoke = setupDefaultInvoke();
    let currentVars: { id: string; key: string; value: string; description: string }[] = [];

    const mockStorePage = {
      source: "curated",
      items: [
        {
          id: "curated/context7",
          suggested_name: "context7",
          title: "Context7",
          description: "Docs MCP",
          description_zh: "实时文档检索服务",
          category: "docs",
          source: "curated",
          version: "latest",
          official_verified: true,
          stars: 8800,
          website_url: "https://context7.com",
          repository_url: "https://github.com/upstash/context7",
          install_options: [
            {
              id: "remote:context7",
              label: "Streamable HTTP",
              kind: "http",
              runtime: null,
              package_type: "remote",
              command: null,
              args_template: [],
              env_template: {},
              url_template: "https://mcp.context7.com/mcp",
              headers_template: { Authorization: "Bearer {CTX_TOKEN}" },
              inputs: [
                {
                  name: "CTX_TOKEN",
                  label: "Context7 Token",
                  description: "API token",
                  required: true,
                  secret: true,
                  default_value: null,
                  value_template: "Bearer {CTX_TOKEN}",
                  placeholder: "ctx7-...",
                  kind: "header",
                  suggested_loom_key: "CONTEXT7_TOKEN",
                },
              ],
            },
          ],
        },
      ],
      next_cursor: null,
      total_count: 1,
      available_runtimes: ["npx"],
    };

    mockInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve(currentVars);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      if (cmd === "mcp_registry_get_settings") {
        return Promise.resolve({ default_source: "curated", custom_url: null, last_sync_targets: ["all"] });
      }
      if (cmd === "mcp_registry_save_settings") {
        return Promise.resolve(args?.settings);
      }
      if (cmd === "mcp_registry_search") {
        return Promise.resolve(mockStorePage);
      }
      if (cmd === "create_global_env_var") {
        const created = {
          id: "gv-ctx",
          key: String(args?.key ?? "CONTEXT7_TOKEN"),
          value: String(args?.value ?? ""),
          description: String(args?.description ?? ""),
        };
        currentVars = [created];
        return Promise.resolve(created);
      }
      if (cmd === "hub_upsert") return Promise.resolve(undefined);
      if (cmd === "hub_sync") return Promise.resolve({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
      return Promise.resolve(undefined);
    });

    const { container } = renderConsole(true);
    await act(async () => {});

    // 1. 点击「浏览商店」推进右栏进入商店目录（全流程不允许有任何弹窗遮罩）
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "浏览商店" }));
    });
    expect(container.querySelector(".modal-overlay")).toBeNull();
    expect(screen.getByText("MCP 商店")).toBeTruthy();
    expect(screen.getByText("Context7")).toBeTruthy();
    expect(screen.getByText("8.8k")).toBeTruthy();
    expect(screen.getByTitle("GitHub 热度：8,800 Stars")).toBeTruthy();
    // 左侧运行模板区仍然留在 DOM 中不受干扰
    expect(screen.getByText("暂无可用的 Agent 模板")).toBeTruthy();

    // 2. 点击「配置安装」推进到单条目安装页
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "配置安装" }));
    });
    expect(container.querySelector(".modal-overlay")).toBeNull();
    expect(screen.getByLabelText("中转站名称")).toBeTruthy();
    expect(screen.getByText("8.8k")).toBeTruthy();

    // 3. 按 Escape 从安装页退回商店列表，再按一次回到中转站，随后再进入安装页测试安装提交
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.getByText("MCP 商店")).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.getByText("MCP 中转站")).toBeTruthy();

    // 重新进入安装页执行行内密钥创建与安装同步
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "浏览商店" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "配置安装" }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "+ 保存为全局变量 $LOOM" }));
    });
    const keyInput = screen.getByLabelText("全局变量名") as HTMLInputElement;
    const valInput = screen.getByLabelText("密钥值") as HTMLInputElement;
    expect(keyInput.value).toBe("CONTEXT7_TOKEN");
    fireEvent.change(valInput, { target: { value: "ctx7-secret-xyz" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并绑定" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("create_global_env_var", {
      key: "CONTEXT7_TOKEN",
      value: "ctx7-secret-xyz",
      description: "MCP: Context7",
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "写入中转站并同步" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("hub_upsert", {
      name: "context7",
      server: {
        transport: "http",
        command: null,
        args: [],
        env: {},
        url: "https://mcp.context7.com/mcp",
        headers: { Authorization: "Bearer $LOOM:CONTEXT7_TOKEN" },
        enabled: true,
        targets: ["all"],
      },
    });
    expect(mockInvoke).toHaveBeenCalledWith("hub_sync", {
      agent: null,
      server: "context7",
      force: false,
    });
    // 安装完成自动退回中转站列表
    expect(screen.getByText("MCP 中转站")).toBeTruthy();
    expect(container.querySelector(".modal-overlay")).toBeNull();
  });

  it("does not flash missing-runtime badge while search is pending and persists/refreshes runtimes", async () => {
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    let resolveSearch!: (val: unknown) => void;
    const pendingSearch = new Promise((resolve) => {
      resolveSearch = resolve;
    });

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      // 模拟首次进入：持久化文件尚未记录 detected_runtimes
      if (cmd === "mcp_registry_get_settings") {
        return Promise.resolve({
          default_source: "curated",
          custom_url: null,
          last_sync_targets: ["all"],
          detected_runtimes: null,
        });
      }
      if (cmd === "mcp_registry_search") {
        return pendingSearch;
      }
      if (cmd === "mcp_registry_refresh_runtimes") {
        return Promise.resolve(["npx", "uvx"]);
      }
      return Promise.resolve(undefined);
    });

    renderConsole(true);
    await act(async () => {});

    // 进入商店，此时 mcp_registry_search 仍在加载中
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "浏览商店" }));
    });
    // 加载过程中绝不能误闪现「未检测到 npx / uvx / docker」警告
    expect(screen.queryByText(/未检测到 npx/)).toBeNull();

    // 当检索首次返回并带回空运行时，才渲染未检测到提示与手动刷新按钮
    await act(async () => {
      resolveSearch({
        source: "curated",
        items: [],
        next_cursor: null,
        total_count: 0,
        available_runtimes: [],
      });
    });
    expect(screen.getByText(/未检测到 npx/)).toBeTruthy();

    // 点击手动刷新按钮调用 mcp_registry_refresh_runtimes 并更新 UI
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重新检测本机运行时" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("mcp_registry_refresh_runtimes");
    expect(screen.queryByText(/未检测到 npx/)).toBeNull();
    expect(screen.getByText("npx")).toBeTruthy();
    expect(screen.getByText("uvx")).toBeTruthy();

    // 退回中转站再重新进入商店，依靠会话快照秒开恢复，不再重新发起检索
    const searchCallsBeforeBack = mockInvoke.mock.calls.filter(
      ([c]) => c === "mcp_registry_search",
    ).length;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "返回中转站" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "浏览商店" }));
    });
    const searchCallsAfterReenter = mockInvoke.mock.calls.filter(
      ([c]) => c === "mcp_registry_search",
    ).length;
    expect(searchCallsAfterReenter).toBe(searchCallsBeforeBack);
    expect(screen.getByText("npx")).toBeTruthy();
    expect(screen.getByText("uvx")).toBeTruthy();
  });

  it("displays star heat badges, update dates, and supports client-side sorting", async () => {
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    const mockPage = {
      source: "github",
      items: [
        {
          id: "io.github.upstash/context7",
          suggested_name: "context7",
          title: "Context7",
          description: "Docs MCP",
          description_zh: null,
          category: "docs",
          source: "github",
          version: "4.9.9",
          official_verified: true,
          stars: 8800,
          updated_at: "2026-12-10T14:56:36Z",
          website_url: null,
          repository_url: "https://github.com/upstash/context7",
          install_options: [
            {
              id: "remote:http:0",
              label: "Streamable HTTP",
              kind: "http",
              runtime: null,
              package_type: "remote",
              command: null,
              args_template: [],
              env_template: {},
              url_template: "https://mcp.context7.com/mcp",
              headers_template: {},
              inputs: [],
            },
          ],
        },
        {
          id: "com.microsoft/markitdown",
          suggested_name: "markitdown",
          title: "MarkItDown",
          description: "Markdown converter",
          description_zh: null,
          category: "productivity",
          source: "github",
          version: "1.0.0",
          official_verified: true,
          stars: 201122,
          updated_at: "2026-12-03T04:59:30Z",
          website_url: null,
          repository_url: "https://github.com/microsoft/markitdown",
          install_options: [
            {
              id: "pypi:markitdown-mcp",
              label: "uvx (PyPI)",
              kind: "stdio",
              runtime: "uvx",
              package_type: "pypi",
              command: "uvx",
              args_template: ["markitdown-mcp"],
              env_template: {},
              url_template: null,
              headers_template: {},
              inputs: [],
            },
          ],
        },
        {
          id: "ac.alpha/demo",
          suggested_name: "alpha",
          title: "Alpha",
          description: "Official entry without stars",
          description_zh: null,
          category: "other",
          source: "official",
          version: "1.2.0",
          official_verified: true,
          stars: null,
          updated_at: "2026-12-12T08:00:00Z",
          website_url: null,
          repository_url: null,
          install_options: [
            {
              id: "remote:http:0",
              label: "Streamable HTTP",
              kind: "http",
              runtime: null,
              package_type: "remote",
              command: null,
              args_template: [],
              env_template: {},
              url_template: "https://alpha.example.com/mcp",
              headers_template: {},
              inputs: [],
            },
          ],
        },
      ],
      next_cursor: null,
      total_count: 3,
      available_runtimes: ["uvx"],
    };

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      if (cmd === "mcp_registry_get_settings") {
        return Promise.resolve({
          default_source: "github",
          custom_url: null,
          last_sync_targets: ["all"],
          detected_runtimes: ["uvx"],
        });
      }
      if (cmd === "mcp_registry_search") return Promise.resolve(mockPage);
      return Promise.resolve(undefined);
    });

    const { container } = renderConsole(true);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "浏览商店" }));
    });

    expect(screen.getByText("201.1k")).toBeTruthy();
    expect(screen.getByTitle("GitHub 热度：201,122 Stars")).toBeTruthy();
    expect(screen.getByText("8.8k")).toBeTruthy();
    expect(screen.getByText("2026-12-12")).toBeTruthy();

    const getOrder = () =>
      Array.from(container.querySelectorAll(".ext-card-name")).map((el) => el.textContent);

    // 默认保持服务端顺序
    expect(getOrder()).toEqual(["Context7", "MarkItDown", "Alpha"]);

    const sortSelect = screen.getByLabelText("排序方式");
    await act(async () => {
      fireEvent.change(sortSelect, { target: { value: "stars" } });
    });
    expect(getOrder()).toEqual(["MarkItDown", "Context7", "Alpha"]);

    await act(async () => {
      fireEvent.change(sortSelect, { target: { value: "recent" } });
    });
    expect(getOrder()).toEqual(["Alpha", "Context7", "MarkItDown"]);

    await act(async () => {
      fireEvent.change(sortSelect, { target: { value: "name" } });
    });
    expect(getOrder()).toEqual(["Alpha", "Context7", "MarkItDown"]);
  });

  it("supports collapsing and resizing bottom bench pane for narrow stacked layout", async () => {
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "get_cli_tools") {
        return Promise.resolve([
          { id: "tool-1", name: "zcode", path: "zcode", custom_args: [], custom_env: {}, is_agent: true },
        ]);
      }
      if (cmd === "get_templates") {
        return Promise.resolve([
          { id: "tpl-1", name: "ZCode Agent", cli_id: "tool-1", args: [], env: {}, env_var_ids: [], pwd: "" },
        ]);
      }
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "get_loom_home_dir") return Promise.resolve("~/.loom");
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "skills_overview") return Promise.resolve(mockSkills);
      if (cmd === "skill_hub_overview") return Promise.resolve(mockSkillHub);
      if (cmd === "mcp_registry_get_settings") {
        return Promise.resolve({
          default_source: "curated",
          custom_url: null,
          last_sync_targets: ["all"],
          detected_runtimes: [],
        });
      }
      return Promise.resolve(undefined);
    });

    const { container } = renderConsole(true);
    await act(async () => {});

    const leftPane = container.querySelector(".ext-pane-left") as HTMLElement;
    const shell = container.querySelector(".ext-console-shell") as HTMLElement;
    expect(leftPane).toBeTruthy();
    expect(leftPane.classList.contains("is-collapsed")).toBe(false);
    expect(container.querySelector(".ext-pane-resizer")).toBeNull();

    // 模板态可折叠/展开
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "折叠测试台" }));
    });
    expect(leftPane.classList.contains("is-collapsed")).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开测试台" }));
    });
    expect(leftPane.classList.contains("is-collapsed")).toBe(false);

    // 启动终端后：自动展开，显示分隔拖拽手柄，且折叠时保持 TerminalTab 挂载
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /ZCode Agent/ }));
    });
    expect(leftPane.classList.contains("is-terminal")).toBe(true);
    expect(screen.getByTestId("mock-terminal-tab")).toBeTruthy();

    const resizer = container.querySelector(".ext-pane-resizer") as HTMLElement;
    expect(resizer).toBeTruthy();

    vi.spyOn(shell, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      right: 600,
      bottom: 800,
      width: 600,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    await act(async () => {
      fireEvent.mouseDown(resizer);
      fireEvent(window, new MouseEvent("mousemove", { clientY: 320 }));
      fireEvent(window, new MouseEvent("mouseup"));
    });
    expect(shell.style.getPropertyValue("--ext-bottom-height")).toBe("60%");

    await act(async () => {
      fireEvent.doubleClick(resizer);
    });
    expect(shell.style.getPropertyValue("--ext-bottom-height")).toBe("44%");

    // 终端态折叠后仍保留 TerminalTab 实例（会话不断开），且隐藏分隔条
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "折叠测试台" }));
    });
    expect(leftPane.classList.contains("is-collapsed")).toBe(true);
    expect(container.querySelector(".ext-pane-resizer")).toBeNull();
    expect(screen.getByTestId("mock-terminal-tab")).toBeTruthy();
  });

  it("supports Plugin Hub bundling, per-plugin fanout sync, linkage badges, and two-mode deletion", async () => {
    const mockInvoke = setupDefaultInvoke();
    renderConsole(true);
    await act(async () => {});

    // MCP Hub 卡片上应显示所属插件 Badge
    expect(screen.getByText("插件: zcode-async")).toBeTruthy();

    // 切换到 Plugin 插件栏
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Plugin 插件" }));
    });
    expect(screen.getByText("zcode-async")).toBeTruthy();
    expect(screen.getByText("MCP: tavily")).toBeTruthy();
    expect(screen.getByText("Skill: my-skill")).toBeTruthy();

    // 单插件扇出同步
    const syncButtons = screen.getAllByRole("button", { name: "同步" });
    await act(async () => {
      fireEvent.click(syncButtons[syncButtons.length - 1]);
    });
    expect(mockInvoke).toHaveBeenCalledWith("plugin_hub_sync", {
      agent: null,
      plugin: "zcode-async",
      force: false,
    });

    // 新建插件组合：勾选 MCP + Skill 并保存
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建插件" }));
    });
    const nameInput = screen.getByPlaceholderText("zcode-async-dispatch");
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: "pack-two" } });
      fireEvent.click(screen.getByRole("button", { name: "other" }));
      fireEvent.click(screen.getByRole("button", { name: "my-skill" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("plugin_hub_upsert", {
      name: "pack-two",
      plugin: {
        description: null,
        version: null,
        mcps: ["other"],
        skills: ["my-skill"],
        enabled: true,
        targets: ["all"],
      },
    });

    // 点击删除插件，弹出双模式删除确认窗，验证彻底卸载参数
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "删除" }));
    });
    expect(screen.getByText("移除插件「zcode-async」")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "彻底卸载（含独占组件）" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("plugin_hub_delete", {
      name: "zcode-async",
      purgeExclusive: true,
    });
  });

  it("defaults Skill Hub to compact view and supports search, status filters, and enabled/disabled sorting", async () => {
    const mockInvoke = setupDefaultInvoke();
    const multiSkillHub = {
      hub_file: "~/.loom/skill-hub.json",
      ledger_file: "~/.loom/skill-ledger.json",
      skills_dir: "~/.loom/skills",
      skills: [
        {
          name: "alpha-disabled",
          dir_path: "~/.loom/skills/alpha-disabled",
          skill_md_path: "~/.loom/skills/alpha-disabled/SKILL.md",
          description: "Legacy workflow helper",
          version: "0.1.0",
          enabled: false,
          targets: ["all"],
          file_count: 1,
          states: [{ agent: "zcode", state: "clean", detail: "" }],
        },
        {
          name: "zeta-enabled",
          dir_path: "~/.loom/skills/zeta-enabled",
          skill_md_path: "~/.loom/skills/zeta-enabled/SKILL.md",
          description: "Active release automation",
          version: "1.2.0",
          enabled: true,
          targets: ["zcode"],
          file_count: 3,
          states: [{ agent: "zcode", state: "synced", detail: "" }],
        },
        {
          name: "beta-conflict",
          dir_path: "~/.loom/skills/beta-conflict",
          skill_md_path: "~/.loom/skills/beta-conflict/SKILL.md",
          description: "Needs manual conflict resolution",
          version: "0.9.0",
          enabled: true,
          targets: ["zcode"],
          file_count: 1,
          states: [{ agent: "zcode", state: "conflict", detail: "drifted" }],
        },
      ],
    };

    const origImpl = mockInvoke.getMockImplementation() as
      | ((cmd: string, args?: unknown) => Promise<unknown>)
      | undefined;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "skill_hub_overview") return Promise.resolve(multiSkillHub);
      return origImpl ? origImpl(cmd, args) : Promise.resolve(undefined);
    });

    const { container } = renderConsole(true);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skill 技能" }));
    });

    // 默认紧凑视图 + 默认启用优先排序（已启用的 beta-conflict、zeta-enabled 在前，停用的 alpha-disabled 在后）
    const getCardNames = () =>
      Array.from(container.querySelectorAll(".ext-item-card .ext-card-name")).map((el) => el.textContent);

    expect(container.querySelectorAll(".ext-item-card.is-compact").length).toBe(3);
    expect(screen.queryByText(/来源: ~\/\.loom\/skills\/zeta-enabled/)).toBeNull();
    expect(getCardNames()).toEqual(["beta-conflict", "zeta-enabled", "alpha-disabled"]);

    // 切换排序为「停用优先」，alpha-disabled 排到第一位
    const sortSelect = screen.getByLabelText("排序方式") as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(sortSelect, { target: { value: "disabled-first" } });
    });
    expect(getCardNames()).toEqual(["alpha-disabled", "beta-conflict", "zeta-enabled"]);

    // 点击单个紧凑行的展开按钮，原地展开全量扇出与源路径
    const expandBtns = screen.getAllByRole("button", { name: "展开详情" });
    await act(async () => {
      fireEvent.click(expandBtns[0]);
    });
    expect(screen.getByText(/来源: ~\/\.loom\/skills\/alpha-disabled/)).toBeTruthy();

    // 切换状态过滤胶囊「已停用」
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /已停用/ }));
    });
    expect(getCardNames()).toEqual(["alpha-disabled"]);

    // 切回「全部」，再用搜索框过滤关键字并测试空结果重置
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^全部/ }));
    });
    const searchInput = screen.getByPlaceholderText("搜索名称、描述、插件或路径 (Ctrl+F)");
    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "release" } });
    });
    expect(getCardNames()).toEqual(["zeta-enabled"]);

    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "non-existent-skill" } });
    });
    expect(screen.getByText("没有匹配当前筛选条件的 Skill（共 3 项）")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
    });
    expect(getCardNames()).toEqual(["alpha-disabled", "beta-conflict", "zeta-enabled"]);

    // 切换到「详情」视图模式，所有卡片取消紧凑态并直接显示完整路径
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "详情" }));
    });
    expect(container.querySelectorAll(".ext-item-card.is-compact").length).toBe(0);
    expect(screen.getByText(/来源: ~\/\.loom\/skills\/zeta-enabled/)).toBeTruthy();
  });

  it("supports custom Skill groups, group-level controls, modal assignment, and batch management", async () => {
    const mockInvoke = setupDefaultInvoke();
    const groupedSkillHub = {
      hub_file: "~/.loom/skill-hub.json",
      ledger_file: "~/.loom/skill-ledger.json",
      skills_dir: "~/.loom/skills",
      skills: [
        {
          name: "git-flow",
          dir_path: "~/.loom/skills/git-flow",
          skill_md_path: "~/.loom/skills/git-flow/SKILL.md",
          description: "Git branching rules",
          version: "1.0.0",
          enabled: true,
          targets: ["all"],
          group: "Workflow",
          file_count: 1,
          states: [{ agent: "zcode", state: "synced", detail: "" }],
        },
        {
          name: "solo-skill",
          dir_path: "~/.loom/skills/solo-skill",
          skill_md_path: "~/.loom/skills/solo-skill/SKILL.md",
          description: "Standalone helper",
          version: "0.2.0",
          enabled: true,
          targets: ["zcode"],
          group: null,
          file_count: 1,
          states: [{ agent: "zcode", state: "synced", detail: "" }],
        },
      ],
    };

    const origImpl = mockInvoke.getMockImplementation() as
      | ((cmd: string, args?: unknown) => Promise<unknown>)
      | undefined;
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "skill_hub_overview") return Promise.resolve(groupedSkillHub);
      if (cmd === "skill_hub_upsert") return Promise.resolve("~/.loom/skills/solo-skill/SKILL.md");
      if (cmd === "skill_hub_set_group") return Promise.resolve(1);
      if (cmd === "skill_hub_rename_group") return Promise.resolve(1);
      if (cmd === "skill_hub_set_enabled_batch") return Promise.resolve(1);
      return origImpl ? origImpl(cmd, args) : Promise.resolve(undefined);
    });

    const { container } = renderConsole(true);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skill 技能" }));
    });

    // 应渲染自定义分组与「未分组」区块
    expect(container.querySelectorAll(".ext-skill-group-section").length).toBe(2);
    expect(screen.getByRole("button", { name: "Workflow" })).toBeTruthy();

    // 整组停用
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "全部停用" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_set_enabled_batch", {
      names: ["git-flow"],
      enabled: false,
    });

    // 重命名分组
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    });
    const renameInput = container.querySelector(".ext-skill-group-rename-row input") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(renameInput, { target: { value: "Core" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_rename_group", {
      oldGroup: "Workflow",
      newGroup: "Core",
    });

    // 解散分组二次确认
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "解散分组" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认解散" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_rename_group", {
      oldGroup: "Workflow",
      newGroup: null,
    });

    // 打开未分组 Skill 的「配置目标」弹窗并设置分组
    const configButtons = screen.getAllByRole("button", { name: "配置目标" });
    await act(async () => {
      fireEvent.click(configButtons[1]);
    });
    const modalGroupInput = screen.getByPlaceholderText("输入或选择分组名，留空为未分组");
    await act(async () => {
      fireEvent.change(modalGroupInput, { target: { value: "Workflow" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_set_group", {
      names: ["solo-skill"],
      group: "Workflow",
    });

    // 批量管理模式：勾选后移入新分组
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("solo-skill"));
    });
    const batchGroupInput = screen.getByPlaceholderText("目标分组名...");
    await act(async () => {
      fireEvent.change(batchGroupInput, { target: { value: "Docs" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "移入分组" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("skill_hub_set_group", {
      names: ["solo-skill"],
      group: "Docs",
    });
  });

  it("switches to Secrets tab after Plugin, switches primary add button, and manages global secrets", async () => {
    const vars = [
      { id: "g-1", key: "TAVILY_API_KEY", value: "tvly-1234567890", description: "MCP: Tavily" },
    ];
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_global_env_vars") return Promise.resolve(vars);
      if (cmd === "create_global_env_var") {
        return Promise.resolve({ id: "g-2", key: "NEW_KEY", value: "val-999", description: "" });
      }
      if (cmd === "hub_overview") return Promise.resolve(mockHub);
      if (cmd === "mcp_overview") return Promise.resolve(mockMcp);
      if (cmd === "skills_overview") return Promise.resolve([]);
      if (cmd === "skill_hub_overview") return Promise.resolve({ skills: [], hub_file: "", ledger_file: "" });
      if (cmd === "plugin_hub_overview") return Promise.resolve({ plugins: [], hub_file: "", ledger_file: "" });
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "mcp_registry_get_settings") return Promise.resolve({ feeds: [], allow_http: false });
      return Promise.resolve(null);
    });

    renderConsole(true);
    await act(async () => {});

    // Tab 应位于 Plugin 插件之后且文案为「密钥」
    const pluginBtn = screen.getByRole("button", { name: "Plugin 插件" });
    const secretsBtn = screen.getByRole("button", { name: "密钥" });
    expect(pluginBtn.nextElementSibling).toBe(secretsBtn);

    await act(async () => {
      fireEvent.click(secretsBtn);
    });

    expect(screen.getByText("全局密钥库")).toBeTruthy();
    expect(screen.getByText("TAVILY_API_KEY")).toBeTruthy();
    expect(screen.getByText("tvl••••90")).toBeTruthy();
    expect(screen.queryByText("tvly-1234567890")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新增密钥" }));
    });
    expect(screen.getByText("新增全局密钥")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("键名"), { target: { value: "NEW_KEY" } });
    fireEvent.change(screen.getByLabelText("密钥值"), { target: { value: "val-999" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });

    expect(mockInvoke).toHaveBeenCalledWith("create_global_env_var", {
      key: "NEW_KEY",
      value: "val-999",
      description: "",
    });
  });
});
