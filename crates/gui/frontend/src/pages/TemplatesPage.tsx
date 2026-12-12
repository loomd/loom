import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  createTemplate,
  updateTemplate,
  getGlobalEnvVars,
  syncKnownAgentTools,
  resolveOrRegisterCliTool,
  getCliTools,
} from '../api';
import type { CliTool, Template } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import {
  formatCommandLine,
  maskSensitiveEnvValue,
  mergeCliArgs,
  parseEnvText,
  splitCommandLine,
} from '../utils';
import { AgentIcon } from '../components/AgentIcon';

interface EnvPair {
  k: string;
  v: string;
}

function mergeEnvPairLists(existing: EnvPair[], incoming: EnvPair[], replaceIndex?: number): EnvPair[] {
  if (incoming.length === 0) return existing;

  const base = existing.filter((pair, idx) => {
    if (replaceIndex !== undefined && idx === replaceIndex && !pair.k.trim() && !pair.v.trim()) {
      return false;
    }
    return pair.k.trim() !== '' || pair.v.trim() !== '';
  });

  const next = base.map(item => ({ ...item }));
  for (const item of incoming) {
    const key = item.k.trim();
    if (!key) continue;
    const foundIdx = next.findIndex(p => p.k.trim() === key);
    if (foundIdx >= 0) {
      next[foundIdx] = { k: key, v: item.v };
    } else {
      next.push({ k: key, v: item.v });
    }
  }
  return next;
}

