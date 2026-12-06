import React, { useState, useEffect } from "react";
import { useI18n } from "../I18nContext";
import WindowControlButtons from "../components/WindowControlButtons";
import GeneralSettingsTab from "./settings/GeneralSettingsTab";
import CliToolsTab from "./settings/CliToolsTab";
import LibsTab from "./settings/LibsTab";
import EnvVarsPage from "./EnvVarsPage";
import type { DownloadProgress } from "../hooks/useUpdateChecker";
interface Props {
	theme: "day" | "gray";
	onThemeChange: (newTheme: "day" | "gray") => Promise<void>;
	projectColumnAlign: string;
	onProjectColumnAlignChange: (align: string) => Promise<void>;
	fontFamily: string;
	fontSize: string;
	terminalFontSize?: string;
	terminalFontFamily?: string;
	terminalCjkFontFamily?: string;
	onFontFamilyChange: (family: string) => void | Promise<void>;
	onFontSizeChange: (size: string) => void | Promise<void>;
	onTerminalFontSizeChange?: (size: string) => void | Promise<void>;
	onTerminalFontFamilyChange?: (family: string) => void | Promise<void>;
	onTerminalCjkFontFamilyChange?: (family: string) => void | Promise<void>;
	updateInfo?: {
		hasUpdate: boolean;
		latestVersion: string;
		body?: string;
		url?: string;
		error?: boolean;
	} | null;
	downloadProgress?: DownloadProgress | null;
	onCheckUpdate: (isManual: boolean) => Promise<void>;
	onInstallUpdate?: () => void;
	onSkipVersion?: (version: string) => void;
	floatingSidebarEnabled?: boolean;
	onFloatingSidebarEnabledChange?: (enabled: boolean) => void;
	floatingSidebarPosition?: "left" | "right" | "bottom";
	onFloatingSidebarPositionChange?: (position: "left" | "right" | "bottom") => void;
	sidebarCollapseEnabled?: boolean;
	onSidebarCollapseEnabledChange?: (enabled: boolean) => void;
	bottomPanelMode?: "embedded" | "floating";
	onBottomPanelModeChange?: (mode: "embedded" | "floating") => void;
	leftPanelEnabled?: boolean;
	onLeftPanelEnabledChange?: (enabled: boolean) => void;
	rightPanelEnabled?: boolean;
	onRightPanelEnabledChange?: (enabled: boolean) => void;
	topPanelEnabled?: boolean;
	onTopPanelEnabledChange?: (enabled: boolean) => void;
	bottomPanelEnabled?: boolean;
	onBottomPanelEnabledChange?: (enabled: boolean) => void;
	shellBorderEnabled?: boolean;
	onShellBorderEnabledChange?: (enabled: boolean) => void;
	shellBorderColor?: string;
	onShellBorderColorChange?: (color: string) => void;
	shellBorderWidth?: string;
	onShellBorderWidthChange?: (width: string) => void;
	hermesEnabled?: boolean;
	onHermesEnabledChange?: (enabled: boolean) => void;
	agentsGuideEnabled?: boolean;
	onAgentsGuideEnabledChange?: (enabled: boolean) => void;
	isSidebarCollapsed?: boolean;
	onToggleSidebar?: () => void;
}

type Tab = "general" | "tools" | "env" | "libs";

