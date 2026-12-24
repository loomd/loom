import React from "react";
import { render, screen, fireEvent, waitFor, createEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider, translate } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import AutomationsPage from "../pages/AutomationsPage";
import type { AutomationHubOverview, Project } from "../types";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../components/TerminalTab", () => ({
  TerminalTab: () => <div data-testid="mock-terminal" />,
}));

vi.mock("../components/WindowControlButtons", () => ({
  default: () => <div data-testid="mock-window-controls" />,
}));

const projects: Project[] = [
  { id: "p-1", name: "Loom", root_path: "D:\\loom", env_profiles: {}, quick_commands: [] },
];

const overview: AutomationHubOverview = {
  hub_file: "C:\\Users\\demo\\.loom\\automations.json",
  feature_enabled: true,
  global_paused: false,
  rules: [
    {
      id: "zentao-nightly",
      name: "Zentao Nightly",
      description: "Internal bug check",
      enabled: true,
      project_id: "p-1",
      template_id: "tpl-1",
      mode: "agent_prompt",
      payload: "Check Zentao issues",
      cron: "0 20 * * *",
      timezone: "Asia/Shanghai",
      timeout_secs: 600,
      conflict_policy: "skip",
      notify_on_success: true,
      retain_runs: 20,
      created_at: "2026-12-22T00:00:00Z",
      updated_at: "2026-12-22T00:00:00Z",
      project_name: "Loom",
      project_root: "D:\\loom",
      template_name: "Work AGY",
      cli_name: "agy",
      cli_path: "agy",
      agent_kind: "agy",
      resolved_preview: "agy --print-timeout 600s -p <prompt>",
      next_run_at: "2026-12-22T12:00:00Z",
      run_count: 3,
      last_run: {
        id: "run-1",
        automation_id: "zentao-nightly",
        trigger: "schedule",
        status: "failed",
        started_at: "2026-12-21T12:00:00Z",
        finished_at: "2026-12-21T12:00:05Z",
        duration_ms: 5000,
        exit_code: 1,
        summary: "Network timeout connecting to tracker",
        has_artifact: true,
        run_dir: "C:\\Users\\demo\\.loom\\automations\\zentao-nightly\\runs\\run-1",
        error: "exit_code=1",
      },
      is_running: false,
      config_error: null,
    },
  ],
};

function renderPage(onAttentionCountChange = vi.fn()) {
  return render(
    <I18nProvider>
      <ToastProvider>
        <AutomationsPage
          active={true}
          projects={projects}
          theme="gray"
          onAttentionCountChange={onAttentionCountChange}
        />
      </ToastProvider>
    </I18nProvider>,
  );
}

