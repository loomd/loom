import React from "react";
import { render, act } from "@testing-library/react";
import { screen, fireEvent } from "@testing-library/dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { SecretsPane, SecretEntryModal, type SecretDraft } from "../components/SecretsPane";
import type { GlobalEnvVar } from "../types";

const sampleVars: GlobalEnvVar[] = [
  {
    id: "v-1",
    key: "TAVILY_API_KEY",
    value: "tvly-secret-123456",
    description: "MCP: Tavily",
  },
  {
    id: "v-2",
    key: "SHORT_VAL",
    value: "abc12",
    description: "Short token",
  },
];

function renderPane(
  vars: GlobalEnvVar[] = sampleVars,
  onRefresh = vi.fn().mockResolvedValue(undefined),
  onEdit = vi.fn(),
) {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <SecretsPane globalVars={vars} onRefresh={onRefresh} onEdit={onEdit} />
      </ToastProvider>
    </I18nProvider>,
  );
}

function renderModal(
  draft: SecretDraft,
  existingVars: GlobalEnvVar[] = sampleVars,
  onClose = vi.fn(),
  onSaved = vi.fn(),
) {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <SecretEntryModal
          draft={draft}
          existingVars={existingVars}
          onClose={onClose}
          onSaved={onSaved}
        />
      </ToastProvider>
    </I18nProvider>,
  );
}

describe("SecretsPane & SecretEntryModal", () => {
  const mockInvoke = vi.mocked(invoke);
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("masks all secret values by default and toggles reveal per item", () => {
    renderPane();

    expect(screen.getByText("tvl••••56")).toBeTruthy();
    expect(screen.getByText("••••••")).toBeTruthy();
    expect(screen.queryByText("tvly-secret-123456")).toBeNull();
    expect(screen.queryByText("abc12")).toBeNull();

    const showButtons = screen.getAllByRole("button", { name: "显示" });
    fireEvent.click(showButtons[0]);

    expect(screen.getByText("tvly-secret-123456")).toBeTruthy();
    expect(screen.queryByText("abc12")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "隐藏" }));
    expect(screen.queryByText("tvly-secret-123456")).toBeNull();
  });

  it("copies secret value and $LOOM reference", async () => {
    renderPane();

    const copyValBtns = screen.getAllByRole("button", { name: "复制值" });
    await act(async () => {
      fireEvent.click(copyValBtns[0]);
    });
    expect(writeText).toHaveBeenCalledWith("tvly-secret-123456");

    const copyRefBtns = screen.getAllByRole("button", { name: "复制引用" });
    await act(async () => {
      fireEvent.click(copyRefBtns[0]);
    });
    expect(writeText).toHaveBeenCalledWith("$LOOM:TAVILY_API_KEY");
  });

  it("filters secrets by key and description", () => {
    renderPane();

    const search = screen.getByPlaceholderText("搜索键名或备注");
    fireEvent.change(search, { target: { value: "short" } });

    expect(screen.getByText("SHORT_VAL")).toBeTruthy();
    expect(screen.queryByText("TAVILY_API_KEY")).toBeNull();

    fireEvent.change(search, { target: { value: "nonexistent-key" } });
    expect(screen.getByText("没有匹配的密钥")).toBeTruthy();
  });

  it("requires two-click confirmation to delete a secret", async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    renderPane(sampleVars, onRefresh);

    const deleteBtns = screen.getAllByRole("button", { name: "删除" });
    fireEvent.click(deleteBtns[0]);
    expect(mockInvoke).not.toHaveBeenCalledWith("delete_global_env_var", expect.anything());

    const confirmBtn = screen.getByRole("button", { name: "确认删除" });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    expect(mockInvoke).toHaveBeenCalledWith("delete_global_env_var", { id: "v-1" });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("validates key format and duplicates before creating", async () => {
    const onSaved = vi.fn();
    renderModal({ mode: "add" }, sampleVars, vi.fn(), onSaved);

    fireEvent.change(screen.getByLabelText("键名"), { target: { value: "1BAD-KEY" } });
    fireEvent.change(screen.getByLabelText("密钥值"), { target: { value: "sk-123" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("create_global_env_var", expect.anything());

    fireEvent.change(screen.getByLabelText("键名"), { target: { value: "TAVILY_API_KEY" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(mockInvoke).not.toHaveBeenCalledWith("create_global_env_var", expect.anything());

    fireEvent.change(screen.getByLabelText("键名"), { target: { value: "OPENAI_API_KEY" } });
    fireEvent.change(screen.getByLabelText("备注（可选）"), { target: { value: "OpenAI" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });

    expect(mockInvoke).toHaveBeenCalledWith("create_global_env_var", {
      key: "OPENAI_API_KEY",
      value: "sk-123",
      description: "OpenAI",
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("updates existing secret and supports value visibility toggle in modal", async () => {
    const onSaved = vi.fn();
    renderModal({ mode: "edit", item: sampleVars[0] }, sampleVars, vi.fn(), onSaved);

    const valInput = screen.getByLabelText("密钥值") as HTMLInputElement;
    expect(valInput.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示" }));
    expect(valInput.type).toBe("text");

    fireEvent.change(valInput, { target: { value: "tvly-updated-999999" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });

    expect(mockInvoke).toHaveBeenCalledWith("update_global_env_var", {
      id: "v-1",
      key: "TAVILY_API_KEY",
      value: "tvly-updated-999999",
      description: "MCP: Tavily",
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
