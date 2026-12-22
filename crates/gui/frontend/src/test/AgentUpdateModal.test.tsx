import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import React from "react";
import AgentUpdateModal from "../components/AgentUpdateModal";
import {
	useAgentUpdateChecker,
	buildBatchUpdateCommand,
} from "../hooks/useAgentUpdateChecker";
import { useUpdateChecker } from "../hooks/useUpdateChecker";
import { I18nProvider, translate } from "../I18nContext";
import { ToastProvider } from "../ToastContext";
import type { AgentUpdateCheckReport } from "../types";

const mockCheckAgentUpdates = vi.fn();
const mockGetSkippedAgentVersions = vi.fn();
const mockSkipAgentVersions = vi.fn();
const mockGetUpdateCheckInterval = vi.fn();
const mockGetSkippedVersion = vi.fn();

vi.mock("../api", () => ({
	checkAgentUpdates: (...args: unknown[]) => mockCheckAgentUpdates(...args),
	getSkippedAgentVersions: (...args: unknown[]) => mockGetSkippedAgentVersions(...args),
	skipAgentVersions: (...args: unknown[]) => mockSkipAgentVersions(...args),
	getUpdateCheckInterval: (...args: unknown[]) => mockGetUpdateCheckInterval(...args),
	getSkippedVersion: (...args: unknown[]) => mockGetSkippedVersion(...args),
}));

vi.mock("@tauri-apps/api/app", () => ({
	getVersion: vi.fn(async () => "0.9.13"),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
	check: vi.fn(async () => {
		throw new Error("offline");
	}),
}));

const sampleReport: AgentUpdateCheckReport = {
	npm_installed: true,
	checked_at: 1700000000000,
	agents: [
		{
			name: "mcode",
			installed: true,
			current_version: "1.0.0",
			latest_version: "1.2.0",
			has_update: true,
			executable_path: "C:\\npm\\mcode.cmd",
			install_source: "npm",
			update_command: "npm install -g @minimax-ai/code@latest",
			requires_npm: true,
			error: null,
		},
		{
			name: "agy",
			installed: true,
			current_version: "0.5.0",
			latest_version: "0.6.0",
			has_update: true,
			executable_path: "C:\\scoop\\shims\\agy.exe",
			install_source: "official",
			update_command: "agy update",
			requires_npm: false,
			error: null,
		},
		{
			name: "zcode",
			installed: false,
			current_version: null,
			latest_version: null,
			has_update: false,
			executable_path: null,
			install_source: "npm",
			update_command: "npm install -g zcode-app-cli@latest",
			requires_npm: true,
			error: null,
		},
	],
};

function makeToast() {
	return {
		info: vi.fn(),
		success: vi.fn(),
		error: vi.fn(),
	};
}

const t = (key: string, params?: Record<string, string>) => translate("zh", key, params);

function renderWithProviders(ui: React.ReactElement) {
	return render(
		<I18nProvider>
			<ToastProvider>{ui}</ToastProvider>
		</I18nProvider>,
	);
}

describe("buildBatchUpdateCommand", () => {
	it("单个 Agent 直接返回对应更新命令", () => {
		const cmd = buildBatchUpdateCommand(
			[{ name: "agy", update_command: "agy update" }],
			true,
		);
		expect(cmd).toBe("agy update");
	});

	it("Windows 下使用 PowerShell 5.1 兼容的 ; 拼接多条命令且不使用 &&", () => {
		const cmd = buildBatchUpdateCommand(
			[
				{ name: "mcode", update_command: "npm install -g @minimax-ai/code@latest" },
				{ name: "agy", update_command: "agy update" },
			],
			true,
		);
		expect(cmd).toContain('Write-Host "[Loom] Updating MiniMax Code..."; npm install -g @minimax-ai/code@latest');
		expect(cmd).toContain('Write-Host "[Loom] Updating Antigravity CLI..."; agy update');
		expect(cmd).not.toContain("&&");
	});

	it("非 Windows 下使用 echo 与 ; 顺序执行", () => {
		const cmd = buildBatchUpdateCommand(
			[
				{ name: "mcode", update_command: "npm install -g @minimax-ai/code@latest" },
				{ name: "agy", update_command: "agy update" },
			],
			false,
		);
		expect(cmd).toContain('echo "[Loom] Updating MiniMax Code..."; npm install -g @minimax-ai/code@latest');
		expect(cmd).toContain('echo "[Loom] Updating Antigravity CLI..."; agy update');
	});
});

