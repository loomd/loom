import ampSvg from '../assets/agents/amp.svg';
import anthropicSvg from '../assets/agents/anthropic.svg';
import antigravitySvg from '../assets/agents/antigravity.svg';
import bedrockSvg from '../assets/agents/bedrock.svg';
import claudecodeSvg from '../assets/agents/claudecode.svg';
import clineSvg from '../assets/agents/cline.svg';
import codebuddySvg from '../assets/agents/codebuddy.svg';
import codegeexSvg from '../assets/agents/codegeex.svg';
import codexSvg from '../assets/agents/codex.svg';
import copilotSvg from '../assets/agents/copilot.svg';
import cursorSvg from '../assets/agents/cursor.svg';
import deepseekSvg from '../assets/agents/deepseek.svg';
import devinSvg from '../assets/agents/devin.svg';
import doubaoSvg from '../assets/agents/doubao.svg';
import geminicliSvg from '../assets/agents/geminicli.svg';
import gooseSvg from '../assets/agents/goose.svg';
import grokSvg from '../assets/agents/grok.svg';
import hermesSvg from '../assets/agents/hermes.svg';
import kimiSvg from '../assets/agents/kimi.svg';
import kiroSvg from '../assets/agents/kiro.svg';
import manusSvg from '../assets/agents/manus.svg';
import minimaxSvg from '../assets/agents/minimax.svg';
import mistralSvg from '../assets/agents/mistral.svg';
import ollamaSvg from '../assets/agents/ollama.svg';
import openaiSvg from '../assets/agents/openai.svg';
import openclawSvg from '../assets/agents/openclaw.svg';
import opencodeSvg from '../assets/agents/opencode.svg';
import openrouterSvg from '../assets/agents/openrouter.svg';
import perplexitySvg from '../assets/agents/perplexity.svg';
import qoderSvg from '../assets/agents/qoder.svg';
import qwenSvg from '../assets/agents/qwen.svg';
import replitSvg from '../assets/agents/replit.svg';
import roocodeSvg from '../assets/agents/roocode.svg';
import traeSvg from '../assets/agents/trae.svg';
import windsurfSvg from '../assets/agents/windsurf.svg';
import workbuddySvg from '../assets/agents/workbuddy.svg';
import zhipuSvg from '../assets/agents/zhipu.svg';

export type InlineIconKey =
  | 'aider'
  | 'droid'
  | 'auggie'
  | 'zed'
  | 'crush'
  | 'continue'
  | 'warp'
  | 'omp'
  | 'pi'
  | 'terminal';

export interface AgentBrandInfo {
  id: string;
  label: string;
  src?: string;
  inline?: InlineIconKey;
  mono: boolean;
}

const BRAND_CATALOG: Record<string, Omit<AgentBrandInfo, 'id'>> = {
  antigravity: { label: 'Antigravity', src: antigravitySvg, mono: false },
  minimax: { label: 'MiniMax (mcode)', src: minimaxSvg, mono: false },
  zhipu: { label: 'ZCode (Zhipu)', src: zhipuSvg, mono: false },
  opencode: { label: 'OpenCode', src: opencodeSvg, mono: true },
  claudecode: { label: 'Claude Code', src: claudecodeSvg, mono: false },
  codex: { label: 'OpenAI Codex', src: codexSvg, mono: false },
  geminicli: { label: 'Gemini CLI', src: geminicliSvg, mono: false },
  copilot: { label: 'GitHub Copilot', src: copilotSvg, mono: false },
  cursor: { label: 'Cursor', src: cursorSvg, mono: true },
  windsurf: { label: 'Windsurf', src: windsurfSvg, mono: true },
  kimi: { label: 'Kimi', src: kimiSvg, mono: false },
  qwen: { label: 'Qwen Code', src: qwenSvg, mono: false },
  qoder: { label: 'Qoder', src: qoderSvg, mono: false },
  trae: { label: 'Trae', src: traeSvg, mono: false },
  kiro: { label: 'Kiro', src: kiroSvg, mono: false },
  cline: { label: 'Cline', src: clineSvg, mono: true },
  roocode: { label: 'Roo Code', src: roocodeSvg, mono: true },
  amp: { label: 'Amp', src: ampSvg, mono: false },
  goose: { label: 'Goose', src: gooseSvg, mono: true },
  openclaw: { label: 'OpenClaw', src: openclawSvg, mono: false },
  devin: { label: 'Devin', src: devinSvg, mono: false },
  deepseek: { label: 'DeepSeek', src: deepseekSvg, mono: false },
  mistral: { label: 'Mistral Vibe', src: mistralSvg, mono: false },
  codebuddy: { label: 'CodeBuddy', src: codebuddySvg, mono: false },
  workbuddy: { label: 'WorkBuddy', src: workbuddySvg, mono: false },
  codegeex: { label: 'CodeGeeX', src: codegeexSvg, mono: false },
  doubao: { label: 'Doubao', src: doubaoSvg, mono: false },
  perplexity: { label: 'Perplexity', src: perplexitySvg, mono: true },
  openrouter: { label: 'OpenRouter', src: openrouterSvg, mono: false },
  bedrock: { label: 'AWS Bedrock', src: bedrockSvg, mono: false },
  replit: { label: 'Replit', src: replitSvg, mono: false },
  grok: { label: 'Grok', src: grokSvg, mono: true },
  ollama: { label: 'Ollama', src: ollamaSvg, mono: true },
  hermes: { label: 'Hermes Agent', src: hermesSvg, mono: true },
  manus: { label: 'Manus', src: manusSvg, mono: true },
  openai: { label: 'OpenAI', src: openaiSvg, mono: true },
  anthropic: { label: 'Anthropic', src: anthropicSvg, mono: true },
  aider: { label: 'Aider', inline: 'aider', mono: true },
  droid: { label: 'Factory Droid', inline: 'droid', mono: true },
  auggie: { label: 'Augment', inline: 'auggie', mono: true },
  zed: { label: 'Zed', inline: 'zed', mono: true },
  crush: { label: 'Crush', inline: 'crush', mono: true },
  continue: { label: 'Continue', inline: 'continue', mono: true },
  warp: { label: 'Warp', inline: 'warp', mono: true },
  omp: { label: 'Oh My Pi', inline: 'omp', mono: true },
  pi: { label: 'Pi', inline: 'pi', mono: true },
};

