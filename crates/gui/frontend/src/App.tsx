import React, { useState, useEffect, useCallback } from "react";
import "./index.css";
import GlobalErrorHandler from "./components/GlobalErrorHandler";
import { ToastProvider, useToast } from "./ToastContext";
import { I18nProvider, useI18n } from "./I18nContext";
import { DialogProvider } from "./DialogContext";
import SettingsPage from "./pages/SettingsPage";
import ProjectWorkspace from "./pages/ProjectWorkspace";
import RightSidebar from "./components/RightSidebar";
import AppLayout from "./components/AppLayout";
import Sidebar from "./components/Sidebar";
import TopPanel from "./components/TopPanel";
import WindowControlButtons from "./components/WindowControlButtons";
import UpdateToast from "./components/UpdateToast";
import WhatsNewDialog from "./components/WhatsNewDialog";
import AgentUpdateModal from "./components/AgentUpdateModal";
import NewProjectModal from "./components/NewProjectModal";

import SpawnAgentPanel from "./components/SpawnAgentPanel";
import BottomPanel from "./components/BottomPanel";
import { useProjects } from "./hooks/useProjects";
import type { BuiltinPaneKind } from "./hooks/useTabs";
import { useTheme } from "./hooks/useTheme";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import { useAgentUpdateChecker } from "./hooks/useAgentUpdateChecker";
import { useWhatsNew } from "./hooks/useWhatsNew";
import { useProjectCompositeStates } from "./hooks/useProjectCompositeStates";
import { markStartup } from "./startupTiming";
import {
	getFloatingSidebarEnabled, setFloatingSidebarEnabled as apiSetFloatingSidebarEnabled,
	getFloatingSidebarPosition, setFloatingSidebarPosition as apiSetFloatingSidebarPosition,
	getSidebarWidth, setSidebarWidth as setSidebarWidthBackend,
	getBottomPanelMode, setBottomPanelMode as apiSetBottomPanelMode,
	getBottomPanelHeight, setBottomPanelHeight as apiSetBottomPanelHeight,
	getShellBorderEnabled, setShellBorderEnabled as apiSetShellBorderEnabled,
	getShellBorderColor, setShellBorderColor as apiSetShellBorderColor,
	getShellBorderWidth, setShellBorderWidth as apiSetShellBorderWidth,
	setLeftPanelEnabled as apiSetLeftPanelEnabled,
	getRightPanelEnabled, setRightPanelEnabled as apiSetRightPanelEnabled,
	getTopPanelEnabled, setTopPanelEnabled as apiSetTopPanelEnabled,
	getBottomPanelEnabled, setBottomPanelEnabled as apiSetBottomPanelEnabled,
	getRightSidebarWidth, setRightSidebarWidth as apiSetRightSidebarWidth,
	getOpenProjectWindows,
	automationHubOverview,
	automationSetFeatureEnabled,
} from "./api";
import HermesPage from "./pages/HermesPage";
import McpSkillConsolePage from "./pages/McpSkillConsolePage";
import AutomationsPage from "./pages/AutomationsPage";
import { listen } from "@tauri-apps/api/event";
import type { Template, AgentNotificationPayload, Page, UiPluginView } from "./types";
import { projectPathKey } from "./utils";

function EmptyState({ onAdd, t }: { onAdd: () => void; t: (key: string) => string }) {
	return (
		<div className="empty-state-card" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px", padding: "60px", backgroundColor: "var(--bg-card)", borderRadius: "var(--radius-md)", textAlign: "center", margin: "0 auto", maxWidth: "600px" }}>
			<div style={{ fontSize: "3rem" }}>📁</div>
			<h2>{t("proj.empty.noProjects")}</h2>
			<p style={{ maxWidth: "400px", color: "var(--text-tertiary)", fontSize: "0.9rem" }}>{t("proj.empty.desc")}</p>
			<button className="btn btn-primary" data-tour-target="new-project-btn" onClick={onAdd}>{t("proj.btn.new")}</button>
		</div>
	);
}

function safeGetItem(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function safeSetItem(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// localStorage may be unavailable in some WebView contexts
	}
}

function getStandaloneProjectInfo(): { isStandalone: boolean; projectId?: string } {
	if (typeof window === "undefined") return { isStandalone: false };
	if (window.__LOOM_PROJECT_WINDOW__?.windowType === "project" && window.__LOOM_PROJECT_WINDOW__?.projectId) {
		return { isStandalone: true, projectId: window.__LOOM_PROJECT_WINDOW__.projectId };
	}
	try {
		const search = new URLSearchParams(window.location.search);
		const winType = search.get("windowType");
		const projId = search.get("projectId");
		if (winType === "project" && projId) {
			return { isStandalone: true, projectId: projId };
		}
	} catch {
		// ignore
	}
	return { isStandalone: false };
}

