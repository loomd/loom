import React from "react";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import ProjectWorkspace from "../pages/ProjectWorkspace";
import type { Project, PersistedTerminal } from "../types";
import type { ConsoleTab } from "../hooks/useTabs";
import { BUILTIN_PANE_IDS } from "../hooks/useTabs";
import { collectLeaves } from "../splitTree";
import type { SplitGroup, SplitPaneNode } from "../splitTree";

const { invokeMock, mockConfirm, panelCapture } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  mockConfirm: vi.fn(),
  panelCapture: { current: null as Record<string, unknown> | null },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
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

vi.mock("../DialogContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../DialogContext")>();
  return {
    ...actual,
    useDialog: () => ({ confirm: mockConfirm }),
  };
});

vi.mock("../components/TerminalPanel", () => ({
  TerminalPanel: (props: Record<string, unknown>) => {
    panelCapture.current = props;
    const terminals = (props.terminals as Array<{ id: string; type: string }>) ?? [];
    const splitGroup = props.splitGroup as { root?: unknown } | null | undefined;
    const renderCustomPane = props.renderCustomPane as
      | ((tab: { id: string; type: string }, visible: boolean, isFocused: boolean) => React.ReactNode)
      | undefined;
    const isVisible = props.isVisible !== false;

    const slottedIds = new Set<string>();
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const n = node as { type?: string; tabId?: string | null; children?: unknown[] };
      if (n.type === "leaf" && n.tabId) slottedIds.add(n.tabId);
      if (Array.isArray(n.children)) n.children.forEach(walk);
    };
    if (splitGroup?.root) walk(splitGroup.root);

    return (
      <div data-testid="terminal-panel">
        {terminals.map((tab) => {
          const slotted = Boolean(splitGroup) && slottedIds.has(tab.id);
          const visible = isVisible && slotted;
          return (
            <div
              key={tab.id}
              data-testid={`pane-host-${tab.id}`}
              data-slotted={slotted ? "true" : "false"}
              style={{ display: slotted ? "flex" : "none" }}
            >
              {tab.type === "terminal"
                ? <div data-testid={`mock-terminal-${tab.id}`} />
                : renderCustomPane?.(tab, visible, visible)}
            </div>
          );
        })}
      </div>
    );
  },
}));

vi.mock("../components/FileExplorerPanel", () => ({
  FileExplorerPanel: ({
    onFileDoubleClick,
  }: {
    onFileDoubleClick: (file: { name: string; path: string; is_dir: boolean; size: number }) => void;
  }) => (
    <div data-testid="mock-file-explorer">
      <button type="button" onClick={() => onFileDoubleClick({ name: "a.ts", path: "D:/demo/a.ts", is_dir: false, size: 10 })}>
        open-a
      </button>
      <button type="button" onClick={() => onFileDoubleClick({ name: "b.ts", path: "D:/demo/b.ts", is_dir: false, size: 10 })}>
        open-b
      </button>
    </div>
  ),
}));

vi.mock("../components/FileEditor", () => ({
  FileEditor: ({
    filePath,
    onContentDirtyChange,
  }: {
    filePath: string;
    onContentDirtyChange?: (dirty: boolean) => void;
  }) => (
    <div data-testid={`mock-editor-${filePath}`}>
      <span>{filePath}</span>
      <button type="button" onClick={() => onContentDirtyChange?.(true)}>mark-dirty</button>
    </div>
  ),
}));

vi.mock("../components/GitStatusBar", () => ({
  GitStatusBar: () => <div data-testid="git-status-bar" />,
}));

vi.mock("../components/WindowControlButtons", () => ({
  default: () => <div data-testid="window-ctrl-buttons" />,
}));

vi.mock("../pages/AgentManagementPage", () => ({
  AgentManagementPage: ({ active, embedded }: { active?: boolean; embedded?: boolean }) => (
    <div data-testid="mock-agent-config" data-active={String(!!active)} data-embedded={String(!!embedded)} />
  ),
}));

vi.mock("../components/ProjectContextPanel", () => ({
  ProjectContextPanel: ({ active }: { active?: boolean }) => (
    <div data-testid="mock-skills-panel" data-active={String(!!active)} />
  ),
}));

