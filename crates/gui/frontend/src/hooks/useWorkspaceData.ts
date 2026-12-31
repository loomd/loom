import { useState, useEffect, useCallback, useRef } from 'react';
import {
  getCliTools,
  getTemplates,
  createTemplate,
  deleteTemplate,
  reorderTemplates,
  getGlobalEnvVars,
  listProjectFiles,
  openFileWithSystem,
  openInManager,
  deleteFileEntry,
  setTemplateColor,
} from '../api';
import type { FileEntry } from '../api';
import type { Project, CliTool, Template, GlobalEnvVar } from '../types';
import { isTraecliText, mergeCliArgs } from '../utils';
import { useDialog } from '../DialogContext';
import type { ConsoleTab } from './useTabs';

function getMergedArgs(tool: CliTool, tpl: Template): string[] {
  return mergeCliArgs(tool.custom_args || [], tpl.args || []);
}

export interface TabActions {
  addTab: (tab: ConsoleTab, targetSlotIndex?: number, targetLeafId?: string) => void;
  setActiveTabId: (id: string) => void;
  openEditorTab: (file: FileEntry, cwd: string) => void;
  openEditorTabInSplit?: (file: FileEntry, cwd: string, sourceTabId: string) => void;
  removeTabById: (id: string) => void;
}

