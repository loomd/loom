import React, { useEffect, useMemo, useRef, useState } from "react";
import { AgentIcon } from "./AgentIcon";
import { AGENT_DISPLAY_NAMES } from "./agent-config/agentConfigTypes";
import { useI18n } from "../I18nContext";
import { useToast } from "../ToastContext";
import type { AgentUpdateCheckItem } from "../types";

interface AgentUpdateModalProps {
	items: AgentUpdateCheckItem[];
	npmInstalled: boolean;
	onClose: () => void;
	onSkip: (agentNames: string[]) => void;
	onUpdate: (agentNames: string[]) => void;
}

const SOURCE_LABEL_KEYS: Record<string, string> = {
	npm: "agentUpdate.source.npm",
	scoop: "agentUpdate.source.scoop",
	official: "agentUpdate.source.official",
	winget: "agentUpdate.source.winget",
	unknown: "agentUpdate.source.unknown",
};

export default function AgentUpdateModal({
	items,
	npmInstalled,
	onClose,
	onSkip,
	onUpdate,
}: AgentUpdateModalProps) {
	const { t } = useI18n();
	const toast = useToast();

	const canRunItem = (item: AgentUpdateCheckItem) =>
		(!item.requires_npm || npmInstalled) && item.update_command.trim().length > 0;

	const [selected, setSelected] = useState<string[]>(() =>
		items
			.filter((item) => item.has_update && canRunItem(item))
			.map((item) => item.name.toLowerCase()),
	);
	const [expanded, setExpanded] = useState<Record<string, boolean>>({});
	const seenItemNamesRef = useRef<Set<string>>(
		new Set(items.map((i) => i.name.toLowerCase())),
	);

	// 仅对新加入的可更新项默认勾选，保留用户手动勾选/取消勾选的状态
	const itemNamesKey = useMemo(
		() => items.map((i) => `${i.name}:${i.has_update ? 1 : 0}`).join(","),
		[items],
	);
	useEffect(() => {
		setSelected((prev) => {
			const next = prev.filter((name) =>
				items.some((i) => i.name.toLowerCase() === name),
			);
			const nextSet = new Set(next);
			for (const item of items) {
				const key = item.name.toLowerCase();
				if (seenItemNamesRef.current.has(key)) continue;
				seenItemNamesRef.current.add(key);
				if (
					item.has_update &&
					(!item.requires_npm || npmInstalled) &&
					item.update_command.trim().length > 0 &&
					!nextSet.has(key)
				) {
					next.push(key);
				}
			}
			return next;
		});
	}, [itemNamesKey, items, npmInstalled]);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onClose]);

	const selectableItems = useMemo(
		() =>
			items.filter(
				(item) =>
					(!item.requires_npm || npmInstalled) &&
					item.update_command.trim().length > 0,
			),
		[items, npmInstalled],
	);

	const selectedActionable = useMemo(
		() =>
			selected.filter((name) =>
				selectableItems.some((i) => i.name.toLowerCase() === name),
			),
		[selected, selectableItems],
	);

	const allSelectableChecked =
		selectableItems.length > 0 &&
		selectedActionable.length === selectableItems.length;

	const handleToggle = (name: string) => {
		const key = name.toLowerCase();
		setSelected((prev) =>
			prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
		);
	};

	const handleToggleAll = () => {
		if (allSelectableChecked) {
			setSelected([]);
		} else {
			setSelected(selectableItems.map((i) => i.name.toLowerCase()));
		}
	};

	const handleCopyCommand = async (cmd: string) => {
		try {
			await navigator.clipboard.writeText(cmd);
			toast.success(t("agentUpdate.toast.copied"));
		} catch {
			toast.error(t("agentUpdate.toast.copyFailed"));
		}
	};

	const handleSkipSelected = () => {
		const targets =
			selectedActionable.length > 0
				? selectedActionable
				: items.filter((i) => i.has_update).map((i) => i.name.toLowerCase());
		onSkip(targets);
	};

	return (
		<div
			className="agent-update-backdrop"
			role="dialog"
			aria-modal="true"
			aria-label={t("agentUpdate.title")}
			onClick={onClose}
		>
			<div className="agent-update-modal" onClick={(e) => e.stopPropagation()}>
				<div className="agent-update-header">
					<div className="agent-update-header-text">
						<h3 className="agent-update-title">{t("agentUpdate.title")}</h3>
						<p className="agent-update-subtitle">
							{t("agentUpdate.subtitle", {
								count: String(items.filter((i) => i.has_update).length || items.length),
							})}
						</p>
					</div>
					<button
						type="button"
						className="btn-icon"
						onClick={onClose}
						aria-label={t("agentUpdate.close")}
					>
						<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<line x1="18" y1="6" x2="6" y2="18" />
							<line x1="6" y1="6" x2="18" y2="18" />
						</svg>
					</button>
				</div>

				{selectableItems.length > 1 && (
					<div className="agent-update-toolbar">
						<button
							type="button"
							className="agent-update-link-btn"
							onClick={handleToggleAll}
						>
							{allSelectableChecked
								? t("agentUpdate.deselectAll")
								: t("agentUpdate.selectAll")}
						</button>
						<span className="agent-update-hint">{t("agentUpdate.manualHint")}</span>
					</div>
				)}

				<div className="agent-update-list">
					{items.map((item) => {
						const key = item.name.toLowerCase();
						const runnable = canRunItem(item);
						const checked = selected.includes(key);
						const isExpanded = Boolean(expanded[key]);
						const displayName = AGENT_DISPLAY_NAMES[key] || item.name;
						const sourceLabel = t(
							SOURCE_LABEL_KEYS[item.install_source] || "agentUpdate.source.unknown",
						);

						return (
							<div key={item.name} className="agent-update-item">
								<div className="agent-update-item-main">
									<input
										type="checkbox"
										className="agent-update-checkbox"
										checked={checked}
										disabled={!runnable}
										aria-label={displayName}
										onChange={() => handleToggle(item.name)}
									/>
									<AgentIcon command={key} size={22} />
									<div className="agent-update-item-meta">
										<div className="agent-update-item-row">
											<span className="agent-update-item-name">{displayName}</span>
											<span className="agent-update-source-tag">{sourceLabel}</span>
											{!runnable && item.requires_npm && !npmInstalled ? (
												<span className="agent-update-status-tag warn">
													{t("agentUpdate.status.needNode")}
												</span>
											) : item.has_update ? (
												<span className="agent-update-status-tag update">
													{t("agentUpdate.status.ready")}
												</span>
											) : (
												<span className="agent-update-status-tag success">
													{t("agentUpdate.status.latest")}
												</span>
											)}
										</div>
										<div className="agent-update-item-ver">
											{item.current_version && item.latest_version
												? `v${item.current_version} → v${item.latest_version}`
												: item.latest_version
													? `→ v${item.latest_version}`
													: item.current_version
														? `v${item.current_version}`
														: t("agents.version.unknown")}
										</div>
									</div>

									{item.update_command && (
										<button
											type="button"
											className="agent-update-expand-btn"
											onClick={() =>
												setExpanded((prev) => ({
													...prev,
													[key]: !isExpanded,
												}))
											}
											aria-expanded={isExpanded}
											aria-label={
												isExpanded
													? t("agentUpdate.hideDetails")
													: t("agentUpdate.showDetails")
											}
										>
											{isExpanded
												? t("agentUpdate.hideDetails")
												: t("agentUpdate.showDetails")}
										</button>
									)}
								</div>

								{isExpanded && item.update_command && (
									<div className="agent-update-cmd-row">
										<code className="agent-update-cmd">{item.update_command}</code>
										<button
											type="button"
											className="agent-update-link-btn"
											onClick={() => void handleCopyCommand(item.update_command)}
										>
											{t("agentUpdate.copyCommand")}
										</button>
									</div>
								)}
							</div>
						);
					})}
				</div>

				<div className="agent-update-footer">
					<button
						type="button"
						className="btn btn-ghost agent-cfg-action-btn"
						onClick={handleSkipSelected}
					>
						{t("agentUpdate.btn.skip")}
					</button>
					<div className="agent-update-footer-right">
						<button
							type="button"
							className="btn btn-ghost agent-cfg-action-btn"
							onClick={onClose}
						>
							{t("agentUpdate.btn.later")}
						</button>
						<button
							type="button"
							className="btn btn-primary agent-cfg-action-btn"
							disabled={selectedActionable.length === 0}
							onClick={() => onUpdate(selectedActionable)}
						>
							{t("agentUpdate.btn.updateSelected", {
								count: String(selectedActionable.length),
							})}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
