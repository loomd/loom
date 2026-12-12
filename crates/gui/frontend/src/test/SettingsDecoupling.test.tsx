import React from "react";
import { render, act } from "@testing-library/react";
import { screen, fireEvent } from "@testing-library/dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { I18nProvider } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import { DialogProvider } from "../DialogContext";
import WindowControlButtons from "../components/WindowControlButtons";
import GeneralSettingsTab from "../pages/settings/GeneralSettingsTab";
import LibsTab from "../pages/settings/LibsTab";
import GlobalSkillModal from "../components/GlobalSkillModal";
import GlobalDocModal from "../components/GlobalDocModal";
import SettingsPage from "../pages/SettingsPage";
import type { GlobalSkillTemplate, GlobalDocTemplate } from "../types";

// Wrapper to provide i18n and toast context
function TestWrapper({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>
        <DialogProvider>{children}</DialogProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

// Helper to render with providers
function renderWithProviders(ui: React.ReactElement) {
  return render(ui, { wrapper: TestWrapper });
}

describe("WindowControlButtons", () => {
  it("renders maximize and close buttons", () => {
    const { container } = renderWithProviders(<WindowControlButtons />);
    const buttons = container.querySelectorAll("button");
    expect(buttons.length).toBe(3);
  });
});

describe("GeneralSettingsTab", () => {
  const defaultProps = {
    theme: "gray" as const,
    onThemeChange: vi.fn(async () => {}),
    projectColumnAlign: "top",
    onProjectColumnAlignChange: vi.fn(async () => {}),
    fontFamily: "Plus Jakarta Sans",
    fontSize: "14px",
    onFontFamilyChange: vi.fn(async () => {}),
    onFontSizeChange: vi.fn(async () => {}),
    onCheckUpdate: vi.fn(async () => {}),
    floatingSidebarEnabled: true,
    onFloatingSidebarEnabledChange: vi.fn(),
    floatingSidebarPosition: "right" as const,
    onFloatingSidebarPositionChange: vi.fn(),
    sidebarCollapseEnabled: false,
    onSidebarCollapseEnabledChange: vi.fn(),
    bottomPanelMode: "embedded" as const,
    onBottomPanelModeChange: vi.fn(),
  };

  it("renders theme section", async () => {
    await act(async () => {
      renderWithProviders(<GeneralSettingsTab {...defaultProps} />);
    });
    expect(screen.getByText("界面主题")).toBeInTheDocument();
  });

  it("renders font section", async () => {
    await act(async () => {
      renderWithProviders(<GeneralSettingsTab {...defaultProps} />);
    });
    expect(screen.getByText("字体管理")).toBeInTheDocument();
  });

  it("renders language section", async () => {
    await act(async () => {
      renderWithProviders(<GeneralSettingsTab {...defaultProps} />);
    });
    expect(screen.getByText("简体中文")).toBeInTheDocument();
    expect(screen.getByText("English")).toBeInTheDocument();
  });

  it("renders version info", async () => {
    await act(async () => {
      renderWithProviders(<GeneralSettingsTab {...defaultProps} />);
    });
    expect(screen.getAllByText(/Loom/).length).toBeGreaterThanOrEqual(1);
  });
});

describe("LibsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders skills and docs sections", async () => {
    await act(async () => {
      renderWithProviders(<LibsTab />);
    });
    const skills = screen.getAllByText((c: string) => c.includes("技能模版"));
    expect(skills.length).toBeGreaterThanOrEqual(1);
    const docs = screen.getAllByText((c: string) => c.includes("规则文档"));
    expect(docs.length).toBeGreaterThanOrEqual(1);
  });
});

describe("GlobalSkillModal", () => {
  const mockSkill: GlobalSkillTemplate = {
    id: "skill-1",
    name: "test-skill",
    description: "A test skill",
    content: "# Skill content",
    files: {},
  };

  it("renders in create mode", () => {
    renderWithProviders(
      <GlobalSkillModal onClose={vi.fn()} onSave={vi.fn()} />
    );
    expect(screen.getByText("新建全局技能文件夹")).toBeInTheDocument();
  });

  it("renders in edit mode", () => {
    renderWithProviders(
      <GlobalSkillModal skill={mockSkill} isEdit={true} onClose={vi.fn()} onSave={vi.fn()} />
    );
    expect(screen.getByText("编辑全局技能文件夹")).toBeInTheDocument();
  });
});