export function useWorkspaceData(
  project: Project,
  toast: { success: (msg: string) => void; error: (msg: string) => void },
  t: (key: string, params?: Record<string, string>) => string,
  tabActions: TabActions,
) {
  const dialog = useDialog();
  const [cliTools, setCliTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateLaunching, setTemplateLaunching] = useState<string | null>(null);

  const [currentPath, setCurrentPath] = useState<string>(project.root_path);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState<string>('');

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; file: FileEntry } | null>(null);
  const [templateContextMenu, setTemplateContextMenu] = useState<{ x: number; y: number; tpl: Template } | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<Template | null>(null);
  const [showEditTemplateModal, setShowEditTemplateModal] = useState<boolean>(false);

  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // Pre-cache global env vars so handleRunTemplate can add tabs synchronously
  // (avoiding the async race where tab array order differs from click order).
  const globalVarsCache = useRef<GlobalEnvVar[] | null>(null);

  const loadFiles = useCallback(async (path: string) => {
    setLoadingFiles(true);
    setFileError(null);
    try {
      const list = await listProjectFiles(path);
      setFiles(list);
    } catch (e) {
      console.error('Failed to list files', e);
      setFileError(String(e));
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCurrentPath(project.root_path);
  }, [project.root_path]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadFiles(currentPath);
  }, [currentPath, loadFiles]);

  const loadToolsAndTemplates = useCallback(async () => {
    try {
      const toolsData = await getCliTools();
      setCliTools(toolsData);
      const templatesData = await getTemplates();
      setTemplates(templatesData);
    } catch (e) {
      console.error('Failed to load tools and templates', e);
    }
  }, []);

  useEffect(() => {
    // Refresh cache on every data refresh event too, otherwise env vars
    // configured while loom is running are never picked up by handleRunTemplate.
    const refreshVarsCache = () =>
      getGlobalEnvVars().then(vars => { globalVarsCache.current = vars; });
    const handler = () => {
      loadToolsAndTemplates();
      refreshVarsCache();
    };
    window.addEventListener('loom-refresh-data', handler);
    const timer = setTimeout(() => {
      loadToolsAndTemplates();
    }, 0);
    // Eagerly cache global env vars so handleRunTemplate doesn't need await
    refreshVarsCache();
    return () => {
      window.removeEventListener('loom-refresh-data', handler);
      clearTimeout(timer);
    };
  }, [project.id, loadToolsAndTemplates]);

  const handleRunTemplate = async (tpl: Template & { targetSlotIndex?: number; targetLeafId?: string }) => {
    const tool = cliTools.find(t => t.id === tpl.cli_id);
    if (!tool) {
      toast.error(t('ws.tool.notFound'));
      return;
    }
    setTemplateLaunching(tpl.id);
    // Use cached env vars to avoid async race (see globalVarsCache above).
    // Cache is populated eagerly in the init useEffect. If somehow still
    // empty (edge case), fall through to async fetch.
    try {
      const globalVars = globalVarsCache.current ?? await getGlobalEnvVars();
      const customEnvs: Record<string, string> = { ...tool.custom_env };
      for (const gvId of tpl.env_var_ids) {
        const gv = globalVars.find(v => v.id === gvId);
        if (gv) {
          customEnvs[gv.key] = gv.value;
        }
      }
      for (const [k, v] of Object.entries(tpl.env)) {
        customEnvs[k] = v;
      }
      const mergedArgs = getMergedArgs(tool, tpl);
      const newSessionId = crypto.randomUUID();
      const newTab: ConsoleTab = {
        id: newSessionId,
        title: tpl.name,
        type: 'terminal',
        cwd: tpl.pwd ? (tpl.pwd.startsWith('/') || tpl.pwd.includes(':') ? tpl.pwd : `${project.root_path}/${tpl.pwd}`) : project.root_path,
        command: tool.path,
        args: mergedArgs,
        env: customEnvs,
      };
      const isTraecli = isTraecliText(`${tool.name} ${tool.path} ${tpl.name} ${mergedArgs.join(' ')}`);
      const isOpencode = !isTraecli && (
        tool.name.toLowerCase().includes('opencode') || tool.path.toLowerCase().includes('opencode') ||
        tool.name.toLowerCase().includes('mcode') || tool.path.toLowerCase().includes('mcode') ||
        tool.name.toLowerCase().includes('minimax') || tool.path.toLowerCase().includes('minimax') ||
        tool.name.toLowerCase().includes('agy') || tool.path.toLowerCase().includes('agy') ||
        tool.name.toLowerCase().includes('antigravity') || tool.path.toLowerCase().includes('antigravity') ||
        tool.name.toLowerCase().includes('zcode') || tool.path.toLowerCase().includes('zcode') ||
        tpl.name.toLowerCase().includes('opencode') || tpl.name.toLowerCase().includes('mcode') || tpl.name.toLowerCase().includes('minimax') ||
        tpl.name.toLowerCase().includes('agy') || tpl.name.toLowerCase().includes('antigravity') ||
        tpl.name.toLowerCase().includes('zcode') ||
        (mergedArgs.some(a => a.toLowerCase().includes('opencode') || a.toLowerCase().includes('mcode') || a.toLowerCase().includes('minimax') || a.toLowerCase().includes('agy') || a.toLowerCase().includes('antigravity') || a.toLowerCase().includes('zcode')))
      );
      if (isTraecli) {
        newTab.agentType = 'traecli';
        newTab.isOpencode = true;
      }
      if (isOpencode) newTab.isOpencode = true;
      tabActions.addTab(newTab, tpl.targetSlotIndex, tpl.targetLeafId);
      tabActions.setActiveTabId(newSessionId);
      toast.success(t('temp.toast.launched') + ': ' + tpl.name);
    } catch (e) {
      toast.error(String(e) || t('temp.toast.launchFailed'));
    } finally {
      setTemplateLaunching(null);
    }
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', index.toString());
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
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

    const updated = Array.from(templates);
    const [item] = updated.splice(draggedIndex, 1);
    updated.splice(targetIndex, 0, item);

    setTemplates(updated);
    setDraggedIndex(null);

    try {
      const ids = updated.map(t => t.id);
      await reorderTemplates(ids);
    } catch (err) {
      console.error('Failed to save template order', err);
      toast.error(t('ws.tpl.reorderFailed'));
      loadToolsAndTemplates();
    }
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleFileDoubleClick = async (file: FileEntry, sourceTabId?: string) => {
    if (file.is_dir) {
      setCurrentPath(file.path);
    } else {
      const binaryExtensions = [
        'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'pdf', 'zip', 'tar', 'gz', 'rar', '7z',
        'exe', 'dll', 'so', 'dylib', 'bin', 'mp3', 'mp4', 'wav', 'ogg', 'woff', 'woff2', 'ttf', 'eot'
      ];
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (binaryExtensions.includes(ext)) {
        try {
          await openFileWithSystem(file.path);
        } catch (e) {
          toast.error(t('ws.file.openFailed', { error: String(e) }));
        }
      } else {
        const isAbs = /^[a-zA-Z]:[/\\]/.test(file.path) || file.path.startsWith('\\\\') || file.path.startsWith('/');
        const baseDir = currentPath || project.root_path || '';
        const resolvedPath = isAbs
          ? file.path
          : `${baseDir.replace(/[/\\]+$/, '')}/${file.path.replace(/^[/\\]+/, '')}`;
        if (sourceTabId && tabActions.openEditorTabInSplit) {
          tabActions.openEditorTabInSplit({ ...file, path: resolvedPath }, baseDir, sourceTabId);
        } else {
          tabActions.openEditorTab({ ...file, path: resolvedPath }, baseDir);
        }
      }
    }
  };

  const handleContextMenu = (e: React.MouseEvent, file: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setTemplateContextMenu(null);
    const menuHeight = 160;
    const menuWidth = 180;
    const padding = 12;
    const y =
      typeof window !== "undefined" && e.clientY + menuHeight > window.innerHeight - padding
        ? Math.max(padding, e.clientY - menuHeight)
        : e.clientY;
    const x =
      typeof window !== "undefined" && e.clientX + menuWidth > window.innerWidth - padding
        ? Math.max(padding, window.innerWidth - menuWidth - padding)
        : e.clientX;
    setContextMenu({ x, y, file });
  };

  const handleCloseContextMenu = () => setContextMenu(null);

  const handleTemplateContextMenu = (e: React.MouseEvent, tpl: Template) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    const menuHeight = 210;
    const menuWidth = 160;
    const padding = 12;
    const y =
      typeof window !== "undefined" && e.clientY + menuHeight > window.innerHeight - padding
        ? Math.max(padding, e.clientY - menuHeight)
        : e.clientY;
    const x =
      typeof window !== "undefined" && e.clientX + menuWidth > window.innerWidth - padding
        ? Math.max(padding, window.innerWidth - menuWidth - padding)
        : e.clientX;
    setTemplateContextMenu({ x, y, tpl });
  };

  const handleCloseTemplateContextMenu = useCallback(() => setTemplateContextMenu(null), []);

  useEffect(() => {
    if (!templateContextMenu) return;
    const handleGlobalPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-template-context-menu]')) return;
      setTemplateContextMenu(null);
    };
    window.addEventListener('pointerdown', handleGlobalPointerDown);
    return () => {
      window.removeEventListener('pointerdown', handleGlobalPointerDown);
    };
  }, [templateContextMenu]);

  const handleOpenCreateTemplate = () => {
    setTemplateContextMenu(null);
    setEditingTemplate(null);
    setShowEditTemplateModal(true);
  };

  const handleOpenEditTemplate = (tpl: Template) => {
    setTemplateContextMenu(null);
    setEditingTemplate(tpl);
    setShowEditTemplateModal(true);
  };

  const handleSetTemplateColor = async (tpl: Template, color: string | null) => {
    setTemplateContextMenu(null);
    try {
      await setTemplateColor(tpl.id, color);
      await loadToolsAndTemplates();
    } catch (e) {
      toast.error(t('ws.tpl.colorFailed', { error: String(e) }));
    }
  };

  const handleDuplicateTemplate = async (tpl: Template) => {
    setTemplateContextMenu(null);
    try {
      const copyName = `${t('ws.tpl.copyPrefix')}${tpl.name}`;
      const newTpl = await createTemplate(
        tpl.cli_id,
        copyName,
        tpl.args || [],
        tpl.env || {},
        tpl.env_var_ids || [],
        tpl.pwd,
        tpl.env_mode || 'inherit'
      );

      // 获取当前所有模板并将新建的模板移到被复制模板正下方
      const allTpls = await getTemplates();
      const originIndex = allTpls.findIndex((t) => t.id === tpl.id);
      const otherTpls = allTpls.filter((t) => t.id !== newTpl.id);
      
      if (originIndex !== -1) {
        // 插入在被复制模板之后
        otherTpls.splice(originIndex + 1, 0, newTpl);
      } else {
        otherTpls.push(newTpl);
      }

      await reorderTemplates(otherTpls.map((t) => t.id));
      await loadToolsAndTemplates();
      toast.success(t('ws.tpl.copySuccess', { name: copyName }));
    } catch (e) {
      toast.error(t('ws.tpl.copyFailed', { error: String(e) }));
    }
  };

  const handleDeleteTemplate = async (tpl: Template) => {
    setTemplateContextMenu(null);
    const ok = await dialog.confirm({
      message: t('ws.tpl.deleteConfirm', { name: tpl.name }),
      danger: true,
      confirmText: t('proj.modal.btn.delete'),
    });
    if (!ok) return;

    try {
      await deleteTemplate(tpl.id);
      await loadToolsAndTemplates();
      toast.success(t('ws.tpl.deleteSuccess', { name: tpl.name }));
    } catch (e) {
      toast.error(t('ws.tpl.deleteFailed', { error: String(e) }));
    }
  };

  const handleSaveTemplate = async () => {
    setShowEditTemplateModal(false);
    setEditingTemplate(null);
    await loadToolsAndTemplates();
  };

  const handleOpenInManager = async () => {
    if (!contextMenu) return;
    const { file } = contextMenu;
    setContextMenu(null);
    try {
      await openInManager(file.path);
    } catch (e) {
      toast.error(t('ws.file.openDirFailed', { error: String(e) }));
    }
  };

  const handleDeleteFile = async () => {
    if (!contextMenu) return;
    const { file } = contextMenu;
    const confirmMsg = file.is_dir
      ? t('ws.file.deleteDirConfirm', { name: file.name })
      : t('ws.file.deleteFileConfirm', { name: file.name });
    const ok = await dialog.confirm({ message: confirmMsg, danger: true, confirmText: t('proj.modal.btn.delete') });
    if (!ok) {
      setContextMenu(null);
      return;
    }
    setContextMenu(null);
    try {
      await deleteFileEntry(file.path, file.is_dir);
      toast.success(t('ws.file.deleteSuccess', { name: file.name }));
      tabActions.removeTabById(file.path);
      loadFiles(currentPath);
    } catch (e) {
      toast.error(t('ws.file.deleteFailed', { error: String(e) }));
    }
  };

  const handleGoUp = () => {
    let cleanPath = currentPath.replace(/\\/g, '/');
    if (cleanPath.endsWith('/') && cleanPath.length > 3) {
      cleanPath = cleanPath.slice(0, -1);
    }
    const lastSlash = cleanPath.lastIndexOf('/');
    if (lastSlash > 0) {
      let parent = cleanPath.substring(0, lastSlash);
      if (parent.endsWith(':')) {
        parent += '/';
      }
      setCurrentPath(parent);
    } else if (lastSlash === 0) {
      setCurrentPath('/');
    }
  };

  const isAtRoot = (() => {
    const clean = currentPath.replace(/\\/g, '/');
    if (clean === '/' || clean === '') return true;
    if (clean.length <= 3 && clean.endsWith(':')) return true;
    if (clean.length <= 3 && clean.endsWith(':/')) return true;
    return false;
  })();

  return {
    cliTools,
    templates,
    templateLaunching,
    currentPath,
    files,
    loadingFiles,
    fileError,
    fileFilter,
    setFileFilter,
    contextMenu,
    templateContextMenu,
    editingTemplate,
    showEditTemplateModal,
    setShowEditTemplateModal,
    setEditingTemplate,
    draggedIndex,
    dragOverIndex,
    loadFiles,
    handleRunTemplate,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleDragEnd,
    handleFileDoubleClick,
    handleContextMenu,
    handleCloseContextMenu,
    handleTemplateContextMenu,
    handleCloseTemplateContextMenu,
    handleOpenCreateTemplate,
    handleOpenEditTemplate,
    handleSetTemplateColor,
    handleDuplicateTemplate,
    handleDeleteTemplate,
    handleSaveTemplate,
    handleOpenInManager,
    handleDeleteFile,
    handleGoUp,
    isAtRoot,
    loadToolsAndTemplates,
  };
}
