import type { CliTool, Template } from '../../types';

export type TargetAgentKey = 'mcode' | 'zcode' | 'agy' | 'opencode';

export type ProviderProtocol = 'openai' | 'openai-responses' | 'gemini';

export interface LatestVersionState {
  version: string | null;
  loading: boolean;
  error: string | null;
}

export interface AgentProviderDraft {
  providerId: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey: string;
  supportsImage: boolean;
}

export const STORAGE_KEY_TARGET_AGENT = 'loom_auto_config_target_agent';
const STORAGE_KEY_DRAFT_PREFIX = 'loom_agent_draft_v2_';

// 旧版全局 key（仅作为首次迁移时的只读回退默认值）
const LEGACY_KEY_PROVIDER_ID = 'loom_opencode_provider_id';
const LEGACY_KEY_PROTOCOL = 'loom_opencode_protocol';
const LEGACY_KEY_BASE_URL = 'loom_opencode_base_url';
const LEGACY_KEY_API_KEY = 'loom_opencode_api_key';
const LEGACY_KEY_SUPPORTS_IMAGE = 'loom_agent_supports_image';

export const AGENT_LIST: Array<{ key: TargetAgentKey; label: string }> = [
  { key: 'mcode', label: 'MiniMax Code' },
  { key: 'zcode', label: 'ZCode' },
  { key: 'agy', label: 'Antigravity CLI' },
  { key: 'opencode', label: 'OpenCode' },
];

export const AGENT_DISPLAY_NAMES: Record<string, string> = {
  mcode: 'MiniMax Code',
  zcode: 'ZCode',
  agy: 'Antigravity CLI',
  opencode: 'OpenCode',
};

export const AGENT_CONFIG_FILENAMES: Record<TargetAgentKey, string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.json',
  opencode: 'opencode.json',
};

/** 「保存并绑定」按钮上标注的目标配置文件名：agy 实际写入的是独立的 settings.gemini.json。 */
export const AGENT_SAVE_CONFIG_FILENAMES: Record<TargetAgentKey, string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.gemini.json',
  opencode: 'opencode.json',
};

export function normalizeProtocolForAgent(
  agentKey: TargetAgentKey,
  protocol: ProviderProtocol,
): ProviderProtocol {
  if (agentKey === 'agy') return 'gemini';
  if ((agentKey === 'mcode' || agentKey === 'zcode') && protocol === 'gemini') {
    return 'openai';
  }
  return protocol;
}

export function loadAgentDraft(agentKey: TargetAgentKey): AgentProviderDraft {
  const defaultProtocol: ProviderProtocol = agentKey === 'agy' ? 'gemini' : 'openai';
  const fallback: AgentProviderDraft = {
    providerId: 'loom',
    protocol: defaultProtocol,
    baseUrl: '',
    apiKey: '',
    supportsImage: false,
  };

  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_DRAFT_PREFIX}${agentKey}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AgentProviderDraft>;
      const proto =
        parsed.protocol === 'openai-responses' ||
        parsed.protocol === 'gemini' ||
        parsed.protocol === 'openai'
          ? parsed.protocol
          : defaultProtocol;
      return {
        providerId: typeof parsed.providerId === 'string' && parsed.providerId ? parsed.providerId : 'loom',
        protocol: normalizeProtocolForAgent(agentKey, proto),
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
        supportsImage: Boolean(parsed.supportsImage),
      };
    }

    // 若新 key 尚无记录，尝试读取旧版全局 key 作为初次迁移默认值
    const legacyProtoRaw = localStorage.getItem(LEGACY_KEY_PROTOCOL);
    const legacyProto: ProviderProtocol =
      legacyProtoRaw === 'openai-responses' || legacyProtoRaw === 'gemini' || legacyProtoRaw === 'openai'
        ? legacyProtoRaw
        : defaultProtocol;
    return {
      providerId: localStorage.getItem(LEGACY_KEY_PROVIDER_ID) || 'loom',
      protocol: normalizeProtocolForAgent(agentKey, legacyProto),
      baseUrl: localStorage.getItem(LEGACY_KEY_BASE_URL) || '',
      apiKey: localStorage.getItem(LEGACY_KEY_API_KEY) || '',
      supportsImage: localStorage.getItem(LEGACY_KEY_SUPPORTS_IMAGE) === 'true',
    };
  } catch {
    return fallback;
  }
}

export function saveAgentDraft(agentKey: TargetAgentKey, draft: AgentProviderDraft): void {
  try {
    localStorage.setItem(`${STORAGE_KEY_DRAFT_PREFIX}${agentKey}`, JSON.stringify(draft));
  } catch {
    /* ignore storage quota errors */
  }
}

export function compareSemver(v1?: string | null, v2?: string | null): number {
  if (!v1 || !v2) return 0;
  const normalize = (v: string) => {
    const clean = v.replace(/^v/i, '').split('+')[0];
    const dashIdx = clean.indexOf('-');
    const core = (dashIdx >= 0 ? clean.slice(0, dashIdx) : clean)
      .split('.')
      .map(n => parseInt(n, 10) || 0);
    const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1).split('.').filter(Boolean) : [];
    return { core, pre };
  };
  const a = normalize(v1);
  const b = normalize(v2);
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i++) {
    const x = a.core[i] ?? 0;
    const y = b.core[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

export function matchesAgentTool(
  tool: CliTool | undefined,
  tpl: Template,
  agentKey: TargetAgentKey,
  selectedToolId?: string,
): boolean {
  // 绑定优先：模板绑定的 CLI 工具正是当前 Agent 的工具时直接命中
  if (tool && selectedToolId && tool.id === selectedToolId) return true;
  const haystack = `${tool?.name || ''} ${tool?.path || ''} ${tpl.name}`.toLowerCase();
  if (agentKey === 'agy') return haystack.includes('agy') || haystack.includes('antigravity');
  // mcode 只认 'mcode' 或完整词组 'minimax code'，避免其它 Agent 模板里的 'minimax' 模型名误命中
  if (agentKey === 'mcode') return haystack.includes('mcode') || haystack.includes('minimax code');
  if (agentKey === 'zcode') return haystack.includes('zcode');
  return haystack.includes('opencode');
}
