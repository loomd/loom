import { useEffect, useMemo, useState } from 'react';
import {
  createUiPlugin,
  deleteUiPlugin,
  openUiPluginDir,
  syncUiPluginWatches,
  updateUiPlugin,
} from '../api';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import type { Project, UiPluginPermission, UiPluginView } from '../types';

const VALID_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const ALL_PLUGIN_PERMISSIONS: UiPluginPermission[] = [
  'net',
  'openUrl',
  'kv',
  'fs:all',
  'exec',
  'spawn',
];

async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function uiPluginKey(plugin: UiPluginView): string {
  return plugin.scope === 'project' && plugin.projectId
    ? `project:${plugin.projectId}:${plugin.id}`
    : `global:${plugin.id}`;
}

function buildAiPrompt(plugin: UiPluginView): string {
  const isProject = plugin.scope === 'project';
  const rootsLine =
    plugin.dataRoots.length > 0
      ? `\n已授权数据目录（dataRoots）：\n${plugin.dataRoots.map((r) => `- ${r}`).join('\n')}`
      : isProject
        ? '\n数据目录：未声明 fs:all 时，如需读写项目内数据目录，请在 manifest.json 的 dataRoots 中声明（支持 ${projectRoot}/... 或相对插件目录路径）。'
        : '\n数据目录：未声明 fs:all 时，如需读写外部数据目录，请同步更新 manifest.json 中的 dataRoots。';
  const perms = plugin.permissions ?? [];
  const permsLine =
    perms.length > 0
      ? `\n已声明宿主权限（permissions）：${perms.join(', ')}`
      : '\n已声明宿主权限（permissions）：无（仅基础文件读写与主题；如需网络/SSE/下载/KV/外链/命令/后台进程，请更新 manifest.json 中的 permissions）';
  const scopeLine = isProject
    ? `- 作用域：项目级（${plugin.projectName ?? plugin.projectId ?? ''}，随项目 .loom/plugins/ 同步，免绑定）`
    : `- 作用域：全局（~/.loom/ui-plugins/，通过 projectIds 绑定项目）`;
  return [
    `请先阅读当前 Loom 工作区的 ./.agents/skills/loom-ui-plugin/SKILL.md，然后帮我绘制并实时更新 Loom 插件：`,
    `- 插件名称：${plugin.name}（id: ${plugin.id}）`,
    scopeLine,
    `- 插件目录：${plugin.dirPath}`,
    `- 入口文件：${plugin.entryPath}`,
    plugin.description ? `- 插件说明：${plugin.description}` : null,
    permsLine,
    rootsLine,
    `\n要求：使用单文件 HTML/CSS/JS（零构建），通过 window.loom SDK 同步主题并按权限调用宿主能力（如 httpRequest/httpStream/downloadToFile/kv*/openUrl/exec/spawn）；跨域或鉴权请求勿用受限的原生 fetch；保存后 Tab 会自动热更新。`,
  ]
    .filter(Boolean)
    .join('\n');
}

export interface UiPluginDraft {
  mode: 'add' | 'edit';
  item?: UiPluginView;
}

