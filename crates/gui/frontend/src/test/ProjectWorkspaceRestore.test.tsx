import React from "react";
import { render, fireEvent, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import ProjectWorkspace from "../pages/ProjectWorkspace";
import type { Project, PersistedTerminal, SplitWeights } from "../types";
import { collectLeaves, countHorizontalPanes, countVerticalPanes } from "../splitTree";
import type { SplitGroup } from "../splitTree";

const invokeMock = vi.fn();
let capturedPanelProps: Record<string, unknown> = {};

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

vi.mock("../components/TerminalPanel", () => ({
  TerminalPanel: (props: Record<string, unknown>) => {
    capturedPanelProps = props;
    const terminals = (props.terminals as Array<{ id: string }>) ?? [];
    return (
      <div
        data-testid="terminal-panel"
        data-count={terminals.length}
        data-layout={String(props.layoutMode ?? "")}
      />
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

describe("ProjectWorkspace split layout, slots, and weights restore", () => {
  const project: Project = {
    id: "proj-restore-1",
    name: "Restore Demo",
    root_path: "D:/demo",
    env_profiles: {},
    quick_commands: [],
  };

  const savedTerminals: PersistedTerminal[] = [
    { id: "old-1", title: "Term A", cwd: "D:/demo", is_opencode: false },
    { id: "old-2", title: "Term B", cwd: "D:/demo", is_opencode: false },
  ];

  const savedWeights: Record<string, SplitWeights> = {
    "2x1": { col: [1.35, 0.65], row: [1, 1] },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    capturedPanelProps = {};
    vi.useRealTimers();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "list_project_files") return Promise.resolve([]);
      if (cmd === "get_project_terminals") return Promise.resolve(savedTerminals);
      if (cmd === "get_project_layout") return Promise.resolve("2x1");
      if (cmd === "get_project_terminal_slots") return Promise.resolve(["old-2", "old-1"]);
      if (cmd === "get_project_split_weights") return Promise.resolve(savedWeights);
      if (cmd === "get_restore_terminals") return Promise.resolve(true);
      if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0, has_more: false });
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderWorkspace() {
    return render(
      <I18nProvider>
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

  it("auto-restores legacy layout mode into splitGroup, preserves slot order, and split weights", async () => {
    renderWorkspace();

    await waitFor(() => {
      expect(capturedPanelProps.splitGroup).toBeTruthy();
      const terminals = capturedPanelProps.terminals as Array<{ id: string; title: string }>;
      expect(terminals).toHaveLength(2);
    });

    const terminals = capturedPanelProps.terminals as Array<{ id: string; title: string }>;
    const termA = terminals.find((t) => t.title === "Term A")!;
    const termB = terminals.find((t) => t.title === "Term B")!;
    const group = capturedPanelProps.splitGroup as SplitGroup;
    expect(countHorizontalPanes(group.root)).toBe(2);
    expect(countVerticalPanes(group.root)).toBe(1);
    expect(collectLeaves(group.root).map((l) => l.tabId)).toEqual([termB.id, termA.id]);
    expect(capturedPanelProps.initialSplitWeightsMap).toEqual(savedWeights);
    expect(capturedPanelProps.activeTabId).toBe(termB.id);

    const onSplitWeightsChange = capturedPanelProps.onSplitWeightsChange as (w: Record<string, SplitWeights>) => void;
    const nextWeights = { "2x1": { col: [1.5, 0.5], row: [1, 1] } };
    act(() => {
      onSplitWeightsChange(nextWeights);
    });
    expect(invokeMock).toHaveBeenCalledWith("save_project_split_weights", {
      projectId: project.id,
      weights: nextWeights,
    });
  });

  it("preserves split groups when saving v2 state after switching to overview", async () => {
    const { container } = renderWorkspace();

    await waitFor(() => {
      expect(capturedPanelProps.splitGroup).toBeTruthy();
    });

    const terminals = capturedPanelProps.terminals as Array<{ id: string; title: string }>;
    const termA = terminals.find((t) => t.title === "Term A")!;
    const termB = terminals.find((t) => t.title === "Term B")!;

    vi.useFakeTimers();
    const overviewTab = Array.from(container.querySelectorAll(".workspace-tab-item")).find((el) =>
      el.textContent?.includes("概览")
    )!;
    fireEvent.click(overviewTab);
    expect(capturedPanelProps.splitGroup).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1100);
    });

    const saveCall = invokeMock.mock.calls.find((c) => c[0] === "save_project_layout");
    expect(saveCall).toBeTruthy();
    const savedPayload = JSON.parse((saveCall![1] as { layout: string }).layout);
    expect(savedPayload.version).toBe(2);
    expect(savedPayload.activeGroupId).toBeNull();
    expect(savedPayload.groups).toHaveLength(1);
    expect(collectLeaves(savedPayload.groups[0].root).map((l) => l.tabId)).toEqual([termB.id, termA.id]);
  });

  it("restores legacy 2x2 layout, slots, and weights when clicking manual restore banner", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "list_project_files") return Promise.resolve([]);
      if (cmd === "get_project_terminals") return Promise.resolve(savedTerminals);
      if (cmd === "get_project_layout") return Promise.resolve("2x2");
      if (cmd === "get_project_terminal_slots") return Promise.resolve(["old-1", null, null, "old-2"]);
      if (cmd === "get_project_split_weights") return Promise.resolve(savedWeights);
      if (cmd === "get_restore_terminals") return Promise.resolve(false);
      if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0, has_more: false });
      return Promise.resolve(null);
    });

    const { findByRole } = renderWorkspace();
    const restoreBtn = await findByRole("button", { name: /恢复|Restore/ });
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(capturedPanelProps.splitGroup).toBeTruthy();
    });
    const terminals = capturedPanelProps.terminals as Array<{ id: string; title: string }>;
    const termA = terminals.find((t) => t.title === "Term A")!;
    const termB = terminals.find((t) => t.title === "Term B")!;
    const group = capturedPanelProps.splitGroup as SplitGroup;
    expect(countHorizontalPanes(group.root)).toBe(2);
    expect(countVerticalPanes(group.root)).toBe(2);
    expect(collectLeaves(group.root).map((l) => l.tabId)).toEqual([termA.id, null, null, termB.id]);
    expect(capturedPanelProps.initialSplitWeightsMap).toEqual(savedWeights);
  });

  it("restores and re-saves UI plugin tabs inside split groups and standalone groups", async () => {
    const savedWithPlugins: PersistedTerminal[] = [
      { id: "old-term", title: "Term A", cwd: "D:/demo", is_opencode: false },
      {
        id: "plugin:board",
        title: "Board",
        cwd: "D:/demo",
        is_opencode: false,
        tab_type: "plugin",
        plugin_id: "board",
      },
      {
        id: "plugin:metrics",
        title: "Metrics",
        cwd: "D:/demo",
        is_opencode: false,
        tab_type: "plugin",
        plugin_id: "metrics",
      },
    ];
    const v2Layout = JSON.stringify({
      version: 2,
      activeGroupId: "g-split",
      groups: [
        {
          id: "g-split",
          activeLeafId: "leaf-plugin",
          root: {
            type: "split",
            id: "sp-1",
            direction: "horizontal",
            ratios: [1, 1],
            children: [
              { type: "leaf", id: "leaf-term", tabId: "old-term" },
              { type: "leaf", id: "leaf-plugin", tabId: "plugin:board" },
            ],
          },
        },
        {
          id: "g-single",
          activeLeafId: "leaf-metrics",
          root: { type: "leaf", id: "leaf-metrics", tabId: "plugin:metrics" },
        },
      ],
    });

    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_cli_tools") return Promise.resolve([]);
      if (cmd === "get_templates") return Promise.resolve([]);
      if (cmd === "get_global_env_vars") return Promise.resolve([]);
      if (cmd === "list_project_files") return Promise.resolve([]);
      if (cmd === "list_ui_plugins") return Promise.resolve([]);
      if (cmd === "get_project_terminals") return Promise.resolve(savedWithPlugins);
      if (cmd === "get_project_layout") return Promise.resolve(v2Layout);
      if (cmd === "get_project_terminal_slots") return Promise.resolve([]);
      if (cmd === "get_project_split_weights") return Promise.resolve({});
      if (cmd === "get_restore_terminals") return Promise.resolve(true);
      if (cmd === "get_project_agent_history") return Promise.resolve({ items: [], total: 0, has_more: false });
      return Promise.resolve(null);
    });

    const { container } = renderWorkspace();

    await waitFor(() => {
      const restored = capturedPanelProps.terminals as Array<{ id: string; type: string; pluginId?: string }>;
      expect(restored).toHaveLength(3);
    });

    const restored = capturedPanelProps.terminals as Array<{ id: string; title: string; type: string; pluginId?: string }>;
    const board = restored.find((t) => t.id === "plugin:board");
    const metrics = restored.find((t) => t.id === "plugin:metrics");
    const term = restored.find((t) => t.type === "terminal")!;
    expect(board).toMatchObject({ id: "plugin:board", title: "Board", type: "plugin", pluginId: "board" });
    expect(metrics).toMatchObject({ id: "plugin:metrics", title: "Metrics", type: "plugin", pluginId: "metrics" });

    const group = capturedPanelProps.splitGroup as SplitGroup;
    expect(collectLeaves(group.root).map((l) => l.tabId)).toEqual([term.id, "plugin:board"]);
    expect(capturedPanelProps.activeTabId).toBe("plugin:board");
    expect(container.querySelector('[data-tab-group-id="g-single"]')?.textContent).toContain("Metrics");

    vi.useFakeTimers();
    const overviewTab = Array.from(container.querySelectorAll(".workspace-tab-item")).find((el) =>
      el.textContent?.includes("概览")
    )!;
    fireEvent.click(overviewTab);
    await act(async () => {
      vi.advanceTimersByTime(1100);
    });

    const saveTermsCall = invokeMock.mock.calls.find((c) => c[0] === "save_project_terminals");
    expect(saveTermsCall).toBeTruthy();
    const persisted = (saveTermsCall![1] as { terminals: PersistedTerminal[] }).terminals;
    expect(persisted.find((p) => p.plugin_id === "board")).toMatchObject({
      id: "plugin:board",
      title: "Board",
      tab_type: "plugin",
      plugin_id: "board",
      is_opencode: false,
    });
    expect(persisted.find((p) => p.plugin_id === "metrics")).toMatchObject({
      id: "plugin:metrics",
      title: "Metrics",
      tab_type: "plugin",
      plugin_id: "metrics",
      is_opencode: false,
    });
  });
});
