import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UiPluginHost } from '../components/UiPluginHost';
import type { UiPluginView } from '../types';

const mockInvoke = vi.fn();
const eventHandlers = new Map<string, (ev: { payload: unknown }) => void>();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, cb: (ev: { payload: unknown }) => void) => {
    eventHandlers.set(name, cb);
    return Promise.resolve(() => {
      eventHandlers.delete(name);
    });
  }),
}));

const basePlugin: UiPluginView = {
  id: 'demo-panel',
  name: '示例面板',
  description: '自定义交互面板',
  entry: 'index.html',
  icon: null,
  version: '0.1.0',
  dirPath: 'C:/Users/demo/.loom-dev/ui-plugins/demo-panel',
  entryPath: 'C:/Users/demo/.loom-dev/ui-plugins/demo-panel/index.html',
  entryExists: false,
  dataRoots: ['/mock/data'],
  projectIds: [],
  permissions: [],
  manifestError: null,
};

describe('UiPluginHost', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    eventHandlers.clear();
  });

  it('renders blank canvas placeholder when entry file does not exist yet', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') return Promise.resolve([basePlugin]);
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    render(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );

    expect(await screen.findByText('示例面板')).toBeInTheDocument();
    expect(screen.getByText(basePlugin.entryPath)).toBeInTheDocument();
  });

  it('renders sandboxed iframe when entry exists and reloads on asset change', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') {
        return Promise.resolve([{ ...basePlugin, entryExists: true }]);
      }
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    render(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );

    const iframe = (await screen.findByTitle('示例面板')) as HTMLIFrameElement;
    expect(iframe).toBeInTheDocument();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-popups');
    const firstSrc = iframe.getAttribute('src');
    expect(firstSrc).toContain('/demo-panel/index.html?t=');

    const cb = eventHandlers.get('ui-plugins-changed');
    expect(cb).toBeTruthy();
    await act(async () => {
      cb?.({
        payload: {
          pluginIds: ['demo-panel'],
          manifestChanged: false,
          assetChanged: true,
          dataPaths: [],
        },
      });
    });

    await waitFor(() => {
      expect(iframe.getAttribute('src')).not.toBe(firstSrc);
    });
  });

  it('forwards external data changes to iframe without reloading src', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') {
        return Promise.resolve([{ ...basePlugin, entryExists: true }]);
      }
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    render(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );

    const iframe = (await screen.findByTitle('示例面板')) as HTMLIFrameElement;
    const firstSrc = iframe.getAttribute('src');
    const postSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage: postSpy },
      configurable: true,
    });

    const dataCb = eventHandlers.get('ui-plugin-data-changed');
    expect(dataCb).toBeTruthy();
    await act(async () => {
      dataCb?.({
        payload: {
          pluginIds: ['demo-panel'],
          paths: ['/mock/data/items.jsonl'],
        },
      });
    });

    expect(postSpy).toHaveBeenCalledWith(
      {
        __loomHost: 1,
        type: 'data-changed',
        payload: { paths: ['/mock/data/items.jsonl'] },
      },
      '*',
    );
    expect(iframe.getAttribute('src')).toBe(firstSrc);
  });

  it('keeps the same iframe DOM node mounted when active toggles and cleans up on unmount', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') {
        return Promise.resolve([{ ...basePlugin, entryExists: true }]);
      }
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      if (cmd === 'ui_plugin_cleanup') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    const { rerender, unmount } = render(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );

    const firstIframe = await screen.findByTitle('示例面板');
    rerender(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={false}
      />,
    );
    rerender(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );
    expect(screen.getByTitle('示例面板')).toBe(firstIframe);
    expect(mockInvoke).not.toHaveBeenCalledWith('ui_plugin_cleanup', { id: 'demo-panel', projectId: null });

    unmount();
    expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_cleanup', { id: 'demo-panel', projectId: null });
  });

  it('shows icon-only bottom-right actions only when hovering the corner zone', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') {
        return Promise.resolve([{ ...basePlugin, entryExists: true }]);
      }
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      if (cmd === 'ui_plugin_open_dir') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    const { container } = render(
      <UiPluginHost
        pluginId="demo-panel"
        projectRoot="/mock/project"
        theme="dark"
        active={true}
      />,
    );

    await screen.findByTitle('示例面板');
    const cornerZone = screen.getByTestId('ui-plugin-corner-actions');
    const reloadBtn = screen.getByRole('button', { name: '刷新' });
    const openDirBtn = screen.getByRole('button', { name: '打开目录' });

    expect(cornerZone.style.right).toBe('0px');
    expect(cornerZone.style.bottom).toBe('0px');
    expect(reloadBtn.textContent).toBe('');
    expect(openDirBtn.textContent).toBe('');
    expect(reloadBtn.style.opacity).toBe('0');
    expect(openDirBtn.style.opacity).toBe('0');

    // Hovering outer plugin container must NOT reveal corner actions
    fireEvent.mouseEnter(container.firstElementChild as Element);
    expect(reloadBtn.style.opacity).toBe('0');
    expect(openDirBtn.style.opacity).toBe('0');

    // Hovering bottom-right corner zone reveals icon actions
    fireEvent.mouseEnter(cornerZone);
    expect(Number(reloadBtn.style.opacity)).toBeGreaterThan(0);
    expect(Number(openDirBtn.style.opacity)).toBeGreaterThan(0);
    expect(reloadBtn.style.pointerEvents).toBe('auto');

    fireEvent.click(openDirBtn);
    expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_open_dir', { id: 'demo-panel', projectId: null });

    // Leaving the corner zone hides them again
    fireEvent.mouseLeave(cornerZone);
    expect(reloadBtn.style.opacity).toBe('0');
    expect(openDirBtn.style.opacity).toBe('0');
  });

  it('loads project-scoped plugin via __project protocol URL and isolates events', async () => {
    const projectPlugin: UiPluginView = {
      ...basePlugin,
      id: 'tasks',
      name: '项目任务',
      entryExists: true,
      scope: 'project',
      projectId: 'proj-sys',
      projectName: '系统仓库',
      dirPath: '/mock/system/.loom/plugins/tasks',
      entryPath: '/mock/system/.loom/plugins/tasks/index.html',
    };
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') return Promise.resolve([projectPlugin]);
      return Promise.resolve(undefined);
    });

    const { unmount } = render(
      <UiPluginHost
        pluginId="tasks"
        pluginScope="project"
        pluginProjectId="proj-sys"
        projectRoot="/mock/system"
        theme="dark"
        active={true}
      />,
    );

    const iframe = (await screen.findByTitle('项目任务')) as HTMLIFrameElement;
    const initialSrc = iframe.getAttribute('src');
    expect(initialSrc).toContain('/__project/proj-sys/tasks/index.html?t=');

    const cb = eventHandlers.get('ui-plugins-changed');
    // Global event with same pluginId must be ignored
    await act(async () => {
      cb?.({
        payload: {
          pluginIds: ['tasks'],
          manifestChanged: false,
          assetChanged: true,
          dataPaths: [],
        },
      });
    });
    expect(iframe.getAttribute('src')).toBe(initialSrc);

    // Matching projectId event triggers reload
    await act(async () => {
      cb?.({
        payload: {
          pluginIds: ['tasks'],
          projectId: 'proj-sys',
          manifestChanged: false,
          assetChanged: true,
          dataPaths: [],
        },
      });
    });
    await waitFor(() => {
      expect(iframe.getAttribute('src')).not.toBe(initialSrc);
    });

    unmount();
    expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_cleanup', {
      id: 'tasks',
      projectId: 'proj-sys',
    });
  });

  it('collects theme variables from document.body so theme-gray/theme-day overrides win', async () => {
    const pluginWithEntry: UiPluginView = { ...basePlugin, entryExists: true };
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') return Promise.resolve([pluginWithEntry]);
      return Promise.resolve(undefined);
    });

    const prevRootBgModal = document.documentElement.style.getPropertyValue('--bg-modal');
    const prevRootFont = document.documentElement.style.getPropertyValue('--font-family');
    const prevBodyBgModal = document.body.style.getPropertyValue('--bg-modal');
    document.documentElement.style.setProperty('--bg-modal', '#0e0e12');
    document.documentElement.style.setProperty('--font-family', "'Test Font'");
    document.body.style.setProperty('--bg-modal', '#292b2f');

    const postMessageSpy = vi.fn();
    try {
      render(
        <UiPluginHost
          pluginId="demo-panel"
          projectRoot="/mock/project"
          theme="gray"
          active={true}
        />,
      );

      const iframe = (await screen.findByTitle('示例面板')) as HTMLIFrameElement;
      const fakeWindow = { postMessage: postMessageSpy } as unknown as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: fakeWindow,
      });

      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: fakeWindow,
            data: {
              __loomPlugin: 1,
              type: 'request',
              id: 'theme-req-1',
              pluginId: 'demo-panel',
              method: 'getTheme',
              params: {},
            },
          }),
        );
      });

      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          __loomHost: 1,
          type: 'response',
          id: 'theme-req-1',
          ok: true,
          result: expect.objectContaining({
            theme: 'gray',
            vars: expect.objectContaining({
              '--bg-modal': '#292b2f',
              '--font-family': "'Test Font'",
            }),
          }),
        }),
        '*',
      );
    } finally {
      if (prevRootBgModal) document.documentElement.style.setProperty('--bg-modal', prevRootBgModal);
      else document.documentElement.style.removeProperty('--bg-modal');
      if (prevRootFont) document.documentElement.style.setProperty('--font-family', prevRootFont);
      else document.documentElement.style.removeProperty('--font-family');
      if (prevBodyBgModal) document.body.style.setProperty('--bg-modal', prevBodyBgModal);
      else document.body.style.removeProperty('--bg-modal');
    }
  });

  it('forwards allowed shortcuts and focus events from the active plugin iframe', async () => {
    const pluginWithEntry: UiPluginView = { ...basePlugin, entryExists: true };
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') return Promise.resolve([pluginWithEntry]);
      return Promise.resolve(undefined);
    });

    const onFocus = vi.fn();
    const receivedShortcuts: string[] = [];
    const onShortcut = (e: Event) => {
      receivedShortcuts.push(String((e as CustomEvent).detail));
    };
    window.addEventListener('loom-shortcut', onShortcut);

    try {
      const { rerender } = render(
        <UiPluginHost
          pluginId="demo-panel"
          projectRoot="/mock/project"
          theme="dark"
          active={true}
          onFocus={onFocus}
        />,
      );

      const iframe = (await screen.findByTitle('示例面板')) as HTMLIFrameElement;
      const fakeWindow = { postMessage: vi.fn() } as unknown as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: fakeWindow,
      });

      const send = (data: Record<string, unknown>) =>
        window.dispatchEvent(new MessageEvent('message', { source: fakeWindow, data }));

      await act(async () => {
        send({ __loomPlugin: 1, type: 'focus', pluginId: 'demo-panel' });
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'demo-panel', shortcut: 'ctrl-w' });
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'demo-panel', shortcut: 'ctrl-shift-w' });
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'demo-panel', shortcut: 'ctrl-tab' });
        // 拒绝非白名单快捷键和错误 pluginId
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'demo-panel', shortcut: 'ctrl-r' });
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'other-plugin', shortcut: 'ctrl-w' });
      });

      expect(receivedShortcuts).toEqual(['ctrl-w', 'ctrl-shift-w', 'ctrl-tab']);
      expect(onFocus).toHaveBeenCalledTimes(4);

      rerender(
        <UiPluginHost
          pluginId="demo-panel"
          projectRoot="/mock/project"
          theme="dark"
          active={false}
          onFocus={onFocus}
        />,
      );

      await act(async () => {
        send({ __loomPlugin: 1, type: 'focus', pluginId: 'demo-panel' });
        send({ __loomPlugin: 1, type: 'shortcut', pluginId: 'demo-panel', shortcut: 'ctrl-w' });
      });

      expect(receivedShortcuts).toEqual(['ctrl-w', 'ctrl-shift-w', 'ctrl-tab']);
      expect(onFocus).toHaveBeenCalledTimes(4);
    } finally {
      window.removeEventListener('loom-shortcut', onShortcut);
    }
  });
});
