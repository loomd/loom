import React from 'react';
import { render, act } from '@testing-library/react';
import { screen, fireEvent } from '@testing-library/dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { I18nProvider } from '../I18nContext';
import { ToastProvider } from '../ToastContext';
import { DialogProvider } from '../DialogContext';
import { TemplateModal } from '../pages/TemplatesPage';
import type { CliTool, Template } from '../types';

function TestWrapper({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <ToastProvider>
        <DialogProvider>{children}</DialogProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

describe('TemplateModal', () => {
  const mockTool: CliTool = {
    id: 'tool-opencode',
    name: 'opencode',
    path: 'C:\\bin\\opencode.cmd',
    version: '1.0.0',
    custom_env: {},
    custom_args: [],
    is_agent: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forces PATH scan on open, prioritizes known harnesses first, and removes global env picker', async () => {
    const gitTool: CliTool = {
      id: 'tool-git',
      name: 'git',
      path: 'C:\\bin\\git.exe',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: false,
    };
    const mcodeTool: CliTool = {
      id: 'tool-mcode',
      name: 'mcode',
      path: 'C:\\bin\\mcode.cmd',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: true,
    };
    const customAgentTool: CliTool = {
      id: 'tool-custom-agent',
      name: 'alpha-agent',
      path: 'C:\\bin\\alpha-agent.exe',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: true,
    };
    const traeCnTool: CliTool = {
      id: 'tool-trae-cn',
      name: 'trae-cn',
      path: 'C:\\bin\\trae-cn.cmd',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: false,
    };
    const codebuddyTool: CliTool = {
      id: 'tool-codebuddy',
      name: 'codebuddy',
      path: 'C:\\bin\\codebuddy.cmd',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: false,
    };
    const claudeTool: CliTool = {
      id: 'tool-claude',
      name: 'claude',
      path: 'C:\\bin\\claude.cmd',
      version: '',
      custom_env: {},
      custom_args: [],
      is_agent: true,
    };

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_path_env') {
        return [gitTool, claudeTool, codebuddyTool, customAgentTool, traeCnTool, mockTool, mcodeTool];
      }
      if (cmd === 'get_global_env_vars') return [];
      return null;
    });

    await act(async () => {
      render(
        <TestWrapper>
          <TemplateModal tools={[claudeTool, gitTool, mockTool]} onSave={vi.fn()} onClose={vi.fn()} />
        </TestWrapper>
      );
    });

    expect(invoke).toHaveBeenCalledWith('scan_path_env');
    expect(screen.queryByText('关联全局环境变量')).not.toBeInTheDocument();

    // 默认优先选中排第一的已知 harness (mcode)
    const trigger = screen.getByRole('combobox', { name: 'CLI 工具' });
    expect(trigger).toHaveTextContent('mcode');

    // 打开下拉验证排序：已知 harness (mcode -> opencode -> trae-cn -> codebuddy) > 其他 is_agent (alpha-agent) > 普通命令 (git)，且排除 claude
    await act(async () => {
      fireEvent.click(trigger);
    });
    const options = screen.getAllByRole('option').map(el => el.textContent?.trim());
    expect(options).toEqual(['mcode', 'opencode', 'trae-cn', 'codebuddy', 'alpha-agent', 'git']);
  });

  it('merges legacy env_var_ids inline and saves cleared envVarIds', async () => {
    const legacyTpl: Template = {
      id: 'tpl-1',
      name: 'Legacy Agent',
      cli_id: 'tool-opencode',
      args: ['--verbose'],
      env: { LOCAL_KEY: 'local-val' },
      env_var_ids: ['gv-1'],
    };

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_path_env') return [mockTool];
      if (cmd === 'get_global_env_vars') {
        return [{ id: 'gv-1', key: 'LEGACY_TOKEN', value: 'legacy-secret', description: 'old' }];
      }
      if (cmd === 'update_template') return { ...legacyTpl, env_var_ids: [] };
      return null;
    });

    const onSave = vi.fn();
    await act(async () => {
      render(
        <TestWrapper>
          <TemplateModal template={legacyTpl} tools={[mockTool]} onSave={onSave} onClose={vi.fn()} />
        </TestWrapper>
      );
    });

    await vi.waitFor(() => {
      expect(screen.getByDisplayValue('LEGACY_TOKEN')).toBeInTheDocument();
      expect(screen.getByDisplayValue('legacy-secret')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('保存'));
    });

    expect(invoke).toHaveBeenCalledWith('update_template', {
      templateId: 'tpl-1',
      name: 'Legacy Agent',
      args: ['--verbose'],
      env: {
        LEGACY_TOKEN: 'legacy-secret',
        LOCAL_KEY: 'local-val',
      },
      envVarIds: [],
      pwd: undefined,
      envMode: 'inherit',
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('supports manual command entry via resolve_or_register_cli_tool and bulk .env paste splitting', async () => {
    const manualTool: CliTool = {
      id: 'tool-custom',
      name: 'custom-agent',
      path: 'C:\\tools\\custom-agent.exe',
      version: '1.0.0',
      custom_env: {},
      custom_args: [],
      is_agent: false,
    };

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_path_env') return [mockTool];
      if (cmd === 'resolve_or_register_cli_tool') return manualTool;
      if (cmd === 'create_template') {
        return {
          id: 'tpl-new',
          name: 'Custom Launch',
          cli_id: 'tool-custom',
          args: [],
          env: {},
          env_var_ids: [],
        };
      }
      return null;
    });

    const onSave = vi.fn();
    await act(async () => {
      render(
        <TestWrapper>
          <TemplateModal tools={[mockTool]} onSave={onSave} onClose={vi.fn()} />
        </TestWrapper>
      );
    });

    // Toggle to manual command input
    await act(async () => {
      fireEvent.click(screen.getByText('手动输入'));
    });

    const cmdInput = screen.getByPlaceholderText('例如：codex、opencode、C:\\path\\to\\tool.exe');
    fireEvent.change(cmdInput, { target: { value: 'custom-agent' } });
    fireEvent.change(screen.getByPlaceholderText('例如：Git Status'), {
      target: { value: 'Custom Launch' },
    });

    // Open bulk paste box and paste multiline .env content
    await act(async () => {
      fireEvent.click(screen.getByText('批量粘贴 (.env)'));
    });

    const textarea = screen.getByPlaceholderText(/KEY=VALUE/);
    fireEvent.change(textarea, {
      target: {
        value: 'export OPENAI_API_KEY="sk-test-1"\nOPENAI_BASE_URL=https://api.example.com',
      },
    });
    await act(async () => {
      fireEvent.click(screen.getByText('解析填入'));
    });

    expect(screen.getByDisplayValue('OPENAI_API_KEY')).toBeInTheDocument();
    expect(screen.getByDisplayValue('sk-test-1')).toBeInTheDocument();
    expect(screen.getByDisplayValue('OPENAI_BASE_URL')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://api.example.com')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByText('创建'));
    });

    expect(invoke).toHaveBeenCalledWith('resolve_or_register_cli_tool', {
      command: 'custom-agent',
    });
    expect(invoke).toHaveBeenCalledWith('create_template', {
      cliId: 'tool-custom',
      name: 'Custom Launch',
      args: [],
      env: {
        OPENAI_API_KEY: 'sk-test-1',
        OPENAI_BASE_URL: 'https://api.example.com',
      },
      envVarIds: [],
      pwd: undefined,
      envMode: 'inherit',
    });
  });

  it('opens searchable tool dropdown, filters tools, and selects filtered tool for creation', async () => {
    const codexTool: CliTool = {
      id: 'tool-codex',
      name: 'codex',
      path: 'C:\\bin\\codex.cmd',
      version: '1.0.0',
      custom_env: {},
      custom_args: [],
      is_agent: true,
      alias: 'my-codex',
    };
    const geminiTool: CliTool = {
      id: 'tool-gemini',
      name: 'gemini',
      path: 'C:\\bin\\gemini.cmd',
      version: '1.0.0',
      custom_env: {},
      custom_args: [],
      is_agent: true,
    };

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_path_env') return [mockTool, codexTool, geminiTool];
      if (cmd === 'create_template') {
        return {
          id: 'tpl-codex',
          name: 'Codex Task',
          cli_id: 'tool-codex',
          args: [],
          env: {},
          env_var_ids: [],
        };
      }
      return null;
    });

    const onSave = vi.fn();
    await act(async () => {
      render(
        <TestWrapper>
          <TemplateModal tools={[mockTool, codexTool, geminiTool]} onSave={onSave} onClose={vi.fn()} />
        </TestWrapper>
      );
    });

    const trigger = screen.getByRole('combobox', { name: 'CLI 工具' });
    await act(async () => {
      fireEvent.click(trigger);
    });

    const searchInput = screen.getByPlaceholderText('搜索或过滤 CLI 工具...');
    expect(searchInput).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(3);

    // Filter by alias
    fireEvent.change(searchInput, { target: { value: 'my-codex' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /codex \(my-codex\)/ })).toBeInTheDocument();

    // No match state
    fireEvent.change(searchInput, { target: { value: 'nonexistent-tool' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('未找到匹配的 CLI 工具')).toBeInTheDocument();

    // Clear and re-filter by name
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
    expect(screen.getAllByRole('option')).toHaveLength(3);

    fireEvent.change(searchInput, { target: { value: 'codex' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /codex \(my-codex\)/ }));
    });

    // Dropdown closes and selected tool updates
    expect(screen.queryByPlaceholderText('搜索或过滤 CLI 工具...')).not.toBeInTheDocument();
    expect(trigger).toHaveTextContent('codex (my-codex)');

    fireEvent.change(screen.getByPlaceholderText('例如：Git Status'), {
      target: { value: 'Codex Task' },
    });

    await act(async () => {
      fireEvent.click(screen.getByText('创建'));
    });

    expect(invoke).toHaveBeenCalledWith('create_template', {
      cliId: 'tool-codex',
      name: 'Codex Task',
      args: [],
      env: {},
      envVarIds: [],
      pwd: undefined,
      envMode: 'inherit',
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('virtualizes large CLI tool dropdowns, supports scrolling/searching deep items, and closes cleanly while open', async () => {
    const manyTools: CliTool[] = Array.from({ length: 1500 }, (_, i) => ({
      id: `id-tool-${i}`,
      name: `tool-${String(i).padStart(4, '0')}`,
      path: `C:\\bin\\tool-${i}.exe`,
      version: '1.0.0',
      custom_env: {},
      custom_args: [],
      is_agent: false,
    }));

    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_path_env') return manyTools;
      return null;
    });

    const onClose = vi.fn();
    await act(async () => {
      render(
        <TestWrapper>
          <TemplateModal tools={manyTools} onSave={vi.fn()} onClose={onClose} />
        </TestWrapper>
      );
    });

    const trigger = screen.getByRole('combobox', { name: 'CLI 工具' });
    await act(async () => {
      fireEvent.click(trigger);
    });

    const listbox = screen.getByRole('listbox', { name: 'CLI 工具' });
    const renderedOptions = screen.getAllByRole('option');
    expect(renderedOptions.length).toBeGreaterThan(0);
    expect(renderedOptions.length).toBeLessThan(30);
    expect(screen.queryByRole('option', { name: 'tool-0600' })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.scroll(listbox, { target: { scrollTop: 32 * 600 } });
    });

    const deepOption = screen.getByRole('option', { name: 'tool-0600' });
    expect(deepOption).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(deepOption);
    });
    expect(trigger).toHaveTextContent('tool-0600');

    await act(async () => {
      fireEvent.click(trigger);
    });
    const searchInput = screen.getByPlaceholderText('搜索或过滤 CLI 工具...');
    fireEvent.change(searchInput, { target: { value: 'tool-1499' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'tool-1499' })).toBeInTheDocument();

    const cancelBtn = screen.getByText('取消');
    await act(async () => {
      fireEvent.mouseDown(cancelBtn);
      fireEvent.click(cancelBtn);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