describe("GlobalDocModal", () => {
  const mockDoc: GlobalDocTemplate = {
    id: "doc-1",
    alias: "test-doc",
    default_filename: "TEST.md",
    content: "# Doc content",
  };

  it("renders in create mode", () => {
    renderWithProviders(
      <GlobalDocModal onClose={vi.fn()} onSave={vi.fn()} />
    );
    expect(screen.getByText("新建全局规则文档")).toBeInTheDocument();
  });

  it("renders in edit mode", () => {
    renderWithProviders(
      <GlobalDocModal doc={mockDoc} onClose={vi.fn()} onSave={vi.fn()} />
    );
    expect(screen.getByText("编辑全局规则文档")).toBeInTheDocument();
  });
});

describe("SettingsPage", () => {
  const defaultProps = {
    theme: "gray" as const,
    onThemeChange: vi.fn(async () => {}),
    projectColumnAlign: "top",
    onProjectColumnAlignChange: vi.fn(async () => {}),
    fontFamily: "Plus Jakarta Sans",
    fontSize: "14px",
    onFontFamilyChange: vi.fn(async () => {}),
    onFontSizeChange: vi.fn(async () => {}),
    onCheckUpdate: vi.fn(async () => {}),
    floatingSidebarEnabled: true,
    onFloatingSidebarEnabledChange: vi.fn(),
    floatingSidebarPosition: "right" as const,
    onFloatingSidebarPositionChange: vi.fn(),
    sidebarCollapseEnabled: false,
    onSidebarCollapseEnabledChange: vi.fn(),
    bottomPanelMode: "embedded" as const,
    onBottomPanelModeChange: vi.fn(),
  };

  it("renders page header with title", async () => {
    await act(async () => {
      renderWithProviders(<SettingsPage {...defaultProps} />);
    });
    const titles = screen.getAllByText("系统设置");
    expect(titles.length).toBeGreaterThanOrEqual(1);
  });

  it("renders only general and libs tab buttons without tools or env tabs", async () => {
    await act(async () => {
      renderWithProviders(<SettingsPage {...defaultProps} />);
    });
    expect(screen.getByText((c: string) => c.includes("配置选项"))).toBeInTheDocument();
    expect(screen.getByText((c: string) => c.includes("模版库管理"))).toBeInTheDocument();
    expect(screen.queryByText((c: string) => c.includes("Agent 工具"))).not.toBeInTheDocument();
    expect(screen.queryByText((c: string) => c.includes("环境变量"))).not.toBeInTheDocument();
  });

  it("shows general tab by default", async () => {
    await act(async () => {
      renderWithProviders(<SettingsPage {...defaultProps} />);
    });
    expect(screen.getByText("界面主题")).toBeInTheDocument();
  });

  it("switches to libs tab on click", async () => {
    await act(async () => {
      renderWithProviders(<SettingsPage {...defaultProps} />);
    });
    const libsTab = screen.getByText((c: string) => c.includes("模版库管理"));
    await act(async () => { fireEvent.click(libsTab); });
    const skills = screen.getAllByText((c: string) => c.includes("技能模版"));
    expect(skills.length).toBeGreaterThanOrEqual(1);
  });

  it("renders update download and installing progress in general tab", async () => {
    await act(async () => {
      renderWithProviders(
        <SettingsPage
          {...defaultProps}
          updateInfo={{
            hasUpdate: true,
            latestVersion: "0.8.0",
          }}
          downloadProgress={{
            status: "downloading",
            percent: 45,
          }}
        />,
      );
    });
    expect(screen.getByText(/45%/)).toBeInTheDocument();

    await act(async () => {
      renderWithProviders(
        <SettingsPage
          {...defaultProps}
          updateInfo={{
            hasUpdate: true,
            latestVersion: "0.8.0",
          }}
          downloadProgress={{
            status: "preparing",
            percent: 100,
          }}
        />,
      );
    });
    expect(screen.getByText("正在准备安装...")).toBeInTheDocument();
  });

  it("renders sidebar collapse button in top-left when onToggleSidebar is provided", async () => {
    const onToggleSidebar = vi.fn();
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = renderWithProviders(
        <SettingsPage {...defaultProps} isSidebarCollapsed={false} onToggleSidebar={onToggleSidebar} />,
      ));
    });
    const btn = container.querySelector(".sidebar-toggle-mini-btn") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toBe("◀");
    await act(async () => { fireEvent.click(btn); });
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });
});
