import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import ProjectWorkspace from "../pages/ProjectWorkspace";
import type { Project } from "../types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "get_cli_tools") return Promise.resolve([]);
    if (cmd === "get_templates") return Promise.resolve([]);
    if (cmd === "get_global_env_vars") return Promise.resolve([]);
    if (cmd === "list_project_files") return Promise.resolve([]);
    if (cmd === "get_project_terminals") return Promise.resolve([]);
    if (cmd === "get_restore_terminals") return Promise.resolve(false);
    if (cmd === "get_project_layout") return Promise.resolve(null);
    if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0 });
    return Promise.resolve(null);
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    isMaximized: vi.fn(() => Promise.resolve(false)),
    onResized: vi.fn(() => Promise.resolve(() => {})),
  }),
}));

vi.mock("../components/TerminalPanel", () => ({
  TerminalPanel: ({
    terminals,
    splitGroup,
    renderCustomPane,
  }: {
    terminals: Array<{ id: string; type: string }>;
    splitGroup?: { root?: unknown } | null;
    renderCustomPane?: (tab: { id: string; type: string }, visible: boolean, isFocused: boolean) => React.ReactNode;
  }) => {
    const slottedIds = new Set<string>();
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const n = node as { type?: string; tabId?: string | null; children?: unknown[] };
      if (n.type === "leaf" && n.tabId) slottedIds.add(n.tabId);
      if (Array.isArray(n.children)) n.children.forEach(walk);
    };
    if (splitGroup?.root) walk(splitGroup.root);
    return (
      <div
        data-testid="terminal-panel"
        data-count={terminals.filter((t) => t.type === "terminal").length}
      >
        {terminals.map((tab) => (
          <div key={tab.id} style={{ display: splitGroup && slottedIds.has(tab.id) ? "flex" : "none" }}>
            {renderCustomPane?.(tab, Boolean(splitGroup) && slottedIds.has(tab.id), slottedIds.has(tab.id))}
          </div>
        ))}
      </div>
    );
  },
}));

vi.mock("../components/FileExplorerPanel", () => ({
  FileExplorerPanel: () => <div data-testid="file-explorer-panel" />,
}));

vi.mock("../components/GitStatusBar", () => ({
  GitStatusBar: () => <div data-testid="git-status-bar" />,
}));

vi.mock("../components/WindowControlButtons", () => ({
  default: () => <div data-testid="window-ctrl-buttons" />,
}));

vi.mock("../pages/AgentManagementPage", () => ({
  AgentManagementPage: ({
    embedded,
    active,
    onOpenTerminal,
  }: {
    embedded?: boolean;
    active?: boolean;
    onOpenTerminal?: (cmd: string) => void;
  }) => (
    <div
      data-testid="embedded-agent-management"
      data-embedded={String(!!embedded)}
      data-active={String(!!active)}
    >
      <button type="button" onClick={() => onOpenTerminal?.("npm install -g opencode-ai")}>
        trigger-install-cmd
      </button>
    </div>
  ),
}));

const mockProject: Project = {
  id: "proj-1",
  name: "loom",
  root_path: "D:\\Develop\\loom",
  env_profiles: {},
  quick_commands: [],
};

function renderWorkspace() {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <DialogProvider>
          <ProjectWorkspace
            project={mockProject}
            isVisible={true}
            onUnregisterProject={vi.fn()}
          />
        </DialogProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

describe("ProjectWorkspace 模型配置派生入口与单例 Tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("在派生列表中将模型配置放在空白终端下方、技能管理上方，点击打开单例 Tab 且关闭后卸载", async () => {
    const { container } = renderWorkspace();
    await act(async () => {});

    const templatesSection = container.querySelector('[data-tour-target="templates-section"]') as HTMLElement;
    expect(templatesSection).toBeTruthy();

    const launcherButtons = Array.from(templatesSection.querySelectorAll("button")).map((b) =>
      b.textContent?.trim()
    );
    const blankIdx = launcherButtons.indexOf("空白终端");
    const modelConfigIdx = launcherButtons.indexOf("Agent 配置");
    const skillsIdx = launcherButtons.indexOf("技能管理");

    expect(blankIdx).toBeGreaterThanOrEqual(0);
    expect(modelConfigIdx).toBe(blankIdx + 1);
    expect(skillsIdx).toBe(modelConfigIdx + 1);

    // 初始未打开 Agent 配置 Tab 时不挂载 AgentManagementPage
    expect(screen.queryByTestId("embedded-agent-management")).toBeNull();

    // 点击派生列表中的“Agent 配置”
    const modelConfigLauncherBtn = templatesSection.querySelectorAll("button")[modelConfigIdx];
    fireEvent.click(modelConfigLauncherBtn);

    const agentPage = await screen.findByTestId("embedded-agent-management");
    expect(agentPage.getAttribute("data-embedded")).toBe("true");
    expect(agentPage.getAttribute("data-active")).toBe("true");

    // 顶部 Tab 栏应存在 1 个“Agent 配置”Tab
    const tabItems = Array.from(container.querySelectorAll(".workspace-tab-item"));
    const modelConfigTabs = tabItems.filter((el) => el.textContent?.includes("Agent 配置"));
    expect(modelConfigTabs.length).toBe(1);
    expect(modelConfigTabs[0].classList.contains("active")).toBe(true);
    const titleSpan = Array.from(modelConfigTabs[0].querySelectorAll("span")).find(
      (el) => el.textContent === "Agent 配置"
    );
    expect(titleSpan?.style.maxWidth).toBe("none");

    // 切回概览后再点“Agent 配置”，应复用同一 Tab 而非新建第二个
    const overviewTab = tabItems.find((el) => el.textContent?.includes("概览"))!;
    fireEvent.click(overviewTab);
    expect(agentPage.getAttribute("data-active")).toBe("false");

    fireEvent.click(modelConfigLauncherBtn);
    const tabsAfterSecondClick = Array.from(container.querySelectorAll(".workspace-tab-item")).filter(
      (el) => el.textContent?.includes("Agent 配置")
    );
    expect(tabsAfterSecondClick.length).toBe(1);
    expect(tabsAfterSecondClick[0].classList.contains("active")).toBe(true);
    expect(agentPage.getAttribute("data-active")).toBe("true");

    // 通过 Agent 配置页触发安装命令，应在当前项目中新建终端
    fireEvent.click(screen.getByText("trigger-install-cmd"));
    expect(screen.getByTestId("terminal-panel").getAttribute("data-count")).toBe("1");

    // 关闭 Agent 配置 Tab 后，AgentManagementPage 应卸载
    const currentModelConfigTab = Array.from(container.querySelectorAll(".workspace-tab-item")).find(
      (el) => el.textContent?.includes("Agent 配置")
    )!;
    const closeBtn = currentModelConfigTab.querySelector(".tab-close-icon")!;
    fireEvent.click(closeBtn);

    expect(screen.queryByTestId("embedded-agent-management")).toBeNull();
  });
});
