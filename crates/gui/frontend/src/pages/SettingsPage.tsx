import React from "react";
import { useI18n } from "../I18nContext";
import WindowControlButtons from "../components/WindowControlButtons";
import GeneralSettingsTab from "./settings/GeneralSettingsTab";
import type { WindowMaterial } from "../api";
import type { DownloadProgress } from "../hooks/useUpdateChecker";
interface Props {
	theme: "day" | "gray";
	onThemeChange: (newTheme: "day" | "gray") => Promise<void>;
	windowMaterial?: WindowMaterial;
	windowOpacity?: number;
	onWindowMaterialChange?: (material: WindowMaterial) => Promise<void>;
	onWindowOpacityChange?: (opacity: number) => void;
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
	automationsEnabled?: boolean;
	onAutomationsEnabledChange?: (enabled: boolean) => void;
	isSidebarCollapsed?: boolean;
	onToggleSidebar?: () => void;
}

export default function SettingsPage({
	theme,
	onThemeChange,
	windowMaterial = "acrylic",
	windowOpacity = 55,
	onWindowMaterialChange,
	onWindowOpacityChange,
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
	automationsEnabled,
	onAutomationsEnabledChange,
	isSidebarCollapsed,
	onToggleSidebar,
}: Props) {
	const { t } = useI18n();
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				height: "100%",
				overflow: "hidden",
			}}
		>
			<div className="window-topbar settings-topbar" data-tauri-drag-region>
				<div className="window-topbar-left settings-topbar-drag">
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
				<div className="window-topbar-right settings-topbar-right">
					<WindowControlButtons />
				</div>
			</div>

			<div
				style={{
					flexGrow: 1,
					minHeight: 0,
					overflowY: "auto",
				}}
			>
				<GeneralSettingsTab
					theme={theme}
					onThemeChange={onThemeChange}
					windowMaterial={windowMaterial}
					windowOpacity={windowOpacity}
					onWindowMaterialChange={onWindowMaterialChange}
					onWindowOpacityChange={onWindowOpacityChange}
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
					automationsEnabled={automationsEnabled}
					onAutomationsEnabledChange={onAutomationsEnabledChange}
				/>
			</div>
		</div>
	);
}