function mergeToolLists(primary: CliTool[], fallback: CliTool[]): CliTool[] {
  const seen = new Set<string>();
  const out: CliTool[] = [];
  for (const item of [...primary, ...fallback]) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function TemplateModal({
  tools,
  template,
  defaultCliId,
  onClose,
  onSave,
}: {
  tools: CliTool[];
  template?: Template;
  defaultCliId?: string;
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();

  const [syncedTools, setSyncedTools] = useState<CliTool[]>([]);
  const [cliId, setCliId] = useState<string>(
    template?.cli_id ?? defaultCliId ?? (tools[0]?.id ?? '')
  );
  const [toolInputMode, setToolInputMode] = useState<'select' | 'manual'>(() => {
    if (template) return 'select';
    return (tools?.length ?? 0) > 0 || Boolean(defaultCliId) ? 'select' : 'manual';
  });
  const [manualCommand, setManualCommand] = useState('');

  const [name, setName] = useState(template?.name ?? '');
  const [argsStr, setArgsStr] = useState(
    template?.args ? formatCommandLine(template.args) : ''
  );
  const [envMode, setEnvMode] = useState<'inherit' | 'isolated'>(
    template?.env_mode ?? 'inherit'
  );
  const [envPairs, setEnvPairs] = useState<EnvPair[]>(() =>
    Object.entries(template?.env ?? {}).map(([k, v]) => ({ k, v }))
  );
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkEnvText, setBulkEnvText] = useState('');
  const [saving, setSaving] = useState(false);
  const [toolDropdownOpen, setToolDropdownOpen] = useState(false);
  const [toolSearch, setToolSearch] = useState('');
  const [toolActiveIndex, setToolActiveIndex] = useState(-1);

  const toolPickerRef = useRef<HTMLDivElement>(null);
  const toolSearchInputRef = useRef<HTMLInputElement>(null);
  const toolListRef = useRef<HTMLDivElement>(null);

  const availableTools = useMemo(
    () => mergeToolLists(syncedTools, Array.isArray(tools) ? tools : []),
    [syncedTools, tools]
  );

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return availableTools;
    return availableTools.filter(
      item =>
        item.name.toLowerCase().includes(q) ||
        (item.alias?.toLowerCase().includes(q) ?? false) ||
        item.path.toLowerCase().includes(q)
    );
  }, [availableTools, toolSearch]);

  const clampedToolActiveIndex =
    filteredTools.length === 0
      ? -1
      : Math.min(Math.max(toolActiveIndex, 0), filteredTools.length - 1);

  // 挂载时无感同步内置常见 Agent 工具列表
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const synced = await syncKnownAgentTools();
        if (cancelled || !Array.isArray(synced)) return;
        setSyncedTools(synced);
        if (!template && synced.length > 0) {
          setCliId(prev => prev || defaultCliId || synced[0].id);
        }
      } catch {
        try {
          const existing = await getCliTools();
          if (cancelled || !Array.isArray(existing)) return;
          setSyncedTools(existing);
          if (!template && existing.length > 0) {
            setCliId(prev => prev || defaultCliId || existing[0].id);
          }
        } catch {
          // 回退使用 props tools
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [template, defaultCliId]);

  // 兼容旧模板：若历史数据引用了全局 env_var_ids，挂载时自动内联进模板环境变量列表（模板自身同名键优先）
  useEffect(() => {
    const legacyIds = template?.env_var_ids;
    if (!legacyIds || legacyIds.length === 0) return;
    let cancelled = false;
    getGlobalEnvVars()
      .then((vars) => {
        if (cancelled || !Array.isArray(vars)) return;
        const matched = legacyIds
          .map(id => vars.find(v => v.id === id))
          .filter((v): v is NonNullable<typeof v> => Boolean(v));
        if (matched.length === 0) return;

        setEnvPairs((current) => {
          const existingKeys = new Set(current.map(p => p.k.trim()).filter(Boolean));
          const additions: EnvPair[] = [];
          for (const gv of matched) {
            if (!existingKeys.has(gv.key)) {
              existingKeys.add(gv.key);
              additions.push({ k: gv.key, v: gv.value });
            }
          }
          return additions.length > 0 ? [...additions, ...current] : current;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [template?.env_var_ids]);

  const effectiveCliId = cliId || defaultCliId || availableTools[0]?.id || '';

  const selectedToolObj = useMemo(
    () => availableTools.find(item => item.id === effectiveCliId),
    [availableTools, effectiveCliId]
  );

  const openToolDropdown = useCallback(() => {
    if (template || availableTools.length === 0) return;
    const selectedIdx = availableTools.findIndex(item => item.id === effectiveCliId);
    setToolSearch('');
    setToolActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
    setToolDropdownOpen(true);
  }, [template, availableTools, effectiveCliId]);

  const closeToolDropdown = useCallback(() => {
    setToolDropdownOpen(false);
    setToolSearch('');
    setToolActiveIndex(-1);
  }, []);

  useEffect(() => {
    if (!toolDropdownOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (toolPickerRef.current && !toolPickerRef.current.contains(e.target as Node)) {
        closeToolDropdown();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [toolDropdownOpen, closeToolDropdown]);

  useEffect(() => {
    if (!toolDropdownOpen) return;
    toolSearchInputRef.current?.focus();
  }, [toolDropdownOpen]);

  useEffect(() => {
    if (!toolDropdownOpen || clampedToolActiveIndex < 0 || !toolListRef.current) return;
    const el = toolListRef.current.querySelector<HTMLElement>(
      `[data-tool-index="${clampedToolActiveIndex}"]`
    );
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [toolDropdownOpen, clampedToolActiveIndex]);

  const handleToolDropdownKeyDown = (e: React.KeyboardEvent) => {
    if (template || availableTools.length === 0) return;
    if (!toolDropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openToolDropdown();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeToolDropdown();
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredTools.length === 0) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const next =
        clampedToolActiveIndex < 0
          ? 0
          : (clampedToolActiveIndex + delta + filteredTools.length) % filteredTools.length;
      setToolActiveIndex(next);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredTools[clampedToolActiveIndex];
      if (target) {
        setCliId(target.id);
        closeToolDropdown();
      }
    }
  };

  const addEnv = () => setEnvPairs(p => [...p, { k: '', v: '' }]);
  const removeEnv = (i: number) => setEnvPairs(p => p.filter((_, idx) => idx !== i));
  const updateEnv = (i: number, field: 'k' | 'v', val: string) =>
    setEnvPairs(p => p.map((e, idx) => (idx === i ? { ...e, [field]: val } : e)));

  const handleEnvKeyPaste = (index: number, e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData?.getData('text') || '';
    if (!text) return;
    const isMultiLine = text.includes('\n') || text.includes('\r');
    const looksLikeAssignment = /^\s*(?:export\s+|\$env:|set\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(text);
    if (!isMultiLine && !(looksLikeAssignment && !envPairs[index]?.v)) {
      return;
    }

    const parsed = parseEnvText(text);
    if (parsed.length === 0) return;
    e.preventDefault();
    setEnvPairs(prev => mergeEnvPairLists(prev, parsed, index));
    toast.success(t('temp.toast.envParsed', { count: parsed.length }));
  };

  const handleApplyBulkEnv = () => {
    const parsed = parseEnvText(bulkEnvText);
    if (parsed.length === 0) return;
    setEnvPairs(prev => mergeEnvPairLists(prev, parsed));
    setBulkEnvText('');
    setShowBulkPaste(false);
    toast.success(t('temp.toast.envParsed', { count: parsed.length }));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error(t('temp.toast.fieldsRequired'));
      return;
    }

    let resolvedCliId = effectiveCliId;
    if (!template && toolInputMode === 'manual') {
      const cmd = manualCommand.trim();
      if (!cmd) {
        toast.error(t('temp.toast.manualCmdRequired'));
        return;
      }
      setSaving(true);
      try {
        const resolved = await resolveOrRegisterCliTool(cmd);
        resolvedCliId = resolved.id;
        window.dispatchEvent(new Event('loom-refresh-data'));
      } catch (err) {
        setSaving(false);
        toast.error(
          t('temp.toast.toolResolveFailed', {
            error: err instanceof Error ? err.message : String(err),
          })
        );
        return;
      }
    } else if (!resolvedCliId) {
      toast.error(t('temp.modal.selectTool'));
      return;
    }

    setSaving(true);
    try {
      const args = argsStr.trim() ? splitCommandLine(argsStr.trim()) : [];
      const env: Record<string, string> = {};
      for (const { k, v } of envPairs) {
        if (k.trim()) env[k.trim()] = v;
      }
      if (template) {
        await updateTemplate(template.id, name.trim(), args, env, [], template.pwd, envMode);
      } else {
        await createTemplate(resolvedCliId, name.trim(), args, env, [], undefined, envMode);
      }
      onSave();
      onClose();
      toast.success(template ? t('temp.toast.updated') : t('temp.toast.created'));
    } catch {
      toast.error(t('temp.toast.createFailed'));
    } finally {
      setSaving(false);
    }
  };

  const preview = useMemo(() => {
    const exeName =
      !template && toolInputMode === 'manual'
        ? (manualCommand.trim() || 'command')
        : (selectedToolObj?.name || 'cli-tool');

    const toolArgs = !template && toolInputMode === 'manual' ? [] : (selectedToolObj?.custom_args ?? []);
    const templateArgs = argsStr.trim() ? splitCommandLine(argsStr.trim()) : [];
    const mergedArgs = mergeCliArgs(toolArgs, templateArgs);
    const finalArgs = mergedArgs.length > 0 ? ` ${mergedArgs.join(' ')}` : '';

    const activeEnvs: string[] = [];
    for (const pair of envPairs) {
      const k = pair.k.trim();
      if (k) {
        activeEnvs.push(`${k}=${maskSensitiveEnvValue(k, pair.v)}`);
      }
    }

    return { envs: activeEnvs, exeName, finalArgs };
  }, [template, toolInputMode, manualCommand, selectedToolObj, argsStr, envPairs]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal template-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AgentIcon
              command={!template && toolInputMode === 'manual' ? manualCommand : selectedToolObj?.name}
              cliPath={!template && toolInputMode === 'manual' ? manualCommand : selectedToolObj?.path}
              name={name}
              size={18}
            />
            <span>{template ? t('temp.modal.editTitle') : t('temp.modal.newTitle')}</span>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('cat.modal.btn.cancel')}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="spec-bezel-inner">
            {/* Row 1: CLI 工具选择 / 手动输入命令 + 模板名称 */}
            <div className="template-modal-grid">
              <div className="form-group">
                <div className="template-modal-field-head">
                  <label className="form-label" style={{ margin: 0, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {t('temp.modal.tool')} <span style={{ color: 'var(--accent-red)' }}>*</span>
                  </label>
                  {!template && (
                    <div className="template-modal-segmented">
                      <button
                        type="button"
                        className={`template-modal-seg-btn ${toolInputMode === 'select' ? 'active' : ''}`}
                        onClick={() => setToolInputMode('select')}
                        disabled={availableTools.length === 0}
                      >
                        {t('temp.modal.toolMode.select')}
                      </button>
                      <button
                        type="button"
                        className={`template-modal-seg-btn ${toolInputMode === 'manual' ? 'active' : ''}`}
                        onClick={() => {
                          closeToolDropdown();
                          setToolInputMode('manual');
                        }}
                      >
                        {t('temp.modal.toolMode.manual')}
                      </button>
                    </div>
                  )}
                </div>

                {toolInputMode === 'select' || !!template ? (
                  <div className="template-tool-picker-row" ref={toolPickerRef}>
                    <span className="template-tool-preview-badge">
                      <AgentIcon
                        command={selectedToolObj?.name}
                        cliPath={selectedToolObj?.path}
                        name={name}
                        size={18}
                      />
                    </span>
                    <button
                      type="button"
                      className={`input template-tool-select-trigger${toolDropdownOpen ? ' open' : ''}`}
                      onClick={() => (toolDropdownOpen ? closeToolDropdown() : openToolDropdown())}
                      onKeyDown={handleToolDropdownKeyDown}
                      disabled={!!template}
                      role="combobox"
                      aria-haspopup="listbox"
                      aria-expanded={toolDropdownOpen}
                      aria-label={t('temp.modal.tool')}
                    >
                      <span className={`template-tool-select-label${selectedToolObj ? '' : ' muted'}`}>
                        {selectedToolObj
                          ? (selectedToolObj.alias
                              ? `${selectedToolObj.name} (${selectedToolObj.alias})`
                              : selectedToolObj.name)
                          : t('temp.modal.selectTool')}
                      </span>
                      <span className="template-tool-select-caret" aria-hidden="true">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M6 9l6 6 6-6" />
                        </svg>
                      </span>
                    </button>

                    {toolDropdownOpen && !template && (
                      <div className="template-tool-select-menu">
                        <div className="template-tool-select-search">
                          <svg
                            className="template-tool-select-search-icon"
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <circle cx="11" cy="11" r="8" />
                            <path d="m21 21-4.35-4.35" />
                          </svg>
                          <input
                            ref={toolSearchInputRef}
                            type="text"
                            className="template-tool-select-search-input"
                            placeholder={t('temp.modal.toolSearchPlaceholder')}
                            value={toolSearch}
                            onChange={e => {
                              setToolSearch(e.target.value);
                              setToolActiveIndex(0);
                            }}
                            onKeyDown={handleToolDropdownKeyDown}
                          />
                          {toolSearch && (
                            <button
                              type="button"
                              className="template-tool-select-search-clear"
                              aria-label={t('temp.modal.toolSearchClear')}
                              onMouseDown={e => e.preventDefault()}
                              onClick={() => {
                                setToolSearch('');
                                setToolActiveIndex(0);
                                toolSearchInputRef.current?.focus();
                              }}
                            >
                              ✕
                            </button>
                          )}
                        </div>
                        <div
                          className="template-tool-select-list"
                          role="listbox"
                          ref={toolListRef}
                          aria-label={t('temp.modal.tool')}
                        >
                          {filteredTools.length === 0 ? (
                            <div className="template-tool-select-empty">
                              {t('temp.modal.toolSearchEmpty')}
                            </div>
                          ) : (
                            filteredTools.map((toolItem, idx) => {
                              const isSelected = toolItem.id === effectiveCliId;
                              const isActive = idx === clampedToolActiveIndex;
                              const label = toolItem.alias
                                ? `${toolItem.name} (${toolItem.alias})`
                                : toolItem.name;
                              return (
                                <div
                                  key={toolItem.id}
                                  role="option"
                                  aria-selected={isSelected}
                                  data-tool-index={idx}
                                  className={`template-tool-select-option${isActive ? ' active' : ''}${isSelected ? ' selected' : ''}`}
                                  onMouseEnter={() => setToolActiveIndex(idx)}
                                  onMouseDown={e => e.preventDefault()}
                                  onClick={() => {
                                    setCliId(toolItem.id);
                                    closeToolDropdown();
                                  }}
                                >
                                  <span className="template-tool-select-option-icon">
                                    <AgentIcon
                                      command={toolItem.name}
                                      cliPath={toolItem.path}
                                      size={16}
                                    />
                                  </span>
                                  <span className="template-tool-select-option-label" title={label}>
                                    {label}
                                  </span>
                                  {isSelected && (
                                    <span className="template-tool-select-check" aria-hidden="true">
                                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M20 6L9 17l-5-5" />
                                      </svg>
                                    </span>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div className="template-tool-picker-row">
                      <span className="template-tool-preview-badge">
                        <AgentIcon command={manualCommand} cliPath={manualCommand} name={name} size={18} />
                      </span>
                      <input
                        className="input"
                        style={{ flex: 1, fontFamily: 'monospace' }}
                        placeholder={t('temp.modal.manualCmdPlaceholder')}
                        value={manualCommand}
                        onChange={e => setManualCommand(e.target.value)}
                      />
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {t('temp.modal.manualCmdHint')}
                    </span>
                  </div>
                )}
              </div>

              <div className="form-group">
                <div className="template-modal-field-head">
                  <label className="form-label" style={{ margin: 0, whiteSpace: 'nowrap' }}>
                    {t('temp.modal.name')} <span style={{ color: 'var(--accent-red)' }}>*</span>
                  </label>
                </div>
                <input
                  className="input"
                  placeholder={t('temp.modal.namePlaceholder')}
                  value={name}
                  onChange={e => setName(e.target.value)}
                  autoFocus
                />
              </div>
            </div>

            {/* Row 2: Run Arguments */}
            <div className="form-group">
              <label className="form-label">{t('temp.card.args')}</label>
              <input
                className="input"
                placeholder={t('temp.modal.argsPlaceholder')}
                value={argsStr}
                onChange={e => setArgsStr(e.target.value)}
              />
            </div>

            {/* Environment Mode inline toggle */}
            <div className="template-modal-section-header" style={{ marginTop: 4 }}>
              <span className="form-label">{t('temp.modal.envTab')}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {t('proj.launcher.envMode')}
                </span>
                <div className="template-modal-segmented" role="radiogroup" aria-label={t('proj.launcher.envMode')}>
                  <button
                    type="button"
                    className={`template-modal-seg-btn ${envMode === 'inherit' ? 'active' : ''}`}
                    onClick={() => setEnvMode('inherit')}
                    title={t('proj.launcher.envMode.inherit')}
                  >
                    {t('temp.modal.envMode.inherit')}
                  </button>
                  <button
                    type="button"
                    className={`template-modal-seg-btn ${envMode === 'isolated' ? 'active' : ''}`}
                    onClick={() => setEnvMode('isolated')}
                    title={t('proj.launcher.envMode.isolated')}
                  >
                    {t('temp.modal.envMode.isolated')}
                  </button>
                </div>
              </div>
            </div>

            {/* Direct Env vars editing + bulk multi-line .env paste */}
            <div className="form-group">
              <div className="template-modal-section-header">
                <label className="form-label" style={{ margin: 0 }}>
                  {t('temp.card.envs')}
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setShowBulkPaste(v => !v)}
                    style={{ fontSize: 11, padding: '3px 10px' }}
                  >
                    {t('temp.modal.btn.pasteEnv')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={addEnv}
                    style={{ fontSize: 11, padding: '3px 10px' }}
                  >
                    + {t('temp.modal.btn.addVar')}
                  </button>
                </div>
              </div>

              {showBulkPaste && (
                <div className="template-env-paste-box">
                  <textarea
                    className="input template-env-paste-textarea"
                    placeholder={t('temp.modal.pasteEnvPlaceholder')}
                    value={bulkEnvText}
                    onChange={e => setBulkEnvText(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setShowBulkPaste(false)}
                      style={{ fontSize: 11, padding: '4px 10px' }}
                    >
                      {t('cat.modal.btn.cancel')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleApplyBulkEnv}
                      disabled={!bulkEnvText.trim()}
                      style={{ fontSize: 11, padding: '4px 12px' }}
                    >
                      {t('temp.modal.btn.applyPaste')}
                    </button>
                  </div>
                </div>
              )}

              {envPairs.length > 0 && (
                <div className="template-modal-custom-list">
                  {envPairs.map((pair, i) => (
                    <div key={i} className="form-row" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <input
                        className="input"
                        placeholder={t('env.placeholder.keyName')}
                        value={pair.k}
                        onChange={e => updateEnv(i, 'k', e.target.value)}
                        onPaste={e => handleEnvKeyPaste(i, e)}
                        style={{ flex: 1, fontFamily: 'monospace', fontSize: 12 }}
                      />
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 14, flexShrink: 0 }}>=</span>
                      <input
                        className="input"
                        placeholder={t('env.placeholder.keyValue')}
                        value={pair.v}
                        onChange={e => updateEnv(i, 'v', e.target.value)}
                        style={{ flex: 1.5, fontFamily: 'monospace', fontSize: 12 }}
                      />
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => removeEnv(i)}
                        style={{ color: 'var(--accent-red)', flexShrink: 0, border: 'none', background: 'transparent' }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Live Execution Preview Terminal */}
          <div className="spec-preview-terminal">
            <div className="spec-preview-terminal-header">
              <div className="spec-terminal-dot red" />
              <div className="spec-terminal-dot yellow" />
              <div className="spec-terminal-dot green" />
              <div className="spec-preview-terminal-title">{t('temp.modal.preview')}</div>
            </div>
            <div className="spec-preview-cmd-line">
              {preview.envs.map(e => (
                <span key={e} className="spec-preview-env">
                  {e}{' '}
                </span>
              ))}
              <span className="spec-preview-cmd">
                {preview.exeName}
                {preview.finalArgs}
              </span>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('cat.modal.btn.cancel')}
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving
              ? (template ? t('temp.modal.btn.saving') : t('temp.modal.btn.creating'))
              : template
                ? t('temp.modal.btn.save')
                : t('temp.modal.btn.create')}
          </button>
        </div>
      </div>
    </div>
  );
}