const EXACT_ALIAS_MAP: Record<string, keyof typeof BRAND_CATALOG> = {
  agy: 'antigravity',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  mcode: 'minimax',
  minimax: 'minimax',
  'minimax-code': 'minimax',
  zcode: 'zhipu',
  'zcode-app-cli': 'zhipu',
  zhipu: 'zhipu',
  glm: 'zhipu',
  opencode: 'opencode',
  'opencode-ai': 'opencode',
  claude: 'claudecode',
  'claude-code': 'claudecode',
  claudecode: 'claudecode',
  ccr: 'claudecode',
  codex: 'codex',
  gemini: 'geminicli',
  'gemini-cli': 'geminicli',
  geminicli: 'geminicli',
  copilot: 'copilot',
  'github-copilot': 'copilot',
  'gh-copilot': 'copilot',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  'cursor-cli': 'cursor',
  windsurf: 'windsurf',
  codeium: 'windsurf',
  kimi: 'kimi',
  'kimi-cli': 'kimi',
  qwen: 'qwen',
  'qwen-code': 'qwen',
  qoder: 'qoder',
  qodercli: 'qoder',
  trae: 'trae',
  'trae-cli': 'trae',
  traecli: 'trae',
  traex: 'trae',
  'trae-agent': 'trae',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  cline: 'cline',
  roo: 'roocode',
  roocode: 'roocode',
  'roo-code': 'roocode',
  amp: 'amp',
  ampcode: 'amp',
  goose: 'goose',
  openclaw: 'openclaw',
  clawdbot: 'openclaw',
  devin: 'devin',
  deepseek: 'deepseek',
  mistral: 'mistral',
  vibe: 'mistral',
  'mistral-vibe': 'mistral',
  codebuddy: 'codebuddy',
  workbuddy: 'workbuddy',
  codegeex: 'codegeex',
  doubao: 'doubao',
  perplexity: 'perplexity',
  openrouter: 'openrouter',
  bedrock: 'bedrock',
  replit: 'replit',
  grok: 'grok',
  ollama: 'ollama',
  hermes: 'hermes',
  'hermes-agent': 'hermes',
  manus: 'manus',
  openai: 'openai',
  anthropic: 'anthropic',
  aider: 'aider',
  droid: 'droid',
  factory: 'droid',
  auggie: 'auggie',
  augment: 'auggie',
  zed: 'zed',
  crush: 'crush',
  mods: 'crush',
  continue: 'continue',
  cn: 'continue',
  warp: 'warp',
  omp: 'omp',
  pi: 'pi',
};

