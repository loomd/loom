import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import {
	checkAgentUpdates,
	getSkippedAgentVersions,
	skipAgentVersions,
} from "../api";
import { AGENT_DISPLAY_NAMES } from "../components/agent-config/agentConfigTypes";
import type {
	AgentUpdateCheckItem,
	AgentUpdateCheckReport,
} from "../types";

interface UseAgentUpdateCheckerOptions {
	hasProjects: boolean;
	isStandaloneProject: boolean;
	suppressAutoModal?: boolean;
	onOpenTerminal: (command: string) => void;
	t: (key: string, params?: Record<string, string>) => string;
	toast: {
		info: (msg: string) => void;
		success: (msg: string) => void;
		error: (msg: string) => void;
	};
}

function versionKey(item: Pick<AgentUpdateCheckItem, "name" | "latest_version">): string {
	return `${item.name.toLowerCase()}@${item.latest_version ?? ""}`;
}

function isWindowsPlatform(): boolean {
	if (typeof navigator === "undefined") return false;
	return /win/i.test(navigator.userAgent || navigator.platform || "");
}

/**
 * 将多个待更新 Agent 的命令拼接为单条顺序执行命令。
 * Windows 下使用 PowerShell 5.1 兼容的 `;` 分隔，绝不使用 `&&`。
 */
export function buildBatchUpdateCommand(
	items: Pick<AgentUpdateCheckItem, "name" | "update_command">[],
	isWindows: boolean = isWindowsPlatform(),
): string {
	const runnable = items.filter((item) => item.update_command.trim().length > 0);
	if (runnable.length === 0) return "";
	if (runnable.length === 1) return runnable[0].update_command.trim();

	const parts = runnable.map((item) => {
		const displayName = AGENT_DISPLAY_NAMES[item.name.toLowerCase()] || item.name;
		const cmd = item.update_command.trim();
		const banner = isWindows
			? `Write-Host "[Loom] Updating ${displayName}..."`
			: `echo "[Loom] Updating ${displayName}..."`;
		return `${banner}; ${cmd}`;
	});

	parts.push(
		isWindows
			? `Write-Host "[Loom] All selected agent updates finished."`
			: `echo "[Loom] All selected agent updates finished."`,
	);
	return parts.join("; ");
}

