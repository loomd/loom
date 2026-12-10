import React, { useState, useEffect, useCallback } from 'react';
import {
  getTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  runCliTemplate,
  getGlobalEnvVars
} from '../api';
import type { CliTool, Template, GlobalEnvVar } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import { useDialog } from '../DialogContext';
import { mergeCliArgs } from '../utils';

interface Props {
  tools: CliTool[];
  onInstanceLaunched: (instanceId: string, template: Template, tool: CliTool) => void;
}

export function TemplateModal({
  tools, template, defaultCliId, onClose, onSave,
}: {
  tools: CliTool[];
  template?: Template;
  defaultCliId?: string;
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const [cliId, setCliId] = useState(template?.cli_id ?? defaultCliId ?? (tools[0]?.id ?? ''));
  const [name, setName] = useState(template?.name ?? '');
  const [argsStr, setArgsStr] = useState(template?.args.join(' ') ?? '');
  const [envMode, setEnvMode] = useState<'inherit' | 'isolated'>(template?.env_mode ?? 'inherit');
  const [globalVars, setGlobalVars] = useState<GlobalEnvVar[]>([]);
  const [selectedGlobalVarIds, setSelectedGlobalVarIds] = useState<string[]>(template?.env_var_ids ?? []);
  const [envPairs, setEnvPairs] = useState<{ k: string; v: string }[]>(
    Object.entries(template?.env ?? {}).map(([k, v]) => ({ k, v }))
  );
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const addEnv = () => setEnvPairs(p => [...p, { k: '', v: '' }]);
  const removeEnv = (i: number) => setEnvPairs(p => p.filter((_, idx) => idx !== i));
  const updateEnv = (i: number, field: 'k' | 'v', val: string) =>
    setEnvPairs(p => p.map((e, idx) => idx === i ? { ...e, [field]: val } : e));

  useEffect(() => {
    getGlobalEnvVars().then(setGlobalVars).catch(console.error);
  }, []);

  const handleSave = async () => {
    if (!name.trim()) { toast.error(t('temp.toast.fieldsRequired')); return; }
    if (!cliId) { toast.error(t('temp.modal.selectTool')); return; }
    setSaving(true);
    try {
      const args = argsStr.trim() ? argsStr.trim().split(/\s+/) : [];
      const env: Record<string, string> = {};
      for (const { k, v } of envPairs) {
        if (k.trim()) env[k.trim()] = v;
      }
      if (template) {
        await updateTemplate(template.id, name.trim(), args, env, selectedGlobalVarIds, undefined, envMode);
      } else {
        await createTemplate(cliId, name.trim(), args, env, selectedGlobalVarIds, undefined, envMode);
      }
      window.dispatchEvent(new Event('loom-refresh-data'));
      onSave();
      onClose();
      toast.success(template ? t('temp.toast.updated') : t('temp.toast.created'));
    } catch {
      toast.error(t('temp.toast.createFailed'));
    } finally {
      setSaving(false);
    }
  };

  // Generate real-time execution preview
  const getPreview = () => {
    const selectedToolObj = tools.find(t => t.id === cliId);
    const exeName = selectedToolObj ? selectedToolObj.name : 'cli-tool';
    
    const toolArgs = selectedToolObj?.custom_args ?? [];
    const templateArgs = argsStr.trim() ? argsStr.trim().split(/\s+/) : [];
    const mergedArgs = mergeCliArgs(toolArgs, templateArgs);
    const finalArgs = mergedArgs.length > 0 ? ` ${mergedArgs.join(' ')}` : '';
    
    // Gather environments (both custom and active global env vars)
    const activeGlobalVars = globalVars.filter(gv => selectedGlobalVarIds.includes(gv.id));
    const activeEnvs: string[] = [];
    
    activeGlobalVars.forEach(gv => {
      activeEnvs.push(`${gv.key}=${gv.value}`);
    });
    
    envPairs.forEach(pair => {
      if (pair.k.trim()) {
        activeEnvs.push(`${pair.k.trim()}=${pair.v}`);
      }
    });
    
    return { pwd: '', envs: activeEnvs, exeName, finalArgs };
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal template-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{template ? t('temp.modal.editTitle') : t('temp.modal.newTitle')}</div>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>

        <div className="modal-body">
          {/* Single-layer bordered container holding unified general + env fields */}
          <div className="spec-bezel-inner">
              {/* Row 1: CLI Tool + Template Name */}
              <div className="template-modal-grid">
                <div className="form-group">
                  <label className="form-label">{t('temp.modal.tool')} <span style={{ color: 'var(--accent-red)' }}>*</span></label>
                  <select className="input" value={cliId} onChange={e => setCliId(e.target.value)} disabled={!!template}>
                    {tools.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">{t('temp.modal.name')} <span style={{ color: 'var(--accent-red)' }}>*</span></label>
                  <input className="input" placeholder={t('temp.modal.namePlaceholder')} value={name} onChange={e => setName(e.target.value)} autoFocus />
                </div>
              </div>

              {/* Row 2: Run Arguments */}
              <div className="form-group">
                <label className="form-label">{t('temp.card.args') || '参数'}</label>
                <input className="input" placeholder={t('temp.modal.argsPlaceholder')} value={argsStr} onChange={e => setArgsStr(e.target.value)} />
              </div>

              {/* Environment Mode inline toggle */}
              <div className="template-modal-section-header" style={{ marginTop: 4 }}>
                <span className="form-label">{t('temp.modal.envTab') || '环境变量'}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{t('proj.launcher.envMode') || 'Environment Mode'}</span>
                  <div className="template-modal-segmented" role="radiogroup" aria-label={t('proj.launcher.envMode') || 'Environment Mode'}>
                    <button
                      type="button"
                      className={`template-modal-seg-btn ${envMode === 'inherit' ? 'active' : ''}`}
                      onClick={() => setEnvMode('inherit')}
                      title={t('proj.launcher.envMode.inherit')}
                    >
                      {t('temp.modal.envMode.inherit') || 'Inherit'}
                    </button>
                    <button
                      type="button"
                      className={`template-modal-seg-btn ${envMode === 'isolated' ? 'active' : ''}`}
                      onClick={() => setEnvMode('isolated')}
                      title={t('proj.launcher.envMode.isolated')}
                    >
                      {t('temp.modal.envMode.isolated') || 'Isolated'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Global Env vars — grouped by KEY, mutually exclusive within each group */}
              <div className="form-group">
                <div className="template-modal-section-header">
                  <label className="form-label" title={t('temp.modal.globalEnvsDesc')}>
                    {t('temp.modal.globalEnvs')}
                  </label>
                  {globalVars.length > 0 && (
                    <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                      {t('temp.modal.globalEnvsDesc')}
                    </span>
                  )}
                </div>
                {globalVars.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', background: 'var(--bg-elevated)', padding: '7px 10px', borderRadius: 'var(--radius-md)', border: '1px dashed var(--border-subtle)' }}>
                    {t('temp.modal.noGlobalEnvs')}
                  </div>
                ) : (() => {
                  const grouped = new Map<string, GlobalEnvVar[]>();
                  for (const gv of globalVars) {
                    const arr = grouped.get(gv.key) ?? [];
                    arr.push(gv);
                    grouped.set(gv.key, arr);
                  }
                  return (
                    <div className="template-modal-global-list">
                      {Array.from(grouped.entries()).map(([key, values]) => {
                        const selectedInGroup = values.find(v => selectedGlobalVarIds.includes(v.id));
                        return (
                          <div key={key} className="template-modal-env-group">
                            <div className="template-modal-env-group-head">
                              <span style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 700, color: 'var(--accent-purple)' }}>{key}</span>
                              {values.length > 1 && (
                                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{t('env.group.selectOne')}</span>
                              )}
                              {selectedInGroup && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedGlobalVarIds(p => p.filter(id => id !== selectedInGroup.id))}
                                  style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', padding: '0 4px' }}
                                >
                                  ✕ {t('env.group.clear')}
                                </button>
                              )}
                            </div>
                            <div className="template-modal-env-group-chips">
                              {values.map(gv => {
                                const checked = selectedGlobalVarIds.includes(gv.id);
                                return (
                                  <div
                                    key={gv.id}
                                    className={`env-chip ${checked ? 'active' : ''}`}
                                    onClick={() => {
                                      setSelectedGlobalVarIds(p => {
                                        const withoutGroup = p.filter(id => !values.some(v => v.id === id));
                                        return checked ? withoutGroup : [...withoutGroup, gv.id];
                                      });
                                    }}
                                    title={`${gv.key}=${gv.value}${gv.description ? ' — ' + gv.description : ''}`}
                                    style={{ maxWidth: 200 }}
                                  >
                                    <span className="env-chip-check">✓</span>
                                    <span style={{ fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {gv.value || <em style={{ color: 'var(--text-tertiary)' }}>(empty)</em>}
                                    </span>
                                    {gv.description && (
                                      <span style={{ color: 'var(--text-tertiary)', fontSize: 10, marginLeft: 2 }}>
                                        · {gv.description}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              {/* Custom Env vars key-values overrides */}
              <div className="form-group">
                <div className="template-modal-section-header">
                  <label className="form-label" style={{ margin: 0 }}>{t('temp.card.envs')}</label>
                  <button type="button" className="btn btn-ghost" onClick={addEnv} style={{ fontSize: 11, padding: '3px 10px' }}>＋ {t('temp.modal.btn.addVar')}</button>
                </div>
                {envPairs.length > 0 && (
                  <div className="template-modal-custom-list">
                    {envPairs.map((pair, i) => (
                      <div key={i} className="form-row" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input className="input" placeholder="KEY" value={pair.k} onChange={e => updateEnv(i, 'k', e.target.value)} style={{ flex: 1, fontFamily: 'monospace', fontSize: 12 }} />
                        <span style={{ color: 'var(--text-tertiary)', fontSize: 14, flexShrink: 0 }}>=</span>
                        <input className="input" placeholder="value" value={pair.v} onChange={e => updateEnv(i, 'v', e.target.value)} style={{ flex: 1.5, fontFamily: 'monospace', fontSize: 12 }} />
                        <button type="button" className="btn-icon" onClick={() => removeEnv(i)} style={{ color: 'var(--accent-red)', flexShrink: 0, border: 'none', background: 'transparent' }}>✕</button>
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
                <div className="spec-preview-terminal-title">{t('temp.modal.preview') || 'Execution Preview'}</div>
              </div>
              <div className="spec-preview-cmd-line">
                {(() => {
                  const preview = getPreview();
                  return (
                    <>
                      {preview.pwd && (
                        <>
                          <span className="spec-preview-dim">cd {preview.pwd} &&</span>{' '}
                        </>
                      )}
                      {preview.envs.map(e => (
                        <span key={e} className="spec-preview-env">{e}{' '}</span>
                      ))}
                      <span className="spec-preview-cmd">{preview.exeName}{preview.finalArgs}</span>
                    </>
                  );
                })()}
              </div>
            </div>
        </div>

        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>{t('cat.modal.btn.cancel')}</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? t('temp.modal.btn.saving') : template ? t('temp.modal.btn.save') : t('temp.modal.btn.creating')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TemplatesPage({ tools, onInstanceLaunched }: Props) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<Template | undefined>();
  const [launching, setLaunching] = useState<string | null>(null);
  const toast = useToast();
  const dialog = useDialog();

  const load = useCallback(async () => {
    try { setTemplates(await getTemplates()); } catch { toast.error(t('temp.toast.launchFailed')); }
  }, [toast, t]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    window.addEventListener('loom-refresh-data', load);
    return () => window.removeEventListener('loom-refresh-data', load);
  }, [load]);

  const handleDelete = async (id: string, name: string) => {
    const ok = await dialog.confirm({ message: t('temp.confirm.delete', { name }), danger: true });
    if (!ok) return;
    try {
      await deleteTemplate(id);
      window.dispatchEvent(new Event('loom-refresh-data'));
      load();
      toast.success(t('temp.toast.deleted'));
    } catch { toast.error(t('cat.toast.deleteFailed')); }
  };

  const handleRun = async (tpl: Template) => {
    const tool = tools.find(t => t.id === tpl.cli_id);
    if (!tool) { toast.error(t('temp.modal.selectTool')); return; }
    setLaunching(tpl.id);
    try {
      const instanceId = await runCliTemplate(tpl.id);
      onInstanceLaunched(instanceId, tpl, tool);
      toast.success(t('temp.toast.launched') + ': ' + tpl.name);
    } catch {
      toast.error(t('temp.toast.launchFailed'));
    } finally {
      setLaunching(null);
    }
  };

  const getToolName = (cliId: string) => tools.find(t => t.id === cliId)?.name ?? '?';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="page-header">
        <div>
          <div className="page-title">{t('temp.title')}</div>
          <div className="page-subtitle">{t('temp.desc')}</div>
        </div>
        <button className="btn btn-primary" onClick={() => { setEditingTemplate(undefined); setShowModal(true); }} style={{ fontSize: 12 }} disabled={tools.length === 0}>
          <span>＋</span> {t('temp.btn.new')}
        </button>
      </div>

      <div className="page-body">
        {templates.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">▶</div>
            <div className="empty-state-title">{t('temp.empty.noTemps')}</div>
            <div className="empty-state-desc">{t('temp.empty.desc')}</div>
            <button className="btn btn-primary" onClick={() => setShowModal(true)} disabled={tools.length === 0}>＋ {t('temp.empty.btn.createFirst')}</button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {templates.map((tpl, i) => (
              <div key={tpl.id} className="card-outer" style={{ animationDelay: `${i * 30}ms`, animation: 'fadeSlideIn 400ms cubic-bezier(0.16,1,0.3,1) both' }}>
                <div className="card-inner" style={{ padding: '14px 18px' }}>
                  <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
                    <div className="flex items-center gap-2 min-w-0">
                      <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{tpl.name}</span>
                      <span className="badge badge-purple" style={{ fontSize: 10 }}>{getToolName(tpl.cli_id)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        className="btn btn-success"
                        onClick={() => handleRun(tpl)}
                        disabled={launching === tpl.id}
                        style={{ fontSize: 12, padding: '5px 12px' }}
                      >
                        {launching === tpl.id ? <span className="scan-spinner" style={{ width: 12, height: 12 }} /> : '▶'}
                        {launching === tpl.id ? t('temp.modal.btn.creating') : t('temp.card.btn.run')}
                      </button>
                      <button className="btn-icon" title={t('temp.card.btn.edit')} onClick={() => { setEditingTemplate(tpl); setShowModal(true); }}>✎</button>
                      <button className="btn-icon" title={t('temp.card.btn.delete')} onClick={() => handleDelete(tpl.id, tpl.name)} style={{ color: 'var(--accent-red)', borderColor: 'rgba(239,68,68,0.2)', background: 'rgba(239,68,68,0.07)' }}>✕</button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 20px', fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {tpl.args.length > 0 && (
                      <span style={{ fontFamily: 'monospace', fontSize: 11 }}>
                        <span style={{ color: 'var(--accent-emerald)', marginRight: 4 }}>{t('temp.card.args')}:</span>
                        {tpl.args.join(' ')}
                      </span>
                    )}
                    {tpl.pwd && (
                      <span style={{ fontFamily: 'monospace', fontSize: 11 }}>
                        <span style={{ color: 'var(--accent-amber)', marginRight: 4 }}>{t('temp.card.pwd')}:</span>
                        {tpl.pwd}
                      </span>
                    )}
                    {Object.keys(tpl.env).length > 0 && (
                      <span style={{ fontSize: 11 }}>
                        <span style={{ color: 'var(--accent-blue)', marginRight: 4 }}>{t('temp.card.envs')}:</span>
                        {Object.keys(tpl.env).join(', ')}
                      </span>
                    )}
                    {tpl.last_run && (
                      <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-tertiary)' }}>
                        {t('temp.card.lastRun')}: {new Date(parseInt(tpl.last_run) * 1000).toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showModal && (
        <TemplateModal
          tools={tools}
          template={editingTemplate}
          onClose={() => { setShowModal(false); setEditingTemplate(undefined); }}
          onSave={load}
        />
      )}
    </div>
  );
}