describe("useAgentUpdateChecker", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockGetUpdateCheckInterval.mockResolvedValue("");
		mockGetSkippedVersion.mockResolvedValue(null);
		mockGetSkippedAgentVersions.mockResolvedValue({});
		mockCheckAgentUpdates.mockResolvedValue(sampleReport);
		mockSkipAgentVersions.mockImplementation(async (entries: Record<string, string>) => ({
			...entries,
		}));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("无项目时不自动弹窗，也不打开终端", async () => {
		const toast = makeToast();
		const onOpenTerminal = vi.fn();
		const { result } = renderHook(() =>
			useAgentUpdateChecker({
				hasProjects: false,
				isStandaloneProject: false,
				onOpenTerminal,
				t,
				toast,
			}),
		);

		await act(async () => {
			await result.current.performCheck(false);
		});

		expect(mockCheckAgentUpdates).toHaveBeenCalledTimes(1);
		expect(result.current.showModal).toBe(false);
		expect(onOpenTerminal).not.toHaveBeenCalled();

		await act(async () => {
			await result.current.performCheck(true);
		});
		expect(result.current.showModal).toBe(false);
		expect(toast.info).toHaveBeenCalledWith(
			translate("zh", "agentUpdate.toast.foundNeedProject", { count: "2" }),
		);
	});

	it("有项目时检测发现更新后弹窗，点击更新后打开新终端并立即关闭弹窗", async () => {
		const toast = makeToast();
		const onOpenTerminal = vi.fn();
		const { result } = renderHook(() =>
			useAgentUpdateChecker({
				hasProjects: true,
				isStandaloneProject: false,
				onOpenTerminal,
				t,
				toast,
			}),
		);

		await act(async () => {
			await result.current.performCheck(false);
		});

		expect(result.current.showModal).toBe(true);
		expect(result.current.modalItems.map((i) => i.name)).toEqual(["mcode", "agy"]);
		expect(onOpenTerminal).not.toHaveBeenCalled();

		act(() => {
			result.current.handleStartUpdate(["mcode", "agy"]);
		});

		expect(result.current.showModal).toBe(false);
		expect(onOpenTerminal).toHaveBeenCalledTimes(1);
		const passedCmd = onOpenTerminal.mock.calls[0][0] as string;
		expect(passedCmd).toContain("npm install -g @minimax-ai/code@latest");
		expect(passedCmd).toContain("agy update");
		expect(toast.info).toHaveBeenCalledWith(
			translate("zh", "agentUpdate.toast.launchedInTerminal", { count: "2" }),
		);
	});

	it("useUpdateChecker 在启动 2s 及手动检查时联动触发 onCheck（Loom 离线时仍执行）", async () => {
		vi.useFakeTimers();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const toast = makeToast();
		const onCheck = vi.fn();
		const { result } = renderHook(() => useUpdateChecker(t, toast, { onCheck }));

		try {
			await act(async () => {
				vi.advanceTimersByTime(2100);
			});
			await act(async () => {
				await Promise.resolve();
			});
			expect(onCheck).toHaveBeenCalledWith(false);

			await act(async () => {
				await result.current.performUpdateCheck(true);
			});
			expect(onCheck).toHaveBeenCalledWith(true);
			expect(onCheck).toHaveBeenCalledTimes(2);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("跳过版本后同版本不再自动弹窗，出现新版本时重新弹窗", async () => {
		const toast = makeToast();
		mockGetSkippedAgentVersions.mockResolvedValue({
			mcode: "1.2.0",
			agy: "0.6.0",
		});
		const { result } = renderHook(() =>
			useAgentUpdateChecker({
				hasProjects: true,
				isStandaloneProject: false,
				onOpenTerminal: vi.fn(),
				t,
				toast,
			}),
		);

		await act(async () => {
			await result.current.performCheck(false);
		});
		expect(result.current.showModal).toBe(false);

		mockCheckAgentUpdates.mockResolvedValue({
			...sampleReport,
			agents: sampleReport.agents.map((a) =>
				a.name === "agy" ? { ...a, latest_version: "0.7.0" } : a,
			),
		});
		await act(async () => {
			await result.current.performCheck(false);
		});
		expect(result.current.showModal).toBe(true);
		expect(result.current.modalItems.map((i) => i.name)).toEqual(["agy"]);
	});

	it("suppressAutoModal 为 true 时暂存提示，解除后自动弹出", async () => {
		const toast = makeToast();
		const { result, rerender } = renderHook(
			({ suppress }: { suppress: boolean }) =>
				useAgentUpdateChecker({
					hasProjects: true,
					isStandaloneProject: false,
					suppressAutoModal: suppress,
					onOpenTerminal: vi.fn(),
					t,
					toast,
				}),
			{ initialProps: { suppress: true } },
		);

		await act(async () => {
			await result.current.performCheck(false);
		});
		expect(result.current.showModal).toBe(false);

		rerender({ suppress: false });
		await waitFor(() => {
			expect(result.current.showModal).toBe(true);
		});
	});

	it("独立项目子窗口跳过 Agent 更新检测", async () => {
		const toast = makeToast();
		const { result } = renderHook(() =>
			useAgentUpdateChecker({
				hasProjects: true,
				isStandaloneProject: true,
				onOpenTerminal: vi.fn(),
				t,
				toast,
			}),
		);

		await act(async () => {
			await result.current.performCheck(false);
		});
		expect(mockCheckAgentUpdates).not.toHaveBeenCalled();
	});
});

describe("AgentUpdateModal", () => {
	it("支持勾选、跳过与在新终端更新", () => {
		const onClose = vi.fn();
		const onSkip = vi.fn();
		const onUpdate = vi.fn();
		const updatable = sampleReport.agents.filter((a) => a.has_update);

		renderWithProviders(
			<AgentUpdateModal
				items={updatable}
				npmInstalled={true}
				onClose={onClose}
				onSkip={onSkip}
				onUpdate={onUpdate}
			/>,
		);

		expect(screen.getByText("MiniMax Code")).toBeTruthy();
		expect(screen.getByText("Antigravity CLI")).toBeTruthy();

		// 取消勾选 mcode，只更新 agy
		fireEvent.click(screen.getByLabelText("MiniMax Code"));
		fireEvent.click(screen.getByRole("button", { name: /在新终端更新（1）|Update in terminal \(1\)/ }));
		expect(onUpdate).toHaveBeenCalledWith(["agy"]);

		// 跳过选中项
		fireEvent.click(screen.getByRole("button", { name: /跳过提醒|Skip version/ }));
		expect(onSkip).toHaveBeenCalledWith(["agy"]);
	});

	it("缺少 Node.js 时禁用 npm 类 Agent 勾选并支持展开查看更新命令", () => {
		const onUpdate = vi.fn();
		const updatable = sampleReport.agents.filter((a) => a.has_update);

		renderWithProviders(
			<AgentUpdateModal
				items={updatable}
				npmInstalled={false}
				onClose={vi.fn()}
				onSkip={vi.fn()}
				onUpdate={onUpdate}
			/>,
		);

		const mcodeCheckbox = screen.getByLabelText("MiniMax Code") as HTMLInputElement;
		expect(mcodeCheckbox.disabled).toBe(true);

		const cmdButtons = screen.getAllByRole("button", { name: /命令|Command/ });
		fireEvent.click(cmdButtons[1]);
		expect(screen.getByText("agy update")).toBeTruthy();
	});
});