describe("AutomationsPage", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string) => {
      switch (cmd) {
        case "get_cli_tools":
          return Promise.resolve([
            { id: "cli-1", name: "agy", path: "agy", version: "1.0", custom_env: {}, custom_args: [], is_agent: true },
          ]);
        case "get_templates":
          return Promise.resolve([
            { id: "tpl-1", cli_id: "cli-1", name: "Work AGY", args: [], env: {}, env_var_ids: [] },
          ]);
        case "get_global_env_vars":
          return Promise.resolve([]);
        case "get_loom_home_dir":
          return Promise.resolve("C:\\Users\\demo\\.loom");
        case "automation_hub_overview":
          return Promise.resolve(overview);
        case "automation_list_runs":
          return Promise.resolve([overview.rules[0].last_run]);
        case "automation_read_artifact":
          return Promise.resolve({
            run_id: "run-1",
            automation_id: "zentao-nightly",
            run_dir: "C:\\Users\\demo\\.loom\\automations\\zentao-nightly\\runs\\run-1",
            result_md: "# Zentao Summary\n3 open issues",
            output_log: "stderr: timeout",
            result_truncated: false,
            log_truncated: false,
          });
        case "automation_set_global_paused":
          return Promise.resolve(true);
        case "automation_delete":
          return Promise.resolve(true);
        default:
          return Promise.resolve(null);
      }
    });
  });

  it("renders rules, reports attention count, and opens deliverable drawer", async () => {
    const onAttention = vi.fn();
    renderPage(onAttention);

    await waitFor(() => {
      expect(screen.getByText("Zentao Nightly")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Work AGY").length).toBeGreaterThan(0);
    expect(screen.getByText("每天 20:00 (Asia/Shanghai)")).toBeInTheDocument();
    expect(screen.getByText("已运行 3 次")).toBeInTheDocument();
    expect(screen.queryByText("Network timeout connecting to tracker")).not.toBeInTheDocument();
    expect(onAttention).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.btn.artifact") }));
    await waitFor(() => {
      expect(screen.getByText(/# Zentao Summary/)).toBeInTheDocument();
    });
    expect(screen.getByText("agy --print-timeout 600s -p <prompt>")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.drawer.tabLog") }));
    expect(screen.getByText("stderr: timeout")).toBeInTheDocument();
  });

  it("keeps deliverable tab selected by default even when result.md is missing", async () => {
    const baseImpl = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "automation_read_artifact") {
        return Promise.resolve({
          run_id: "run-1",
          automation_id: "zentao-nightly",
          run_dir: "C:\\Users\\demo\\.loom\\automations\\zentao-nightly\\runs\\run-1",
          result_md: null,
          output_log: "hello log",
          result_truncated: false,
          log_truncated: false,
        });
      }
      return baseImpl ? baseImpl(cmd, args) : Promise.resolve(null);
    });

    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Zentao Nightly")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.btn.artifact") }));
    await waitFor(() => {
      expect(screen.getByText(translate("zh", "auto.drawer.noArtifact"))).toBeInTheDocument();
    });
    expect(screen.queryByText("hello log")).not.toBeInTheDocument();
  });

  it("supports two-step delete confirmation and global pause", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Zentao Nightly")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.globalPause") }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("automation_set_global_paused", { paused: true });
    });

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.btn.delete") }));
    expect(mockInvoke).not.toHaveBeenCalledWith("automation_delete", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.btn.confirmDelete") }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("automation_delete", { id: "zentao-nightly", purgeRuns: true });
    });
  });

  it("creates a rule using the visual interval schedule picker", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Zentao Nightly")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.btn.new") }));
    fireEvent.change(screen.getByPlaceholderText(translate("zh", "auto.field.namePlaceholder")), {
      target: { value: "Greeting" },
    });
    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.schedule.kind.interval") }));
    const textareas = document.querySelectorAll("textarea");
    fireEvent.change(textareas[0], { target: { value: "Say hello" } });
    fireEvent.click(screen.getByRole("button", { name: translate("zh", "auto.modal.save") }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "automation_upsert",
        expect.objectContaining({
          input: expect.objectContaining({
            name: "Greeting",
            cron: "*/10 * * * *",
          }),
        }),
      );
    });
  });

  it("persists manual drag reorder of rule cards and guards child dragLeave", async () => {
    const betaRule = {
      ...overview.rules[0],
      id: "beta-1",
      name: "Beta Rule",
      last_run: null,
      is_running: false,
    };
    const twoRules: AutomationHubOverview = {
      ...overview,
      rules: [overview.rules[0], betaRule],
    };
    const baseImpl = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "automation_hub_overview") return Promise.resolve(twoRules);
      return baseImpl ? baseImpl(cmd, args) : Promise.resolve(null);
    });

    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Beta Rule")).toBeInTheDocument();
    });

    const dragCard = screen.getByText("Zentao Nightly").closest(".auto-card") as HTMLElement;
    const dropCard = screen.getByText("Beta Rule").closest(".auto-card") as HTMLElement;
    const dropChild = screen.getByText("Beta Rule");
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn().mockReturnValue("zentao-nightly"),
      effectAllowed: "",
      dropEffect: "",
    } as unknown as DataTransfer;

    // External dragOver without starting on a card must be ignored.
    fireEvent.dragOver(dropCard, { dataTransfer });
    expect(dropCard.className).not.toContain("is-drag-over");

    fireEvent.dragStart(dragCard, { dataTransfer });
    fireEvent.dragOver(dropCard, { dataTransfer });
    expect(dropCard.className).toContain("is-drag-over-after");

    // Moving across a child element inside the target card keeps the indicator active.
    const leaveInside = createEvent.dragLeave(dropCard);
    Object.defineProperty(leaveInside, "relatedTarget", { value: dropChild });
    fireEvent(dropCard, leaveInside);
    expect(dropCard.className).toContain("is-drag-over-after");

    // Leaving the target card to an outside element clears the indicator.
    const leaveOutside = createEvent.dragLeave(dropCard);
    Object.defineProperty(leaveOutside, "relatedTarget", { value: dragCard });
    fireEvent(dropCard, leaveOutside);
    expect(dropCard.className).not.toContain("is-drag-over");

    // Re-enter and drop.
    fireEvent.dragOver(dropCard, { dataTransfer });
    expect(dropCard.className).toContain("is-drag-over-after");
    fireEvent.drop(dropCard, { dataTransfer });

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("automation_reorder", {
        ids: ["beta-1", "zentao-nightly"],
      });
    });

    const names = Array.from(document.querySelectorAll(".auto-card-name")).map((el) => el.textContent);
    expect(names).toEqual(["Beta Rule", "Zentao Nightly"]);
  });

  it("rolls back order by refreshing overview when reorder fails", async () => {
    const betaRule = {
      ...overview.rules[0],
      id: "beta-1",
      name: "Beta Rule",
      last_run: null,
      is_running: false,
    };
    const twoRules: AutomationHubOverview = {
      ...overview,
      rules: [overview.rules[0], betaRule],
    };
    let overviewCalls = 0;
    const baseImpl = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "automation_hub_overview") {
        overviewCalls += 1;
        return Promise.resolve(twoRules);
      }
      if (cmd === "automation_reorder") {
        return Promise.reject(new Error("disk read-only"));
      }
      return baseImpl ? baseImpl(cmd, args) : Promise.resolve(null);
    });

    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Beta Rule")).toBeInTheDocument();
    });
    const callsBeforeDrop = overviewCalls;

    const dragCard = screen.getByText("Zentao Nightly").closest(".auto-card") as HTMLElement;
    const dropCard = screen.getByText("Beta Rule").closest(".auto-card") as HTMLElement;
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn().mockReturnValue("zentao-nightly"),
      effectAllowed: "",
      dropEffect: "",
    } as unknown as DataTransfer;

    fireEvent.dragStart(dragCard, { dataTransfer });
    fireEvent.dragOver(dropCard, { dataTransfer });
    fireEvent.drop(dropCard, { dataTransfer });

    await waitFor(() => {
      expect(overviewCalls).toBeGreaterThan(callsBeforeDrop);
    });
    await waitFor(() => {
      const names = Array.from(document.querySelectorAll(".auto-card-name")).map((el) => el.textContent);
      expect(names).toEqual(["Zentao Nightly", "Beta Rule"]);
    });
  });
});
