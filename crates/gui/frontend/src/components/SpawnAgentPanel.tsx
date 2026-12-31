import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCliTools, getTemplates, listUiPlugins } from "../api";
import { useI18n } from "../I18nContext";
import { AgentIcon } from "./AgentIcon";
import { UiPluginIcon } from "./UiPluginIcon";
import type { CliTool, Template, UiPluginView } from "../types";
import type { BuiltinPaneKind } from "../hooks/useTabs";

interface Props {
  projectId?: string | null;
  onSpawn: (template: Template) => void;
  onSpawnBlank: () => void;
  onSpawnBuiltin?: (kind: BuiltinPaneKind) => void;
  onSpawnPlugin?: (plugin: UiPluginView) => void;
  onManageUiPlugins?: () => void;
  onClose: () => void;
}

type Item =
  | { kind: "blank" }
  | { kind: "builtin"; builtinKind: BuiltinPaneKind }
  | { kind: "template"; tpl: Template }
  | { kind: "plugin"; plugin: UiPluginView };

function BuiltinPaneIcon({ kind }: { kind: BuiltinPaneKind }) {
  if (kind === "model-config") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <circle cx="9" cy="10" r="1" />
        <circle cx="15" cy="10" r="1" />
        <path d="M9 15h6" />
      </svg>
    );
  }
  if (kind === "agents-skills") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="12 2 2 7 12 12 22 7 12 2" />
        <polyline points="2 17 12 22 22 17" />
        <polyline points="2 12 12 17 22 12" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export default function SpawnAgentPanel({ projectId, onSpawn, onSpawnBlank, onSpawnBuiltin, onSpawnPlugin, onManageUiPlugins, onClose }: Props) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [tools, setTools] = useState<CliTool[]>([]);
  const [plugins, setPlugins] = useState<UiPluginView[]>([]);
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(true);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const refreshPlugins = useCallback(() => {
    listUiPlugins()
      .then((pluginData) => {
        setPlugins(Array.isArray(pluginData) ? pluginData : []);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    Promise.all([
      getTemplates(),
      getCliTools().catch(() => []),
      listUiPlugins().catch(() => []),
    ])
      .then(([tplData, toolData, pluginData]) => {
        setTemplates(Array.isArray(tplData) ? tplData : []);
        setTools(Array.isArray(toolData) ? toolData : []);
        setPlugins(Array.isArray(pluginData) ? pluginData : []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen("ui-plugins-changed", () => {
      if (!disposed) refreshPlugins();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [refreshPlugins]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(
    () =>
      templates.filter((t) =>
        t.name.toLowerCase().includes(search.toLowerCase()),
      ),
    [templates, search],
  );
  const filteredPlugins = useMemo(
    () =>
      plugins.filter((p) => {
        if (p.scope === "project") {
          if (!projectId || p.projectId !== projectId) return false;
        } else {
          const bound = p.projectIds ?? [];
          if (!projectId || !bound.includes(projectId)) {
            return false;
          }
        }
        const q = search.toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q) ||
          (p.description ?? "").toLowerCase().includes(q)
        );
      }),
    [plugins, projectId, search],
  );
  const filteredBuiltins = useMemo(() => {
    const q = search.trim().toLowerCase();
    const defs: Array<{ builtinKind: BuiltinPaneKind; name: string; desc: string }> = [
      { builtinKind: "files", name: t("proj.explorer.title"), desc: t("proj.launcher.filesDesc") },
    ];
    if (!q) return defs;
    return defs.filter((item) => item.name.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q));
  }, [search, t]);

  // 列表第一项固定为"空白终端"，其后依次是内置面板、派生模板与 UI 插件
  const items = useMemo<Item[]>(
    () => [
      { kind: "blank" },
      ...filteredBuiltins.map((b) => ({ kind: "builtin" as const, builtinKind: b.builtinKind })),
      ...filtered.map((tpl) => ({ kind: "template" as const, tpl })),
      ...filteredPlugins.map((plugin) => ({ kind: "plugin" as const, plugin })),
    ],
    [filteredBuiltins, filtered, filteredPlugins],
  );
  const selectedClamped = Math.min(selectedIndex, Math.max(0, items.length - 1));

  const handleSelect = useCallback(
    (item: Item) => {
      if (item.kind === "blank") onSpawnBlank();
      else if (item.kind === "builtin") onSpawnBuiltin?.(item.builtinKind);
      else if (item.kind === "template") onSpawn(item.tpl);
      else onSpawnPlugin?.(item.plugin);
    },
    [onSpawn, onSpawnBlank, onSpawnBuiltin, onSpawnPlugin],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % items.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          prev <= 0 ? items.length - 1 : prev - 1,
        );
      } else if (e.key === "Enter" && items[selectedClamped]) {
        e.preventDefault();
        handleSelect(items[selectedClamped]);
      } else if (e.key === "Escape") {
        onClose();
      }
    },
    [items, selectedClamped, handleSelect, onClose],
  );

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const child = el.children[selectedClamped] as HTMLElement | undefined;
    if (child) {
      child.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [selectedClamped]);

  return (
    <div
      className="spawn-agent-overlay"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        className="spawn-agent-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="spawn-agent-input-wrap">
          <svg className="spawn-agent-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.35-4.35" />
          </svg>
          <input
            ref={inputRef}
            className="spawn-agent-input"
            type="text"
            placeholder={t("spawn.searchPlaceholder")}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setSelectedIndex(0); }}
          />
        </div>

        <div className="spawn-agent-list" ref={listRef}>
          <div
            className={`spawn-agent-item${selectedClamped === 0 ? " selected" : ""}`}
            onClick={onSpawnBlank}
            onMouseEnter={() => setSelectedIndex(0)}
          >
            <div className="spawn-agent-item-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
              </svg>
            </div>
            <div className="spawn-agent-item-info">
              <div className="spawn-agent-item-name">{t("spawn.blankTitle")}</div>
              <div className="spawn-agent-item-path">{t("spawn.blankDesc")}</div>
            </div>
            <div className="spawn-agent-item-badge">{t("spawn.badge.terminal")}</div>
          </div>

          {filteredBuiltins.map((item, i) => {
            const idx = i + 1;
            return (
              <div
                key={item.builtinKind}
                data-testid={`spawn-builtin-${item.builtinKind}`}
                className={`spawn-agent-item${selectedClamped === idx ? " selected" : ""}`}
                onClick={() => onSpawnBuiltin?.(item.builtinKind)}
                onMouseEnter={() => setSelectedIndex(idx)}
              >
                <div className="spawn-agent-item-icon">
                  <BuiltinPaneIcon kind={item.builtinKind} />
                </div>
                <div className="spawn-agent-item-info">
                  <div className="spawn-agent-item-name">{item.name}</div>
                  <div className="spawn-agent-item-path">{item.desc}</div>
                </div>
                <div className="spawn-agent-item-badge">{t("spawn.badge.pane")}</div>
              </div>
            );
          })}
          {loading ? (
            <div className="spawn-agent-empty">{t("spawn.loading")}</div>
          ) : filteredBuiltins.length === 0 && filtered.length === 0 && filteredPlugins.length === 0 ? (
            <div className="spawn-agent-empty">{t("spawn.empty.noMatch")}</div>
          ) : (
            <>
              {filtered.map((tpl, i) => {
                const idx = i + 1 + filteredBuiltins.length;
                const tool = tools.find((item) => item.id === tpl.cli_id);
                return (
                  <div
                    key={tpl.id}
                    className={`spawn-agent-item${selectedClamped === idx ? " selected" : ""}`}
                    onClick={() => onSpawn(tpl)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <div className="spawn-agent-item-icon">
                      <AgentIcon command={tool?.name} cliPath={tool?.path} name={tpl.name} size={18} />
                    </div>
                    <div className="spawn-agent-item-info">
                      <div className="spawn-agent-item-name">{tpl.name}</div>
                      <div className="spawn-agent-item-path">{tpl.args?.join(" ") || t("spawn.noArgs")}</div>
                    </div>
                    <div className="spawn-agent-item-badge">{t("spawn.badge.spawn")}</div>
                  </div>
                );
              })}
              {filteredPlugins.map((plugin, i) => {
                const idx = 1 + filteredBuiltins.length + filtered.length + i;
                const pKey = plugin.scope === "project" && plugin.projectId
                  ? `plugin:project:${plugin.projectId}:${plugin.id}`
                  : `plugin:${plugin.id}`;
                return (
                  <div
                    key={pKey}
                    className={`spawn-agent-item${selectedClamped === idx ? " selected" : ""}`}
                    onClick={() => onSpawnPlugin?.(plugin)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <div className="spawn-agent-item-icon">
                      <UiPluginIcon size={18} />
                    </div>
                    <div className="spawn-agent-item-info">
                      <div className="spawn-agent-item-name">{plugin.name}</div>
                      <div className="spawn-agent-item-path">
                        {plugin.manifestError
                          ? plugin.manifestError
                          : plugin.description || (plugin.entryExists ? plugin.id : t("spawn.pluginEmptyDesc"))}
                      </div>
                    </div>
                    <div className="spawn-agent-item-badge">
                      {plugin.scope === "project" ? t("spawn.badge.projectPlugin") : t("spawn.badge.plugin")}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
        {onManageUiPlugins && (
          <div style={{ padding: "8px 12px", display: "flex", justifyContent: "flex-end", backgroundColor: "var(--bg-surface)" }}>
            <button
              type="button"
              onClick={onManageUiPlugins}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--text-secondary)",
                fontSize: "0.76rem",
                cursor: "pointer",
                padding: "3px 6px",
                borderRadius: "4px",
              }}
            >
              {t("spawn.manageUiPlugins")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
