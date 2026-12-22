import { useState, useEffect, useCallback, useRef } from "react";

export interface DownloadProgress {
	status: "idle" | "downloading" | "preparing" | "complete" | "error";
	percent: number;
}

export interface UseUpdateCheckerOptions {
	/** 每次 Loom 触发更新检测（启动/定时/手动）时同步回调，用于统一调度关联检测（如 Agent 更新）。 */
	onCheck?: (isManual: boolean) => void;
}

export function useUpdateChecker(
	t: (key: string, params?: Record<string, string>) => string,
	toast: {
		info: (msg: string) => void;
		success: (msg: string) => void;
		error: (msg: string) => void;
	},
	options?: UseUpdateCheckerOptions,
) {
	const [updateInfo, setUpdateInfo] = useState<{
		hasUpdate: boolean;
		latestVersion: string;
		body?: string;
		url?: string;
		error?: boolean;
	} | null>(null);
	const [updateDownload, setUpdateDownload] = useState<unknown>(null);
	const [showUpdateToast, setShowUpdateToast] = useState(false);
	const [downloadProgress, setDownloadProgress] = useState<{
		status: "idle" | "downloading" | "preparing" | "complete" | "error";
		percent: number;
	}>({ status: "idle", percent: 0 });
	const [intervalVersion, setIntervalVersion] = useState(0);
	const onCheckRef = useRef(options?.onCheck);

	useEffect(() => {
		onCheckRef.current = options?.onCheck;
	}, [options?.onCheck]);

	const performUpdateCheck = useCallback(
		async (isManual: boolean = false) => {
			// 在 Loom 自身检查之前非阻塞触发联动检测，避免 Loom 检查失败/离线/dev 提前返回时漏检
			try {
				onCheckRef.current?.(isManual);
			} catch (err) {
				console.error("Failed to trigger linked update check:", err);
			}
			try {
				const { getVersion } = await import("@tauri-apps/api/app");
				const { check } = await import("@tauri-apps/plugin-updater");
				const currentVersion = await getVersion();

				const { getSkippedVersion } = await import("../api");
				const skippedVersion = await getSkippedVersion();

				const updateResult = await check();

				if (updateResult) {
					if (skippedVersion && updateResult.version === skippedVersion) {
						return;
					}

					setUpdateInfo({
						hasUpdate: true,
						latestVersion: updateResult.version,
						body: updateResult.body,
						url: "https://github.com/loomd/loom/releases/latest",
					});
					setUpdateDownload(updateResult);

					setShowUpdateToast(true);
					if (isManual) {
						toast.info(
							`${t("settings.version.newUpdate")}: ${updateResult.version}`,
						);
					}
				} else {
					setUpdateInfo({
						hasUpdate: false,
						latestVersion: currentVersion,
					});
					setUpdateDownload(null);
					if (isManual) {
						toast.success(t("settings.version.upToDate"));
					}
				}
			} catch (err) {
				console.error("Failed to perform update check:", err);
				if (import.meta.env.DEV) {
					const { getVersion } = await import("@tauri-apps/api/app");
					const currentVersion = await getVersion();
					setUpdateInfo({
						hasUpdate: false,
						latestVersion: currentVersion,
					});
					setUpdateDownload(null);
					return;
				}
				setUpdateInfo({
					hasUpdate: false,
					latestVersion: "",
					error: true,
				});
				setUpdateDownload(null);
				if (isManual) {
					toast.error(t("settings.version.checkFailed"));
				}
			}
		},
		[t, toast],
	);

	const handleInstallUpdate = useCallback(async () => {
		if (!updateDownload) {
			toast.error(t("settings.version.noUpdate"));
			return;
		}
		setDownloadProgress({ status: "downloading", percent: 0 });
		try {
			const { relaunch } = await import("@tauri-apps/plugin-process");
			let contentLength = 0;
			let downloaded = 0;

			await (updateDownload as {
				downloadAndInstall: (
					cb: (e: {
						event: string;
						data: { contentLength?: number; chunkLength?: number };
					}) => void,
				) => Promise<void>;
			}).downloadAndInstall((event) => {
				switch (event.event) {
					case "Started":
						contentLength = event.data.contentLength || 0;
						setDownloadProgress({ status: "downloading", percent: 0 });
						break;
					case "Progress":
						downloaded += event.data.chunkLength || 0;
						if (contentLength > 0) {
							setDownloadProgress({
								status: "downloading",
								percent: Math.round((downloaded / contentLength) * 100),
							});
						}
						break;
					case "Finished":
						setDownloadProgress({ status: "preparing", percent: 100 });
						break;
				}
			});

			setDownloadProgress({ status: "complete", percent: 100 });
			toast.success(t("settings.version.installReady"));
			await relaunch();
		} catch (err) {
			console.error("Failed to install update:", err);
			setDownloadProgress({ status: "error", percent: 0 });
			toast.error(t("settings.version.installFailed"));
		}
	}, [updateDownload, t, toast]);

	const handleSkipVersion = useCallback(
		async (version: string) => {
			try {
				const { setSkippedVersion } = await import("../api");
				await setSkippedVersion(version);
				setShowUpdateToast(false);
				setUpdateInfo(null);
				setDownloadProgress({ status: "idle", percent: 0 });
				toast.info(t("settings.version.skipped", { version }));
			} catch (err) {
				console.error("Failed to skip version:", err);
			}
		},
		[t, toast],
	);

	useEffect(() => {
		const timer = setTimeout(() => {
			performUpdateCheck(false);
		}, 2000);

		return () => clearTimeout(timer);
	}, [performUpdateCheck]);

	useEffect(() => {
		const onIntervalChanged = () => setIntervalVersion((v) => v + 1);
		window.addEventListener("loom-update-check-interval-changed", onIntervalChanged);
		return () => {
			window.removeEventListener("loom-update-check-interval-changed", onIntervalChanged);
		};
	}, []);

	useEffect(() => {
		let cancelled = false;
		let intervalId: ReturnType<typeof setInterval> | null = null;

		const setupInterval = async () => {
			try {
				const { getUpdateCheckInterval } = await import("../api");
				const interval = await getUpdateCheckInterval();
				if (cancelled) return;

				let ms: number | null = null;
				if (interval === "30min") {
					ms = 30 * 60 * 1000;
				} else if (interval === "1h") {
					ms = 60 * 60 * 1000;
				}

				if (ms) {
					intervalId = setInterval(() => {
						performUpdateCheck(false);
					}, ms);
				}
			} catch (e) {
				console.error("Failed to read update check interval:", e);
			}
		};

		setupInterval();

		return () => {
			cancelled = true;
			if (intervalId) clearInterval(intervalId);
		};
	}, [performUpdateCheck, intervalVersion]);

	return {
		updateInfo,
		showUpdateToast,
		setShowUpdateToast,
		downloadProgress,
		setDownloadProgress,
		performUpdateCheck,
		handleInstallUpdate,
		handleSkipVersion,
	};
}