export default function SettingsPage({
	theme,
	onThemeChange,
	projectColumnAlign,
	onProjectColumnAlignChange,
	fontFamily,
	fontSize,
	terminalFontSize,
	terminalFontFamily,
	terminalCjkFontFamily,
	onFontFamilyChange,
	onFontSizeChange,
	onTerminalFontSizeChange,
	onTerminalFontFamilyChange,
	onTerminalCjkFontFamilyChange,
	updateInfo,
	downloadProgress,
	onCheckUpdate,
	onInstallUpdate,
	onSkipVersion,
	floatingSidebarEnabled = false,
	onFloatingSidebarEnabledChange,
	floatingSidebarPosition = "right",
	onFloatingSidebarPositionChange,
	sidebarCollapseEnabled = true,
	onSidebarCollapseEnabledChange,
	bottomPanelMode = "embedded",
	onBottomPanelModeChange,
	leftPanelEnabled = true,
	onLeftPanelEnabledChange,
	rightPanelEnabled = false,
	onRightPanelEnabledChange,
	topPanelEnabled = false,
	onTopPanelEnabledChange,
	bottomPanelEnabled = false,
	onBottomPanelEnabledChange,
	shellBorderEnabled,
	onShellBorderEnabledChange,
	shellBorderColor,
	onShellBorderColorChange,
	shellBorderWidth,
	onShellBorderWidthChange,
	hermesEnabled,
	onHermesEnabledChange,
	agentsGuideEnabled,
	onAgentsGuideEnabledChange,
	isSidebarCollapsed,
	onToggleSidebar,
}: Props) {
	const { t } = useI18n();
	const [activeSubTab, setActiveSubTab] = useState<Tab>("general");

	useEffect(() => {
		const handler = (e: Event) => {
			const detail = (e as CustomEvent<{ target: string }>).detail;
			if (detail?.target === "env-vars-section") setActiveSubTab("env");
			else if (detail?.target === "templates-section") setActiveSubTab("tools");
		};
		window.addEventListener("tour-navigate", handler);
		return () => window.removeEventListener("tour-navigate", handler);
	}, []);
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				height: "100%",
				gap: "12px",
				overflow: "hidden",
			}}
		>
			<div className="settings-topbar" data-tauri-drag-region>
				<div className="settings-topbar-drag" data-tauri-drag-region>
					{onToggleSidebar && (
						<button
							onClick={onToggleSidebar}
							className="sidebar-toggle-mini-btn"
							title={isSidebarCollapsed ? t("proj.sidebar.expand") : t("proj.sidebar.collapse")}
							style={{ marginLeft: "0px", marginRight: "0px" }}
						>
							{isSidebarCollapsed ? "▶" : "◀"}
						</button>
					)}
				</div>
				<div className="settings-topbar-nav" data-tauri-drag-region>
					<div className="settings-nav-pill" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={activeSubTab === "general"}
							className={`settings-nav-tab ${activeSubTab === "general" ? "active" : ""}`}
							onClick={() => setActiveSubTab("general")}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<line x1="4" y1="21" x2="4" y2="14" />
								<line x1="4" y1="10" x2="4" y2="3" />
								<line x1="12" y1="21" x2="12" y2="12" />
								<line x1="12" y1="8" x2="12" y2="3" />
								<line x1="20" y1="21" x2="20" y2="16" />
								<line x1="20" y1="12" x2="20" y2="3" />
								<line x1="1" y1="14" x2="7" y2="14" />
								<line x1="9" y1="8" x2="15" y2="8" />
								<line x1="17" y1="16" x2="23" y2="16" />
							</svg>
							<span>{t("settings.tab.appearance")}</span>
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={activeSubTab === "tools"}
							className={`settings-nav-tab ${activeSubTab === "tools" ? "active" : ""}`}
							onClick={() => setActiveSubTab("tools")}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<polyline points="4 17 10 11 4 5" />
								<line x1="12" y1="19" x2="20" y2="19" />
							</svg>
							<span>{t("settings.tab.tools")}</span>
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={activeSubTab === "env"}
							data-tour-target="env-vars-section"
							className={`settings-nav-tab ${activeSubTab === "env" ? "active" : ""}`}
							onClick={() => setActiveSubTab("env")}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1" />
								<path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1" />
							</svg>
							<span>{t("settings.tab.env")}</span>
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={activeSubTab === "libs"}
							className={`settings-nav-tab ${activeSubTab === "libs" ? "active" : ""}`}
							onClick={() => setActiveSubTab("libs")}
						>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<polygon points="12 2 2 7 12 12 22 7 12 2" />
								<polyline points="2 17 12 22 22 17" />
								<polyline points="2 12 12 17 22 12" />
							</svg>
							<span>{t("settings.tab.libs")}</span>
						</button>
					</div>
				</div>
				<div className="settings-topbar-optical-spacer" data-tauri-drag-region />
				<div className="settings-topbar-right" data-tauri-drag-region>
					<div className="remote-topbar-right">
						<WindowControlButtons />
					</div>
				</div>
			</div>

			<div
				style={{
					flexGrow: 1,
					minHeight: 0,
					overflowY: activeSubTab === "tools" || activeSubTab === "env" ? "hidden" : "auto",
				}}
			>
				{activeSubTab === "general" && (
					<GeneralSettingsTab
						theme={theme}
						onThemeChange={onThemeChange}
						projectColumnAlign={projectColumnAlign}
						onProjectColumnAlignChange={onProjectColumnAlignChange}
						fontFamily={fontFamily}
						fontSize={fontSize}
						terminalFontSize={terminalFontSize}
						terminalFontFamily={terminalFontFamily}
						terminalCjkFontFamily={terminalCjkFontFamily}
						onFontFamilyChange={onFontFamilyChange}
						onFontSizeChange={onFontSizeChange}
						onTerminalFontSizeChange={onTerminalFontSizeChange}
						onTerminalFontFamilyChange={onTerminalFontFamilyChange}
						onTerminalCjkFontFamilyChange={onTerminalCjkFontFamilyChange}
						updateInfo={updateInfo}
						downloadProgress={downloadProgress}
						onCheckUpdate={onCheckUpdate}
						onInstallUpdate={onInstallUpdate}
						onSkipVersion={onSkipVersion}
						floatingSidebarEnabled={floatingSidebarEnabled}
						onFloatingSidebarEnabledChange={onFloatingSidebarEnabledChange}
						floatingSidebarPosition={floatingSidebarPosition}
						onFloatingSidebarPositionChange={onFloatingSidebarPositionChange}
						sidebarCollapseEnabled={sidebarCollapseEnabled}
						onSidebarCollapseEnabledChange={onSidebarCollapseEnabledChange}
						bottomPanelMode={bottomPanelMode}
						onBottomPanelModeChange={onBottomPanelModeChange}
						leftPanelEnabled={leftPanelEnabled}
						onLeftPanelEnabledChange={onLeftPanelEnabledChange}
						rightPanelEnabled={rightPanelEnabled}
						onRightPanelEnabledChange={onRightPanelEnabledChange}
						topPanelEnabled={topPanelEnabled}
						onTopPanelEnabledChange={onTopPanelEnabledChange}
						bottomPanelEnabled={bottomPanelEnabled}
						onBottomPanelEnabledChange={onBottomPanelEnabledChange}
						shellBorderEnabled={shellBorderEnabled}
						onShellBorderEnabledChange={onShellBorderEnabledChange}
						shellBorderColor={shellBorderColor}
						onShellBorderColorChange={onShellBorderColorChange}
						shellBorderWidth={shellBorderWidth}
						onShellBorderWidthChange={onShellBorderWidthChange}
						hermesEnabled={hermesEnabled}
						onHermesEnabledChange={onHermesEnabledChange}
						agentsGuideEnabled={agentsGuideEnabled}
						onAgentsGuideEnabledChange={onAgentsGuideEnabledChange}
					/>
				)}
				{activeSubTab === "tools" && <CliToolsTab />}
				{activeSubTab === "env" && <EnvVarsPage />}
				{activeSubTab === "libs" && <LibsTab />}
			</div>
		</div>
	);
}
