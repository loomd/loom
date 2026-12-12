import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  createProjectAgentDoc,
  deleteProjectSkill,
  getProjectSkills,
  importHubSkillToProject,
  openInManager,
  promoteProjectSkillToHub,
  readTextFile,
  scanProjectAgentDocs,
  skillHubOverview,
  skillsOverview,
  toggleProjectSkill,
} from '../api';
import { useDialog } from '../DialogContext';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import type { AgentDoc, HubSkillView, Project, ProjectSkill } from '../types';
import { parseSkillMarkdown } from '../utils/skillMarkdown';
import { EditorPlaceholder } from './EditorPlaceholder';
import { MarkdownPreview } from './MarkdownPreview';
import { SkillInspectorView } from './SkillInspectorView';

const FileEditor = React.lazy(() =>
  import('./FileEditor').then((m) => ({ default: m.FileEditor })),
);

interface ProjectContextPanelProps {
  project: Project;
  active: boolean;
  theme: 'day' | 'gray';
}

interface GlobalActiveSkillItem {
  name: string;
  dir_path: string;
  description: string | null;
  agents: string[];
}

type Selection =
  | { kind: 'doc'; absolutePath: string }
  | { kind: 'skill'; key: string }
  | { kind: 'global-skill'; name: string }
  | null;

const DOC_PRESETS: Array<{ docType: string; relPath: string; labelKey: string }> = [
  { docType: 'claude', relPath: './CLAUDE.md', labelKey: 'proj.docs.presetClaude' },
  { docType: 'agents', relPath: './AGENTS.md', labelKey: 'proj.docs.presetAgents' },
  { docType: 'gemini', relPath: './gemini.md', labelKey: 'proj.docs.presetGemini' },
  { docType: 'copilot', relPath: './.github/copilot-instructions.md', labelKey: 'contextPanel.presetCopilot' },
  { docType: 'cursorrules', relPath: './.cursorrules', labelKey: 'contextPanel.presetCursorrules' },
  { docType: 'agents_instructions', relPath: './agents_instructions.md', labelKey: 'proj.docs.presetAgentsInst' },
];

