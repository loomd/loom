import React from "react";
import { render, act } from "@testing-library/react";
import { screen, fireEvent, waitFor } from "@testing-library/dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";

const { eventListeners } = vi.hoisted(() => ({
  eventListeners: new Map<string, Array<(event: { payload: unknown }) => void>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    const list = eventListeners.get(name) ?? [];
    list.push(cb);
    eventListeners.set(name, list);
    return Promise.resolve(() => {
      const current = eventListeners.get(name) ?? [];
      eventListeners.set(name, current.filter((fn) => fn !== cb));
    });
  }),
}));

vi.mock("monaco-editor", () => ({}));

function TestWrapper({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>{children}</ToastProvider>
    </I18nProvider>
  );
}

const mockOnContentDirtyChange = vi.fn();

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

beforeEach(() => {
  vi.clearAllMocks();
  eventListeners.clear();
});

async function emitEvent(name: string, payload: unknown) {
  const list = eventListeners.get(name) ?? [];
  await act(async () => {
    for (const cb of list) cb({ payload });
  });
}

describe("FileEditor", () => {
  it("shows loading state initially", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation(() => new Promise(() => {}));

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/file.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );
    expect(screen.getByText((c: string) => c.includes("正在加载文件内容"))).toBeInTheDocument();
  });

  it("loads and displays file content", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("console.log('hello');");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/file.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.value).toContain("console.log");
    });
  });

  it("displays file path in header", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("content");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/file.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect(screen.getByText("/test/file.ts")).toBeInTheDocument();
    });
  });

  it("detects language from file extension", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("content");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    const { rerender } = render(
      <TestWrapper>
        <FileEditor filePath="/test/file.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.dataset.language).toBe("typescript");
    });

    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("body { color: red; }");
      return Promise.resolve(undefined);
    });

    rerender(
      <TestWrapper>
        <FileEditor filePath="/test/style.css" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.dataset.language).toBe("css");
    });
  });

  it("passes theme down to editor", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("content");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/file.ts" onContentDirtyChange={mockOnContentDirtyChange} theme="gray" />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.dataset.theme).toBe("vs-dark");
    });
  });

  it("shows error state on load failure", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.reject(new Error("File not found"));
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/missing.txt" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect(screen.getByText((c: string) => c.includes("加载文件失败"))).toBeInTheDocument();
    });
  });

  it("calls onContentDirtyChange when content changes", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("original");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/file.txt" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe("original");
    });

    const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "modified" } });

    expect(mockOnContentDirtyChange).toHaveBeenCalledWith(true);
  });

  it("loads defaultContentWhenMissing when file does not exist and allows saving", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file")
        return Promise.reject({ code: "file_not_found", message: "文件不存在: /test/new.json" });
      if (cmd === "write_text_file") return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor
          filePath="/test/new.json"
          onContentDirtyChange={mockOnContentDirtyChange}
          defaultContentWhenMissing="{}"
        />
      </TestWrapper>
    );

    await waitFor(() => {
      const editor = screen.getByTestId("monaco-editor") as HTMLTextAreaElement;
      expect(editor.value).toBe("{}");
    });

    expect(screen.getByText(/配置文件尚未创建/)).toBeInTheDocument();
    expect(mockOnContentDirtyChange).toHaveBeenCalledWith(true);

    const saveBtn = screen.getByRole("button", { name: /保存/ });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("write_text_file", {
        filePath: "/test/new.json",
        content: "{}",
      });
    });
  });

  it("auto-reloads clean file when external modified event arrives and ignores other paths", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    let diskContent = "v1";
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve(diskContent);
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    const { unmount } = render(
      <TestWrapper>
        <FileEditor filePath="/test/watch.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("v1");
      expect(mockInvoke).toHaveBeenCalledWith("editor_watch_file", { filePath: "/test/watch.ts" });
    });

    diskContent = "v2";
    await emitEvent("editor-file-changed", { path: "/test/other.ts", kind: "modified" });
    expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("v1");

    await emitEvent("editor-file-changed", { path: "/test/watch.ts", kind: "modified" });
    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("v2");
    });
    expect(screen.queryByTestId("editor-external-change-banner")).toBeNull();

    unmount();
    expect(mockInvoke).toHaveBeenCalledWith("editor_unwatch_file", { filePath: "/test/watch.ts" });
  });

  it("prompts instead of overwriting dirty content on external modification", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    let diskContent = "original";
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve(diskContent);
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/dirty.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("original");
    });

    fireEvent.change(screen.getByTestId("monaco-editor"), { target: { value: "local-draft" } });
    diskContent = "external-update";
    await emitEvent("editor-file-changed", { path: "/test/dirty.ts", kind: "modified" });

    await waitFor(() => {
      expect(screen.getByTestId("editor-external-change-banner")).toBeInTheDocument();
    });
    expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("local-draft");

    // 忽略后保留本地草稿
    fireEvent.click(screen.getByRole("button", { name: "忽略" }));
    expect(screen.queryByTestId("editor-external-change-banner")).toBeNull();
    expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("local-draft");

    // 再次外部修改后点击重新加载，同步磁盘内容并清除脏状态
    diskContent = "external-update-2";
    await emitEvent("editor-file-changed", { path: "/test/dirty.ts", kind: "modified" });
    await waitFor(() => {
      expect(screen.getByTestId("editor-external-change-banner")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("external-update-2");
    });
    expect(mockOnContentDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("keeps content and enables save when file is removed externally", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("kept-content");
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    render(
      <TestWrapper>
        <FileEditor filePath="/test/deleted.ts" onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("kept-content");
    });

    await emitEvent("editor-file-changed", { path: "/test/deleted.ts", kind: "removed" });
    await waitFor(() => {
      expect(screen.getByTestId("editor-external-change-banner")).toBeInTheDocument();
    });
    expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("kept-content");
    expect(screen.getByRole("button", { name: /保存/ })).not.toBeDisabled();
  });

  it("ignores global Ctrl+S when active is false", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_text_file") return Promise.resolve("content");
      if (cmd === "write_text_file") return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    const { FileEditor } = await import("../components/FileEditor");
    const { rerender } = render(
      <TestWrapper>
        <FileEditor filePath="/test/inactive.ts" active={false} onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    await waitFor(() => {
      expect((screen.getByTestId("monaco-editor") as HTMLTextAreaElement).value).toBe("content");
    });

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(mockInvoke).not.toHaveBeenCalledWith("write_text_file", expect.anything());

    rerender(
      <TestWrapper>
        <FileEditor filePath="/test/inactive.ts" active={true} onContentDirtyChange={mockOnContentDirtyChange} />
      </TestWrapper>
    );

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("write_text_file", {
        filePath: "/test/inactive.ts",
        content: "content",
      });
    });
  });
});
