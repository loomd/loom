import React, { useState, useEffect } from "react";
import { useI18n } from "../../I18nContext";
import { useToast } from "../../ToastContext";
import WhatsNewDialog from "../../components/WhatsNewDialog";
import {
	getAutostart,
	setAutostart,
	getUpdateCheckInterval,
	setUpdateCheckInterval,
	getRestoreTerminals,
	setRestoreTerminals,
	getAgentNotificationEnabled,
	setAgentNotificationEnabled as apiSetAgentNotificationEnabled,
	getWhatsNewAll,
	type WindowMaterial,
} from "../../api";
import { parseArgbColor, createArgbColor, normalizeBorderColorToCss, composeTerminalFontFamily } from "../../utils";
import type { DownloadProgress } from "../../hooks/useUpdateChecker";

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
}

const PRESETS = [
	"System Default",
	"Plus Jakarta Sans",
	"HarmonyOS Sans SC",
	"Inter",
	"Outfit",
	"JetBrains Mono",
	"Fira Code",
];

const TERMINAL_LATIN_PRESETS = [
	{ labelKey: "settings.font.latinDefault", value: 'Consolas, "Courier New", monospace' },
	{ labelKey: "settings.font.latinJetBrains", value: "JetBrains Mono" },
	{ labelKey: "settings.font.latinFira", value: "Fira Code" },
	{ labelKey: "settings.font.latinConsolas", value: "Consolas" },
	{ labelKey: "settings.font.latinCascadia", value: "Cascadia Code" },
];

const TERMINAL_CJK_PRESETS = [
	{ labelKey: "settings.font.cjkDefault", value: "None" },
	{ labelKey: "settings.font.cjkWenkai", value: "LXGW WenKai Mono" },
	{ labelKey: "settings.font.cjkSarasa", value: "Sarasa Term SC" },
];

const SHELL_BORDER_WIDTH_OPTIONS = [
	{ label: "1", value: "1px" },
	{ label: "1.5", value: "1.5px" },
	{ label: "2", value: "2px" },
	{ label: "2.5", value: "2.5px" },
	{ label: "3", value: "3px" },
];

const SHELL_BORDER_PRESET_COLORS = [
	{ labelKey: "settings.shellBorder.color.purple", value: "#8b5cf6" },
	{ labelKey: "settings.shellBorder.color.blue", value: "#3b82f6" },
	{ labelKey: "settings.shellBorder.color.emerald", value: "#10b981" },
	{ labelKey: "settings.shellBorder.color.cyan", value: "#06b6d4" },
	{ labelKey: "settings.shellBorder.color.yellow", value: "#eab308" },
	{ labelKey: "settings.shellBorder.color.orange", value: "#f97316" },
	{ labelKey: "settings.shellBorder.color.rose", value: "#f43f5e" },
	{ labelKey: "settings.shellBorder.color.pink", value: "#ec4899" },
	{ labelKey: "settings.shellBorder.color.neonPurple", value: "#a855f7" },
	{ labelKey: "settings.shellBorder.color.teal", value: "#14b8a6" },
	{ labelKey: "settings.shellBorder.color.amber", value: "#f59e0b" },
	{ labelKey: "settings.shellBorder.color.white", value: "#e4e4e7" },
];

const THEME_OPTIONS: Array<{
	id: "day" | "gray";
	labelKey: "settings.theme.day" | "settings.theme.gray";
}> = [
	{ id: "day", labelKey: "settings.theme.day" },
	{ id: "gray", labelKey: "settings.theme.gray" },
];

function SettingsSwitch({
	checked,
	onClick,
	dataTestId,
	ariaLabel,
}: {
	checked: boolean;
	onClick: () => void;
	dataTestId?: string;
	ariaLabel?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			data-testid={dataTestId}
			onClick={onClick}
			className={`settings-switch ${checked ? "is-on" : ""}`}
		>
			<span className="settings-switch-thumb" />
		</button>
	);
}

function SettingsSegmented<T extends string>({
	value,
	options,
	onChange,
}: {
	value: T;
	options: ReadonlyArray<{ value: T; label: string }>;
	onChange: (value: T) => void;
}) {
	return (
		<div className="settings-segmented">
			{options.map((opt) => {
				const isSelected = value === opt.value;
				return (
					<button
						key={opt.value}
						type="button"
						onClick={() => onChange(opt.value)}
						className={`settings-seg-btn ${isSelected ? "active" : ""}`}
					>
						{opt.label}
					</button>
				);
			})}
		</div>
	);
}

