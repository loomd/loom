import { useState, useEffect, useCallback } from "react";
import {
	getProjects,
	createProject,
	deleteProject,
	selectDirectory,
	reorderProjects,
	getSelectedProjectId,
	saveSelectedProjectId,
	renameProject,
} from "../api";
import type { Project } from "../types";
import { useDialog } from "../DialogContext";

export function useProjects(
	toast: { error: (msg: string) => void; success: (msg: string) => void },
	t: (key: string, params?: Record<string, string>) => string,
) {
	const dialog = useDialog();
	const [projects, setProjects] = useState<Project[]>([]);
	const [selectedProjectId, setSelectedProjectId] = useState<string>("");
	const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
	const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
	const [showModal, setShowModal] = useState(false);
	const [newProjName, setNewProjName] = useState("");
	const [newProjPath, setNewProjPath] = useState("");
	const [creating, setCreating] = useState(false);

	const selectProject = useCallback((id: string) => {
		setSelectedProjectId(id);
		saveSelectedProjectId(id || null).catch((err) =>
			console.error("Failed to persist selected project id:", err)
		);
	}, []);

	const fetchProjects = useCallback(async () => {
		try {
			const [projs, savedId] = await Promise.all([
				getProjects(),
				getSelectedProjectId().catch(() => null),
			]);
			setProjects(projs);
			setSelectedProjectId((prev) => {
				if (prev && projs.some((p) => p.id === prev)) {
					return prev;
				}
				if (savedId && projs.some((p) => p.id === savedId)) {
					return savedId;
				}
				if (projs.length > 0) {
					return projs[0].id;
				}
				return "";
			});
		} catch (e) {
			toast.error(String(e) || t("proj.toast.fetchFailed"));
		}
	}, [toast, t]);

	useEffect(() => {
		const timer = setTimeout(() => {
			fetchProjects();
		}, 0);
		window.addEventListener('loom-refresh-data', fetchProjects);
		return () => {
			clearTimeout(timer);
			window.removeEventListener('loom-refresh-data', fetchProjects);
		};
	}, [fetchProjects]);

	const handleDragStart = (e: React.DragEvent, index: number) => {
		setDraggedIndex(index);
		e.dataTransfer.effectAllowed = "move";
		e.dataTransfer.setData("text/plain", index.toString());
	};

	const handleDragOver = (e: React.DragEvent, index: number) => {
		e.preventDefault();
		e.dataTransfer.dropEffect = "move";
		if (draggedIndex === index) return;
		if (dragOverIndex !== index) {
			setDragOverIndex(index);
		}
	};

	const handleDragLeave = () => {
		setDragOverIndex(null);
	};

	const handleDrop = async (e: React.DragEvent, targetIndex: number) => {
		e.preventDefault();
		setDragOverIndex(null);
		if (draggedIndex === null || draggedIndex === targetIndex) {
			setDraggedIndex(null);
			return;
		}

		const updated = [...projects];
		const item = updated[draggedIndex];
		updated.splice(draggedIndex, 1);
		updated.splice(targetIndex, 0, item);

		setProjects(updated);
		setDraggedIndex(null);

		try {
			const ids = updated.map((p) => p.id);
			await reorderProjects(ids);
		} catch {
			toast.error(t("proj.toast.saveOrderFailed"));
			fetchProjects();
		}
	};

	const handleDragEnd = () => {
		setDraggedIndex(null);
		setDragOverIndex(null);
	};

	const handleBrowseFolder = async () => {
		try {
			const selected = await selectDirectory();
			if (selected) {
				setNewProjPath(selected);
				if (!newProjName.trim()) {
					const normalized = selected.replace(/\\/g, "/");
					const segments = normalized.split("/").filter(Boolean);
					if (segments.length > 0) {
						setNewProjName(segments[segments.length - 1]);
					}
				}
			}
		} catch {
			toast.error(t("proj.toast.browseFailed"));
		}
	};

	const handleRegisterProject = async (onNavigate: (page: "workspace" | "settings") => void) => {
		if (!newProjPath.trim()) {
			toast.error(t("proj.toast.pathRequired"));
			return;
		}

		let resolvedName = newProjName.trim();
		if (!resolvedName) {
			const normalized = newProjPath.trim().replace(/\\/g, "/");
			const segments = normalized.split("/").filter(Boolean);
			if (segments.length > 0) {
				resolvedName = segments[segments.length - 1];
			}
		}
		if (!resolvedName) {
			resolvedName = "New Project";
		}

		setCreating(true);
		try {
			const proj = await createProject(resolvedName, newProjPath.trim());
			toast.success(t("proj.toast.created"));
			setShowModal(false);
			setNewProjName("");
			setNewProjPath("");
			setProjects((prev) => [...prev, proj]);
			selectProject(proj.id);
			onNavigate("workspace");
		} catch (e) {
			toast.error(String(e) || t("proj.toast.createFailed"));
		} finally {
			setCreating(false);
		}
	};

	const handleUnregisterProject = async (proj: Project) => {
		const ok = await dialog.confirm({
			message: t("proj.confirm.delete", { name: proj.name }),
			danger: true,
			confirmText: t("proj.modal.btn.delete"),
		});
		if (!ok) return;
		try {
			await deleteProject(proj.id);
			toast.success(t("proj.toast.deleted"));
			setProjects((prev) => {
				const updated = prev.filter((p) => p.id !== proj.id);
				if (selectedProjectId === proj.id) {
					const nextId = updated.length > 0 ? updated[0].id : "";
					selectProject(nextId);
				}
				return updated;
			});
		} catch (e) {
			toast.error(String(e) || t("proj.toast.deleteFailed"));
		}
	};

	const handleRenameProject = async (projectId: string, newName: string) => {
		try {
			const updated = await renameProject(projectId, newName);
			setProjects((prev) =>
				prev.map((p) => (p.id === projectId ? { ...p, name: updated.name } : p))
			);
			toast.success(t("proj.toast.renamed"));
		} catch (e) {
			toast.error(String(e) || t("proj.toast.renameFailed"));
		}
	};

	return {
		projects,
		selectedProjectId,
		setSelectedProjectId: selectProject,
		draggedIndex,
		dragOverIndex,
		showModal,
		setShowModal,
		newProjName,
		setNewProjName,
		newProjPath,
		setNewProjPath,
		creating,
		fetchProjects,
		handleDragStart,
		handleDragOver,
		handleDragLeave,
		handleDrop,
		handleDragEnd,
		handleBrowseFolder,
		handleRegisterProject,
		handleUnregisterProject,
		handleRenameProject,
	};
}