export function ProjectContextPanel({ project, active, theme }: ProjectContextPanelProps) {
  const { t } = useI18n();
  const toast = useToast();
  const dialog = useDialog();

  const [docs, setDocs] = useState<AgentDoc[]>([]);
  const [skills, setSkills] = useState<ProjectSkill[]>([]);
  const [globalSkills, setGlobalSkills] = useState<GlobalActiveSkillItem[]>([]);
  const [loading, setLoading] = useState(false);

  const [selection, setSelection] = useState<Selection>(null);
  const [globalExpanded, setGlobalExpanded] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Doc viewer/editor state
  const [docMode, setDocMode] = useState<'preview' | 'edit'>('preview');
  const [docState, setDocState] = useState<{ key: string; content: string }>({ key: '', content: '' });
  const [docReloadTick, setDocReloadTick] = useState(0);

  // Add doc modal state
  const [showAddDocModal, setShowAddDocModal] = useState(false);
  const [newDocType, setNewDocType] = useState('claude');
  const [newDocPath, setNewDocPath] = useState('./CLAUDE.md');

  // Import from Hub modal state
  const [showHubModal, setShowHubModal] = useState(false);
  const [hubLoading, setHubLoading] = useState(false);
  const [hubSkills, setHubSkills] = useState<HubSkillView[]>([]);
  const [importingName, setImportingName] = useState<string | null>(null);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);

  const fetchContextData = useCallback(async () => {
    const [docList, skillList, globalRows] = await Promise.all([
      scanProjectAgentDocs(project.id),
      getProjectSkills(project.id),
      skillsOverview().catch(() => []),
    ]);

    const globalMap = new Map<string, GlobalActiveSkillItem>();
    for (const row of globalRows) {
      for (const s of row.skills) {
        if (s.state !== 'enabled') continue;
        const existing = globalMap.get(s.name);
        if (existing) {
          if (!existing.agents.includes(row.agent)) {
            existing.agents.push(row.agent);
          }
        } else {
          globalMap.set(s.name, {
            name: s.name,
            dir_path: s.dir_path,
            description: s.description,
            agents: [row.agent],
          });
        }
      }
    }

    return {
      docList,
      skillList,
      globalList: Array.from(globalMap.values()).sort((a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
      ),
    };
  }, [project.id]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const { docList, skillList, globalList } = await fetchContextData();
      setDocs(docList);
      setSkills(skillList);
      setGlobalSkills(globalList);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  }, [fetchContextData, toast]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    fetchContextData()
      .then(({ docList, skillList, globalList }) => {
        if (cancelled) return;
        setDocs(docList);
        setSkills(skillList);
        setGlobalSkills(globalList);
      })
      .catch((err) => {
        if (!cancelled) toast.error(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [active, fetchContextData, toast]);

  const effectiveSelection: Selection = useMemo(() => {
    if (selection?.kind === 'doc' && docs.some((d) => d.absolute_path === selection.absolutePath)) {
      return selection;
    }
    if (
      selection?.kind === 'skill' &&
      skills.some((s) => `${s.scope}:${s.name}` === selection.key)
    ) {
      return selection;
    }
    if (
      selection?.kind === 'global-skill' &&
      globalSkills.some((g) => g.name === selection.name)
    ) {
      return selection;
    }
    if (docs.length > 0) {
      return { kind: 'doc', absolutePath: docs[0].absolute_path };
    }
    if (skills.length > 0) {
      return { kind: 'skill', key: `${skills[0].scope}:${skills[0].name}` };
    }
    return null;
  }, [selection, docs, skills, globalSkills]);

  const selectedDoc = useMemo(
    () =>
      effectiveSelection?.kind === 'doc'
        ? docs.find((d) => d.absolute_path === effectiveSelection.absolutePath) ?? null
        : null,
    [effectiveSelection, docs],
  );

  const selectedSkill = useMemo(
    () =>
      effectiveSelection?.kind === 'skill'
        ? skills.find((s) => `${s.scope}:${s.name}` === effectiveSelection.key) ?? null
        : null,
    [effectiveSelection, skills],
  );

  const selectedGlobalSkill = useMemo(
    () =>
      effectiveSelection?.kind === 'global-skill'
        ? globalSkills.find((g) => g.name === effectiveSelection.name) ?? null
        : null,
    [effectiveSelection, globalSkills],
  );

  const docKey =
    selectedDoc && docMode === 'preview'
      ? `${selectedDoc.absolute_path}:${docReloadTick}`
      : '';

  useEffect(() => {
    if (!selectedDoc || docMode !== 'preview' || !docKey) return;
    let cancelled = false;
    readTextFile(selectedDoc.absolute_path)
      .then((text) => {
        if (!cancelled) setDocState({ key: docKey, content: text ?? '' });
      })
      .catch((err) => {
        if (!cancelled) {
          setDocState({ key: docKey, content: '' });
          toast.error(String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDoc, docMode, docKey, toast]);

  const docLoading = Boolean(docKey && docState.key !== docKey);
  const docContent = docKey && docState.key === docKey ? docState.content : '';

  const confirmSwitch = useCallback(async () => {
    if (!dirty) return true;
    const ok = await dialog.confirm({
      message: t('inspector.confirmDiscard'),
      danger: true,
      confirmText: t('dialog.btn.confirm'),
    });
    if (ok) setDirty(false);
    return ok;
  }, [dirty, dialog, t]);

  const selectItem = async (next: Selection) => {
    if (!(await confirmSwitch())) return;
    setDocMode('preview');
    setSelection(next);
  };

  const handleToggleSkill = async (skill: ProjectSkill, enabled: boolean) => {
    try {
      await toggleProjectSkill(project.id, skill.name, enabled, skill.scope);
      toast.success(
        enabled
          ? t('ws.skill.enableSuccess', { name: skill.name })
          : t('ws.skill.disableSuccess', { name: skill.name }),
      );
      await loadAll();
    } catch (err) {
      toast.error(t('ws.opFailed', { error: String(err) }));
    }
  };

  const handleQuickCreateDoc = async (docType: string, relPath: string) => {
    try {
      const created = await createProjectAgentDoc(project.id, relPath, docType);
      toast.success(t('ws.doc.createSuccess', { name: created.file_name }));
      await loadAll();
      setDocMode('edit');
      setSelection({ kind: 'doc', absolutePath: created.absolute_path });
    } catch (err) {
      toast.error(t('ws.doc.createFailed', { error: String(err) }));
    }
  };

  const handleSubmitCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDocPath.trim()) {
      toast.error(t('ws.doc.pathRequired'));
      return;
    }
    try {
      const created = await createProjectAgentDoc(project.id, newDocPath.trim(), newDocType);
      toast.success(t('ws.doc.createSuccess', { name: created.file_name }));
      setShowAddDocModal(false);
      await loadAll();
      setDocMode('edit');
      setSelection({ kind: 'doc', absolutePath: created.absolute_path });
    } catch (err) {
      toast.error(t('ws.doc.createFailed', { error: String(err) }));
    }
  };

  const handleOpenHubModal = async () => {
    setShowHubModal(true);
    setHubLoading(true);
    try {
      const ov = await skillHubOverview();
      setHubSkills(ov.skills.filter((s) => s.dir_path !== ''));
    } catch (err) {
      toast.error(String(err));
    } finally {
      setHubLoading(false);
    }
  };

  const handleImportFromHub = async (skillName: string) => {
    if (importingName) return;
    setImportingName(skillName);
    try {
      const imported = await importHubSkillToProject(project.id, skillName);
      toast.success(t('contextPanel.importSuccess', { name: imported.name }));
      setShowHubModal(false);
      await loadAll();
      setSelection({ kind: 'skill', key: `${imported.scope}:${imported.name}` });
    } catch (err) {
      toast.error(t('ws.skill.importFailed', { error: String(err) }));
    } finally {
      setImportingName(null);
    }
  };

  const handlePromoteToHub = async (skill: ProjectSkill) => {
    const key = `${skill.scope}:${skill.name}`;
    if (promotingKey) return;
    setPromotingKey(key);
    try {
      await promoteProjectSkillToHub(project.id, skill.name, skill.scope);
      toast.success(t('contextPanel.promoteSuccess', { name: skill.name }));
      await loadAll();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setPromotingKey(null);
    }
  };

  const handleDeleteProjectSkill = async (skill: ProjectSkill) => {
    const ok = await dialog.confirm({
      message: t('contextPanel.confirmRemoveSkill', { name: skill.name }),
      danger: true,
      confirmText: t('proj.modal.btn.delete'),
    });
    if (!ok) return;
    try {
      await deleteProjectSkill(project.id, skill.name, skill.scope);
      toast.success(t('contextPanel.removeSuccess', { name: skill.name }));
      setSelection(null);
      setDirty(false);
      await loadAll();
    } catch (err) {
      toast.error(String(err));
    }
  };

  const parsedDocMarkdown = useMemo(() => parseSkillMarkdown(docContent), [docContent]);

  return (
    <div className="proj-context-layout">
      <aside className="proj-context-nav">
        <div className="proj-context-nav-top">
          <span className="proj-context-nav-heading">{t('contextPanel.title')}</span>
          <button
            type="button"
            className="ext-act-btn"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            {loading ? t('console.loading') : t('proj.common.refresh')}
          </button>
        </div>

        <div className="proj-context-nav-scroll">
          {/* Project Context Docs */}
          <div className="proj-context-group">
            <div className="proj-context-group-head">
              <span>{t('contextPanel.section.docs')}</span>
              <button
                type="button"
                className="ext-act-btn"
                onClick={() => {
                  setNewDocType('claude');
                  setNewDocPath('./CLAUDE.md');
                  setShowAddDocModal(true);
                }}
              >
                {t('proj.docs.newBtn')}
              </button>
            </div>
            {docs.length === 0 ? (
              <div className="proj-context-empty-line">{t('contextPanel.emptyDocs')}</div>
            ) : (
              <div className="proj-context-items">
                {docs.map((doc) => {
                  const isActive =
                    effectiveSelection?.kind === 'doc' &&
                    effectiveSelection.absolutePath === doc.absolute_path;
                  return (
                    <button
                      key={doc.absolute_path}
                      type="button"
                      className={`proj-context-item ${isActive ? 'active' : ''}`}
                      onClick={() => void selectItem({ kind: 'doc', absolutePath: doc.absolute_path })}
                    >
                      <div className="proj-context-item-main">
                        <span className="proj-context-item-title">{doc.file_name}</span>
                        <span className="proj-context-item-sub">{doc.relative_path}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Project Skills */}
          <div className="proj-context-group">
            <div className="proj-context-group-head">
              <span>{t('contextPanel.section.skills')}</span>
              <button
                type="button"
                className="ext-act-btn"
                onClick={() => void handleOpenHubModal()}
              >
                {t('contextPanel.importFromHub')}
              </button>
            </div>
            {skills.length === 0 ? (
              <div className="proj-context-empty-line">{t('contextPanel.emptySkills')}</div>
            ) : (
              <div className="proj-context-items">
                {skills.map((skill) => {
                  const itemKey = `${skill.scope}:${skill.name}`;
                  const isActive =
                    effectiveSelection?.kind === 'skill' && effectiveSelection.key === itemKey;
                  return (
                    <div
                      key={itemKey}
                      role="button"
                      tabIndex={0}
                      className={`proj-context-item ${isActive ? 'active' : ''} ${!skill.enabled ? 'is-disabled' : ''}`}
                      onClick={() => void selectItem({ kind: 'skill', key: itemKey })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void selectItem({ kind: 'skill', key: itemKey });
                        }
                      }}
                    >
                      <div className="proj-context-item-main">
                        <div className="proj-context-item-title-row">
                          <span className="proj-context-item-title">{skill.name}</span>
                          <span className="ext-badge">.{skill.scope}</span>
                          {skill.in_hub && (
                            <span className="ext-badge ok">{t('contextPanel.inHubBadge')}</span>
                          )}
                        </div>
                        {skill.description && (
                          <span className="proj-context-item-sub">{skill.description}</span>
                        )}
                      </div>
                      <label
                        className="proj-context-switch"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          aria-label={`${skill.name} toggle`}
                          onChange={(e) => void handleToggleSkill(skill, e.target.checked)}
                        />
                        <span className="proj-context-switch-track">
                          <span className="proj-context-switch-thumb" />
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Read-only Global Active Skills */}
          <div className="proj-context-group">
            <button
              type="button"
              className="proj-context-collapse-head"
              aria-expanded={globalExpanded}
              onClick={() => setGlobalExpanded((v) => !v)}
            >
              <span>{t('contextPanel.section.globalSkills')}</span>
              <span className="ext-badge">{globalSkills.length}</span>
            </button>
            {globalExpanded && (
              globalSkills.length === 0 ? (
                <div className="proj-context-empty-line">{t('contextPanel.emptyGlobalSkills')}</div>
              ) : (
                <div className="proj-context-items">
                  {globalSkills.map((g) => {
                    const isActive =
                      effectiveSelection?.kind === 'global-skill' &&
                      effectiveSelection.name === g.name;
                    return (
                      <button
                        key={g.name}
                        type="button"
                        className={`proj-context-item ${isActive ? 'active' : ''}`}
                        onClick={() => void selectItem({ kind: 'global-skill', name: g.name })}
                      >
                        <div className="proj-context-item-main">
                          <div className="proj-context-item-title-row">
                            <span className="proj-context-item-title">{g.name}</span>
                          </div>
                          <span className="proj-context-item-sub">{g.agents.join(' · ')}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            )}
          </div>
        </div>
      </aside>

      <main className="proj-context-canvas">
        {selectedDoc ? (
          <div className="skill-inspector-root">
            <div className="skill-inspector-header">
              <div className="skill-inspector-title-group">
                <div className="skill-inspector-title-row">
                  <h3 className="skill-inspector-name">{selectedDoc.file_name}</h3>
                  <span className="ext-badge">{selectedDoc.relative_path}</span>
                </div>
                <div className="skill-inspector-path" title={selectedDoc.absolute_path}>
                  {selectedDoc.absolute_path}
                </div>
              </div>
              <div className="skill-inspector-controls">
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() =>
                    openInManager(selectedDoc.absolute_path).catch((err) => toast.error(String(err)))
                  }
                >
                  {t('inspector.revealFolder')}
                </button>
                <div className="ext-seg-pill skill-inspector-mode-pill" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docMode === 'preview'}
                    className={`ext-seg-btn ${docMode === 'preview' ? 'active' : ''}`}
                    onClick={() => {
                      void confirmSwitch().then((ok) => {
                        if (ok) setDocMode('preview');
                      });
                    }}
                  >
                    {t('inspector.mode.preview')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={docMode === 'edit'}
                    className={`ext-seg-btn ${docMode === 'edit' ? 'active' : ''}`}
                    onClick={() => setDocMode('edit')}
                  >
                    {t('inspector.mode.edit')}
                  </button>
                </div>
              </div>
            </div>
            <div className="skill-inspector-stage">
              {docMode === 'edit' ? (
                <div className="skill-inspector-editor-wrap">
                  <Suspense fallback={<EditorPlaceholder />}>
                    <FileEditor
                      filePath={selectedDoc.absolute_path}
                      theme={theme}
                      onContentDirtyChange={setDirty}
                      onSaved={() => {
                        setDirty(false);
                        setDocReloadTick((n) => n + 1);
                      }}
                    />
                  </Suspense>
                </div>
              ) : docLoading ? (
                <div className="skill-inspector-empty">{t('console.loading')}</div>
              ) : (
                <div className="skill-inspector-preview-scroll">
                  <MarkdownPreview content={parsedDocMarkdown.body || docContent} />
                </div>
              )}
            </div>
          </div>
        ) : selectedSkill ? (
          <SkillInspectorView
            key={selectedSkill.dir_path}
            dirPath={selectedSkill.dir_path}
            scopeLabel={`.${selectedSkill.scope}`}
            theme={theme}
            onDirtyChange={setDirty}
            onChanged={() => void loadAll()}
            headerActions={
              <>
                <button
                  type="button"
                  className="ext-act-btn"
                  disabled={promotingKey === `${selectedSkill.scope}:${selectedSkill.name}`}
                  onClick={() => void handlePromoteToHub(selectedSkill)}
                >
                  {selectedSkill.in_hub
                    ? t('contextPanel.syncToHub')
                    : t('contextPanel.promoteToHub')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn is-armed"
                  onClick={() => void handleDeleteProjectSkill(selectedSkill)}
                >
                  {t('contextPanel.removeSkill')}
                </button>
              </>
            }
          />
        ) : selectedGlobalSkill ? (
          <div className="proj-context-global-wrap">
            <div className="ext-note-banner">
              {t('contextPanel.globalReadOnlyBanner', {
                agents: selectedGlobalSkill.agents.join(', '),
              })}
            </div>
            <div className="proj-context-global-inspector">
              <SkillInspectorView
                key={`global:${selectedGlobalSkill.dir_path}`}
                dirPath={selectedGlobalSkill.dir_path}
                scopeLabel={selectedGlobalSkill.agents.join(' · ')}
                readOnly={true}
                theme={theme}
              />
            </div>
          </div>
        ) : (
          <div className="proj-context-empty-state">
            <div className="proj-context-empty-card">
              <h3>{t('contextPanel.emptyTitle')}</h3>
              <p>{t('contextPanel.emptyHint')}</p>
              <div className="proj-context-empty-actions">
                <button
                  type="button"
                  className="ext-btn-primary"
                  onClick={() => void handleQuickCreateDoc('claude', './CLAUDE.md')}
                >
                  CLAUDE.md
                </button>
                <button
                  type="button"
                  className="ext-btn-tool"
                  onClick={() => void handleQuickCreateDoc('agents', './AGENTS.md')}
                >
                  AGENTS.md
                </button>
                <button
                  type="button"
                  className="ext-btn-tool"
                  onClick={() => void handleOpenHubModal()}
                >
                  {t('contextPanel.importFromHub')}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {showAddDocModal && (
        <div
          className="skill-inspector-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowAddDocModal(false)}
        >
          <form
            className="proj-context-dialog"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSubmitCreateDoc(e)}
          >
            <h3>{t('proj.docs.modalNewTitle')}</h3>
            <label className="proj-context-field">
              <span>{t('proj.docs.modalTypeLabel')}</span>
              <select
                value={newDocType}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewDocType(val);
                  const found = DOC_PRESETS.find((p) => p.docType === val);
                  if (found) setNewDocPath(found.relPath);
                }}
              >
                {DOC_PRESETS.map((p) => (
                  <option key={p.docType} value={p.docType}>
                    {t(p.labelKey)}
                  </option>
                ))}
              </select>
            </label>
            <label className="proj-context-field">
              <span>{t('proj.docs.relPath')}</span>
              <input
                type="text"
                value={newDocPath}
                onChange={(e) => setNewDocPath(e.target.value)}
                placeholder="./CLAUDE.md"
              />
            </label>
            <div className="proj-context-dialog-actions">
              <button
                type="button"
                className="ext-btn-tool"
                onClick={() => setShowAddDocModal(false)}
              >
                {t('cat.modal.btn.cancel')}
              </button>
              <button type="submit" className="ext-btn-primary">
                {t('cat.modal.btn.create')}
              </button>
            </div>
          </form>
        </div>
      )}

      {showHubModal && (
        <div
          className="skill-inspector-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowHubModal(false)}
        >
          <div
            className="proj-context-dialog proj-context-hub-picker"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>{t('contextPanel.hubPickerTitle')}</h3>
            {hubLoading ? (
              <div className="proj-context-empty-line">{t('console.loading')}</div>
            ) : hubSkills.length === 0 ? (
              <div className="proj-context-empty-line">{t('contextPanel.hubPickerEmpty')}</div>
            ) : (
              <div className="proj-context-hub-list">
                {hubSkills.map((hubSkill) => {
                  const alreadyInProject = skills.some(
                    (s) => s.scope === 'agents' && s.name === hubSkill.name,
                  );
                  return (
                    <div key={hubSkill.name} className="proj-context-hub-row">
                      <div className="proj-context-hub-info">
                        <div className="proj-context-item-title-row">
                          <span className="proj-context-item-title">{hubSkill.name}</span>
                          {hubSkill.version && <span className="ext-badge">v{hubSkill.version}</span>}
                          {alreadyInProject && (
                            <span className="ext-badge ok">{t('contextPanel.alreadyInProject')}</span>
                          )}
                        </div>
                        <span className="proj-context-item-sub">
                          {hubSkill.description || t('proj.modal.noDesc')}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ext-btn-primary"
                        disabled={Boolean(importingName)}
                        onClick={() => void handleImportFromHub(hubSkill.name)}
                      >
                        {importingName === hubSkill.name
                          ? t('console.loading')
                          : alreadyInProject
                            ? t('contextPanel.overwriteImport')
                            : t('proj.modal.importBtn')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="proj-context-dialog-actions">
              <button
                type="button"
                className="ext-btn-tool"
                onClick={() => setShowHubModal(false)}
              >
                {t('proj.modal.closeBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