export default function GeneralSettingsTab({
	theme,
	onThemeChange,
	windowMaterial = "acrylic",
	windowOpacity = 88,
	onWindowMaterialChange,
	onWindowOpacityChange,
	projectColumnAlign,
	onProjectColumnAlignChange,
	fontFamily,
	fontSize,
	terminalFontSize = "15px",
	terminalFontFamily = 'Consolas, "Courier New", monospace',
	terminalCjkFontFamily = "Sarasa Term SC",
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
	rightPanelEnabled = false,
	onRightPanelEnabledChange,
	topPanelEnabled = false,
	onTopPanelEnabledChange,
	bottomPanelEnabled = false,
	onBottomPanelEnabledChange,
	shellBorderEnabled = false,
	onShellBorderEnabledChange,
	shellBorderColor = "#8b5cf6",
	onShellBorderColorChange,
	shellBorderWidth = "1px",
	onShellBorderWidthChange,
	hermesEnabled = false,
	onHermesEnabledChange,
	automationsEnabled = true,
	onAutomationsEnabledChange,
}: Props) {
	const { t, language, setLanguage } = useI18n();
	const toast = useToast();
	const [appVersion, setAppVersion] = useState<string>("0.1.5");
	const [autostartEnabled, setAutostartEnabled] = useState<boolean>(false);
	const [restoreTerminalsEnabled, setRestoreTerminalsEnabled] = useState<boolean>(true);
	const [agentNotificationEnabled, setAgentNotificationEnabled] = useState<boolean>(true);
	const [showColorModal, setShowColorModal] = useState<boolean>(false);
	const [tempColor, setTempColor] = useState<string>(shellBorderColor);
	const [isChecking, setIsChecking] = useState<boolean>(false);
	const [checkInterval, setCheckInterval] = useState<string>("");
	const [showChangelog, setShowChangelog] = useState<boolean>(false);
	const [changelogEntries, setChangelogEntries] = useState<Array<{ version: string; content: string }>>([]);

	const handleOpenChangelog = async () => {
		try {
			const raw = await getWhatsNewAll();
			setChangelogEntries(raw.map(([version, content]) => ({ version, content })));
			setShowChangelog(true);
		} catch (e) {
			console.error("Failed to load changelog entries:", e);
			toast.error(t("settings.toast.changelogLoadFailed"));
		}
	};

	useEffect(() => {
		import("@tauri-apps/api/app")
			.then(({ getVersion }) => {
				getVersion()
					.then((v) => setAppVersion(v))
					.catch((err) => {
						console.error("Failed to get app version:", err);
						toast.error(t("settings.toast.versionFetchFailed"));
					});
			})
			.catch((err) => {
				console.error("Failed to import @tauri-apps/api/app:", err);
				toast.error(t("settings.toast.versionFetchFailed"));
			});

		getAutostart()
			.then((enabled) => setAutostartEnabled(enabled))
			.catch((err) => console.error("Failed to fetch autostart status:", err));

		getRestoreTerminals()
			.then((enabled) => setRestoreTerminalsEnabled(enabled))
			.catch((err) => console.error("Failed to fetch restore terminals status:", err));

		getAgentNotificationEnabled()
			.then((enabled) => setAgentNotificationEnabled(enabled))
			.catch((err) => console.error("Failed to fetch agent notification status:", err));

		getUpdateCheckInterval()
			.then((interval) => setCheckInterval(interval || ""))
			.catch((err) => {
				console.error("Failed to get update check interval:", err);
				toast.error(t("settings.toast.intervalFetchFailed"));
			});
	}, [toast, t]);

	const handleChangeInterval = async (interval: string) => {
		try {
			await setUpdateCheckInterval(interval);
			setCheckInterval(interval);
			window.dispatchEvent(new Event("loom-update-check-interval-changed"));
		} catch (err) {
			console.error("Failed to set update check interval:", err);
		}
	};

	const handleManualCheck = async () => {
		if (isChecking) return;
		setIsChecking(true);
		try {
			await onCheckUpdate(true);
		} catch {
			console.error("Failed to manually check update");
		} finally {
			setIsChecking(false);
		}
	};

	const handleAutostartToggle = async (enabled: boolean) => {
		try {
			await setAutostart(enabled);
			setAutostartEnabled(enabled);
			toast.success(t("settings.toast.autostartSaved"));
		} catch (err) {
			console.error("Failed to set autostart status:", err);
			toast.error(t("settings.toast.autostartSaveFailed"));
		}
	};

	const handleRestoreTerminalsToggle = async (enabled: boolean) => {
		try {
			await setRestoreTerminals(enabled);
			setRestoreTerminalsEnabled(enabled);
			toast.success(t("settings.toast.restoreTerminalsSaved"));
		} catch (err) {
			console.error("Failed to set restore terminals status:", err);
			toast.error(t("settings.toast.restoreTerminalsSaveFailed"));
		}
	};

	const handleAgentNotificationToggle = async (enabled: boolean) => {
		try {
			await apiSetAgentNotificationEnabled(enabled);
			setAgentNotificationEnabled(enabled);
			toast.success(t("settings.toast.agentNotificationSaved"));
		} catch (err) {
			console.error("Failed to set agent notification status:", err);
			toast.error(t("settings.toast.agentNotificationSaveFailed"));
		}
	};

	const handleShellBorderToggle = (enabled: boolean) => {
		onShellBorderEnabledChange?.(enabled);
		toast.success(t("settings.toast.shellBorderSaved"));
	};

	const handleSaveBorderColor = (color: string) => {
		onShellBorderColorChange?.(color);
		toast.success(t("settings.toast.shellBorderColorSaved"));
		setShowColorModal(false);
	};

	const handleShellBorderWidthSelect = (width: string) => {
		onShellBorderWidthChange?.(width);
		toast.success(t("settings.toast.shellBorderWidthSaved"));
	};

	const handleOpenColorModal = () => {
		setTempColor(shellBorderColor);
		setShowColorModal(true);
	};

	const handleThemeSelect = async (newTheme: "day" | "gray") => {
		try {
			await onThemeChange(newTheme);
			toast.success(t("settings.toast.themeSaved"));
		} catch {
			toast.error(t("settings.toast.themeSaveFailed"));
		}
	};

	const handleWindowMaterialSelect = async (material: WindowMaterial) => {
		if (!onWindowMaterialChange) return;
		try {
			await onWindowMaterialChange(material);
			toast.success(t("settings.toast.materialSaved"));
		} catch {
			toast.error(t("settings.toast.materialSaveFailed"));
		}
	};

	const handleFontFamilySelect = async (family: string) => {
		try {
			await onFontFamilyChange(family);
			toast.success(t("settings.toast.fontSaved"));
		} catch {
			toast.error(t("settings.toast.fontSaveFailed"));
		}
	};

	const handleTerminalFontFamilySelect = async (family: string) => {
		try {
			await onTerminalFontFamilyChange?.(family);
			toast.success(t("settings.toast.fontSaved"));
		} catch {
			toast.error(t("settings.toast.fontSaveFailed"));
		}
	};

	const handleTerminalCjkFontFamilySelect = async (family: string) => {
		try {
			await onTerminalCjkFontFamilyChange?.(family);
			toast.success(t("settings.toast.fontSaved"));
		} catch {
			toast.error(t("settings.toast.fontSaveFailed"));
		}
	};

	const [, setFontLoadedTick] = useState(0);
	useEffect(() => {
		if (terminalCjkFontFamily && terminalCjkFontFamily !== "None" && typeof document !== "undefined" && document.fonts) {
			const fontQuery = `13px "${terminalCjkFontFamily}"`;
			document.fonts
				.load(fontQuery)
				.then(() => {
					setFontLoadedTick((v) => v + 1);
				})
				.catch(() => {});
		}
	}, [terminalCjkFontFamily]);

	const uiFontSizeNum = parseInt(fontSize, 10) || 16;
	const termFontSizeNum = parseInt(terminalFontSize, 10) || 15;

	return (
		<div className="settings-container">
			{/* Page Header */}
			<header className="settings-header">
				<div>
					<h1 className="settings-page-title">{t("settings.title")}</h1>
					<p className="settings-page-subtitle">{t("settings.subtitle")}</p>
				</div>
				<span className="settings-version-chip">Loom v{appVersion}</span>
			</header>

			{/* 1. Interface Theme & Language (side-by-side compact pair) */}
			<div className="settings-top-pair">
				<section className="settings-surface-box">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.theme.title")}</h2>
						<p className="settings-section-desc">{t("settings.theme.desc")}</p>
					</div>
					<div className="theme-options-grid">
						{THEME_OPTIONS.map((item) => {
							const isActive = theme === item.id;
							return (
								<button
									key={item.id}
									type="button"
									onClick={() => handleThemeSelect(item.id)}
									className={`theme-option-card ${isActive ? "theme-active active" : ""}`}
								>
									<span className="theme-option-info">
										<span className={`theme-swatch ${item.id === "day" ? "is-day" : "is-gray"}`} />
										<span className="theme-option-name">{t(item.labelKey)}</span>
									</span>
									<span className="theme-radio-dot">
										{isActive && <span className="theme-radio-inner" />}
									</span>
								</button>
							);
						})}
					</div>
				</section>

				<section className="settings-surface-box">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.lang.title")}</h2>
						<p className="settings-section-desc">{t("settings.lang.desc")}</p>
					</div>
					<div className="theme-options-grid">
						<button
							type="button"
							onClick={() => setLanguage("zh")}
							className={`theme-option-card ${language === "zh" ? "active" : ""}`}
						>
							<span className="theme-option-info">
								<span className="theme-lang-tag">中</span>
								<span className="theme-option-name">简体中文</span>
							</span>
							<span className="theme-radio-dot">
								{language === "zh" && <span className="theme-radio-inner" />}
							</span>
						</button>
						<button
							type="button"
							onClick={() => setLanguage("en")}
							className={`theme-option-card ${language === "en" ? "active" : ""}`}
						>
							<span className="theme-option-info">
								<span className="theme-lang-tag">EN</span>
								<span className="theme-option-name">English</span>
							</span>
							<span className="theme-radio-dot">
								{language === "en" && <span className="theme-radio-inner" />}
							</span>
						</button>
					</div>
				</section>
			</div>

			{/* 1.5 Window Material (Native Windows 11 Frosted Glass) */}
			<section className="settings-surface-box">
				<div className="settings-section-heading">
					<h2 className="settings-section-title">{t("settings.material.title")}</h2>
				</div>
				<div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
					<SettingsSegmented<WindowMaterial>
						value={windowMaterial}
						onChange={handleWindowMaterialSelect}
						options={[
							{ value: "off", label: t("settings.material.off") },
							{ value: "acrylic", label: t("settings.material.acrylic") },
						]}
					/>
					{windowMaterial !== "off" && (
						<div>
							<span className="settings-field-label">{t("settings.material.opacity")}</span>
							<div className="settings-size-row">
								<input
									type="range"
									min={30}
									max={95}
									step={1}
									value={windowOpacity}
									onChange={(e) => onWindowOpacityChange?.(Number(e.target.value))}
									style={{ flex: 1, accentColor: "var(--accent-purple)", cursor: "pointer" }}
								/>
								<span className="settings-size-val" style={{ minWidth: "38px", textAlign: "right" }}>
									{windowOpacity}%
								</span>
							</div>
						</div>
					)}
				</div>
			</section>

			{/* 2. Font Management */}
			<section className="settings-section">
				<div className="settings-section-head">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.font.title")}</h2>
						<p className="settings-section-desc">{t("settings.font.desc")}</p>
					</div>
				</div>

				<div className="settings-font-grid">
					{/* Column 1: UI Font */}
					<div className="settings-font-col">
						<div className="settings-section-heading">
							<div className="settings-font-col-title">{t("settings.font.uiSection")}</div>
							<div className="settings-font-col-desc">{t("settings.font.uiSectionDesc")}</div>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.family")}</span>
							<div className="settings-chip-grid">
								{PRESETS.map((preset) => {
									const isActive = fontFamily === preset;
									return (
										<button
											key={preset}
											type="button"
											onClick={() => handleFontFamilySelect(preset)}
											className={`settings-font-chip ${isActive ? "active" : ""}`}
											style={{ fontFamily: preset === "System Default" ? "inherit" : preset }}
										>
											{preset === "System Default" ? t("settings.font.systemDefault") : preset}
										</button>
									);
								})}
							</div>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.custom")}</span>
							<input
								className="input"
								placeholder={t("settings.font.customPlaceholder")}
								value={PRESETS.includes(fontFamily) ? "" : fontFamily}
								onChange={(e) => {
									const val = e.target.value;
									onFontFamilyChange(val || "System Default");
								}}
								style={{ width: "100%" }}
							/>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.uiSize")}</span>
							<div className="settings-size-row">
								<input
									type="range"
									min={10}
									max={36}
									step={1}
									value={uiFontSizeNum}
									onChange={(e) => onFontSizeChange(`${e.target.value}px`)}
									style={{ flex: 1, accentColor: "var(--accent-purple)", cursor: "pointer" }}
								/>
								<input
									type="number"
									min={10}
									max={36}
									className="input"
									style={{ width: "56px", padding: "4px 6px", textAlign: "center", fontSize: "12px", fontWeight: 600 }}
									value={uiFontSizeNum}
									onChange={(e) => {
										const val = parseInt(e.target.value, 10);
										if (!isNaN(val) && val >= 8 && val <= 72) {
											onFontSizeChange(`${val}px`);
										}
									}}
								/>
								<span className="settings-size-val" style={{ minWidth: "20px", textAlign: "left" }}>
									px
								</span>
							</div>
						</div>

						<div className="settings-font-preview">
							<span className="settings-field-label">{t("settings.font.preview")}</span>
							<div
								style={{
									fontFamily: fontFamily === "System Default" ? "inherit" : fontFamily,
									fontSize: fontSize,
									color: "var(--text-primary)",
									lineHeight: 1.5,
								}}
							>
								{t("settings.font.previewSample")}
							</div>
						</div>
					</div>

					{/* Column 2: Terminal Font */}
					<div className="settings-font-col">
						<div className="settings-section-heading">
							<div className="settings-font-col-title">{t("settings.font.termSection")}</div>
							<div className="settings-font-col-desc">{t("settings.font.termSectionDesc")}</div>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.termFamily")}</span>
							<div className="settings-chip-grid" style={{ marginBottom: "8px" }}>
								{TERMINAL_LATIN_PRESETS.map((preset) => {
									const isActive = terminalFontFamily === preset.value;
									return (
										<button
											key={preset.value}
											type="button"
											onClick={() => handleTerminalFontFamilySelect(preset.value)}
											className={`settings-font-chip ${isActive ? "active" : ""}`}
											style={{ fontFamily: preset.value }}
										>
											{t(preset.labelKey)}
										</button>
									);
								})}
							</div>
							<input
								className="input"
								placeholder={t("settings.font.customTermPlaceholder")}
								value={
									TERMINAL_LATIN_PRESETS.some((p) => p.value === terminalFontFamily)
										? ""
										: terminalFontFamily
								}
								onChange={(e) => {
									const val = e.target.value;
									onTerminalFontFamilyChange?.(val || 'Consolas, "Courier New", monospace');
								}}
								style={{ width: "100%" }}
							/>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.termCjkFamily")}</span>
							<div className="settings-chip-grid" style={{ marginBottom: "8px" }}>
								{TERMINAL_CJK_PRESETS.map((preset) => {
									const isActive = terminalCjkFontFamily === preset.value;
									return (
										<button
											key={preset.value}
											type="button"
											onClick={() => handleTerminalCjkFontFamilySelect(preset.value)}
											className={`settings-font-chip ${isActive ? "active" : ""}`}
											style={{ fontFamily: preset.value === "None" ? "inherit" : preset.value }}
										>
											{t(preset.labelKey)}
										</button>
									);
								})}
							</div>
							<input
								className="input"
								placeholder={t("settings.font.customCjkPlaceholder")}
								value={
									TERMINAL_CJK_PRESETS.some((p) => p.value === terminalCjkFontFamily)
										? ""
										: terminalCjkFontFamily
								}
								onChange={(e) => {
									const val = e.target.value;
									onTerminalCjkFontFamilyChange?.(val || "Sarasa Term SC");
								}}
								style={{ width: "100%" }}
							/>
						</div>

						<div>
							<span className="settings-field-label">{t("settings.font.termSize")}</span>
							<div className="settings-size-row">
								<input
									type="range"
									min={10}
									max={36}
									step={1}
									value={termFontSizeNum}
									onChange={(e) => onTerminalFontSizeChange?.(`${e.target.value}px`)}
									style={{ flex: 1, accentColor: "var(--accent-purple)", cursor: "pointer" }}
								/>
								<input
									type="number"
									min={10}
									max={36}
									className="input"
									style={{ width: "56px", padding: "4px 6px", textAlign: "center", fontSize: "12px", fontWeight: 600 }}
									value={termFontSizeNum}
									onChange={(e) => {
										const val = parseInt(e.target.value, 10);
										if (!isNaN(val) && val >= 8 && val <= 72) {
											onTerminalFontSizeChange?.(`${val}px`);
										}
									}}
								/>
								<span className="settings-size-val" style={{ minWidth: "20px", textAlign: "left" }}>
									px
								</span>
							</div>
						</div>

						<div className="settings-font-preview" style={{ background: "var(--terminal-bg, #1E1F22)" }}>
							<span className="settings-field-label" style={{ color: theme === "day" ? "#475569" : "#a1a1aa" }}>
								{t("settings.font.termPreview")}
							</span>
							<div
								style={{
									fontFamily: composeTerminalFontFamily(terminalFontFamily, terminalCjkFontFamily),
									fontSize: terminalFontSize || "15px",
									fontWeight: 400,
									lineHeight: 1.5,
									color: theme === "day" ? "#111827" : "#e4e4e7",
								}}
							>
								<div>
									<span style={{ color: theme === "day" ? "#15803d" : "#4ade80" }}>user@loom</span>:
									<span style={{ color: theme === "day" ? "#1d4ed8" : "#60a5fa" }}>~/project</span>${" "}
									<span style={{ color: theme === "day" ? "#a16207" : "#facc15" }}>loom run test</span>
								</div>
								<div style={{ color: theme === "day" ? "#475569" : "#a1a1aa" }}>{t("settings.font.termPreviewSample1")}</div>
								<div style={{ color: theme === "day" ? "#15803d" : "#4ade80" }}>{t("settings.font.termPreviewSample2")}</div>
							</div>
						</div>
					</div>
				</div>
			</section>

			{/* 3. Panels & Navigation */}
			<section className="settings-section">
				<div className="settings-section-head">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.layout.title")}</h2>
						<p className="settings-section-desc">{t("settings.layout.desc")}</p>
					</div>
				</div>

				<div className="settings-panel-grid">
					<div className="settings-panel-card">
						<div className="settings-row-info">
							<div className="settings-row-title">
								<span>{t("proj.panel.left.enable")}</span>
								<span className="settings-badge-pin">{t("proj.panel.fixedOpen")}</span>
							</div>
							<div className="settings-row-desc">{t("proj.panel.left.desc")}</div>
						</div>
					</div>

					<div className="settings-panel-card">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("proj.panel.right.enable")}</div>
							<div className="settings-row-desc">{t("proj.panel.right.desc")}</div>
						</div>
						<SettingsSwitch
							checked={rightPanelEnabled}
							onClick={() => onRightPanelEnabledChange?.(!rightPanelEnabled)}
							ariaLabel={t("proj.panel.right.enable")}
						/>
					</div>

					<div className="settings-panel-card">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("proj.panel.top.enable")}</div>
							<div className="settings-row-desc">{t("proj.panel.top.desc")}</div>
						</div>
						<SettingsSwitch
							checked={topPanelEnabled}
							onClick={() => onTopPanelEnabledChange?.(!topPanelEnabled)}
							ariaLabel={t("proj.panel.top.enable")}
						/>
					</div>

					<div className="settings-panel-card">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("proj.panel.bottom.enable")}</div>
							<div className="settings-row-desc">{t("proj.panel.bottom.desc")}</div>
						</div>
						<SettingsSwitch
							checked={bottomPanelEnabled}
							onClick={() => onBottomPanelEnabledChange?.(!bottomPanelEnabled)}
							ariaLabel={t("proj.panel.bottom.enable")}
						/>
					</div>
				</div>

				<div className="settings-list">
					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.projectAlign.title")}</div>
							<div className="settings-row-desc">{t("settings.projectAlign.desc")}</div>
						</div>
						<SettingsSegmented
							value={projectColumnAlign === "center" ? "center" : "top"}
							options={[
								{ value: "top", label: t("settings.projectAlign.top") },
								{ value: "center", label: t("settings.projectAlign.center") },
							]}
							onChange={(val) => onProjectColumnAlignChange(val)}
						/>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("nav.automations")}</div>
							<div className="settings-row-desc">{t("settings.navSwitch.automationsDesc")}</div>
						</div>
						<SettingsSwitch
							checked={automationsEnabled}
							onClick={() => onAutomationsEnabledChange?.(!automationsEnabled)}
							ariaLabel={t("nav.automations")}
						/>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">Hermes</div>
							<div className="settings-row-desc">{t("settings.navSwitch.hermesDesc")}</div>
						</div>
						<SettingsSwitch
							checked={hermesEnabled}
							onClick={() => onHermesEnabledChange?.(!hermesEnabled)}
							ariaLabel="Hermes"
						/>
					</div>
				</div>
			</section>

			{/* 4. System Settings & Terminal */}
			<section className="settings-section">
				<div className="settings-section-head">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.system.title")}</h2>
						<p className="settings-section-desc">{t("settings.system.desc")}</p>
					</div>
				</div>

				<div className="settings-list">
					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.system.autostart")}</div>
							<div className="settings-row-desc">{t("settings.system.autostartDesc")}</div>
						</div>
						<SettingsSwitch
							checked={autostartEnabled}
							onClick={() => handleAutostartToggle(!autostartEnabled)}
							ariaLabel={t("settings.system.autostart")}
						/>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.system.restoreTerminals")}</div>
							<div className="settings-row-desc">{t("settings.system.restoreTerminalsDesc")}</div>
						</div>
						<SettingsSwitch
							checked={restoreTerminalsEnabled}
							onClick={() => handleRestoreTerminalsToggle(!restoreTerminalsEnabled)}
							ariaLabel={t("settings.system.restoreTerminals")}
						/>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.system.agentNotification")}</div>
							<div className="settings-row-desc">{t("settings.system.agentNotificationDesc")}</div>
						</div>
						<SettingsSwitch
							checked={agentNotificationEnabled}
							onClick={() => handleAgentNotificationToggle(!agentNotificationEnabled)}
							ariaLabel={t("settings.system.agentNotification")}
						/>
					</div>

					{/* Grouped Shell Border Settings */}
					<div className="settings-group-box">
						<div className="settings-group-main">
							<div className="settings-row-info">
								<div className="settings-row-title">{t("settings.system.shellBorder")}</div>
								<div className="settings-row-desc">{t("settings.system.shellBorderDesc")}</div>
							</div>
							<SettingsSwitch
								dataTestId="shell-border-toggle"
								checked={shellBorderEnabled}
								onClick={() => handleShellBorderToggle(!shellBorderEnabled)}
								ariaLabel={t("settings.system.shellBorder")}
							/>
						</div>

						<div className="settings-group-sub" style={{ opacity: shellBorderEnabled ? 1 : 0.72 }}>
							<div className="settings-sub-row">
								<div className="settings-row-info">
									<div className="settings-row-title">{t("settings.system.shellBorderColor")}</div>
									<div className="settings-row-desc">{t("settings.system.shellBorderColorDesc")}</div>
								</div>
								<button
									type="button"
									data-testid="shell-border-color-btn"
									onClick={handleOpenColorModal}
									className="settings-btn-flat"
								>
									<span
										style={{
											width: "13px",
											height: "13px",
											borderRadius: "3px",
											backgroundColor: normalizeBorderColorToCss(shellBorderColor),
											border: "1px solid var(--border-bright)",
											display: "inline-block",
											flexShrink: 0,
										}}
									/>
									<span style={{ fontFamily: "monospace", fontWeight: 500 }}>{shellBorderColor}</span>
								</button>
							</div>

							<div className="settings-sub-row">
								<div className="settings-row-info">
									<div className="settings-row-title">{t("settings.system.shellBorderWidth")}</div>
									<div className="settings-row-desc">{t("settings.system.shellBorderWidthDesc")}</div>
								</div>
								<div className="settings-segmented">
									{SHELL_BORDER_WIDTH_OPTIONS.map((opt) => {
										const isSelected = shellBorderWidth === opt.value || shellBorderWidth === opt.label;
										return (
											<button
												key={opt.value}
												type="button"
												data-testid={`shell-border-width-${opt.label}`}
												onClick={() => handleShellBorderWidthSelect(opt.value)}
												className={`settings-seg-btn ${isSelected ? "active" : ""}`}
												style={{ fontFamily: "monospace" }}
											>
												{opt.label}
											</button>
										);
									})}
								</div>
							</div>
						</div>
					</div>
				</div>
			</section>

			{/* 5. Version Info & Updates */}
			<section className="settings-section">
				<div className="settings-section-head">
					<div className="settings-section-heading">
						<h2 className="settings-section-title">{t("settings.version.title")}</h2>
						<p className="settings-section-desc">{t("settings.version.desc")}</p>
					</div>
					<button type="button" className="settings-btn-flat" onClick={handleOpenChangelog}>
						{t("settings.version.changelogBtn")}
					</button>
				</div>

				<div className="settings-list">
					<div className="settings-row" style={{ flexWrap: "wrap" }}>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								flexWrap: "wrap",
								gap: "8px",
								fontSize: "var(--fs-13)",
							}}
						>
							<span style={{ fontWeight: 600 }}>Loom v{appVersion}</span>
							<span style={{ color: "var(--text-tertiary)", fontSize: "var(--fs-12)" }}>(Stable)</span>
							{updateInfo && updateInfo.hasUpdate && (
								<div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
									<span
										style={{
											backgroundColor: "rgba(235, 94, 40, 0.14)",
											color: "#eb5e28",
											padding: "2px 8px",
											borderRadius: "999px",
											fontWeight: 600,
											fontSize: "11px",
											border: "1px solid rgba(235, 94, 40, 0.25)",
										}}
									>
										{t("settings.version.newUpdate")}
									</span>
									{downloadProgress && downloadProgress.status !== "idle" ? (
										<div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
											<span style={{ fontSize: "12px", color: "var(--accent-purple)", fontWeight: 500 }}>
												{downloadProgress.status === "downloading"
													? `${t("settings.version.progress.downloading")} ${downloadProgress.percent}%`
													: t("settings.version.progress.preparing")}
											</span>
											<div
												style={{
													width: "80px",
													height: "4px",
													backgroundColor: "var(--bg-elevated)",
													borderRadius: "2px",
													overflow: "hidden",
												}}
											>
												<div
													style={{
														width: `${downloadProgress.percent}%`,
														height: "100%",
														backgroundColor: "var(--accent-purple)",
														borderRadius: "2px",
														transition: "width 0.2s ease",
													}}
												/>
											</div>
										</div>
									) : (
										<>
											{onInstallUpdate && (
												<button
													type="button"
													onClick={onInstallUpdate}
													style={{
														color: "var(--accent-purple)",
														textDecoration: "underline",
														fontWeight: 600,
														cursor: "pointer",
														background: "none",
														border: "none",
														fontSize: "inherit",
														padding: 0,
													}}
												>
													{t("settings.version.installNow")}
												</button>
											)}
											{onSkipVersion && updateInfo.latestVersion && (
												<button
													type="button"
													onClick={() => onSkipVersion(updateInfo.latestVersion)}
													style={{
														color: "var(--text-tertiary)",
														fontWeight: 500,
														cursor: "pointer",
														background: "none",
														border: "none",
														fontSize: "12px",
														padding: "2px 6px",
													}}
												>
													{t("settings.version.skip")}
												</button>
											)}
										</>
									)}
								</div>
							)}
							{updateInfo && !updateInfo.hasUpdate && !updateInfo.error && (
								<span className="badge badge-emerald">{t("settings.version.upToDate")}</span>
							)}
							{updateInfo && updateInfo.error && (
								<span className="badge badge-red">{t("settings.version.checkFailed")}</span>
							)}
						</div>

						<button
							type="button"
							onClick={handleManualCheck}
							disabled={isChecking}
							className="settings-btn-flat primary"
						>
							{isChecking ? (
								<>
									<span
										className="scan-spinner"
										style={{ width: "12px", height: "12px", borderLeftColor: "transparent", margin: 0 }}
									/>
									{t("settings.version.checking")}
								</>
							) : (
								t("settings.version.check")
							)}
						</button>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.version.checkInterval.title")}</div>
							<div className="settings-row-desc">{t("settings.version.checkInterval.desc")}</div>
						</div>
						<SettingsSegmented
							value={checkInterval}
							options={[
								{ value: "", label: t("settings.version.checkInterval.never") },
								{ value: "30min", label: t("settings.version.checkInterval.30min") },
								{ value: "1h", label: t("settings.version.checkInterval.1h") },
							]}
							onChange={(val) => void handleChangeInterval(val)}
						/>
					</div>

					<div className="settings-row">
						<div className="settings-row-info">
							<div className="settings-row-title">{t("settings.agentUpdate.title")}</div>
							<div className="settings-row-desc">{t("settings.agentUpdate.desc")}</div>
						</div>
						<button
							type="button"
							className="settings-btn-flat"
							onClick={() => window.dispatchEvent(new Event("loom-check-agent-updates"))}
						>
							{t("settings.agentUpdate.checkBtn")}
						</button>
					</div>
				</div>
			</section>

			{showChangelog && (
				<WhatsNewDialog
					entries={changelogEntries}
					t={t}
					title={t("whatsnew.historyTitle")}
					closeOnBackdrop={true}
					onClose={() => setShowChangelog(false)}
				/>
			)}

			{showColorModal &&
				(() => {
					const parsedTemp = parseArgbColor(tempColor);
					return (
						<div
							data-testid="shell-border-color-modal"
							style={{
								position: "fixed",
								inset: 0,
								backgroundColor: "rgba(0, 0, 0, 0.6)",
								display: "flex",
								alignItems: "center",
								justifyContent: "center",
								zIndex: 1000,
							}}
							onClick={() => setShowColorModal(false)}
						>
							<div
								style={{
									backgroundColor: "var(--bg-modal)",
									border: "1px solid var(--border-mid)",
									borderRadius: "10px",
									padding: "20px",
									width: "90%",
									maxWidth: "430px",
									boxShadow: "none",
									display: "flex",
									flexDirection: "column",
									gap: "16px",
								}}
								onClick={(e) => e.stopPropagation()}
							>
								<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
									<div style={{ fontSize: "15px", fontWeight: 600, color: "var(--text-primary)" }}>
										{t("settings.shellBorder.modalTitle")}
									</div>
									<button
										type="button"
										onClick={() => setShowColorModal(false)}
										style={{
											background: "transparent",
											border: "none",
											color: "var(--text-secondary)",
											fontSize: "16px",
											cursor: "pointer",
											padding: "4px 8px",
											borderRadius: "4px",
											lineHeight: 1,
										}}
									>
										✕
									</button>
								</div>

								<div>
									<div style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "8px" }}>
										{t("settings.shellBorder.presets")}
									</div>
									<div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: "8px" }}>
										{SHELL_BORDER_PRESET_COLORS.map((c) => {
											const isSelected = parsedTemp.hexRgb.toLowerCase() === c.value.toLowerCase();
											return (
												<button
													key={c.value}
													type="button"
													title={t(c.labelKey)}
													onClick={() => {
														const presetParsed = parseArgbColor(c.value);
														const updated = createArgbColor(parsedTemp.a, presetParsed.r, presetParsed.g, presetParsed.b);
														setTempColor(parsedTemp.a < 1 ? updated.hexArgb : updated.hexRgb);
													}}
													style={{
														width: "100%",
														aspectRatio: "1",
														backgroundColor: c.value,
														borderRadius: "6px",
														border: isSelected ? "2px solid #ffffff" : "1px solid rgba(255,255,255,0.15)",
														outline: isSelected ? `2px solid ${c.value}` : "none",
														outlineOffset: "2px",
														cursor: "pointer",
														display: "flex",
														alignItems: "center",
														justifyContent: "center",
													}}
												>
													{isSelected && (
														<span style={{ color: "#ffffff", fontSize: "13px", fontWeight: "bold" }}>✓</span>
													)}
												</button>
											);
										})}
									</div>
								</div>

								<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
									<div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
										{t("settings.shellBorder.custom")}
									</div>
									<div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
										<input
											type="color"
											value={parsedTemp.hexRgb}
											onChange={(e) => {
												const rgbParsed = parseArgbColor(e.target.value);
												const updated = createArgbColor(parsedTemp.a, rgbParsed.r, rgbParsed.g, rgbParsed.b);
												setTempColor(parsedTemp.a < 1 ? updated.hexArgb : updated.hexRgb);
											}}
											style={{
												width: "42px",
												height: "34px",
												padding: 0,
												border: "1px solid var(--border-mid)",
												borderRadius: "6px",
												cursor: "pointer",
												backgroundColor: "transparent",
											}}
										/>
										<input
											type="text"
											className="input"
											value={tempColor}
											onChange={(e) => setTempColor(e.target.value)}
											placeholder={t("settings.shellBorder.inputPlaceholder")}
											style={{ flex: 1, fontFamily: "monospace", fontSize: "13px" }}
										/>
									</div>
								</div>

								<div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
									<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
										<span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
											{t("settings.system.shellBorderAlpha")}
										</span>
										<div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
											<span style={{ fontSize: "12px", fontFamily: "monospace", color: "var(--text-primary)" }}>
												{parsedTemp.alphaPercent}%
											</span>
											<span style={{ fontSize: "11px", fontFamily: "monospace", color: "var(--text-tertiary)" }}>
												(0x{parsedTemp.alphaHex.toUpperCase()})
											</span>
										</div>
									</div>
									<div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
										<input
											type="range"
											data-testid="shell-border-alpha-slider"
											min="0"
											max="100"
											step="1"
											value={parsedTemp.alphaPercent}
											onChange={(e) => {
												const newAlpha = parseInt(e.target.value, 10) / 100;
												const updated = createArgbColor(newAlpha, parsedTemp.r, parsedTemp.g, parsedTemp.b);
												setTempColor(newAlpha === 1 ? updated.hexRgb : updated.hexArgb);
											}}
											style={{ flex: 1, accentColor: "var(--accent-purple)", cursor: "pointer" }}
										/>
										<div style={{ display: "flex", gap: "4px" }}>
											{[100, 80, 50, 20].map((pct) => (
												<button
													key={pct}
													type="button"
													onClick={() => {
														const newAlpha = pct / 100;
														const updated = createArgbColor(newAlpha, parsedTemp.r, parsedTemp.g, parsedTemp.b);
														setTempColor(newAlpha === 1 ? updated.hexRgb : updated.hexArgb);
													}}
													style={{
														padding: "2px 6px",
														fontSize: "11px",
														fontFamily: "monospace",
														backgroundColor:
															parsedTemp.alphaPercent === pct ? "var(--accent-purple)" : "var(--bg-elevated)",
														color: parsedTemp.alphaPercent === pct ? "#ffffff" : "var(--text-secondary)",
														border: "1px solid var(--border-subtle)",
														borderRadius: "4px",
														cursor: "pointer",
													}}
												>
													{pct}%
												</button>
											))}
										</div>
									</div>
								</div>

								<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
									<div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
										{t("settings.shellBorder.previewLabel")}
									</div>
									<div
										style={{
											height: "52px",
											backgroundColor: "var(--terminal-bg, #1E1F22)",
											backgroundImage:
												theme === "day"
													? "linear-gradient(45deg, rgba(0,0,0,0.035) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.035) 75%), linear-gradient(45deg, rgba(0,0,0,0.035) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.035) 75%)"
													: "linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%), linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%)",
											backgroundSize: "16px 16px",
											backgroundPosition: "0 0, 8px 8px",
											borderRadius: "6px",
											border: `${shellBorderWidth || "1px"} solid ${parsedTemp.cssRgba}`,
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											padding: "0 14px",
											color: "var(--text-secondary)",
											fontSize: "12px",
											fontFamily: "monospace",
										}}
									>
										<span>{t("settings.shellBorder.previewTerm")}</span>
										<div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
											<span style={{ color: parsedTemp.cssRgba, fontWeight: 600 }}>{tempColor}</span>
											<span style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>{parsedTemp.cssRgba}</span>
										</div>
									</div>
								</div>

								<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "2px" }}>
									<button
										type="button"
										onClick={() => setTempColor("#8b5cf6")}
										style={{
											background: "transparent",
											border: "none",
											color: "var(--text-tertiary)",
											fontSize: "12px",
											cursor: "pointer",
											textDecoration: "underline",
										}}
									>
										{t("settings.shellBorder.resetDefault")}
									</button>
									<div style={{ display: "flex", gap: "8px" }}>
										<button type="button" className="settings-btn-flat" onClick={() => setShowColorModal(false)}>
											{t("cat.modal.btn.cancel")}
										</button>
										<button
											type="button"
											className="settings-btn-flat primary"
											onClick={() => handleSaveBorderColor(tempColor)}
										>
											{t("dialog.btn.confirm")}
										</button>
									</div>
								</div>
							</div>
						</div>
					);
				})()}
		</div>
	);
}