export function useAgentUpdateChecker({
	hasProjects,
	isStandaloneProject,
	suppressAutoModal = false,
	onOpenTerminal,
	t,
	toast,
}: UseAgentUpdateCheckerOptions) {
	const [report, setReport] = useState<AgentUpdateCheckReport | null>(null);
	const [skippedVersions, setSkippedVersions] = useState<Record<string, string>>({});
	const [showModal, setShowModal] = useState(false);
	const [checking, setChecking] = useState(false);
	const [trackedNames, setTrackedNames] = useState<string[]>([]);

	const hasProjectsRef = useRef(hasProjects);
	const suppressAutoModalRef = useRef(suppressAutoModal);
	const checkingRef = useRef(false);
	const dismissedKeysRef = useRef<Set<string>>(new Set());
	const pendingAutoReportRef = useRef<AgentUpdateCheckReport | null>(null);
	const pendingAutoSkippedRef = useRef<Record<string, string>>({});

	useEffect(() => {
		hasProjectsRef.current = hasProjects;
	}, [hasProjects]);

	useEffect(() => {
		suppressAutoModalRef.current = suppressAutoModal;
	}, [suppressAutoModal]);

	const maybeOpenAutoModal = useCallback(
		(nextReport: AgentUpdateCheckReport, nextSkipped: Record<string, string>) => {
			if (!hasProjectsRef.current) {
				pendingAutoReportRef.current = null;
				return;
			}
			const actionable = nextReport.agents.filter(
				(item) =>
					item.installed &&
					item.has_update &&
					item.latest_version &&
					nextSkipped[item.name.toLowerCase()] !== item.latest_version &&
					!dismissedKeysRef.current.has(versionKey(item)),
			);
			if (actionable.length === 0) {
				pendingAutoReportRef.current = null;
				return;
			}
			if (suppressAutoModalRef.current) {
				pendingAutoReportRef.current = nextReport;
				pendingAutoSkippedRef.current = nextSkipped;
				return;
			}
			pendingAutoReportRef.current = null;
			setTrackedNames(actionable.map((a) => a.name));
			setShowModal(true);
		},
		[],
	);

	// 当 WhatsNew 等前置弹窗关闭后，补弹此前暂存的更新提示（仍严格要求有项目）
	useEffect(() => {
		if (isStandaloneProject || suppressAutoModal || !hasProjects) return;
		const pending = pendingAutoReportRef.current;
		if (!pending) return;
		maybeOpenAutoModal(pending, pendingAutoSkippedRef.current);
	}, [isStandaloneProject, suppressAutoModal, hasProjects, maybeOpenAutoModal]);

	const performCheck = useCallback(
		async (isManual: boolean = false) => {
			if (isStandaloneProject || checkingRef.current) return;
			checkingRef.current = true;
			setChecking(true);
			try {
				const [nextReport, nextSkipped] = await Promise.all([
					checkAgentUpdates(),
					getSkippedAgentVersions().catch(() => ({} as Record<string, string>)),
				]);
				setReport(nextReport);
				setSkippedVersions(nextSkipped);

				const available = nextReport.agents.filter(
					(item) => item.installed && item.has_update && item.latest_version,
				);

				if (isManual) {
					if (available.length === 0) {
						const failedCount = nextReport.agents.filter(
							(item) => item.installed && item.error,
						).length;
						if (failedCount > 0) {
							toast.error(t("agentUpdate.toast.checkFailed"));
						} else {
							toast.success(t("agentUpdate.toast.allUpToDate"));
						}
						return;
					}
					if (!hasProjectsRef.current) {
						toast.info(
							t("agentUpdate.toast.foundNeedProject", {
								count: String(available.length),
							}),
						);
						return;
					}
					setTrackedNames(available.map((a) => a.name));
					setShowModal(true);
				} else {
					maybeOpenAutoModal(nextReport, nextSkipped);
				}
			} catch {
				if (isManual) {
					toast.error(t("agentUpdate.toast.checkFailed"));
				}
			} finally {
				checkingRef.current = false;
				setChecking(false);
			}
		},
		[isStandaloneProject, maybeOpenAutoModal, t, toast],
	);

	// 响应设置页单独手动触发检查 Agent 更新事件（周期与启动检测统一跟随 useUpdateChecker）
	useEffect(() => {
		if (isStandaloneProject) return;
		const onManualCheck = () => {
			void performCheck(true);
		};
		window.addEventListener("loom-check-agent-updates", onManualCheck);
		return () => {
			window.removeEventListener("loom-check-agent-updates", onManualCheck);
		};
	}, [isStandaloneProject, performCheck]);

	const modalItems = useMemo(() => {
		if (!report) return [];
		if (trackedNames.length > 0) {
			const set = new Set(trackedNames.map((n) => n.toLowerCase()));
			return report.agents.filter((item) => set.has(item.name.toLowerCase()));
		}
		return report.agents.filter((item) => item.installed && item.has_update);
	}, [report, trackedNames]);

	const availableUpdateCount = useMemo(() => {
		if (!report) return 0;
		return report.agents.filter(
			(item) =>
				item.installed &&
				item.has_update &&
				item.latest_version &&
				skippedVersions[item.name.toLowerCase()] !== item.latest_version,
		).length;
	}, [report, skippedVersions]);

	const handleDismiss = useCallback(() => {
		for (const item of modalItems) {
			if (item.has_update && item.latest_version) {
				dismissedKeysRef.current.add(versionKey(item));
			}
		}
		setShowModal(false);
	}, [modalItems]);

	const handleSkipVersions = useCallback(
		async (agentNames?: string[]) => {
			const targetSet = agentNames
				? new Set(agentNames.map((n) => n.toLowerCase()))
				: null;
			const entries: Record<string, string> = {};
			for (const item of modalItems) {
				const key = item.name.toLowerCase();
				if (targetSet && !targetSet.has(key)) continue;
				if (item.has_update && item.latest_version) {
					entries[key] = item.latest_version;
				}
			}
			const count = Object.keys(entries).length;
			if (count === 0) {
				setShowModal(false);
				return;
			}
			try {
				const updated = await skipAgentVersions(entries);
				setSkippedVersions(updated);
				setShowModal(false);
				toast.info(t("agentUpdate.toast.skipped", { count: String(count) }));
			} catch {
				toast.error(t("agentUpdate.toast.skipFailed"));
			}
		},
		[modalItems, t, toast],
	);

	const handleStartUpdate = useCallback(
		(agentNames: string[]) => {
			const targetSet = new Set(
				agentNames.map((n) => n.trim().toLowerCase()).filter(Boolean),
			);
			const targets = modalItems.filter(
				(item) =>
					targetSet.has(item.name.toLowerCase()) &&
					item.update_command.trim().length > 0 &&
					(!item.requires_npm || Boolean(report?.npm_installed)),
			);
			if (targets.length === 0) return;

			const cmd = buildBatchUpdateCommand(targets);
			if (!cmd) return;

			for (const item of targets) {
				if (item.has_update && item.latest_version) {
					dismissedKeysRef.current.add(versionKey(item));
				}
			}
			setShowModal(false);
			onOpenTerminal(cmd);
			toast.info(
				t("agentUpdate.toast.launchedInTerminal", {
					count: String(targets.length),
				}),
			);
		},
		[modalItems, report?.npm_installed, onOpenTerminal, t, toast],
	);

	return {
		report,
		modalItems,
		skippedVersions,
		availableUpdateCount,
		showModal: showModal && hasProjects && !isStandaloneProject && modalItems.length > 0,
		checking,
		performCheck,
		handleDismiss,
		handleSkipVersions,
		handleStartUpdate,
	};
}