export function UiPluginsPane({
  plugins,
  projects,
  onRefresh,
  onOpenCreate,
  onEdit,
}: {
  plugins: UiPluginView[];
  projects: Project[];
  onRefresh: () => Promise<void>;
  onOpenCreate: () => void;
  onEdit: (plugin: UiPluginView) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  useEffect(() => {
    if (!armedDeleteId) return;
    const handleMouseDown = () => setArmedDeleteId(null);
    window.addEventListener('mousedown', handleMouseDown);
    return () => window.removeEventListener('mousedown', handleMouseDown);
  }, [armedDeleteId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return plugins;
    return plugins.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.description ?? '').toLowerCase().includes(q),
    );
  }, [plugins, search]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyPrompt = async (plugin: UiPluginView) => {
    const ok = await copyText(buildAiPrompt(plugin));
    if (ok) toast.success(t('console.uiPlugins.msg.copiedPrompt'));
    else toast.error(t('console.uiPlugins.msg.copyFailed'));
  };

  const handleOpenDir = async (plugin: UiPluginView) => {
    try {
      await openUiPluginDir(plugin.id, plugin.scope === 'project' ? plugin.projectId : null);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleDeleteClick = async (plugin: UiPluginView) => {
    const key = uiPluginKey(plugin);
    if (armedDeleteId !== key) {
      setArmedDeleteId(key);
      return;
    }
    setArmedDeleteId(null);
    try {
      await deleteUiPlugin(plugin.id, plugin.scope === 'project' ? plugin.projectId : null);
      await syncUiPluginWatches().catch(() => {});
      toast.success(t('console.uiPlugins.msg.deleted', { name: plugin.name }));
      await onRefresh();
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <div className="ext-card-list">
      <div className="ext-hub-banner ext-secrets-banner">
        <div className="ext-secrets-banner-main">
          <div className="ext-secrets-banner-title-row">
            <span className="ext-secrets-banner-title">{t('console.uiPlugins.title')}</span>
            <span className="ext-badge">
              {t('console.uiPlugins.count', { count: String(plugins.length) })}
            </span>
          </div>
          <span className="ext-modal-hint">{t('console.uiPlugins.subtitle')}</span>
        </div>
        <div className="ext-secrets-toolbar">
          <input
            type="search"
            className="input ext-secrets-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('console.uiPlugins.searchPlaceholder')}
            aria-label={t('console.uiPlugins.searchPlaceholder')}
          />
          <button
            type="button"
            className="ext-act-btn"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            {t('console.refresh')}
          </button>
        </div>
      </div>

      {plugins.length === 0 && (
        <div className="ext-empty-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'center' }}>
          <span>{t('console.uiPlugins.empty')}</span>
          <button type="button" className="ext-btn-primary" onClick={onOpenCreate}>
            {t('console.uiPlugins.add')}
          </button>
        </div>
      )}

      {plugins.length > 0 && filtered.length === 0 && (
        <div className="ext-empty-card">{t('console.uiPlugins.emptySearch')}</div>
      )}

      {filtered.map((plugin) => {
        const pKey = uiPluginKey(plugin);
        const isArmed = armedDeleteId === pKey;
        const isProjectScope = plugin.scope === 'project';
        const statusBadge = plugin.manifestError ? (
          <span className="ext-badge rose">{t('console.uiPlugins.status.error')}</span>
        ) : plugin.entryExists ? (
          <span className="ext-badge emerald">{t('console.uiPlugins.status.ready')}</span>
        ) : (
          <span className="ext-badge sky">{t('console.uiPlugins.status.blank')}</span>
        );

        return (
          <div key={pKey} className="ext-item-card">
            <div className="ext-card-head">
              <div className="ext-card-title-block">
                <div className="ext-card-title-row">
                  <span className="ext-card-name">{plugin.name}</span>
                  <span className="ext-badge">{plugin.id}</span>
                  {statusBadge}
                  {isProjectScope ? (
                    <span className="ext-badge sky">
                      {t('console.uiPlugins.scope.projectBadge', {
                        project: plugin.projectName || (plugin.projectId ? (projectNameById.get(plugin.projectId) ?? plugin.projectId) : ''),
                      })}
                    </span>
                  ) : (plugin.projectIds ?? []).length === 0 ? (
                    <span className="ext-badge">{t('console.uiPlugins.scope.unbound')}</span>
                  ) : (
                    (plugin.projectIds ?? []).map((pid) => (
                      <span key={pid} className="ext-badge">
                        {projectNameById.get(pid) ?? pid}
                      </span>
                    ))
                  )}
                  {(plugin.permissions ?? []).map((perm) => (
                    <span key={`perm-${perm}`} className="ext-badge sky">
                      {perm}
                    </span>
                  ))}
                </div>
                {plugin.manifestError ? (
                  <div className="ext-desc-text">{plugin.manifestError}</div>
                ) : (
                  plugin.description && (
                    <div className="ext-desc-text">{plugin.description}</div>
                  )
                )}
              </div>
              <div className="ext-card-actions" onMouseDown={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => void handleCopyPrompt(plugin)}
                >
                  {t('console.uiPlugins.copyPrompt')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => onEdit(plugin)}
                >
                  {t('console.edit')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => void handleOpenDir(plugin)}
                >
                  {t('plugin.action.openDir')}
                </button>
                <button
                  type="button"
                  className={`ext-act-btn is-armed ${isArmed ? 'is-danger-armed' : ''}`}
                  onClick={() => void handleDeleteClick(plugin)}
                >
                  {isArmed ? t('console.delete.confirm') : t('console.delete')}
                </button>
              </div>
            </div>
            <div className="ext-code-well" style={{ userSelect: 'text' }}>
              {plugin.entryPath}
            </div>
            {plugin.dataRoots.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {plugin.dataRoots.map((root) => (
                  <span key={root} className="ext-badge" title={root}>
                    {root}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function UiPluginEntryModal({
  draft,
  projects,
  onClose,
  onSaved,
}: {
  draft: UiPluginDraft;
  projects: Project[];
  onClose: () => void;
  onSaved: (plugin: UiPluginView) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const isEdit = draft.mode === 'edit' && Boolean(draft.item);
  const initialIsProject = draft.item?.scope === 'project' && Boolean(draft.item?.projectId);
  const [targetProjectId, setTargetProjectId] = useState<string>(
    initialIsProject ? (draft.item?.projectId ?? '') : '',
  );
  const isProjectScope = Boolean(targetProjectId);
  const [id, setId] = useState(draft.item?.id ?? '');
  const [name, setName] = useState(draft.item?.name ?? '');
  const [description, setDescription] = useState(draft.item?.description ?? '');
  const [entry, setEntry] = useState(draft.item?.entry ?? 'index.html');
  const [dataRootsText, setDataRootsText] = useState(
    draft.item?.dataRoots.join('\n') ?? '',
  );
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>(
    draft.item?.projectIds ?? [],
  );
  const [selectedPermissions, setSelectedPermissions] = useState<UiPluginPermission[]>(
    draft.item?.permissions ?? [],
  );
  const [saving, setSaving] = useState(false);

  const toggleProjectId = (projectId: string) => {
    setSelectedProjectIds((prev) =>
      prev.includes(projectId)
        ? prev.filter((item) => item !== projectId)
        : [...prev, projectId],
    );
  };

  const togglePermission = (perm: UiPluginPermission) => {
    setSelectedPermissions((prev) =>
      prev.includes(perm)
        ? prev.filter((item) => item !== perm)
        : [...prev, perm],
    );
  };

  const trimmedId = id.trim();
  const isValidId = VALID_PLUGIN_ID_RE.test(trimmedId);

  const handleSubmit = async () => {
    if (!isEdit && !isValidId) {
      toast.error(t('console.uiPlugins.validation.idInvalid'));
      return;
    }
    if (!name.trim()) {
      toast.error(t('console.uiPlugins.validation.nameRequired'));
      return;
    }
    const dataRoots = dataRootsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    setSaving(true);
    try {
      const scopedPid = isProjectScope ? targetProjectId : null;
      const saved = isEdit && draft.item
        ? await updateUiPlugin(
            draft.item.id,
            name.trim(),
            description.trim() || null,
            entry.trim() || 'index.html',
            dataRoots,
            isProjectScope ? [] : selectedProjectIds,
            selectedPermissions,
            scopedPid,
          )
        : await createUiPlugin(
            trimmedId,
            name.trim(),
            description.trim() || null,
            dataRoots,
            isProjectScope ? [] : selectedProjectIds,
            selectedPermissions,
            scopedPid,
          );
      await syncUiPluginWatches().catch(() => {});
      onSaved(saved);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal ext-console-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="modal-header">
          <div className="modal-title">
            {isEdit
              ? t('console.uiPlugins.modal.editTitle')
              : t('console.uiPlugins.modal.title')}
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('console.modal.cancel')}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>

        <div className="modal-body">
          {!isEdit && projects.length > 0 && (
            <div className="form-group">
              <label className="form-label" htmlFor="ui-plugin-scope-select">
                {t('console.uiPlugins.field.location')}
              </label>
              <select
                id="ui-plugin-scope-select"
                className="input"
                value={targetProjectId}
                onChange={(e) => setTargetProjectId(e.target.value)}
              >
                <option value="">{t('console.uiPlugins.location.global')}</option>
                {projects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {t('console.uiPlugins.location.project', { project: proj.name })}
                  </option>
                ))}
              </select>
              <div className="ext-modal-hint">
                {isProjectScope
                  ? t('console.uiPlugins.hint.locationProject')
                  : t('console.uiPlugins.hint.locationGlobal')}
              </div>
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="ui-plugin-id-input">
              {t('console.uiPlugins.field.id')}
            </label>
            <input
              id="ui-plugin-id-input"
              type="text"
              className="input ext-mono-input"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder={t('console.uiPlugins.placeholder.id')}
              disabled={isEdit}
              spellCheck={false}
              autoFocus={!isEdit}
            />
            {!isEdit && (
              <div className="ext-modal-hint">{t('console.uiPlugins.hint.id')}</div>
            )}
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="ui-plugin-name-input">
              {t('console.uiPlugins.field.name')}
            </label>
            <input
              id="ui-plugin-name-input"
              type="text"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('console.uiPlugins.placeholder.name')}
              autoFocus={isEdit}
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="ui-plugin-desc-input">
              {t('console.uiPlugins.field.description')}
            </label>
            <input
              id="ui-plugin-desc-input"
              type="text"
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('console.uiPlugins.placeholder.description')}
            />
          </div>

          {isEdit && (
            <div className="form-group">
              <label className="form-label" htmlFor="ui-plugin-entry-input">
                {t('console.uiPlugins.field.entry')}
              </label>
              <input
                id="ui-plugin-entry-input"
                type="text"
                className="input ext-mono-input"
                value={entry}
                onChange={(e) => setEntry(e.target.value)}
                placeholder="index.html"
                spellCheck={false}
              />
            </div>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="ui-plugin-roots-input">
              {t('console.uiPlugins.field.dataRoots')}
            </label>
            <textarea
              id="ui-plugin-roots-input"
              className="input ext-mono-input"
              rows={3}
              value={dataRootsText}
              onChange={(e) => setDataRootsText(e.target.value)}
              placeholder={t('console.uiPlugins.placeholder.dataRoots')}
              spellCheck={false}
            />
            <div className="ext-modal-hint">{t('console.uiPlugins.hint.dataRoots')}</div>
          </div>

          <div className="form-group">
            <span className="form-label">{t('console.uiPlugins.field.permissions')}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {ALL_PLUGIN_PERMISSIONS.map((perm) => {
                const checked = selectedPermissions.includes(perm);
                return (
                  <label
                    key={perm}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '5px 10px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontSize: '0.82rem',
                      color: 'var(--text-primary)',
                      backgroundColor: checked ? 'var(--bg-hover)' : 'var(--bg-surface)',
                      border: `1px solid ${checked ? 'var(--border-bright)' : 'var(--border-subtle)'}`,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePermission(perm)}
                    />
                    <span>{t(`console.uiPlugins.perm.${perm}`)}</span>
                  </label>
                );
              })}
            </div>
            <div className="ext-modal-hint">{t('console.uiPlugins.hint.permissions')}</div>
          </div>

          {isProjectScope ? (
            <div className="form-group">
              <span className="form-label">{t('console.uiPlugins.field.projects')}</span>
              <div className="ext-modal-hint">{t('console.uiPlugins.hint.projectAutoOwned')}</div>
            </div>
          ) : (
            <div className="form-group">
              <span className="form-label">{t('console.uiPlugins.field.projects')}</span>
              {projects.length === 0 ? (
                <div className="ext-modal-hint">{t('console.uiPlugins.scope.noProjects')}</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {projects.map((proj) => {
                    const checked = selectedProjectIds.includes(proj.id);
                    return (
                      <label
                        key={proj.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '5px 10px',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          fontSize: '0.82rem',
                          color: 'var(--text-primary)',
                          backgroundColor: checked ? 'var(--bg-hover)' : 'var(--bg-surface)',
                          border: `1px solid ${checked ? 'var(--border-bright)' : 'var(--border-subtle)'}`,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleProjectId(proj.id)}
                        />
                        <span>{proj.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              <div className="ext-modal-hint">{t('console.uiPlugins.hint.projects')}</div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void handleSubmit()}
          >
            {saving
              ? t('console.loading')
              : isEdit
                ? t('console.modal.save')
                : t('console.uiPlugins.modal.create')}
          </button>
        </div>
      </div>
    </div>
  );
}
