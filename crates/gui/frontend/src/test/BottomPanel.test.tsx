import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { I18nProvider, translate } from "../I18nContext";
import BottomPanel from "../components/BottomPanel";
import type { Project } from "../types";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

function TestWrapper({ children }: { children: React.ReactNode }) {
  return <I18nProvider>{children}</I18nProvider>;
}

const mockProjects: Project[] = [
  { id: "p-1", name: "Project Alpha", root_path: "/alpha", env_profiles: {}, quick_commands: [] },
  { id: "p-2", name: "Project Beta", root_path: "/beta", env_profiles: {}, quick_commands: [] },
];

describe("BottomPanel", () => {
  it("renders extensions (mcpConsole) button between add and settings and navigates to console", () => {
    const onNavigate = vi.fn();
    const onRegisterProject = vi.fn();

    render(
      <TestWrapper>
        <BottomPanel
          enabled={true}
          projects={mockProjects}
          selectedProjectId="p-1"
          onProjectSelect={vi.fn()}
          compositeStates={{}}
          onNavigate={onNavigate}
          onRegisterProject={onRegisterProject}
          page="workspace"
        />
      </TestWrapper>
    );

    const addBtn = screen.getByTitle(translate("zh", "proj.sidebar.add"));
    const consoleBtn = screen.getByTitle(translate("zh", "nav.mcpConsole"));
    const settingsBtn = screen.getByTitle(translate("zh", "nav.settings"));

    expect(addBtn).toBeInTheDocument();
    expect(consoleBtn).toBeInTheDocument();
    expect(settingsBtn).toBeInTheDocument();

    // Verify order: add -> console -> settings
    const actionGroup = consoleBtn.parentElement;
    expect(actionGroup).toBeTruthy();
    const children = Array.from(actionGroup!.children);
    expect(children.indexOf(addBtn)).toBeLessThan(children.indexOf(consoleBtn));
    expect(children.indexOf(consoleBtn)).toBeLessThan(children.indexOf(settingsBtn));

    fireEvent.click(consoleBtn);
    expect(onNavigate).toHaveBeenCalledWith("console");
  });

  it("highlights extensions button when page is console", () => {
    render(
      <TestWrapper>
        <BottomPanel
          enabled={true}
          projects={mockProjects}
          selectedProjectId="p-1"
          onProjectSelect={vi.fn()}
          compositeStates={{}}
          onNavigate={vi.fn()}
          page="console"
        />
      </TestWrapper>
    );

    const consoleBtn = screen.getByTitle(translate("zh", "nav.mcpConsole"));
    expect(consoleBtn).toHaveStyle({ background: "var(--accent-purple)" });
  });
});
