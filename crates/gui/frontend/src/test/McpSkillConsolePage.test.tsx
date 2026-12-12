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
    if (cmd === "hub_sync") return Promise.resolve({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
    if (cmd === "skill_hub_sync") return Promise.resolve({ actions: [], written: 1, removed: 0, skipped: 0, failed: 0 });
    if (cmd === "mcp_upsert_entry") return Promise.resolve("~/.zcode/cli/setting.json");
    return Promise.resolve(undefined);
  });
  return mockInvoke;
}

describe("McpSkillConsolePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.clear();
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
});
