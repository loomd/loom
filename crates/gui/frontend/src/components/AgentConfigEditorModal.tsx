import React, { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { EditorPlaceholder } from './EditorPlaceholder';
import { openInManager } from '../api';
import { useDialog } from '../DialogContext';
import { useToast } from '../ToastContext';

const FileEditor = React.lazy(() =>
  import('./FileEditor').then((m) => ({ default: m.FileEditor }))
);

interface AgentConfigEditorModalProps {
  agentName: string;
  filePath: string;
  theme?: 'day' | 'gray';
  onClose: () => void;
}

function getDefaultConfigContent(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return '# Agent configuration\n';
  }
  return '{}\n';
}

export default function AgentConfigEditorModal({
  agentName,
  filePath,
  theme,
  onClose,
}: AgentConfigEditorModalProps) {
  const dialog = useDialog();
  const toast = useToast();
  const [isDirty, setIsDirty] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const confirmingCloseRef = useRef(false);

  const handleRequestClose = useCallback(async () => {
    if (confirmingCloseRef.current) return;
    if (isDirty) {
      confirmingCloseRef.current = true;
      try {
        const ok = await dialog.confirm({
          title: '未保存的修改',
          message: '当前配置文件有未保存的修改，确定放弃修改并关闭吗？',
          danger: true,
        });
        if (!ok) return;
      } finally {
        confirmingCloseRef.current = false;
      }
    }
    onClose();
  }, [isDirty, dialog, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmingCloseRef.current) {
        e.preventDefault();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose]);

  const handleRevealInFolder = async () => {
    try {
      await openInManager(filePath);
    } catch (err) {
      toast.error(`打开所在目录失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`编辑 ${agentName} 配置文件`}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 50,
        padding: '16px',
      }}
      onClick={handleRequestClose}
    >
      <div
        className="modal"
        style={{
          width: '100%',
          maxWidth: '900px',
          height: '80vh',
          maxHeight: '100%',
          padding: '20px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="modal-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            flexShrink: 0,
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 220px' }}>
            <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>编辑 {agentName} 配置文件</span>
              {isDirty && (
                <span
                  style={{
                    fontSize: '11px',
                    padding: '1px 6px',
                    borderRadius: '10px',
                    background: 'rgba(245, 158, 11, 0.15)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.3)',
                    fontWeight: 500,
                  }}
                >
                  未保存
                </span>
              )}
            </div>
            <div
              style={{
                fontSize: '12px',
                color: 'var(--text-tertiary)',
                fontFamily: 'monospace',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginTop: '2px',
              }}
              title={filePath}
            >
              {filePath}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRefreshKey((k) => k + 1)}
              style={{ fontSize: '12px', padding: '4px 10px' }}
              title="从磁盘重新加载配置文件"
            >
              重新加载
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleRevealInFolder}
              style={{ fontSize: '12px', padding: '4px 10px' }}
              title="在系统文件管理器中定位该文件"
            >
              打开所在文件夹
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={handleRequestClose}
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Suspense fallback={<EditorPlaceholder />}>
            <FileEditor
              filePath={filePath}
              onContentDirtyChange={setIsDirty}
              theme={theme}
              refreshKey={refreshKey}
              defaultContentWhenMissing={getDefaultConfigContent(filePath)}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
