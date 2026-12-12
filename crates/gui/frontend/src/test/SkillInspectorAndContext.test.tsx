import React from "react";
import { render, act } from "@testing-library/react";
import { screen, fireEvent } from "@testing-library/dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import { parseSkillMarkdown } from "../utils/skillMarkdown";
import { MarkdownPreview } from "../components/MarkdownPreview";
import { SkillInspectorModal } from "../components/SkillInspectorModal";
import { ProjectContextPanel } from "../components/ProjectContextPanel";

vi.mock("../components/FileEditor", () => ({
  FileEditor: ({
    filePath,
    onContentDirtyChange,
  }: {
    filePath: string;
    onContentDirtyChange?: (dirty: boolean) => void;
  }) => (
    <div data-testid="mock-file-editor">
      <span>{filePath}</span>
      <button type="button" onClick={() => onContentDirtyChange?.(true)}>
        mark-dirty
      </button>
    </div>
  ),
}));

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <I18nProvider initialLanguage="zh">
      <ToastProvider>
        <DialogProvider>{ui}</DialogProvider>
      </ToastProvider>
    </I18nProvider>,
  );
}

describe("parseSkillMarkdown & MarkdownPreview", () => {
  it("strips YAML frontmatter and extracts metadata", () => {
    const parsed = parseSkillMarkdown(
      "---\r\nname: demo-skill\r\ndescription: \"Trigger when reviewing specs\"\r\nversion: 1.2.0\r\n---\r\n# Hello\nBody",
    );
    expect(parsed.frontmatter?.name).toBe("demo-skill");
    expect(parsed.frontmatter?.description).toBe("Trigger when reviewing specs");
    expect(parsed.frontmatter?.version).toBe("1.2.0");
    expect(parsed.body).toBe("# Hello\nBody");
  });

  it("renders headings, alerts, tables, and navigates relative links", () => {
    const onNavigate = vi.fn();
    renderWithProviders(
      <MarkdownPreview
        content={[
          "# Title",
          "",
          "> [!TIP] Helpful tip line",
          "",
          "| Col A | Col B |",
          "| --- | --- |",
          "| val1 | [ref doc](references/guide.md) |",
        ].join("\n")}
        onNavigateRelativePath={onNavigate}
      />,
    );

    expect(screen.getByText("Title")).toBeTruthy();
    expect(screen.getByText("Helpful tip line")).toBeTruthy();
    expect(screen.getByText("val1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "ref doc" }));
    expect(onNavigate).toHaveBeenCalledWith("references/guide.md");
  });
});

describe("SkillInspectorModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("inspects multi-file skill, follows relative link, and toggles source edit", async () => {
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "skill_inspect_dir") {
        return Promise.resolve({
          name: "spec-skill",
          dir_path: "D:/skills/spec-skill",
          description: "Use when writing specs",
          version: "0.2.0",
          state: "enabled",
          files: [
            {
              rel_path: "SKILL.md",
              abs_path: "D:/skills/spec-skill/SKILL.md",
              is_main: true,
              size: 120,
            },
            {
              rel_path: "references/spec.md",
              abs_path: "D:/skills/spec-skill/references/spec.md",
              is_main: false,
              size: 80,
            },
          ],
        });
      }
      if (cmd === "read_text_file") {
        if (args?.filePath === "D:/skills/spec-skill/SKILL.md") {
          return Promise.resolve("---\ndescription: Use when writing specs\n---\nRead [Spec Guide](references/spec.md)");
        }
        if (args?.filePath === "D:/skills/spec-skill/references/spec.md") {
          return Promise.resolve("# Spec Guide\n\nSubfile content here");
        }
      }
      return Promise.resolve(undefined);
    });

    const onClose = vi.fn();
    renderWithProviders(
      <SkillInspectorModal
        dirPath="D:/skills/spec-skill"
        scopeLabel="Skill Hub"
        theme="gray"
        onClose={onClose}
      />,
    );
    await act(async () => {});

    expect(screen.getByText("spec-skill")).toBeTruthy();
    expect(screen.getByText("Use when writing specs")).toBeTruthy();
    expect(screen.getByText("2 个文件")).toBeTruthy();

    // Clicking relative link navigates to subfile
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Spec Guide" }));
    });
    expect(screen.getByText("Subfile content here")).toBeTruthy();

    // Switch to source edit mode
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "源码编辑" }));
    });
    expect(screen.getByTestId("mock-file-editor")).toBeTruthy();
    expect(screen.getByText("D:/skills/spec-skill/references/spec.md")).toBeTruthy();
  });
});