const project: Project = {
  id: "proj-builtin-1",
  name: "Builtin Panes Demo",
  root_path: "D:/demo",
  env_profiles: {},
  quick_commands: [],
};

function leaf(id: string, tabId: string | null): SplitPaneNode {
  return { type: "leaf", id, tabId };
}

function splitNode(id: string, a: SplitPaneNode, b: SplitPaneNode): SplitPaneNode {
  return { type: "split", id, direction: "horizontal", ratios: [1, 1], children: [a, b] };
}

function getPanelProps(): Record<string, unknown> {
  if (!panelCapture.current) throw new Error("TerminalPanel has not rendered");
  return panelCapture.current;
}

function getPaneTabs(): ConsoleTab[] {
  return (getPanelProps().terminals as ConsoleTab[]) ?? [];
}

function getActiveGroup(): SplitGroup | null {
  return (getPanelProps().splitGroup as SplitGroup | null) ?? null;
}

function dispatchCustom(type: string, detail?: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  });
}

async function flushAsync() {
  await act(async () => {});
}

function renderWorkspace() {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <DialogProvider>
          <ProjectWorkspace
            project={project}
            isVisible={true}
            onUnregisterProject={vi.fn()}
          />
        </DialogProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

function clickLauncherButton(container: HTMLElement, label: string) {
  const section = container.querySelector('[data-tour-target="templates-section"]') as HTMLElement;
  const btn = Array.from(section.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  if (!btn) throw new Error(`Launcher button not found: ${label}`);
  fireEvent.click(btn);
}

function clickOverviewTab(container: HTMLElement) {
  const overview = Array.from(container.querySelectorAll<HTMLElement>(".workspace-tab-item"))
    .find((el) => el.textContent?.includes("概览"));
  if (!overview) throw new Error("Overview tab not found");
  fireEvent.click(overview);
}

async function openSplitFilesPaneAlongsideTerminal(container: HTMLElement) {
  clickLauncherButton(container, "空白终端");
  await flushAsync();
  fireEvent.click(screen.getByTestId("split-horizontal-btn"));
  await flushAsync();
  const group = getActiveGroup()!;
  const emptyLeaf = collectLeaves(group.root).find((l) => l.tabId === null)!;
  dispatchCustom("loom-open-builtin-pane", { kind: "files", targetLeafId: emptyLeaf.id });
  await flushAsync();
  return group.id;
}

describe("ProjectWorkspace 内置分屏面板与文件预览导航", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    panelCapture.current = null;
    mockConfirm.mockResolvedValue(true);
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "list_project_files") {
        return Promise.resolve([
          { name: "a.ts", path: "D:/demo/a.ts", is_dir: false, size: 10 },
          { name: "b.ts", path: "D:/demo/b.ts", is_dir: false, size: 10 },
        ]);
      }
      if (cmd === "get_project_terminals") return Promise.resolve([]);
      if (cmd === "get_project_layout") return Promise.resolve(null);
      if (cmd === "get_project_terminal_slots") return Promise.resolve([]);
      if (cmd === "get_project_split_weights") return Promise.resolve({});
      if (cmd === "get_restore_terminals") return Promise.resolve(true);
      if (cmd === "list_ui_plugins") return Promise.resolve([]);
      if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0, has_more: false });
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("可将内置面板派生到指定空窗格；单例已打开时只聚焦已有窗格，切换分组不卸载内部面板", async () => {
    const { container } = renderWorkspace();
    await waitFor(() => expect(screen.queryByText(/恢复|Restore/)).toBeNull());

    clickLauncherButton(container, "空白终端");
    await flushAsync();
    fireEvent.click(screen.getByTestId("split-horizontal-btn"));
    await flushAsync();

    const groupId = getActiveGroup()!.id;
    const groupBefore = getActiveGroup()!;
    const termId = collectLeaves(groupBefore.root).find((l) => l.tabId !== null)!.tabId!;
    const emptyLeafId = collectLeaves(groupBefore.root).find((l) => l.tabId === null)!.id;

    dispatchCustom("loom-open-builtin-pane", { kind: "files", targetLeafId: emptyLeafId });
    await flushAsync();

    let leaves = collectLeaves(getActiveGroup()!.root);
    expect(leaves.map((l) => l.tabId)).toEqual([termId, BUILTIN_PANE_IDS.files]);
    expect(getPanelProps().activeTabId).toBe(BUILTIN_PANE_IDS.files);
    expect(screen.getByTestId("split-files-pane")).toBeTruthy();

    // 再分出一个空窗格后，重复派生已打开的“项目文件”只聚焦原窗格，不填新空槽也不产生第二实例。
    fireEvent.click(screen.getByTestId("split-horizontal-btn"));
    await flushAsync();
    const secondEmptyLeaf = collectLeaves(getActiveGroup()!.root).find((l) => l.tabId === null)!;
    dispatchCustom("loom-open-builtin-pane", { kind: "files", targetLeafId: secondEmptyLeaf.id });
    await flushAsync();

    leaves = collectLeaves(getActiveGroup()!.root);
    expect(leaves.map((l) => l.tabId)).toEqual([termId, BUILTIN_PANE_IDS.files, null]);
    expect(getPanelProps().activeTabId).toBe(BUILTIN_PANE_IDS.files);
    expect(screen.getAllByTestId("split-files-pane")).toHaveLength(1);

    // 另一个内置面板仍可派生进刚才那个空窗格。
    dispatchCustom("loom-open-builtin-pane", { kind: "model-config", targetLeafId: secondEmptyLeaf.id });
    await flushAsync();
    expect(collectLeaves(getActiveGroup()!.root).map((l) => l.tabId)).toEqual([
      termId,
      BUILTIN_PANE_IDS.files,
      BUILTIN_PANE_IDS["model-config"],
    ]);
    expect(screen.getByTestId("mock-agent-config").getAttribute("data-active")).toBe("true");

    // 技能管理经概览启动器打开进新单窗格组；切到概览时后台保持挂载，再点组标签原 DOM 节点复用。
    clickLauncherButton(container, "技能管理");
    await flushAsync();
    const skillsGroupId = getActiveGroup()!.id;
    expect(skillsGroupId).not.toBe(groupId);
    const skillsNode = screen.getByTestId("mock-skills-panel");
    expect(skillsNode.getAttribute("data-active")).toBe("true");

    clickOverviewTab(container);
    await flushAsync();
    expect(getActiveGroup()).toBeNull();
    expect(screen.getByTestId("mock-skills-panel")).toBe(skillsNode);
    expect(skillsNode.getAttribute("data-active")).toBe("false");

    const skillsGroupTab = container.querySelector(`[data-tab-group-id="${skillsGroupId}"]`) as HTMLElement;
    fireEvent.click(skillsGroupTab);
    await flushAsync();
    expect(screen.getByTestId("mock-skills-panel")).toBe(skillsNode);
    expect(skillsNode.getAttribute("data-active")).toBe("true");
  });

  it("概览双击保持新建普通 Tab；分屏文件列表双击直接在原项目文件窗格显示且可一键返回", async () => {
    const { container } = renderWorkspace();
    await screen.findAllByTestId("mock-file-explorer");

    // 1. 概览内双击：非分屏普通 Tab，activeGroup 为 null，走原有独立编辑器容器。
    const overviewExplorer = screen.getAllByTestId("mock-file-explorer")[0];
    fireEvent.click(within(overviewExplorer).getByText("open-a"));
    await flushAsync();

    expect(getActiveGroup()).toBeNull();
    expect(getPanelProps().activeTabId).toBe("D:/demo/a.ts");
    const standaloneTab = container.querySelector('[data-tab-other-id="D:/demo/a.ts"]');
    expect(standaloneTab?.classList.contains("active")).toBe(true);
    expect(screen.getByTestId("standalone-editor-D:/demo/a.ts").style.display).toBe("flex");
    expect(getPaneTabs().some((t) => t.filePath === "D:/demo/a.ts")).toBe(false);

    clickOverviewTab(container);
    await flushAsync();

    // 2. 分屏文件列表双击：直接替换原“项目文件”叶子，叶子数、分组与其他终端窗格均不变。
    const groupId = await openSplitFilesPaneAlongsideTerminal(container);
    const groupBefore = getActiveGroup()!;
    expect(groupBefore.id).toBe(groupId);
    const leavesBefore = collectLeaves(groupBefore.root);
    const filesLeafId = leavesBefore.find((l) => l.tabId === BUILTIN_PANE_IDS.files)!.id;
    const terminalLeafBefore = leavesBefore.find((l) => l.tabId !== BUILTIN_PANE_IDS.files)!;

    const filesHostBefore = screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`);
    expect(filesHostBefore.getAttribute("data-slotted")).toBe("true");
    const filesPaneDom = within(filesHostBefore).getByTestId("split-files-pane");
    fireEvent.click(within(filesHostBefore).getByText("open-a"));
    await flushAsync();

    expect(getActiveGroup()!.id).toBe(groupId);
    const leavesAfterOpen = collectLeaves(getActiveGroup()!.root);
    expect(leavesAfterOpen).toHaveLength(2);
    expect(leavesAfterOpen.find((l) => l.id === terminalLeafBefore.id)!.tabId).toBe(terminalLeafBefore.tabId);

    const editorLeaf = leavesAfterOpen.find((l) => l.id === filesLeafId)!;
    expect(editorLeaf.tabId).not.toBe(BUILTIN_PANE_IDS.files);
    const editorTab = getPaneTabs().find((t) => t.id === editorLeaf.tabId)!;
    expect(editorTab.type).toBe("editor");
    expect(editorTab.filePath).toBe("D:/demo/a.ts");
    expect(screen.getByTestId(`pane-host-${editorTab.id}`).getAttribute("data-slotted")).toBe("true");

    // 原文件列表保持挂载在后台，未卸载。
    expect(screen.getByTestId("split-files-pane")).toBe(filesPaneDom);
    expect(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`).getAttribute("data-slotted")).toBe("false");

    // 3. 点击“返回文件列表”：同一叶子恢复为原项目文件窗格并聚焦，预览编辑器 Tab 被清理。
    const backBtn = within(screen.getByTestId(`pane-host-${editorTab.id}`)).getByRole("button", { name: "返回文件列表" });
    fireEvent.click(backBtn);
    await flushAsync();

    expect(getActiveGroup()!.id).toBe(groupId);
    expect(collectLeaves(getActiveGroup()!.root)).toHaveLength(2);
    expect(getActiveGroup()!.activeLeafId).toBe(filesLeafId);
    expect(getPanelProps().activeTabId).toBe(BUILTIN_PANE_IDS.files);
    expect(collectLeaves(getActiveGroup()!.root).find((l) => l.id === filesLeafId)!.tabId).toBe(BUILTIN_PANE_IDS.files);
    expect(screen.getByTestId("split-files-pane")).toBe(filesPaneDom);
    expect(getPaneTabs().some((t) => t.id === editorTab.id)).toBe(false);

    // 4. 再双击另一个文件：仍在同一个原文件列表窗格内显示，不新增叶子。
    const filesHostAfter = screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`);
    fireEvent.click(within(filesHostAfter).getByText("open-b"));
    await flushAsync();

    const leavesAfterB = collectLeaves(getActiveGroup()!.root);
    expect(leavesAfterB).toHaveLength(2);
    const leafForB = leavesAfterB.find((l) => l.id === filesLeafId)!;
    const editorB = getPaneTabs().find((t) => t.id === leafForB.tabId)!;
    expect(editorB.filePath).toBe("D:/demo/b.ts");
  });

  it("预览编辑器有未保存修改时点击返回需确认，取消则保留编辑器与 dirty 状态", async () => {
    await openSplitFilesPaneAlongsideTerminal(renderWorkspace().container);
    await flushAsync();

    const filesHost = screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`);
    fireEvent.click(within(filesHost).getByText("open-a"));
    await flushAsync();

    const groupId = getActiveGroup()!.id;
    const editorTab = getPaneTabs().find((t) => t.type === "editor" && collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === t.id))!;

    const editorHost = screen.getByTestId(`pane-host-${editorTab.id}`);
    fireEvent.click(within(editorHost).getByText("mark-dirty"));
    await flushAsync();
    expect(getPaneTabs().find((t) => t.id === editorTab.id)?.isDirty).toBe(true);

    mockConfirm.mockResolvedValue(false);
    await act(async () => {
      fireEvent.click(within(editorHost).getByRole("button", { name: "返回文件列表" }));
    });

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(getActiveGroup()!.id).toBe(groupId);
    expect(collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === editorTab.id)).toBe(true);
    expect(getPaneTabs().some((t) => t.id === editorTab.id)).toBe(true);

    mockConfirm.mockResolvedValue(true);
    await act(async () => {
      fireEvent.click(within(screen.getByTestId(`pane-host-${editorTab.id}`)).getByRole("button", { name: "返回文件列表" }));
    });

    expect(collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === editorTab.id)).toBe(false);
    expect(getPanelProps().activeTabId).toBe(BUILTIN_PANE_IDS.files);
  });

  it("分屏 dirty 编辑器在 Ctrl+W / Ctrl+Shift+W 取消确认后仍保留", async () => {
    const { container } = renderWorkspace();
    await openSplitFilesPaneAlongsideTerminal(container);
    await flushAsync();

    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-a"));
    await flushAsync();

    const editorTab = getPaneTabs().find((t) => t.type === "editor")!;
    fireEvent.click(within(screen.getByTestId(`pane-host-${editorTab.id}`)).getByText("mark-dirty"));
    await flushAsync();

    mockConfirm.mockResolvedValue(false);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-w" }));
    });
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === editorTab.id)).toBe(true);

    await act(async () => {
      window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-shift-w" }));
    });
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    expect(collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === editorTab.id)).toBe(true);
    expect(getPaneTabs().some((t) => t.id === editorTab.id)).toBe(true);

    mockConfirm.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-w" }));
    });
    expect(getPaneTabs().some((t) => t.id === editorTab.id)).toBe(false);
    // 关闭预览编辑器后，不再有活跃预览引用隐藏的 builtin:files，孤儿 files Tab 必须一并清理
    expect(getPaneTabs().some((t) => t.id === BUILTIN_PANE_IDS.files)).toBe(false);
  });

  it("Ctrl+Shift+W 确认关闭分屏 dirty 编辑器时会移除分屏叶子并清理孤儿 files Tab", async () => {
    const { container } = renderWorkspace();
    await openSplitFilesPaneAlongsideTerminal(container);
    await flushAsync();

    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-a"));
    await flushAsync();

    const editorTab = getPaneTabs().find((t) => t.type === "editor")!;
    fireEvent.click(within(screen.getByTestId(`pane-host-${editorTab.id}`)).getByText("mark-dirty"));
    await flushAsync();

    mockConfirm.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-shift-w" }));
    });
    await flushAsync();

    expect(collectLeaves(getActiveGroup()!.root)).toHaveLength(1);
    expect(getPaneTabs().some((t) => t.id === editorTab.id)).toBe(false);
    expect(getPaneTabs().some((t) => t.id === BUILTIN_PANE_IDS.files)).toBe(false);
  });

  it("分屏中打开已存在的脏独立编辑器时直接聚焦原 Tab 而不双开或丢失草稿；干净独立编辑器则直接迁入原叶子", async () => {
    const { container } = renderWorkspace();
    await screen.findAllByTestId("mock-file-explorer");

    // 1. 概览双击打开 a.ts 并标脏
    fireEvent.click(within(screen.getAllByTestId("mock-file-explorer")[0]).getByText("open-a"));
    await flushAsync();
    fireEvent.click(within(screen.getByTestId("standalone-editor-D:/demo/a.ts")).getByText("mark-dirty"));
    await flushAsync();

    // 2. 分屏打开文件列表并双击 a.ts -> 聚焦脏独立 Tab，不双开
    await openSplitFilesPaneAlongsideTerminal(container);
    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-a"));
    await flushAsync();

    expect(getActiveGroup()).toBeNull();
    expect(getPanelProps().activeTabId).toBe("D:/demo/a.ts");
    expect(screen.getByTestId("standalone-editor-D:/demo/a.ts").style.display).toBe("flex");
    expect(getPaneTabs().filter((t) => t.filePath === "D:/demo/a.ts")).toHaveLength(0);

    // 3. 概览打开干净的 b.ts，再从分屏文件列表双击 b.ts -> 迁入原 files 叶子且无重复 Tab
    clickOverviewTab(container);
    await flushAsync();
    fireEvent.click(within(screen.getAllByTestId("mock-file-explorer")[0]).getByText("open-b"));
    await flushAsync();

    const filesGroupTab = Array.from(container.querySelectorAll<HTMLElement>("[data-tab-group-id]"))[0];
    fireEvent.click(filesGroupTab);
    await flushAsync();
    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-b"));
    await flushAsync();

    expect(getActiveGroup()).not.toBeNull();
    expect(screen.queryByTestId("standalone-editor-D:/demo/b.ts")).toBeNull();
    expect(getPaneTabs().filter((t) => t.filePath === "D:/demo/b.ts")).toHaveLength(1);
    expect(collectLeaves(getActiveGroup()!.root).some((l) => l.tabId === "D:/demo/b.ts")).toBe(true);
  });

  it("被预览编辑器临时隐藏的 builtin:files 不会被持久化为幽灵分屏组", async () => {
    const { container } = renderWorkspace();
    await openSplitFilesPaneAlongsideTerminal(container);
    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-a"));
    await flushAsync();

    await waitFor(
      () => {
        expect(invokeMock.mock.calls.some((c) => c[0] === "save_project_terminals")).toBe(true);
      },
      { timeout: 3000 },
    );

    const saveTermCalls = invokeMock.mock.calls.filter((c) => c[0] === "save_project_terminals");
    const savedTerminals = (saveTermCalls.at(-1)![1] as { terminals: PersistedTerminal[] }).terminals;
    expect(savedTerminals.some((item) => item.tab_type === "files")).toBe(false);
    expect(savedTerminals.filter((item) => !item.tab_type || item.tab_type === "terminal")).toHaveLength(1);
  });

  it("内置面板按 tab_type 保存与恢复且绝不恢复成终端；未持久化的编辑器叶子恢复为空槽", async () => {
    const saved: PersistedTerminal[] = [
      { id: "old-term", title: "Term A", cwd: "D:/demo", is_opencode: false },
      { id: "builtin:model-config", title: "Agent 配置", cwd: "D:/demo", is_opencode: false, tab_type: "model-config" },
      { id: "builtin:agents-skills", title: "技能管理", cwd: "D:/demo", is_opencode: false, tab_type: "agents-skills" },
      { id: "builtin:files", title: "项目文件", cwd: "D:/demo", is_opencode: false, tab_type: "files" },
    ];
    const layout = JSON.stringify({
      version: 2,
      activeGroupId: "g-main",
      groups: [
        {
          id: "g-main",
          activeLeafId: "l-cfg",
          root: splitNode(
            "root-sp",
            splitNode("sp-l", leaf("l-term", "old-term"), leaf("l-cfg", "builtin:model-config")),
            splitNode("sp-r", leaf("l-files", "builtin:files"), leaf("l-editor", "last-session-editor-id")),
          ),
        },
        {
          id: "g-skills",
          activeLeafId: "l-skills",
          root: leaf("l-skills", "builtin:agents-skills"),
        },
      ],
    });

    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_project_terminals") return Promise.resolve(saved);
      if (cmd === "get_project_layout") return Promise.resolve(layout);
      if (cmd === "get_project_terminal_slots") return Promise.resolve([]);
      if (cmd === "get_project_split_weights") return Promise.resolve({});
      if (cmd === "get_restore_terminals") return Promise.resolve(true);
      if (cmd === "list_project_files") return Promise.resolve([]);
      if (cmd === "list_ui_plugins") return Promise.resolve([]);
      if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0, has_more: false });
      return Promise.resolve([]);
    });

    renderWorkspace();
    await waitFor(() => {
      expect(getActiveGroup()).not.toBeNull();
      expect(getPaneTabs()).toHaveLength(4);
    });

    const panes = getPaneTabs();
    expect(panes.filter((t) => t.type === "terminal")).toHaveLength(1);
    expect(panes.filter((t) => t.type === "model-config")).toHaveLength(1);
    expect(panes.filter((t) => t.type === "agents-skills")).toHaveLength(1);
    expect(panes.filter((t) => t.type === "files")).toHaveLength(1);

    const restoredTermId = panes.find((t) => t.type === "terminal")!.id;
    expect(collectLeaves(getActiveGroup()!.root).map((l) => l.tabId)).toEqual([
      restoredTermId,
      BUILTIN_PANE_IDS["model-config"],
      BUILTIN_PANE_IDS.files,
      null,
    ]);

    await waitFor(
      () => {
        expect(invokeMock.mock.calls.some((c) => c[0] === "save_project_terminals")).toBe(true);
      },
      { timeout: 3000 },
    );

    const saveTermCalls = invokeMock.mock.calls.filter((c) => c[0] === "save_project_terminals");
    expect(saveTermCalls.length).toBeGreaterThan(0);
    const savedTerminals = (saveTermCalls.at(-1)![1] as { terminals: PersistedTerminal[] }).terminals;
    const builtinSaved = savedTerminals.filter((t) => t.tab_type && t.tab_type !== "plugin" && t.tab_type !== "terminal");
    expect(builtinSaved.map((t) => t.tab_type).sort()).toEqual(["agents-skills", "files", "model-config"]);
    for (const item of builtinSaved) {
      expect(item.is_opencode).toBe(false);
      expect(item.command).toBeUndefined();
      expect(item.initial_command).toBeUndefined();
      expect(item.plugin_id).toBeUndefined();
    }
  });

  it("概览双击打开文件后叉号关闭回到概览，即使 tabs 中残留不在分屏叶子里的隐藏内置 Tab", async () => {
    const { container } = renderWorkspace();
    await screen.findAllByTestId("mock-file-explorer");
    const getOverviewContainer = () =>
      (container.querySelector('[data-tour-target="templates-section"]')!.parentElement as HTMLElement);

    // 场景 1：完全没有终端时，概览打开文件并叉号关闭 -> 回到概览
    fireEvent.click(within(screen.getAllByTestId("mock-file-explorer")[0]).getByText("open-a"));
    await flushAsync();
    fireEvent.click(container.querySelector('[data-tab-other-id="D:/demo/a.ts"] .tab-close-icon') as HTMLElement);
    await flushAsync();
    expect(getPanelProps().activeTabId).toBe("overview");
    expect(getOverviewContainer().style.display).toBe("flex");

    // 分屏预览替换 files 叶子后关闭整个分屏组，确认孤儿 files Tab 被清理且重新打开并关闭独立文件仍回到概览
    await openSplitFilesPaneAlongsideTerminal(container);
    fireEvent.click(within(screen.getByTestId(`pane-host-${BUILTIN_PANE_IDS.files}`)).getByText("open-b"));
    await flushAsync();

    for (let i = 0; i < 2; i++) {
      const nonEmptyItem = container.querySelector(".workspace-tab-group .workspace-tab-group-item:not(.empty) .tab-close-icon") as HTMLElement | null;
      if (nonEmptyItem) fireEvent.click(nonEmptyItem);
      await flushAsync();
    }
    expect(getPaneTabs().some((t) => t.id === BUILTIN_PANE_IDS.files)).toBe(false);
    for (let i = 0; i < 3; i++) {
      const emptyClose = container.querySelector('[data-testid^="close-tab-empty-"]') as HTMLElement | null;
      if (!emptyClose) break;
      fireEvent.click(emptyClose);
      await flushAsync();
    }
    clickOverviewTab(container);
    await flushAsync();

    // 概览重新打开文件并关闭：数组前一个邻居是隐藏的 builtin:files，但不应切到空白页
    fireEvent.click(within(screen.getAllByTestId("mock-file-explorer")[0]).getByText("open-a"));
    await flushAsync();
    fireEvent.click(container.querySelector('[data-tab-other-id="D:/demo/a.ts"] .tab-close-icon') as HTMLElement);
    await flushAsync();

    expect(getPanelProps().activeTabId).toBe("overview");
    expect(getPanelProps().splitGroup).toBeNull();
    expect(getOverviewContainer().style.display).toBe("flex");
  });
});
