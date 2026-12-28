import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { I18nProvider } from '../I18nContext';
import { ToastProvider } from '../ToastContext';
import { UiPluginsPane, UiPluginEntryModal } from '../components/UiPluginsPane';
import type { Project, UiPluginView } from '../types';

const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const mockProjects: Project[] = [
  { id: 'proj-a', name: '项目 A', root_path: '/mock/proj-a', env_profiles: {}, quick_commands: [] },
  { id: 'proj-b', name: '项目 B', root_path: '/mock/proj-b', env_profiles: {}, quick_commands: [] },
];

const samplePlugin: UiPluginView = {
  id: 'demo-panel',
  name: '示例面板',
  description: '实时同步数据',
  entry: 'index.html',
  icon: null,
  version: '0.1.0',
  dirPath: 'C:/Users/demo/.loom-dev/ui-plugins/demo-panel',
  entryPath: 'C:/Users/demo/.loom-dev/ui-plugins/demo-panel/index.html',
  entryExists: false,
  dataRoots: ['/mock/data'],
  projectIds: [],
  permissions: ['net'],
  manifestError: null,
};

function wrap(ui: React.ReactElement) {
  return render(
    <I18nProvider>
      <ToastProvider>{ui}</ToastProvider>
    </I18nProvider>,
  );
}

describe('UiPluginsPane', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
  });

  it('shows empty state CTA when no UI plugins exist', () => {
    const onOpenCreate = vi.fn();
    wrap(
      <UiPluginsPane
        plugins={[]}
        projects={mockProjects}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onOpenCreate={onOpenCreate}
        onEdit={vi.fn()}
      />,
    );

    const btn = screen.getByRole('button', { name: /新建插件|New Plugin/ });
    fireEvent.click(btn);
    expect(onOpenCreate).toHaveBeenCalledTimes(1);
  });

  it('renders status badges, triggers edit, and supports two-click delete', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onEdit = vi.fn();
    wrap(
      <UiPluginsPane
        plugins={[samplePlugin, { ...samplePlugin, id: 'ready-board', name: '就绪看板', entryExists: true, projectIds: ['proj-a'] }]}
        projects={mockProjects}
        onRefresh={onRefresh}
        onOpenCreate={vi.fn()}
        onEdit={onEdit}
      />,
    );

    expect(screen.getByText('示例面板')).toBeInTheDocument();
    expect(screen.getByText('就绪看板')).toBeInTheDocument();
    expect(screen.getByText('未绑定项目')).toBeInTheDocument();
    expect(screen.getByText('项目 A')).toBeInTheDocument();
    expect(screen.getAllByText('net').length).toBeGreaterThanOrEqual(1);

    const editButtons = screen.getAllByRole('button', { name: /编辑|Edit/ });
    fireEvent.click(editButtons[0]);
    expect(onEdit).toHaveBeenCalledWith(samplePlugin);

    const deleteButtons = screen.getAllByRole('button', { name: /删除|Delete/ });
    fireEvent.click(deleteButtons[0]);
    expect(mockInvoke).not.toHaveBeenCalled();

    fireEvent.click(deleteButtons[0]);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_delete', { id: 'demo-panel', projectId: null });
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('creates a UI plugin via modal with dataRoots', async () => {
    const onSaved = vi.fn();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_create') return Promise.resolve(samplePlugin);
      return Promise.resolve(undefined);
    });

    wrap(<UiPluginEntryModal draft={{ mode: 'add' }} projects={mockProjects} onClose={vi.fn()} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText(/插件 ID|Plugin ID/), {
      target: { value: 'demo-panel' },
    });
    fireEvent.change(screen.getByLabelText(/显示名称|Display Name/), {
      target: { value: '示例面板' },
    });
    fireEvent.change(screen.getByLabelText(/授权数据目录|Allowed Data Roots/), {
      target: { value: '/mock/data\n' },
    });
    fireEvent.click(screen.getByLabelText(/KV 持久存储|KV Storage/));
    fireEvent.click(screen.getByLabelText('项目 A'));

    fireEvent.click(screen.getByRole('button', { name: /创建插件|Create Plugin/ }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_create', {
        id: 'demo-panel',
        name: '示例面板',
        description: null,
        dataRoots: ['/mock/data'],
        projectIds: ['proj-a'],
        permissions: ['kv'],
        projectId: null,
      });
    });
    expect(onSaved).toHaveBeenCalledWith(samplePlugin);
  });

  it('creates a project-scoped UI plugin without projectIds binding', async () => {
    const projPlugin: UiPluginView = {
      ...samplePlugin,
      id: 'proj-tasks',
      name: '项目任务',
      scope: 'project',
      projectId: 'proj-a',
      projectName: '项目 A',
    };
    const onSaved = vi.fn();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_create') return Promise.resolve(projPlugin);
      return Promise.resolve(undefined);
    });

    wrap(<UiPluginEntryModal draft={{ mode: 'add' }} projects={mockProjects} onClose={vi.fn()} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText(/存放位置|Location/), {
      target: { value: 'proj-a' },
    });
    expect(screen.queryByLabelText('项目 A')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/插件 ID|Plugin ID/), {
      target: { value: 'proj-tasks' },
    });
    fireEvent.change(screen.getByLabelText(/显示名称|Display Name/), {
      target: { value: '项目任务' },
    });
    fireEvent.click(screen.getByRole('button', { name: /创建插件|Create Plugin/ }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_create', {
        id: 'proj-tasks',
        name: '项目任务',
        description: null,
        dataRoots: [],
        projectIds: [],
        permissions: [],
        projectId: 'proj-a',
      });
    });
    expect(onSaved).toHaveBeenCalledWith(projPlugin);
  });

  it('updates an existing UI plugin via edit modal', async () => {
    const updatedPlugin = { ...samplePlugin, name: '新名称', entry: 'app.html', projectIds: ['proj-b'] };
    const onSaved = vi.fn();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_update') return Promise.resolve(updatedPlugin);
      return Promise.resolve(undefined);
    });

    wrap(
      <UiPluginEntryModal
        draft={{ mode: 'edit', item: samplePlugin }}
        projects={mockProjects}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    expect(screen.getByLabelText(/插件 ID|Plugin ID/)).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/显示名称|Display Name/), {
      target: { value: '新名称' },
    });
    fireEvent.change(screen.getByLabelText(/入口文件|Entry File/), {
      target: { value: 'app.html' },
    });
    fireEvent.click(screen.getByLabelText('项目 B'));
    fireEvent.click(screen.getByLabelText(/打开外部链接|Open External URL/));
    fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_update', {
        id: 'demo-panel',
        name: '新名称',
        description: '实时同步数据',
        entry: 'app.html',
        dataRoots: ['/mock/data'],
        projectIds: ['proj-b'],
        permissions: ['net', 'openUrl'],
        projectId: null,
      });
    });
    expect(onSaved).toHaveBeenCalledWith(updatedPlugin);
  });
});
