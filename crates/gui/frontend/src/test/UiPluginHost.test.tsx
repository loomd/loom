import { render, screen, waitFor, act } from '@testing-library/react';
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
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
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

  it('keeps the same iframe DOM node mounted when active toggles', async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'ui_plugin_list') {
        return Promise.resolve([{ ...basePlugin, entryExists: true }]);
      }
      if (cmd === 'ui_plugin_watch_sync') return Promise.resolve(undefined);
      return Promise.resolve(undefined);
    });

    const { rerender } = render(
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
  });
});
