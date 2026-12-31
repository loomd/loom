import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { I18nProvider } from "../I18nContext";
import SpawnAgentPanel from "../components/SpawnAgentPanel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "get_templates") return Promise.resolve([]);
    if (cmd === "get_cli_tools") return Promise.resolve([]);
    if (cmd === "list_ui_plugins") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

function renderPanel(overrides: Partial<React.ComponentProps<typeof SpawnAgentPanel>> = {}) {
  const props: React.ComponentProps<typeof SpawnAgentPanel> = {
    projectId: "proj-1",
    onSpawn: vi.fn(),
    onSpawnBlank: vi.fn(),
    onSpawnBuiltin: vi.fn(),
    onSpawnPlugin: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const utils = render(
    <I18nProvider initialLanguage="zh">
      <SpawnAgentPanel {...props} />
    </I18nProvider>
  );
  return { ...utils, props };
}

describe("SpawnAgentPanel 内置面板派生项", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("在空白终端下方只展示项目文件内置面板并隐藏 Agent 配置与技能管理", async () => {
    const { container } = renderPanel();
    await act(async () => {});

    const names = Array.from(container.querySelectorAll(".spawn-agent-item .spawn-agent-item-name"))
      .map((el) => el.textContent?.trim());
    expect(names.slice(0, 2)).toEqual(["空白终端", "项目文件"]);
    expect(screen.queryByTestId("spawn-builtin-model-config")).toBeNull();
    expect(screen.queryByTestId("spawn-builtin-agents-skills")).toBeNull();
    expect(screen.getByTestId("spawn-builtin-files").textContent).toContain("窗格");
  });

  it("搜索可过滤项目文件内置项，且不出现已屏蔽的内置面板", async () => {
    renderPanel();
    await act(async () => {});

    const input = screen.getByPlaceholderText("搜索 Agent...");
    fireEvent.change(input, { target: { value: "项目文件" } });

    expect(screen.getByTestId("spawn-builtin-files")).toBeTruthy();
    expect(screen.queryByTestId("spawn-builtin-model-config")).toBeNull();
    expect(screen.queryByTestId("spawn-builtin-agents-skills")).toBeNull();
    expect(screen.queryByText("无匹配结果")).toBeNull();

    fireEvent.change(input, { target: { value: "技能管理" } });
    expect(screen.queryByTestId("spawn-builtin-agents-skills")).toBeNull();
    expect(screen.queryByTestId("spawn-builtin-files")).toBeNull();
  });

  it("点击项目文件内置项调用 onSpawnBuiltin 且不误触发空白终端回调", async () => {
    const onSpawnBuiltin = vi.fn();
    const onSpawnBlank = vi.fn();
    renderPanel({ onSpawnBuiltin, onSpawnBlank });
    await act(async () => {});

    fireEvent.click(screen.getByTestId("spawn-builtin-files"));

    expect(onSpawnBuiltin.mock.calls.map((c) => c[0])).toEqual(["files"]);
    expect(onSpawnBlank).not.toHaveBeenCalled();
  });

  it("键盘 ArrowDown / Enter 可选中并触发项目文件内置面板", async () => {
    const onSpawnBuiltin = vi.fn();
    renderPanel({ onSpawnBuiltin });
    await act(async () => {});

    const input = screen.getByPlaceholderText("搜索 Agent...");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByTestId("spawn-builtin-files").classList.contains("selected")).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSpawnBuiltin).toHaveBeenLastCalledWith("files");
  });
});