describe("ProjectContextPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists docs & skills, toggles skill with scope, imports from Hub, and promotes to Hub", async () => {
    const mockInvoke = invoke as ReturnType<typeof vi.fn>;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "get_language") return Promise.resolve("zh");
      if (cmd === "scan_project_agent_docs") {
        return Promise.resolve([
          {
            doc_type: "agents",
            file_name: "AGENTS.md",
            relative_path: "./AGENTS.md",
            absolute_path: "D:/repo/AGENTS.md",
          },
        ]);
      }
      if (cmd === "get_project_skills") {
        return Promise.resolve([
          {
            name: "local-skill",
            enabled: true,
            scope: "claude",
            dir_path: "D:/repo/.claude/skills/local-skill",
            skill_md_path: "D:/repo/.claude/skills/local-skill/SKILL.md",
            description: "Local workflow",
            version: "1.0.0",
            file_count: 1,
            in_hub: false,
          },
        ]);
      }
      if (cmd === "skills_overview") return Promise.resolve([]);
      if (cmd === "read_text_file") return Promise.resolve("# Repo Guidelines\n\nFollow rules.");
      if (cmd === "skill_inspect_dir") {
        return Promise.resolve({
          name: "local-skill",
          dir_path: "D:/repo/.claude/skills/local-skill",
          description: "Local workflow",
          version: "1.0.0",
          state: "enabled",
          files: [
            {
              rel_path: "SKILL.md",
              abs_path: "D:/repo/.claude/skills/local-skill/SKILL.md",
              is_main: true,
              size: 40,
            },
          ],
        });
      }
      if (cmd === "skill_hub_overview") {
        return Promise.resolve({
          hub_file: "~/.loom/skill-hub.json",
          ledger_file: "~/.loom/skill-ledger.json",
          skills_dir: "~/.loom/skills",
          skills: [
            {
              name: "hub-skill",
              dir_path: "~/.loom/skills/hub-skill",
              skill_md_path: "~/.loom/skills/hub-skill/SKILL.md",
              description: "From hub",
              version: "0.1.0",
              enabled: true,
              targets: ["all"],
              file_count: 1,
              states: [],
            },
          ],
        });
      }
      if (cmd === "import_hub_skill_to_project") {
        return Promise.resolve({
          name: "hub-skill",
          enabled: true,
          scope: "agents",
          dir_path: "D:/repo/.agents/skills/hub-skill",
          skill_md_path: "D:/repo/.agents/skills/hub-skill/SKILL.md",
          description: "From hub",
          version: "0.1.0",
          file_count: 1,
          in_hub: true,
        });
      }
      if (cmd === "toggle_project_skill") return Promise.resolve(undefined);
      if (cmd === "promote_project_skill_to_hub") return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    renderWithProviders(
      <ProjectContextPanel
        project={{
          id: "proj-1",
          name: "Repo",
          root_path: "D:/repo",
          env_profiles: {},
          quick_commands: [],
        }}
        active={true}
        theme="gray"
      />,
    );
    await act(async () => {});

    expect(screen.getByText("Follow rules.")).toBeTruthy();
    expect(screen.getByText("local-skill")).toBeTruthy();

    // Toggle skill with scope
    const toggleInput = screen.getByLabelText("local-skill toggle") as HTMLInputElement;
    await act(async () => {
      fireEvent.click(toggleInput);
    });
    expect(mockInvoke).toHaveBeenCalledWith("toggle_project_skill", {
      projectId: "proj-1",
      skillName: "local-skill",
      enabled: false,
      scope: "claude",
    });

    // Select skill and promote to Hub
    await act(async () => {
      fireEvent.click(screen.getByText("local-skill"));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收归扩展库" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("promote_project_skill_to_hub", {
      projectId: "proj-1",
      skillName: "local-skill",
      scope: "claude",
    });

    // Open Hub Picker & import skill
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "从扩展库导入" }));
    });
    expect(screen.getByText("hub-skill")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "导入" }));
    });
    expect(mockInvoke).toHaveBeenCalledWith("import_hub_skill_to_project", {
      projectId: "proj-1",
      skillName: "hub-skill",
    });
  });
});
