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
    expect(mockInvoke).not.toHaveBeenCalledWith('ui_plugin_cleanup', { id: 'demo-panel' });

    unmount();
    expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_cleanup', { id: 'demo-panel' });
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
    expect(mockInvoke).toHaveBeenCalledWith('ui_plugin_open_dir', { id: 'demo-panel' });

    // Leaving the corner zone hides them again
    fireEvent.mouseLeave(cornerZone);
    expect(reloadBtn.style.opacity).toBe('0');
    expect(openDirBtn.style.opacity).toBe('0');
  });
});