function App() {
	const { t } = useI18n();
	const toast = useToast();

	const standaloneInfo = getStandaloneProjectInfo();
	const isStandaloneProject = standaloneInfo.isStandalone;
	const standaloneProjectId = standaloneInfo.projectId;

	const [page, setPage] = useState<Page>("workspace");
	const p = useProjects(toast, t);
	const theme = useTheme(toast);
	const [openSubWindowProjectIds, setOpenSubWindowProjectIds] = useState<string[]>([]);

	const handleOpenAgentUpdateTerminal = useCallback(
		(cmd: string) => {
			if (p.projects.length === 0) return;
			const target =
				p.projects.find(
					(proj) => proj.id === p.selectedProjectId && !openSubWindowProjectIds.includes(proj.id),
				) ??
				p.projects.find((proj) => !openSubWindowProjectIds.includes(proj.id)) ??
				p.projects[0];
			if (!target) return;
			setPage("workspace");
			p.setSelectedProjectId(target.id);
			// 等待工作区切回可见状态并挂载事件监听后再打开终端执行更新命令
			requestAnimationFrame(() => {
				requestAnimationFrame(() => {
					window.dispatchEvent(new CustomEvent("loom-open-terminal-cmd", { detail: { cmd } }));
				});
			});
		},
		[openSubWindowProjectIds, p, setPage],
	);

	const { whatsNewState, dismissWhatsNew } = useWhatsNew();
	const agentUpdater = useAgentUpdateChecker({
		hasProjects: p.projects.length > 0,
		isStandaloneProject,
		suppressAutoModal: Boolean(whatsNewState?.show),
		onOpenTerminal: handleOpenAgentUpdateTerminal,
		t,
		toast,
	});
	const updater = useUpdateChecker(t, toast, {
		onCheck: isStandaloneProject
			? undefined
			: (isManual) => {
					void agentUpdater.performCheck(isManual);
				},
	});
	const compositeStates = useProjectCompositeStates(p.projects);

	// 监听子窗口状态与初始化
	useEffect(() => {
		if (isStandaloneProject) return;

		getOpenProjectWindows()
			.then((res) => {
				if (Array.isArray(res)) setOpenSubWindowProjectIds(res);
			})
			.catch(() => {});

		let unlisten: (() => void) | undefined;
		listen<string[]>("open-project-windows-changed", (event) => {
			if (Array.isArray(event.payload)) {
				setOpenSubWindowProjectIds(event.payload);
			}
		}).then((fn) => {
			unlisten = fn;
		});

		return () => {
			unlisten?.();
		};
	}, [isStandaloneProject]);

	// 主窗口避让逻辑：如果当前选中的项目已被子窗口接管，主窗口自动切走
	const { selectedProjectId, projects, setSelectedProjectId } = p;
	useEffect(() => {
		if (isStandaloneProject) return;
		const openIds = Array.isArray(openSubWindowProjectIds) ? openSubWindowProjectIds : [];
		if (selectedProjectId && openIds.includes(selectedProjectId)) {
			const nextAvailable = projects.find(
				(proj) => !openIds.includes(proj.id) && proj.id !== selectedProjectId
			);
			if (nextAvailable) {
				setSelectedProjectId(nextAvailable.id);
			} else {
				setSelectedProjectId("");
			}
		}
	}, [isStandaloneProject, selectedProjectId, openSubWindowProjectIds, projects, setSelectedProjectId]);

	useEffect(() => {
		markStartup("App mounted (first React commit)");
		const raf = requestAnimationFrame(() => requestAnimationFrame(() => {
			markStartup("first paint done (double rAF)");
		}));
		return () => cancelAnimationFrame(raf);
	}, []);

	// External changes to loom.json (e.g. the `loom` CLI adding/removing templates)
	// arrive as a Tauri `config-changed` event. Bridge it into the existing
	// `loom-refresh-data` DOM event so all pages refresh their data in real time.
	useEffect(() => {
		let unlisten: (() => void) | undefined;
		listen("config-changed", () => {
			window.dispatchEvent(new Event("loom-refresh-data"));
		}).then((fn) => {
			unlisten = fn;
		});
		return () => {
			unlisten?.();
		};
	}, []);

	// 系统通知被点击时后端已唤醒主窗口，并派发 `agent-notification-activate` 事件。
	// 这里只负责切回工作区并选中对应项目，不强制跳到具体会话，避免打断用户当前视线。
	// projects 与选中 setter 每帧都可能变化，用 ref 承接以保持事件监听器稳定不反复重订阅。
	const projectsRef = React.useRef(p.projects);
	const selectProjectRef = React.useRef(p.setSelectedProjectId);
	useEffect(() => {
		projectsRef.current = p.projects;
		selectProjectRef.current = p.setSelectedProjectId;
	}, [p.projects, p.setSelectedProjectId]);

	useEffect(() => {
		let unlisten: (() => void) | undefined;
		listen<AgentNotificationPayload>("agent-notification-activate", (e) => {
			const payload = e.payload;
			if (payload?.pty_session_id?.startsWith("automation:")) {
				const id = payload.pty_session_id.slice("automation:".length);
				setPage("automations");
				window.dispatchEvent(new CustomEvent("loom-focus-automation", { detail: { id } }));
				return;
			}
			if (!payload?.project_root) return;

			const wanted = projectPathKey(payload.project_root);
			const target = projectsRef.current.find((proj) => projectPathKey(proj.root_path) === wanted);
			// 项目已不存在（被删除或重命名）时静默忽略：窗口已被后端唤醒，
			// 再弹一条应用内错误只会造成二次打扰。
			if (!target) return;

			setPage("workspace");
			selectProjectRef.current(target.id);
		}).then((fn) => {
			unlisten = fn;
		});
		return () => {
			unlisten?.();
		};
	}, []);

	const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
		const saved = safeGetItem("loom_sidebar_width");
		return saved ? parseInt(saved, 10) : 170;
	});
	const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
		const saved = safeGetItem("loom_sidebar_collapsed");
		return saved === "true";
	});
	const [isResizing, setIsResizing] = useState<boolean>(false);
	// 左侧固定面板固定打开
	const leftPanelEnabled = true;

	const [hermesEnabled, setHermesEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_hermes_enabled");
		return saved === "true";
	});
	const [automationsEnabled, setAutomationsEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_automations_enabled");
		return saved !== "false";
	});
	const [automationAttentionCount, setAutomationAttentionCount] = useState<number>(0);
	const [rightPanelEnabled, setRightPanelEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_right_panel_enabled");
		if (saved !== null) return saved === "true";
		const oldFloating = safeGetItem("loom_floating_sidebar_enabled");
		const oldPos = safeGetItem("loom_floating_sidebar_position");
		return oldFloating === "true" && oldPos === "right";
	});
	const [topPanelEnabled, setTopPanelEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_top_panel_enabled");
		return saved === "true";
	});
	const [bottomPanelEnabled, setBottomPanelEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_bottom_panel_enabled");
		if (saved !== null) return saved === "true";
		const oldFloating = safeGetItem("loom_floating_sidebar_enabled");
		const oldPos = safeGetItem("loom_floating_sidebar_position");
		return oldFloating === "true" && oldPos === "bottom";
	});
	const [rightSidebarWidth, setRightSidebarWidth] = useState<number>(() => {
		const saved = safeGetItem("loom_right_sidebar_width");
		return saved ? parseInt(saved, 10) : 170;
	});

	const [sidebarCollapseEnabled, setSidebarCollapseEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_sidebar_collapse_enabled");
		return saved !== "false";
	});
	const [floatingSidebarEnabled, setFloatingSidebarEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_floating_sidebar_enabled");
		if (saved !== null) return saved === "true";
		const oldSaved = safeGetItem("loom_right_sidebar_enabled");
		return oldSaved === "true";
	});
	const [showSpawnPanel, setShowSpawnPanel] = useState(false);

	const [floatingSidebarPosition, setFloatingSidebarPosition] = useState<"left" | "right" | "bottom">(() => {
		const saved = safeGetItem("loom_floating_sidebar_position");
		if (saved === "left" || saved === "right" || saved === "bottom") return saved;
		return "right";
	});
	const [bottomPanelMode, setBottomPanelMode] = useState<"embedded" | "floating">(() => {
		const saved = safeGetItem("loom_bottom_panel_mode");
		if (saved === "embedded" || saved === "floating") return saved;
		return "embedded";
	});
	const [, setBottomPanelHeight] = useState<number>(50);
	const [bottomPanelUserHeight, setBottomPanelUserHeight] = useState<number | null>(() => {
		const saved = safeGetItem("loom_bottom_panel_height");
		if (saved === null) return null;
		const v = parseInt(saved, 10);
		return Number.isFinite(v) && v > 0 ? v : null;
	});
	const [shellBorderEnabled, setShellBorderEnabled] = useState<boolean>(() => {
		const saved = safeGetItem("loom_shell_border_enabled");
		return saved === "true";
	});
	const [shellBorderColor, setShellBorderColor] = useState<string>(() => {
		const saved = safeGetItem("loom_shell_border_color");
		return saved || "#8b5cf6";
	});
	const [shellBorderWidth, setShellBorderWidth] = useState<string>(() => {
		const saved = safeGetItem("loom_shell_border_width");
		return saved || "1px";
	});

	useEffect(() => {
		safeSetItem("loom_sidebar_width", sidebarWidth.toString());
		setSidebarWidthBackend(sidebarWidth).catch(() => {});
	}, [sidebarWidth]);
	useEffect(() => { safeSetItem("loom_sidebar_collapsed", isCollapsed.toString()); }, [isCollapsed]);
	useEffect(() => { safeSetItem("loom_sidebar_collapse_enabled", sidebarCollapseEnabled.toString()); }, [sidebarCollapseEnabled]);
	useEffect(() => { safeSetItem("loom_floating_sidebar_enabled", floatingSidebarEnabled.toString()); }, [floatingSidebarEnabled]);
	useEffect(() => { safeSetItem("loom_floating_sidebar_position", floatingSidebarPosition); }, [floatingSidebarPosition]);
	useEffect(() => { safeSetItem("loom_bottom_panel_mode", bottomPanelMode); }, [bottomPanelMode]);
	useEffect(() => {
		safeSetItem("loom_left_panel_enabled", "true");
		apiSetLeftPanelEnabled(true).catch(() => {});
	}, []);
	useEffect(() => {
		safeSetItem("loom_hermes_enabled", hermesEnabled.toString());
	}, [hermesEnabled]);
	useEffect(() => {
		safeSetItem("loom_automations_enabled", automationsEnabled.toString());
	}, [automationsEnabled]);
	useEffect(() => {
		let cancelled = false;
		const syncFeatureFlag = () => {
			automationHubOverview()
				.then((ov) => {
					if (!cancelled && ov && typeof ov.feature_enabled === "boolean") {
						setAutomationsEnabled(ov.feature_enabled);
					}
				})
				.catch(() => {});
		};
		syncFeatureFlag();
		let unlisten: (() => void) | undefined;
		listen("automations-changed", syncFeatureFlag).then((fn) => {
			unlisten = fn;
		});
		return () => {
			cancelled = true;
			unlisten?.();
		};
	}, []);
	useEffect(() => {
		safeSetItem("loom_right_panel_enabled", rightPanelEnabled.toString());
		apiSetRightPanelEnabled(rightPanelEnabled).catch(() => {});
	}, [rightPanelEnabled]);
	useEffect(() => {
		safeSetItem("loom_top_panel_enabled", topPanelEnabled.toString());
		apiSetTopPanelEnabled(topPanelEnabled).catch(() => {});
	}, [topPanelEnabled]);
	useEffect(() => {
		safeSetItem("loom_bottom_panel_enabled", bottomPanelEnabled.toString());
		apiSetBottomPanelEnabled(bottomPanelEnabled).catch(() => {});
	}, [bottomPanelEnabled]);
	useEffect(() => {
		safeSetItem("loom_right_sidebar_width", rightSidebarWidth.toString());
		apiSetRightSidebarWidth(rightSidebarWidth).catch(() => {});
	}, [rightSidebarWidth]);
	useEffect(() => {
		safeSetItem("loom_bottom_panel_height", bottomPanelUserHeight === null ? "0" : String(bottomPanelUserHeight));
		apiSetBottomPanelHeight(bottomPanelUserHeight ?? 0).catch(() => {});
	}, [bottomPanelUserHeight]);
	useEffect(() => { safeSetItem("loom_shell_border_enabled", String(!!shellBorderEnabled)); }, [shellBorderEnabled]);
	useEffect(() => { safeSetItem("loom_shell_border_color", shellBorderColor || "#8b5cf6"); }, [shellBorderColor]);
	useEffect(() => { safeSetItem("loom_shell_border_width", shellBorderWidth || "1px"); }, [shellBorderWidth]);

	// Load sidebar width from Rust file-backed config on mount
	useEffect(() => {
		getSidebarWidth()
			.then((w) => { if (w > 0) setSidebarWidth(w); })
			.catch(() => {});
	}, []);

	// Load panel settings from Rust file-backed config on mount
	useEffect(() => {
		getRightPanelEnabled()
			.then((enabled) => { if (typeof enabled === "boolean") setRightPanelEnabled(enabled); })
			.catch(() => {});
		getTopPanelEnabled()
			.then((enabled) => { if (typeof enabled === "boolean") setTopPanelEnabled(enabled); })
			.catch(() => {});
		getBottomPanelEnabled()
			.then((enabled) => { if (typeof enabled === "boolean") setBottomPanelEnabled(enabled); })
			.catch(() => {});
		getRightSidebarWidth()
			.then((w) => { if (w > 0) setRightSidebarWidth(w); })
			.catch(() => {});
		getFloatingSidebarEnabled()
			.then((enabled) => setFloatingSidebarEnabled(enabled))
			.catch(() => {});
		getFloatingSidebarPosition()
			.then((pos) => {
				if (pos === "left" || pos === "right" || pos === "bottom") setFloatingSidebarPosition(pos);
			})
			.catch(() => {});
		getBottomPanelMode()
			.then((mode) => {
				if (mode === "embedded" || mode === "floating") setBottomPanelMode(mode);
			})
			.catch(() => {});
		getBottomPanelHeight()
			.then((h) => { if (h > 0) setBottomPanelUserHeight(h); })
			.catch(() => {});
		getShellBorderEnabled()
			.then((enabled) => {
				if (typeof enabled === "boolean") setShellBorderEnabled(enabled);
			})
			.catch(() => {});
		getShellBorderColor()
			.then((color) => {
				if (typeof color === "string" && color) setShellBorderColor(color);
			})
			.catch(() => {});
		getShellBorderWidth()
			.then((width) => {
				if (typeof width === "string" && width) setShellBorderWidth(width);
			})
			.catch(() => {});
	}, []);

	// Auto-navigate to the correct page when tour highlights a target
	useEffect(() => {
		const handler = (e: Event) => {
			const detail = (e as CustomEvent<{ target: string }>).detail;
			if (!detail?.target) return;
			if (detail.target === "templates-section") {
				if (p.projects.length > 0) {
					setPage("workspace");
					if (!p.selectedProjectId) {
						p.setSelectedProjectId(p.projects[0].id);
					}
				}
			} else if (detail.target === "run-btn") {
				if (p.projects.length > 0) {
					setPage("workspace");
					if (p.projects.length > 0 && !p.selectedProjectId) {
						p.setSelectedProjectId(p.projects[0].id);
					}
				}
			} else if (detail.target === "new-project-btn") {
				setPage("workspace");
			}
		};
		window.addEventListener("tour-navigate", handler);
		return () => window.removeEventListener("tour-navigate", handler);
	}, [p]);

	const handleMouseDown = useCallback((e: React.MouseEvent) => {
		e.preventDefault();
		setIsResizing(true);
		const startX = e.clientX;
		const startWidth = sidebarWidth;
		const handleMouseMove = (moveEvent: MouseEvent) => {
			const deltaX = moveEvent.clientX - startX;
			let newWidth = startWidth + deltaX;
			if (newWidth < 80) { setIsCollapsed(true); return; }
			setIsCollapsed(false);
			if (newWidth < 120) newWidth = 120;
			if (newWidth > 450) newWidth = 450;
			setSidebarWidth(newWidth);
		};
		const handleMouseUp = () => { setIsResizing(false); document.removeEventListener("mousemove", handleMouseMove); document.removeEventListener("mouseup", handleMouseUp); };
		document.addEventListener("mousemove", handleMouseMove);
		document.addEventListener("mouseup", handleMouseUp);
	}, [sidebarWidth]);

	const handleDoubleClick = useCallback(() => { setSidebarWidth(170); setIsCollapsed(false); }, [setSidebarWidth, setIsCollapsed]);

	const handleRightMouseDown = useCallback((e: React.MouseEvent) => {
		e.preventDefault();
		setIsResizing(true);
		const startX = e.clientX;
		const startWidth = rightSidebarWidth;
		const handleMouseMove = (moveEvent: MouseEvent) => {
			const deltaX = startX - moveEvent.clientX;
			let newWidth = startWidth + deltaX;
			if (newWidth < 120) newWidth = 120;
			if (newWidth > 450) newWidth = 450;
			setRightSidebarWidth(newWidth);
		};
		const handleMouseUp = () => {
			setIsResizing(false);
			document.removeEventListener("mousemove", handleMouseMove);
			document.removeEventListener("mouseup", handleMouseUp);
		};
		document.addEventListener("mousemove", handleMouseMove);
		document.addEventListener("mouseup", handleMouseUp);
	}, [rightSidebarWidth]);

	const handleRightDoubleClick = useCallback(() => {
		setRightSidebarWidth(170);
	}, []);

	const handleLeftPanelEnabledChange = useCallback(() => {}, []);

	const handleRightPanelEnabledChange = useCallback((enabled: boolean) => {
		if (!enabled && !leftPanelEnabled && !topPanelEnabled && !bottomPanelEnabled) {
			toast.error(t("app.toast.keepOnePanel"));
			return;
		}
		setRightPanelEnabled(enabled);
	}, [leftPanelEnabled, topPanelEnabled, bottomPanelEnabled, toast, t]);

	const handleTopPanelEnabledChange = useCallback((enabled: boolean) => {
		if (!enabled && !leftPanelEnabled && !rightPanelEnabled && !bottomPanelEnabled) {
			toast.error(t("app.toast.keepOnePanel"));
			return;
		}
		setTopPanelEnabled(enabled);
	}, [leftPanelEnabled, rightPanelEnabled, bottomPanelEnabled, toast, t]);

	const handleBottomPanelEnabledChange = useCallback((enabled: boolean) => {
		if (!enabled && !leftPanelEnabled && !rightPanelEnabled && !topPanelEnabled) {
			toast.error(t("app.toast.keepOnePanel"));
			return;
		}
		setBottomPanelEnabled(enabled);
	}, [leftPanelEnabled, rightPanelEnabled, topPanelEnabled, toast, t]);

	const handleHermesEnabledChange = useCallback((enabled: boolean) => {
		setHermesEnabled(enabled);
		if (!enabled && page === "hermes") {
			setPage("workspace");
		}
	}, [page, setHermesEnabled, setPage]);

	const handleAutomationsEnabledChange = useCallback((enabled: boolean) => {
		setAutomationsEnabled(enabled);
		safeSetItem("loom_automations_enabled", enabled.toString());
		automationSetFeatureEnabled(enabled).catch(() => {});
		if (!enabled && page === "automations") {
			setPage("workspace");
		}
	}, [page, setPage]);

	const handleFloatingSidebarEnabledChange = useCallback((enabled: boolean) => {
		if (!enabled && !sidebarCollapseEnabled) {
			toast.error(t("app.toast.keepOnePanel"));
			return;
		}
		setFloatingSidebarEnabled(enabled);
		apiSetFloatingSidebarEnabled(enabled).catch((err) =>
			console.error("Failed to persist floating sidebar enabled:", err)
		);
	}, [sidebarCollapseEnabled, toast, t]);

	const handleSidebarCollapseEnabledChange = useCallback((enabled: boolean) => {
		if (!enabled && !floatingSidebarEnabled) {
			toast.error(t("app.toast.keepOnePanel"));
			return;
		}
		setSidebarCollapseEnabled(enabled);
	}, [floatingSidebarEnabled, toast, t]);

	const handleFloatingSidebarPositionChange = useCallback((position: "left" | "right" | "bottom") => {
		setFloatingSidebarPosition(position);
		apiSetFloatingSidebarPosition(position).catch((err) =>
			console.error("Failed to persist floating sidebar position:", err)
		);
	}, []);

	const handleBottomPanelModeChange = useCallback((mode: "embedded" | "floating") => {
		setBottomPanelMode(mode);
		apiSetBottomPanelMode(mode).catch((err) =>
			console.error("Failed to persist bottom panel mode:", err)
		);
	}, []);

	const handleShellBorderEnabledChange = useCallback((enabled: boolean) => {
		setShellBorderEnabled(enabled);
		apiSetShellBorderEnabled(enabled).catch((err) =>
			console.error("Failed to persist shell border enabled:", err)
		);
	}, []);

	const handleShellBorderColorChange = useCallback((color: string) => {
		setShellBorderColor(color);
		apiSetShellBorderColor(color).catch((err) =>
			console.error("Failed to persist shell border color:", err)
		);
	}, []);

	const handleShellBorderWidthChange = useCallback((width: string) => {
		setShellBorderWidth(width);
		apiSetShellBorderWidth(width).catch((err) =>
			console.error("Failed to persist shell border width:", err)
		);
	}, []);

	const [spawnTargetSlot, setSpawnTargetSlot] = useState<number | undefined>(undefined);
	const [spawnTargetLeafId, setSpawnTargetLeafId] = useState<string | undefined>(undefined);

	const handleSpawnAgent = useCallback((tpl: Template) => {
		setShowSpawnPanel(false);
		window.dispatchEvent(new CustomEvent("loom-run-template", { detail: { ...tpl, targetSlotIndex: spawnTargetSlot, targetLeafId: spawnTargetLeafId } }));
	}, [spawnTargetSlot, spawnTargetLeafId, setShowSpawnPanel]);

	const handleSpawnBlankTerminal = useCallback(() => {
		setShowSpawnPanel(false);
		window.dispatchEvent(new CustomEvent("loom-new-blank-terminal", { detail: { targetSlotIndex: spawnTargetSlot, targetLeafId: spawnTargetLeafId } }));
	}, [spawnTargetSlot, spawnTargetLeafId, setShowSpawnPanel]);

	const handleSpawnBuiltin = useCallback((kind: BuiltinPaneKind) => {
		setShowSpawnPanel(false);
		window.dispatchEvent(new CustomEvent("loom-open-builtin-pane", { detail: { kind, targetSlotIndex: spawnTargetSlot, targetLeafId: spawnTargetLeafId } }));
	}, [spawnTargetSlot, spawnTargetLeafId, setShowSpawnPanel]);

	const handleSpawnPlugin = useCallback((plugin: UiPluginView) => {
		setShowSpawnPanel(false);
		window.dispatchEvent(new CustomEvent("loom-open-plugin", { detail: { ...plugin, targetSlotIndex: spawnTargetSlot, targetLeafId: spawnTargetLeafId } }));
	}, [spawnTargetSlot, spawnTargetLeafId, setShowSpawnPanel]);

	const handleManageUiPlugins = useCallback(() => {
		setShowSpawnPanel(false);
		setPage("console");
		setTimeout(() => {
			window.dispatchEvent(new Event("loom-console-select-ui-plugins"));
		}, 0);
	}, [setShowSpawnPanel, setPage]);

	useEffect(() => {
		const openSpawn = (e: Event) => {
			const detail = (e as CustomEvent).detail;
			setSpawnTargetSlot(detail?.targetSlotIndex);
			setSpawnTargetLeafId(detail?.targetLeafId);
			setShowSpawnPanel(true);
		};
		window.addEventListener("loom-open-spawn", openSpawn);
		return () => window.removeEventListener("loom-open-spawn", openSpawn);
	}, []);

	// 禁止 WebView2/Chromium 的原生右键菜单（各组件自定义右键菜单不受影响）
	useEffect(() => {
		const handler = (e: Event) => e.preventDefault();
		window.addEventListener("contextmenu", handler);
		return () => window.removeEventListener("contextmenu", handler);
	}, []);

	useEffect(() => {
		const handleGlobalKeyDown = (e: KeyboardEvent) => {
			// 禁止浏览器刷新快捷键（F5 / Ctrl+R），即使焦点在终端输入区也不触发页面刷新
			if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r")) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}

			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
				const active = document.activeElement;
				if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && !active.classList.contains("xterm-helper-textarea")) {
					e.preventDefault();
					(active as HTMLInputElement | HTMLTextAreaElement).select();
				}
				return;
			}

			if ((e.ctrlKey || e.metaKey) && e.key === ",") {
				e.preventDefault();
				e.stopPropagation();
				setPage(prev => prev === "settings" ? "workspace" : "settings");
				return;
			}

			const active = document.activeElement;
			const isInput = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && !active.classList.contains("xterm-helper-textarea");
			if (isInput) return;

			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "tab") {
				e.preventDefault();
				e.stopPropagation();
				window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-tab" }));
				return;
			}

			if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "w") {
				e.preventDefault();
				e.stopPropagation();
				window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-shift-w" }));
				return;
			}

			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w") {
				e.preventDefault();
				e.stopPropagation();
				window.dispatchEvent(new CustomEvent("loom-shortcut", { detail: "ctrl-w" }));
				return;
			}

			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n" && page === "workspace") {
				e.preventDefault();
				e.stopPropagation();
				setSpawnTargetSlot(undefined);
				setShowSpawnPanel((prev) => !prev);
				return;
			}
		};
		window.addEventListener("keydown", handleGlobalKeyDown, { capture: true });
		return () => window.removeEventListener("keydown", handleGlobalKeyDown, { capture: true });
	}, [page]);

	const navigateToPage = (id: string, pg: Page = "workspace") => { p.setSelectedProjectId(id); setPage(pg); };

	const actualCollapsed = !leftPanelEnabled || isCollapsed;

	if (isStandaloneProject) {
		const targetProj = p.projects.find((proj) => proj.id === standaloneProjectId || proj.name === standaloneProjectId);
		return (
			<div className="app-container" style={{ userSelect: isResizing ? "none" : "auto" }}>
				<GlobalErrorHandler />
				<AppLayout
					sidebar={undefined}
					isCollapsed={true}
					sidebarWidth={0}
					onResizerMouseDown={() => {}}
					onResizerDoubleClick={() => {}}
					mainContent={
						<div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
							{targetProj ? (
								<ProjectWorkspace
									isSidebarCollapsed={true}
									isSubWindow={true}
									compositeState={compositeStates[targetProj.id]}
									project={targetProj}
									isVisible={true}
									onUnregisterProject={p.handleUnregisterProject}
									theme={theme.theme}
									fontSize={theme.terminalFontSize}
									fontFamily={theme.effectiveTerminalFontFamily}
									bottomPanelEmbedded={false}
									bottomPanelHeight={0}
									shellBorderEnabled={shellBorderEnabled}
									shellBorderColor={shellBorderColor}
									shellBorderWidth={shellBorderWidth}
								/>
							) : (
								<div style={{ display: "flex", alignItems: "center", justifyContent: "center", flex: 1, color: "var(--text-tertiary)", fontSize: "0.95rem" }}>
									{p.projects.length === 0
										? t("app.loading.project")
										: t("app.error.projectNotFound", {
												id: standaloneProjectId || t("app.error.unknownProject"),
											})}
								</div>
							)}
						</div>
					}
					rightSidebar={undefined}
				/>
				{showSpawnPanel && (
					<SpawnAgentPanel
						projectId={targetProj?.id ?? null}
						onSpawn={handleSpawnAgent}
						onSpawnBlank={handleSpawnBlankTerminal}
						onSpawnBuiltin={handleSpawnBuiltin}
						onSpawnPlugin={handleSpawnPlugin}
						onManageUiPlugins={handleManageUiPlugins}
						onClose={() => setShowSpawnPanel(false)}
					/>
				)}
			</div>
		);
	}

	return (
		<div className="app-container" style={{ userSelect: isResizing ? "none" : "auto" }}>
			<GlobalErrorHandler />
			<AppLayout
				topPanel={
					topPanelEnabled ? (
						<TopPanel
							projects={p.projects}
							selectedProjectId={p.selectedProjectId}
							onProjectSelect={(id) => navigateToPage(id, "workspace")}
							compositeStates={compositeStates}
							onNavigate={setPage}
							onRegisterProject={() => p.setShowModal(true)}
							page={page}
						/>
					) : undefined
				}
				sidebar={leftPanelEnabled ? (
					<Sidebar
						projects={p.projects} selectedProjectId={p.selectedProjectId} page={page}
						openSubWindowProjectIds={openSubWindowProjectIds}
						projectColumnAlign={theme.projectColumnAlign}
						draggedIndex={p.draggedIndex} dragOverIndex={p.dragOverIndex}
						compositeStates={compositeStates}
						onProjectSelect={navigateToPage}
						onSettingsClick={() => setPage("settings")}
						onAutomationsClick={automationsEnabled ? () => setPage("automations") : undefined}
						onConsoleClick={() => setPage("console")}
						automationAttentionCount={automationAttentionCount}
						onHermesClick={() => setPage("hermes")}
						hermesEnabled={hermesEnabled}
						onAddClick={() => p.setShowModal(true)}
						onDragStart={p.handleDragStart} onDragOver={p.handleDragOver}
						onDragLeave={p.handleDragLeave} onDrop={p.handleDrop} onDragEnd={p.handleDragEnd}
						onRenameProject={p.handleRenameProject}
						width={sidebarWidth}
					/>
				) : undefined}
				mainContent={
					<>
						<div style={{ display: page === "workspace" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
							{p.projects.length === 0 ? (
								<div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
									<div className="window-topbar" data-tauri-drag-region>
										<div className="window-topbar-left">
											{leftPanelEnabled && (
												<button
													onClick={() => setIsCollapsed(!isCollapsed)}
													className="sidebar-toggle-mini-btn"
													title={actualCollapsed ? t("proj.sidebar.expand") : t("proj.sidebar.collapse")}
													style={{ marginLeft: "0px", marginRight: "0px" }}
												>
													{actualCollapsed ? "▶" : "◀"}
												</button>
											)}
										</div>
										<div className="window-topbar-right">
											<WindowControlButtons />
										</div>
									</div>
									<div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", alignItems: "center", justifyContent: "center", paddingBottom: "20vh" }}>
										<EmptyState onAdd={() => p.setShowModal(true)} t={t} />
									</div>
								</div>
							) : (
								p.projects.map((proj) => (
									<div key={proj.id} style={{ display: proj.id === p.selectedProjectId ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
										<ProjectWorkspace isSidebarCollapsed={actualCollapsed} onToggleSidebar={leftPanelEnabled ? () => setIsCollapsed(!isCollapsed) : undefined} project={proj} isVisible={page === "workspace" && proj.id === p.selectedProjectId} onUnregisterProject={p.handleUnregisterProject} theme={theme.theme} fontSize={theme.terminalFontSize} fontFamily={theme.effectiveTerminalFontFamily} bottomPanelEmbedded={false} bottomPanelHeight={0} shellBorderEnabled={shellBorderEnabled} shellBorderColor={shellBorderColor} shellBorderWidth={shellBorderWidth} />
									</div>
								))
							)}
						</div>
						<div style={{ display: page === "settings" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
							<SettingsPage
								theme={theme.theme}
								windowMaterial={theme.windowMaterial}
								windowOpacity={theme.windowOpacity}
								onWindowMaterialChange={theme.handleWindowMaterialChange}
								onWindowOpacityChange={theme.handleWindowOpacityChange}
								isSidebarCollapsed={actualCollapsed}
								onToggleSidebar={leftPanelEnabled ? () => setIsCollapsed(!isCollapsed) : undefined}
								onThemeChange={theme.handleThemeChange}
								projectColumnAlign={theme.projectColumnAlign}
								onProjectColumnAlignChange={theme.handleProjectColumnAlignChange}
								fontFamily={theme.fontFamily}
								fontSize={theme.fontSize}
								terminalFontSize={theme.terminalFontSize}
								terminalFontFamily={theme.terminalFontFamily}
								terminalCjkFontFamily={theme.terminalCjkFontFamily}
								onFontFamilyChange={theme.handleFontFamilyChange}
								onFontSizeChange={theme.handleFontSizeChange}
								onTerminalFontSizeChange={theme.handleTerminalFontSizeChange}
								onTerminalFontFamilyChange={theme.handleTerminalFontFamilyChange}
								onTerminalCjkFontFamilyChange={theme.handleTerminalCjkFontFamilyChange}
								updateInfo={updater.updateInfo}
								downloadProgress={updater.downloadProgress}
								onCheckUpdate={updater.performUpdateCheck}
								onInstallUpdate={updater.handleInstallUpdate}
								onSkipVersion={updater.handleSkipVersion}
								floatingSidebarEnabled={floatingSidebarEnabled}
								onFloatingSidebarEnabledChange={handleFloatingSidebarEnabledChange}
								floatingSidebarPosition={floatingSidebarPosition}
								onFloatingSidebarPositionChange={handleFloatingSidebarPositionChange}
								sidebarCollapseEnabled={sidebarCollapseEnabled}
								onSidebarCollapseEnabledChange={handleSidebarCollapseEnabledChange}
								bottomPanelMode={bottomPanelMode}
								onBottomPanelModeChange={handleBottomPanelModeChange}
								leftPanelEnabled={leftPanelEnabled}
								onLeftPanelEnabledChange={handleLeftPanelEnabledChange}
								rightPanelEnabled={rightPanelEnabled}
								onRightPanelEnabledChange={handleRightPanelEnabledChange}
								topPanelEnabled={topPanelEnabled}
								onTopPanelEnabledChange={handleTopPanelEnabledChange}
								bottomPanelEnabled={bottomPanelEnabled}
								onBottomPanelEnabledChange={handleBottomPanelEnabledChange}
								shellBorderEnabled={shellBorderEnabled}
								onShellBorderEnabledChange={handleShellBorderEnabledChange}
								shellBorderColor={shellBorderColor}
								onShellBorderColorChange={handleShellBorderColorChange}
								shellBorderWidth={shellBorderWidth}
								onShellBorderWidthChange={handleShellBorderWidthChange}
								hermesEnabled={hermesEnabled}
								onHermesEnabledChange={handleHermesEnabledChange}
								automationsEnabled={automationsEnabled}
								onAutomationsEnabledChange={handleAutomationsEnabledChange}
							/>
						</div>
						<div style={{ display: page === "hermes" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
							<HermesPage projects={p.projects} active={page === "hermes"} defaultProjectId={p.selectedProjectId} isSidebarCollapsed={actualCollapsed} onToggleSidebar={leftPanelEnabled ? () => setIsCollapsed(!isCollapsed) : undefined} />
						</div>
						{automationsEnabled && (
							<div style={{ display: page === "automations" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
								<AutomationsPage active={page === "automations"} projects={p.projects} theme={theme.theme} fontSize={theme.terminalFontSize} fontFamily={theme.effectiveTerminalFontFamily} isSidebarCollapsed={actualCollapsed} onToggleSidebar={leftPanelEnabled ? () => setIsCollapsed(!isCollapsed) : undefined} onAttentionCountChange={setAutomationAttentionCount} />
							</div>
						)}
						<div style={{ display: page === "console" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
							<McpSkillConsolePage active={page === "console"} projects={p.projects} theme={theme.theme} fontSize={theme.terminalFontSize} fontFamily={theme.effectiveTerminalFontFamily} isSidebarCollapsed={actualCollapsed} onToggleSidebar={leftPanelEnabled ? () => setIsCollapsed(!isCollapsed) : undefined} />
						</div>
					</>
				}
				rightSidebar={
					rightPanelEnabled ? (
						<RightSidebar
							projects={p.projects}
							selectedProjectId={p.selectedProjectId}
							page={page}
							projectColumnAlign={theme.projectColumnAlign}
							draggedIndex={p.draggedIndex}
							dragOverIndex={p.dragOverIndex}
							compositeStates={compositeStates}
							onProjectSelect={navigateToPage}
							onSettingsClick={() => setPage("settings")}
							onAutomationsClick={automationsEnabled ? () => setPage("automations") : undefined}
							onConsoleClick={() => setPage("console")}
							automationAttentionCount={automationAttentionCount}
							onHermesClick={() => setPage("hermes")}
							hermesEnabled={hermesEnabled}
							onAddClick={() => p.setShowModal(true)}
							onDragStart={p.handleDragStart}
							onDragOver={p.handleDragOver}
							onDragLeave={p.handleDragLeave}
							onDrop={p.handleDrop}
							onDragEnd={p.handleDragEnd}
							width={rightSidebarWidth}
						/>
					) : undefined
				}
				bottomPanel={
					bottomPanelEnabled ? (
						<BottomPanel
							enabled={bottomPanelEnabled}
							projects={p.projects}
							selectedProjectId={p.selectedProjectId}
							onProjectSelect={(id) => navigateToPage(id, "workspace")}
							compositeStates={compositeStates}
							onNavigate={setPage}
							onRegisterProject={() => p.setShowModal(true)}
							onHeightChange={(h: number) => setBottomPanelHeight(h)}
							page={page}
							automationsEnabled={automationsEnabled}
							userHeight={bottomPanelUserHeight}
							onUserHeightChange={setBottomPanelUserHeight}
						/>
					) : undefined
				}
				isCollapsed={actualCollapsed}
				sidebarWidth={sidebarWidth}
				onResizerMouseDown={handleMouseDown}
				onResizerDoubleClick={handleDoubleClick}
				rightSidebarWidth={rightSidebarWidth}
				onRightResizerMouseDown={handleRightMouseDown}
				onRightResizerDoubleClick={handleRightDoubleClick}
			/>
			{updater.showUpdateToast && updater.updateInfo?.hasUpdate && (
				<UpdateToast updateInfo={updater.updateInfo} downloadProgress={updater.downloadProgress} t={t} onClose={() => { updater.setShowUpdateToast(false); updater.setDownloadProgress({ status: "idle", percent: 0 }); }} onSkip={updater.handleSkipVersion} onInstall={updater.handleInstallUpdate} />
			)}
			{whatsNewState?.show && (
				<WhatsNewDialog entries={whatsNewState.entries} t={t} onClose={dismissWhatsNew} />
			)}
			{agentUpdater.showModal && (
				<AgentUpdateModal
					items={agentUpdater.modalItems}
					npmInstalled={Boolean(agentUpdater.report?.npm_installed)}
					onClose={agentUpdater.handleDismiss}
					onSkip={(names) => void agentUpdater.handleSkipVersions(names)}
					onUpdate={agentUpdater.handleStartUpdate}
				/>
			)}
			{p.showModal && (
				<NewProjectModal
					t={t}
					newProjName={p.newProjName}
					newProjPath={p.newProjPath}
					creating={p.creating}
					onNameChange={p.setNewProjName}
					onPathChange={p.setNewProjPath}
					onBrowse={p.handleBrowseFolder}
					onRegister={() => p.handleRegisterProject(setPage)}
					onCancel={() => p.setShowModal(false)}
					onGoAgents={
						p.projects.length > 0 && p.selectedProjectId
							? () => {
									setPage("workspace");
									setTimeout(() => {
										window.dispatchEvent(new Event("loom-open-model-config"));
									}, 0);
							  }
							: undefined
					}
				/>
			)}
			
			{showSpawnPanel && (
				<SpawnAgentPanel
					projectId={p.selectedProjectId}
					onSpawn={handleSpawnAgent}
					onSpawnBlank={handleSpawnBlankTerminal}
					onSpawnBuiltin={handleSpawnBuiltin}
					onSpawnPlugin={handleSpawnPlugin}
					onManageUiPlugins={handleManageUiPlugins}
					onClose={() => setShowSpawnPanel(false)}
				/>
			)}
		</div>
	);
}

export default function Root() {
	return (
		<I18nProvider>
			<ToastProvider>
				<DialogProvider>
					<App />
				</DialogProvider>
			</ToastProvider>
		</I18nProvider>
	);
}
