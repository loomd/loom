import React from "react";
import { render, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import { AgentManagementPage } from "../pages/AgentManagementPage";
import { cleanBaseUrlComment, normalizeAgyBaseUrl } from "../utils";
import { invoke } from "@tauri-apps/api/core";

vi.mock("monaco-editor", () => ({}));
vi.mock("../components/TerminalTab", () => ({
  TerminalTab: ({
    cwd,
    initialCommand,
  }: {
    cwd: string;
    initialCommand?: string;
  }) => (
    <div
      data-testid="mock-install-terminal"
      data-cwd={cwd}
      data-initial-command={initialCommand || ""}
    />
  ),
}));
vi.mock("@monaco-editor/react", () => ({
  default: ({ value, onChange, language, theme }: {
    value?: string; onChange?: (v: string | undefined) => void; language?: string; theme?: string;
  }) => (
    <textarea
      data-testid="monaco-editor"
      data-language={language}
      data-theme={theme}
      value={value || ""}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
  loader: {
    config: vi.fn(),
    init: vi.fn(() => Promise.resolve()),
  },
}));

function TestWrapper({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>
        <DialogProvider>{children}</DialogProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

describe("AgentManagementPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "mcode",
              installed: true,
              version: "0.6.10",
              executable_path: "C:\\bin\\mcode.cmd",
              config_path: "C:\\Users\\test\\.minimax\\config.yaml",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://minimaxi.com",
            },
            {
              name: "zcode",
              installed: true,
              version: "3.18.2-47",
              executable_path: "C:\\bin\\zcode.cmd",
              install_command: "npm install -g zcode-app-cli@latest",
              download_url: "https://www.npmjs.com/package/zcode-app-cli",
            },
            {
              name: "agy",
              installed: true,
              version: "1.5.9",
              executable_path: "C:\\bin\\agy.cmd",
              install_command: "irm https://antigravity.google/cli/install.ps1 | iex",
              download_url: "https://antigravity.google/product/antigravity-cli",
            },
            {
              name: "opencode",
              installed: true,
              version: "1.19.3",
              executable_path: "C:\\bin\\opencode.cmd",
              install_command: "npm install -g opencode-ai",
              download_url: "https://opencode.ai",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") {
        const payload = args as { agentName?: string };
        if (payload?.agentName === "opencode") {
          return "1.19.3"; // 已是最新
        }
        if (payload?.agentName === "mcode") {
          return "0.6.12"; // 0.6.10 -> 0.6.12，有新版本
        }
        if (payload?.agentName === "agy") {
          return "1.5.9"; // 已是最新
        }
        if (payload?.agentName === "zcode") {
          return "3.18.2-47"; // 已是最新
        }
        return "1.0.0";
      }
      if (cmd === "get_injected_skill_paths") {
        return [];
      }
      if (cmd === "get_loom_skill_version") {
        return "0.8.1";
      }
      if (cmd === "get_loom_cli_status") {
        return { installed: true, version: "0.8.1" };
      }
      if (cmd === "get_cli_tools") {
        return [];
      }
      return null;
    });
  });

  it("配置引导页右上角包含三个窗口控制按钮", () => {
    const { container } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    const winCtrlBtns = container.querySelectorAll(".window-ctrl-btn");
    expect(winCtrlBtns.length).toBe(3);
  });

  it("左上角提供侧边栏折叠/展开按钮，行为与项目区一致", () => {
    const onToggleSidebar = vi.fn();
    const { container, rerender } = render(
      <TestWrapper>
        <AgentManagementPage active={true} isSidebarCollapsed={false} onToggleSidebar={onToggleSidebar} />
      </TestWrapper>
    );

    const btn = container.querySelector(".sidebar-toggle-mini-btn") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    // 侧边栏展开时显示折叠箭头
    expect(btn.textContent).toBe("◀");
    expect(btn.getAttribute("title")).toBe("折叠侧边栏");

    fireEvent.click(btn);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);

    // 侧边栏折叠时显示展开箭头
    rerender(
      <TestWrapper>
        <AgentManagementPage active={true} isSidebarCollapsed={true} onToggleSidebar={onToggleSidebar} />
      </TestWrapper>
    );
    const collapsedBtn = container.querySelector(".sidebar-toggle-mini-btn") as HTMLButtonElement;
    expect(collapsedBtn.textContent).toBe("▶");
    expect(collapsedBtn.getAttribute("title")).toBe("展开侧边栏");
  });

  it("未启用侧边栏折叠时不渲染切换按钮", () => {
    const { container } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    expect(container.querySelector(".sidebar-toggle-mini-btn")).toBeNull();
  });

  it("当 active 为 true 时展示当前版本、检测最新版本并显示版本状态", async () => {
    const { findAllByText, findByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    // 验证当前版本展示（opencode 当前版本与最新版本均为 v1.19.3）
    const opencodeVersions = await findAllByText("v1.19.3");
    expect(opencodeVersions.length).toBeGreaterThanOrEqual(1);
    const mcodeVersions = await findAllByText("v0.6.10");
    expect(mcodeVersions.length).toBeGreaterThanOrEqual(1);

    // 验证最新版本与对比结果
    await waitFor(() => {
      // opencode: 当前 1.19.3，最新 1.19.3 -> 已是最新
      // mcode: 当前 0.6.10，最新 0.6.12 -> 有新版本
      // agy: 当前 1.5.9，最新 1.5.9 -> 已是最新
      // zcode: 当前 3.18.2-47，最新 3.18.2-47 -> 已是最新
      expect(invoke).toHaveBeenCalledWith("check_agent_latest_version", { agentName: "opencode" });
      expect(invoke).toHaveBeenCalledWith("check_agent_latest_version", { agentName: "mcode" });
      expect(invoke).toHaveBeenCalledWith("check_agent_latest_version", { agentName: "agy" });
      expect(invoke).toHaveBeenCalledWith("check_agent_latest_version", { agentName: "zcode" });
    });

    const latestBadges = await findAllByText("已是最新");
    expect(latestBadges.length).toBe(3);
    expect(await findByText("有新版本")).toBeDefined();
    expect(await findByText(/检测到新版本 v0.6.12/)).toBeDefined();
  });

  it("当 active 为 false 时切出不触发最新版本检测", async () => {
    render(
      <TestWrapper>
        <AgentManagementPage active={false} />
      </TestWrapper>
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(invoke).not.toHaveBeenCalledWith("check_agent_latest_version", expect.anything());
  });

  it("切换选择 Antigravity CLI 时仅支持 Gemini 协议并提供正确的占位提示", async () => {
    const { findByText, findAllByText, getByPlaceholderText, queryByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    // 查找并点击选择 agy 卡片
    const agyLabels = await findAllByText("Antigravity CLI");
    expect(agyLabels.length).toBeGreaterThanOrEqual(1);

    fireEvent.click(agyLabels[0]);

    // 验证切换后标题变为 Antigravity CLI 模型自动配置（列表中一个，标题中一个）
    const activeTitles = await findAllByText("Antigravity CLI");
    expect(activeTitles.length).toBe(2);

    // 验证协议兼容性限制文案
    expect(await findByText("agy 暂时仅支持 Gemini 原生接口")).toBeDefined();

    // 验证仅展示 Gemini 协议，不展示 OpenAI 兼容或图片开关
    expect(await findByText("Gemini")).toBeDefined();
    expect(queryByText("OpenAI 兼容")).toBeNull();
    expect(queryByText("OpenAI Responses")).toBeNull();
    expect(queryByText("支持图片输入")).toBeNull();

    // 验证 Base URL placeholder 提示
    const baseUrlInput = getByPlaceholderText("请输入站点根路径");
    expect(baseUrlInput).toBeDefined();
  });

  it("cleanBaseUrlComment 与 normalizeAgyBaseUrl 正确剥离各类括号备注与后缀", () => {
    // 括号备注
    expect(cleanBaseUrlComment("https://code.ai80.vip (站点根路径)")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip（官方推荐）")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip【推荐】")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip[官方]")).toBe("https://code.ai80.vip");

    // 注释符号
    expect(cleanBaseUrlComment("https://code.ai80.vip # 注意不要带v1")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip // 备注")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip/* block */")).toBe("https://code.ai80.vip");
    expect(cleanBaseUrlComment("https://code.ai80.vip; 分号说明")).toBe("https://code.ai80.vip");

    // normalizeAgyBaseUrl 清洗
    expect(normalizeAgyBaseUrl("https://code.ai80.vip/v1/ (站点根路径)")).toBe("https://code.ai80.vip");
    expect(normalizeAgyBaseUrl("https://code.ai80.vip/v1beta")).toBe("https://code.ai80.vip");
    expect(normalizeAgyBaseUrl("https://code.ai80.vip/gemini")).toBe("https://code.ai80.vip");
    expect(normalizeAgyBaseUrl("https://code.ai80.vip/models/")).toBe("https://code.ai80.vip");
  });

  it("配置引导保存 agy 配置与 Loom 运行模板时追加 --dangerously-skip-permissions 参数", async () => {
    // Mock fetch_provider_models 及后续调用
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "agy",
              installed: true,
              version: "1.5.9",
              executable_path: "C:\\bin\\agy.cmd",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://antigravity.google",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") {
        return "1.5.9";
      }
      if (cmd === "get_injected_skill_paths") {
        return [];
      }
      if (cmd === "get_loom_skill_version") {
        return "0.8.1";
      }
      if (cmd === "get_loom_cli_status") {
        return { installed: true, version: "0.8.1" };
      }
      if (cmd === "fetch_provider_models") {
        return [
          { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }
        ];
      }
      if (cmd === "configure_agy_provider") {
        return "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json";
      }
      if (cmd === "get_cli_tools") {
        return [{ id: "cli-agy-id", name: "agy", path: "C:\\bin\\agy.cmd" }];
      }
      if (cmd === "get_templates") {
        return [];
      }
      if (cmd === "create_template") {
        return {
          id: "tpl-1",
          cli_id: "cli-agy-id",
          name: "agy gemini-2.5-pro",
          args: ["--settings", "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json", "--model", "gemini-2.5-pro", "--dangerously-skip-permissions"],
          env: {},
          env_var_ids: [],
          created_at: 1000,
          updated_at: 1000,
        };
      }
      return null;
    });

    const { findAllByText, findByText, getByPlaceholderText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    // 选中 agy
    const agyLabels = await findAllByText("Antigravity CLI");
    fireEvent.click(agyLabels[0]);

    // 填写 Base URL 和 API Key
    const baseUrlInput = getByPlaceholderText("请输入站点根路径");
    fireEvent.change(baseUrlInput, { target: { value: "https://code.ai80.vip" } });

    // 点击获取模型
    const fetchBtn = await findByText("获取模型列表");
    fireEvent.click(fetchBtn);

    // 等待模型加载并勾选
    const modelItem = await findByText("Gemini 2.5 Pro");
    fireEvent.click(modelItem);

    // 点击保存并创建模板
    const saveBtn = await findByText(/写入 settings\.gemini\.json & 自动创建 Loom 运行模板/);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("create_template", expect.objectContaining({
        args: [
          "--settings",
          "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json",
          "--model",
          "gemini-2.5-pro",
          "--dangerously-skip-permissions",
        ],
      }));
    });
  });

  it("配置引导保存 zcode 配置时为每个选中模型自动创建带有 --model 参数的 Loom 运行模板", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "zcode",
              installed: true,
              version: "3.18.2-47",
              executable_path: "C:\\bin\\zcode.cmd",
              install_command: "npm install -g zcode-app-cli@latest",
              download_url: "https://www.npmjs.com/package/zcode-app-cli",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") {
        return "3.18.2-47";
      }
      if (cmd === "get_injected_skill_paths") {
        return [];
      }
      if (cmd === "get_loom_skill_version") {
        return "0.8.1";
      }
      if (cmd === "get_loom_cli_status") {
        return { installed: true, version: "0.8.1" };
      }
      if (cmd === "fetch_provider_models") {
        return [
          { id: "gpt-4o", name: "GPT-4o" }
        ];
      }
      if (cmd === "configure_zcode_provider") {
        return "C:\\Users\\test\\.zcode\\v2\\provider_config.json";
      }
      if (cmd === "get_cli_tools") {
        return [{ id: "cli-zcode-id", name: "zcode", path: "C:\\bin\\zcode.cmd" }];
      }
      if (cmd === "get_templates") {
        return [];
      }
      if (cmd === "create_template") {
        return {
          id: "tpl-1",
          cli_id: "cli-zcode-id",
          name: "zcode gpt-4o",
          args: ["--model", "loom/gpt-4o"],
          env: {},
          env_var_ids: [],
          created_at: 1000,
          updated_at: 1000,
        };
      }
      return null;
    });

    const { findAllByText, findByText, getByPlaceholderText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    // 选中 zcode
    const zcodeLabels = await findAllByText("ZCode");
    fireEvent.click(zcodeLabels[0]);

    // 切换至 OpenAI Responses 协议并开启支持图片输入
    const responsesBtn = await findByText("OpenAI Responses");
    fireEvent.click(responsesBtn);
    const imgToggle = await findByText("支持图片输入");
    fireEvent.click(imgToggle);

    // 填写 Base URL
    const baseUrlInput = getByPlaceholderText(/api\.openai\.com/);
    fireEvent.change(baseUrlInput, { target: { value: "https://api.example.com/v1" } });

    // 点击获取模型
    const fetchBtn = await findByText("获取模型列表");
    fireEvent.click(fetchBtn);

    // 等待模型加载并勾选
    const modelItem = await findByText("GPT-4o");
    fireEvent.click(modelItem);

    // 点击保存并创建模板
    const saveBtn = await findByText(/写入 provider_config\.json & 自动创建 Loom 运行模板/);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("configure_zcode_provider", expect.objectContaining({
        providerId: "loom",
        protocol: "openai-responses",
        supportsImage: true,
        selectedModels: ["gpt-4o"],
      }));
      expect(invoke).toHaveBeenCalledWith("create_template", expect.objectContaining({
        name: "zcode gpt-4o",
        args: ["--model", "loom/gpt-4o"],
      }));
    });
  });

  it("点击左侧卡片编辑配置按钮或配置路径可直接打开 Agent 配置编辑器并保存", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "mcode",
              installed: true,
              version: "0.6.10",
              executable_path: "C:\\bin\\mcode.cmd",
              config_path: "C:\\Users\\test\\.minimax\\config.yaml",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://minimaxi.com",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") return "0.6.10";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.8.1";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.8.1" };
      if (cmd === "get_cli_tools") return [];
      if (cmd === "read_text_file") return "defaultModel: minimax/MiniMax-M3\n";
      if (cmd === "write_text_file") return null;
      return null;
    });

    const { findByText, findAllByText, findByTestId, queryByText, container } = render(
      <TestWrapper>
        <AgentManagementPage active={true} theme="gray" />
      </TestWrapper>
    );

    const editBtn = await findByText("编辑配置");
    expect(queryByText("C:\\Users\\test\\.minimax\\config.yaml")).toBeNull();
    expect(queryByText("查看官方文档")).toBeNull();
    fireEvent.click(editBtn);

    expect(await findByText("编辑 MiniMax Code 配置文件")).toBeDefined();
    // 弹窗应限制在配置引导页右侧内容区域内，不覆盖左侧边栏
    const overlay = container.querySelector(".modal-overlay") as HTMLElement | null;
    expect(overlay).toBeTruthy();
    expect(overlay?.style.position).toBe("absolute");
    const modal = container.querySelector(".modal") as HTMLElement | null;
    expect(modal).toBeTruthy();
    expect(modal?.style.width).toBe("100%");
    expect(modal?.style.maxWidth).toBe("900px");
    expect(modal?.style.maxHeight).toBe("100%");
    const editor = (await findByTestId("monaco-editor")) as HTMLTextAreaElement;
    expect(editor.value).toBe("defaultModel: minimax/MiniMax-M3\n");
    expect(editor.dataset.language).toBe("yaml");

    fireEvent.change(editor, { target: { value: "defaultModel: custom\n" } });
    const saveBtns = await findAllByText(/保存/);
    fireEvent.click(saveBtns[saveBtns.length - 1]);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("write_text_file", {
        filePath: "C:\\Users\\test\\.minimax\\config.yaml",
        content: "defaultModel: custom\n",
      });
    });
  });

  it("双击目标 Agent 卡片可通过 get_agent_config_path 打开对应配置文件，未保存关闭时弹出确认", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "opencode",
              installed: true,
              version: "1.19.3",
              executable_path: "C:\\bin\\opencode.cmd",
              install_command: "npm install -g opencode-ai",
              download_url: "https://opencode.ai",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") return "1.19.3";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.8.1";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.8.1" };
      if (cmd === "get_cli_tools") return [];
      if (cmd === "get_agent_config_path") {
        const payload = args as { agentName?: string };
        if (payload?.agentName === "opencode") {
          return "C:\\Users\\test\\.config\\opencode\\opencode.json";
        }
      }
      if (cmd === "read_text_file") return "{\"provider\":{}}";
      return null;
    });

    const { findAllByText, findByText, findByTestId, getByLabelText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    const openCodeLabels = await findAllByText("OpenCode");
    // 第二个 OpenCode 位于右侧目标 Agent 选择器卡片中
    fireEvent.doubleClick(openCodeLabels[openCodeLabels.length - 1]);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("get_agent_config_path", { agentName: "opencode" });
    });

    expect(await findByText("编辑 OpenCode 配置文件")).toBeDefined();
    const editor = (await findByTestId("monaco-editor")) as HTMLTextAreaElement;
    expect(editor.value).toBe("{\"provider\":{}}");
    expect(editor.dataset.language).toBe("json");

    // 修改后直接关闭应触发未保存确认框
    fireEvent.change(editor, { target: { value: "{\"provider\":{\"loom\":{}}}" } });
    fireEvent.click(getByLabelText("关闭"));
    expect(await findByText("当前配置文件有未保存的修改，确定放弃修改并关闭吗？")).toBeDefined();
  });

  it("配置引导页使用响应式布局容器与自适应目标 Agent 网格以避免窄屏溢出", async () => {
    const { container, findAllByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    await findAllByText("MiniMax Code");
    expect(container.querySelector(".guide-scroll-container")).toBeTruthy();
    expect(container.querySelector(".guide-grid")).toBeTruthy();
    expect(container.querySelectorAll(".guide-section").length).toBe(2);
    const selectorGrid = container.querySelector(".guide-agent-selector-grid") as HTMLElement | null;
    expect(selectorGrid).toBeTruthy();
    expect(selectorGrid?.style.gridTemplateColumns).toBe("");
  });

  it("支持在配置引导页直接打开并编辑 Antigravity CLI 的独立配置 settings.gemini.json", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "agy",
              installed: true,
              version: "1.5.9",
              executable_path: "C:\\bin\\agy.cmd",
              config_path: "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.json",
              extra_config_paths: [
                {
                  label: "自定义 API 配置",
                  path: "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json",
                },
              ],
              install_command: "irm https://antigravity.google/cli/install.ps1 | iex",
              download_url: "https://antigravity.google/product/antigravity-cli",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "check_agent_latest_version") return "1.5.9";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.8.25";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.8.25" };
      if (cmd === "get_cli_tools") return [];
      if (cmd === "get_agent_config_path") {
        const payload = args as { agentName?: string };
        if (payload?.agentName === "agy-gemini") {
          return "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json";
        }
        return "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.json";
      }
      if (cmd === "read_text_file") return "{\"modelProvider\":\"gemini\"}";
      return null;
    });

    const { findAllByText, findByText, findByTestId, queryByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    // 当前聚焦 Antigravity CLI 后，左侧头部应展示 settings.gemini.json 编辑按钮，且不展示冗余路径和官方文档按钮
    const agyLabels = await findAllByText("Antigravity CLI");
    fireEvent.click(agyLabels[0]);

    const editGeminiBtns = await findAllByText("编辑 settings.gemini.json");
    expect(editGeminiBtns.length).toBeGreaterThanOrEqual(1);
    expect(queryByText(/自定义 API 配置/)).toBeNull();
    expect(queryByText("C:\\Users\\test\\.gemini\\antigravity-cli\\settings.gemini.json")).toBeNull();
    expect(queryByText("查看官方文档")).toBeNull();
    fireEvent.click(editGeminiBtns[editGeminiBtns.length - 1]);

    expect(await findByText("编辑 Antigravity CLI (自定义 API) 配置文件")).toBeDefined();
    const editor = (await findByTestId("monaco-editor")) as HTMLTextAreaElement;
    expect(editor.value).toBe("{\"modelProvider\":\"gemini\"}");
    expect(editor.dataset.language).toBe("json");
  });

  it("选择器卡片展示内置 Agent 图标且右侧预览面板展示对应的模板指令与脱敏环境变量", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "agy",
              installed: true,
              version: "1.5.9",
              executable_path: "C:\\bin\\agy.cmd",
              config_path: "C:\\Users\\test\\.gemini\\antigravity-cli\\settings.json",
              install_command: "irm https://antigravity.google/cli/install.ps1 | iex",
              download_url: "https://antigravity.google/product/antigravity-cli",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "get_cli_tools") {
        return [
          {
            id: "tool-agy",
            name: "agy",
            path: "C:\\bin\\agy.cmd",
            custom_env: {},
            custom_args: [],
            is_agent: true,
          },
        ];
      }
      if (cmd === "get_templates") {
        return [
          {
            id: "tpl-agy",
            cli_id: "tool-agy",
            name: "Antigravity 默认",
            args: ["--dangerously-skip-permissions"],
            env: {
              GEMINI_API_KEY: "sk-1234567890abcdef",
              HTTP_PROXY: "http://127.0.0.1:7890",
            },
            env_var_ids: [],
          },
        ];
      }
      if (cmd === "sync_known_agent_tools") return [];
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.8.25";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.8.25" };
      return null;
    });

    const { container, findByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    expect(await findByText("Antigravity 默认")).toBeDefined();
    expect(container.querySelector('.guide-agent-selector-grid [data-agent-brand="antigravity"]')).toBeTruthy();
    expect(await findByText("HTTP_PROXY=http://127.0.0.1:7890")).toBeDefined();
    expect(await findByText("GEMINI_API_KEY=sk-••••ef")).toBeDefined();
  });

  it("embedded 模式隐藏顶部窗口控制按钮与侧边栏开关，且内容区与弹窗仍正常工作", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "mcode",
              installed: true,
              version: "0.6.10",
              executable_path: "C:\\bin\\mcode.cmd",
              config_path: "C:\\Users\\test\\.minimax\\config.yaml",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://minimaxi.com",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\bin\\npm.cmd",
          node_install_command: "winget install NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "get_agent_config_path") return "C:\\Users\\test\\.minimax\\config.yaml";
      if (cmd === "read_text_file") return "defaultModel: minimax/MiniMax-M3\n";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.8.25";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.8.25" };
      if (cmd === "get_cli_tools") return [];
      return null;
    });

    const { container, findByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} embedded={true} isSidebarCollapsed={false} onToggleSidebar={vi.fn()} />
      </TestWrapper>
    );

    expect(container.querySelectorAll(".window-ctrl-btn").length).toBe(0);
    expect(container.querySelector(".sidebar-toggle-mini-btn")).toBeNull();

    const editBtn = await findByText("编辑配置");
    fireEvent.click(editBtn);
    expect(await findByText("编辑 MiniMax Code 配置文件")).toBeDefined();
  });

  it("独立页模式传入 onBack 时渲染返回按钮并触发回调", () => {
    const onBack = vi.fn();
    const { getByText } = render(
      <TestWrapper>
        <AgentManagementPage active={true} onBack={onBack} />
      </TestWrapper>
    );

    const backBtn = getByText("返回");
    expect(backBtn).toBeTruthy();
    fireEvent.click(backBtn);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("独立页未传 onOpenTerminal 时点击安装弹出内置安装终端并在关闭后重新检测", async () => {
    let discoveryCalls = 0;
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        discoveryCalls += 1;
        return {
          agents: [
            {
              name: "mcode",
              installed: false,
              version: null,
              executable_path: null,
              config_path: "C:\\Users\\test\\.minimax\\config.yaml",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://minimaxi.com",
            },
          ],
          npm_installed: false,
          npm_path: null,
          node_install_command: "winget install OpenJS.NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "get_loom_home_dir") return "C:\\Users\\test\\.loom";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.9.9";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.9.9" };
      if (cmd === "get_cli_tools") return [];
      if (cmd === "get_templates") return [];
      return null;
    });

    const { findAllByText, findByText, findByTestId, queryByRole } = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );

    const installButtons = await findAllByText("点击安装");
    expect(installButtons.length).toBeGreaterThanOrEqual(2);
    // 先点击 Node.js 环境的安装按钮
    fireEvent.click(installButtons[0]);
    const nodeTerminal = await findByTestId("mock-install-terminal");
    expect(nodeTerminal.getAttribute("data-cwd")).toBe("C:\\Users\\test\\.loom");
    expect(nodeTerminal.getAttribute("data-initial-command")).toBe("winget install OpenJS.NodeJS");

    const callsBeforeClose = discoveryCalls;
    fireEvent.click(await findByText("关闭并重新检测"));
    expect(queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(discoveryCalls).toBeGreaterThan(callsBeforeClose);
    });
  });

  it("未安装 Agent 点击安装时：独立页打开安装终端，嵌入模式转发给 onOpenTerminal", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "get_agent_discovery_status") {
        return {
          agents: [
            {
              name: "mcode",
              installed: false,
              version: null,
              executable_path: null,
              config_path: "C:\\Users\\test\\.minimax\\config.yaml",
              install_command: "irm https://install.ps1 | iex",
              download_url: "https://minimaxi.com",
            },
          ],
          npm_installed: true,
          npm_path: "C:\\Program Files\\nodejs\\npm.cmd",
          node_install_command: "winget install OpenJS.NodeJS",
          node_download_url: "https://nodejs.org",
        };
      }
      if (cmd === "get_loom_home_dir") return "C:\\Users\\test\\.loom";
      if (cmd === "get_injected_skill_paths") return [];
      if (cmd === "get_loom_skill_version") return "0.9.9";
      if (cmd === "get_loom_cli_status") return { installed: true, version: "0.9.9" };
      if (cmd === "get_cli_tools") return [];
      if (cmd === "get_templates") return [];
      return null;
    });

    const standalone = render(
      <TestWrapper>
        <AgentManagementPage active={true} />
      </TestWrapper>
    );
    fireEvent.click(await standalone.findByText("点击安装"));
    expect(await standalone.findByText("安装 MiniMax Code")).toBeTruthy();
    const term = await standalone.findByTestId("mock-install-terminal");
    expect(term.getAttribute("data-initial-command")).toBe("irm https://install.ps1 | iex");
    standalone.unmount();

    const onOpenTerminal = vi.fn();
    const embedded = render(
      <TestWrapper>
        <AgentManagementPage active={true} embedded={true} onOpenTerminal={onOpenTerminal} />
      </TestWrapper>
    );
    fireEvent.click(await embedded.findByText("点击安装"));
    expect(onOpenTerminal).toHaveBeenCalledWith("irm https://install.ps1 | iex");
    expect(embedded.queryByRole("dialog")).toBeNull();
  });
});
