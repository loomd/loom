import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { AgentIcon } from '../components/AgentIcon';
import { resolveAgentBrand } from '../utils/agentBrands';

describe('resolveAgentBrand', () => {
  it('maps core and extended agent aliases to expected brand keys', () => {
    expect(resolveAgentBrand({ command: 'agy' }).id).toBe('antigravity');
    expect(resolveAgentBrand({ command: 'mcode' }).id).toBe('minimax');
    expect(resolveAgentBrand({ command: 'zcode' }).id).toBe('zhipu');
    expect(resolveAgentBrand({ command: 'opencode' }).id).toBe('opencode');
    expect(resolveAgentBrand({ command: 'claude' }).id).toBe('terminal');
    expect(resolveAgentBrand({ command: 'ccr' }).id).toBe('terminal');
    expect(resolveAgentBrand({ command: 'codex' }).id).toBe('codex');
    expect(resolveAgentBrand({ command: 'gemini' }).id).toBe('geminicli');
    expect(resolveAgentBrand({ command: 'cursor-agent' }).id).toBe('cursor');
    expect(resolveAgentBrand({ command: 'kimi' }).id).toBe('kimi');
    expect(resolveAgentBrand({ command: 'qwen' }).id).toBe('qwen');
    expect(resolveAgentBrand({ command: 'aider' }).id).toBe('aider');
    expect(resolveAgentBrand({ command: 'copilot' }).id).toBe('copilot');
    expect(resolveAgentBrand({ command: 'windsurf' }).id).toBe('windsurf');
    expect(resolveAgentBrand({ command: 'goose' }).id).toBe('goose');
    expect(resolveAgentBrand({ command: 'kiro-cli' }).id).toBe('kiro');
    expect(resolveAgentBrand({ command: 'hermes' }).id).toBe('hermes');
    expect(resolveAgentBrand({ command: 'traecli' }).id).toBe('trae');
    expect(resolveAgentBrand({ command: 'trae-cli' }).id).toBe('trae');
    expect(resolveAgentBrand({ name: 'DeepSeek Coding' }).id).toBe('deepseek');
    expect(resolveAgentBrand({ cliPath: '/usr/local/bin/grok' }).id).toBe('grok');
    expect(resolveAgentBrand({ command: 'unknown-xyz-tool' }).id).toBe('terminal');
  });
});

describe('<AgentIcon />', () => {
  it('renders decorative icon without inner text content', () => {
    const { container } = render(<AgentIcon command="opencode" size={20} />);
    const wrap = container.querySelector('[data-agent-brand="opencode"]') as HTMLElement | null;
    expect(wrap).toBeTruthy();
    expect(wrap?.getAttribute('aria-hidden')).toBe('true');
    expect(wrap?.textContent).toBe('');
  });

  it('renders inline svg fallback for inline monochrome agents and unknown tools', () => {
    const { container } = render(
      <>
        <AgentIcon command="aider" />
        <AgentIcon command="my-custom-script" />
      </>
    );
    expect(container.querySelector('[data-agent-brand="aider"] svg')).toBeTruthy();
    expect(container.querySelector('[data-agent-brand="terminal"] svg')).toBeTruthy();
  });
});