const SUBSTRING_RULES: Array<[RegExp, keyof typeof BRAND_CATALOG]> = [
  [/antigravity|\bagy\b/, 'antigravity'],
  [/\bmcode\b|minimax/, 'minimax'],
  [/\bzcode\b|zhipu/, 'zhipu'],
  [/opencode/, 'opencode'],
  [/claudecode|claude-code|\bclaude\b/, 'claudecode'],
  [/\bcodex\b/, 'codex'],
  [/geminicli|gemini-cli|\bgemini\b/, 'geminicli'],
  [/copilot/, 'copilot'],
  [/cursor/, 'cursor'],
  [/windsurf|codeium/, 'windsurf'],
  [/\bkimi\b/, 'kimi'],
  [/\bqwen\b/, 'qwen'],
  [/\bqoder/, 'qoder'],
  [/\btrae\b/, 'trae'],
  [/\bkiro\b/, 'kiro'],
  [/\bcline\b/, 'cline'],
  [/roocode|roo-code|\broo\b/, 'roocode'],
  [/\bamp\b|ampcode/, 'amp'],
  [/\bgoose\b/, 'goose'],
  [/openclaw|clawdbot/, 'openclaw'],
  [/\bdevin\b/, 'devin'],
  [/deepseek/, 'deepseek'],
  [/mistral|\bvibe\b/, 'mistral'],
  [/codebuddy/, 'codebuddy'],
  [/workbuddy/, 'workbuddy'],
  [/codegeex/, 'codegeex'],
  [/doubao/, 'doubao'],
  [/perplexity/, 'perplexity'],
  [/openrouter/, 'openrouter'],
  [/bedrock/, 'bedrock'],
  [/replit/, 'replit'],
  [/\bgrok\b/, 'grok'],
  [/\bollama\b/, 'ollama'],
  [/hermes/, 'hermes'],
  [/\bmanus\b/, 'manus'],
  [/\baider\b/, 'aider'],
  [/\bdroid\b/, 'droid'],
  [/\bauggie\b|augment/, 'auggie'],
  [/\bzed\b/, 'zed'],
  [/\bcrush\b/, 'crush'],
  [/\bcontinue\b/, 'continue'],
  [/\bwarp\b/, 'warp'],
  [/\bopenai\b/, 'openai'],
  [/\banthropic\b/, 'anthropic'],
];

const STANDARD_SHELLS = new Set([
  'pwsh',
  'powershell',
  'cmd',
  'bash',
  'sh',
  'zsh',
  'fish',
  'nu',
  'nushell',
]);

function extractTokenCandidates(raw?: string): string[] {
  if (!raw) return [];
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return [];

  const firstSegment = trimmed.split(/\s+/)[0] || trimmed;
  const parts = firstSegment.split(/[/\\]/).filter(Boolean);
  const base = (parts[parts.length - 1] || firstSegment).toLowerCase();
  const stripped = base.replace(/\.(exe|cmd|bat|ps1|sh)$/i, '');

  const out: string[] = [];
  if (stripped) out.push(stripped);
  if (base && base !== stripped) out.push(base);
  const fullLower = trimmed.toLowerCase();
  if (fullLower && !out.includes(fullLower)) out.push(fullLower);
  return out;
}

const MAX_BRAND_CACHE_SIZE = 4096;
const brandCache = new Map<string, AgentBrandInfo>();

/**
 * 根据命令名、可执行路径、模板名或别名解析内置 Agent 品牌图标信息。
 */
export function resolveAgentBrand(input: {
  command?: string;
  cliPath?: string;
  name?: string;
  alias?: string;
}): AgentBrandInfo {
  const cacheKey = `${input.command ?? ''}\0${input.cliPath ?? ''}\0${input.alias ?? ''}\0${input.name ?? ''}`;
  const cached = brandCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const writeCache = (info: AgentBrandInfo): AgentBrandInfo => {
    if (brandCache.size >= MAX_BRAND_CACHE_SIZE) {
      brandCache.clear();
    }
    brandCache.set(cacheKey, info);
    return info;
  };

  const candidates = [
    ...extractTokenCandidates(input.cliPath),
    ...extractTokenCandidates(input.command),
    ...extractTokenCandidates(input.alias),
    ...extractTokenCandidates(input.name),
  ];

  for (const token of candidates) {
    if (STANDARD_SHELLS.has(token)) {
      continue;
    }
    const exact = EXACT_ALIAS_MAP[token];
    if (exact) {
      return writeCache({ id: exact, ...BRAND_CATALOG[exact] });
    }
  }

  const joined = [input.cliPath, input.command, input.alias, input.name]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  for (const [pattern, key] of SUBSTRING_RULES) {
    if (pattern.test(joined)) {
      return writeCache({ id: key, ...BRAND_CATALOG[key] });
    }
  }

  return writeCache({
    id: 'terminal',
    label: input.name || input.command || 'Terminal',
    inline: 'terminal',
    mono: true,
  });
}
