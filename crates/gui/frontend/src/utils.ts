// Helper utilities for the frontend application

export type ArgKey =
  | { type: 'positional'; index: number }
  | { type: 'flag'; key: string }
  | { type: 'named'; key: string }
  | { type: 'config'; switch: string; subkey: string };

export type ArgValue =
  | { type: 'none' }
  | { type: 'single'; value: string }
  | { type: 'config'; value: string };

export interface ParsedArg {
  key: ArgKey;
  value: ArgValue;
  originalSwitch?: string;
}

function parseArgs(args: string[]): ParsedArg[] {
  const parsed: ParsedArg[] = [];
  let positionalCount = 0;
  let i = 0;
  while (i < args.length) {
    const item = args[i];
    if (!item) {
      i++;
      continue;
    }
    if ((item === '-c' || item === '--config') && i + 1 < args.length && args[i + 1].includes('=')) {
      const valStr = args[i + 1];
      const eqIdx = valStr.indexOf('=');
      const subkey = valStr.substring(0, eqIdx);
      const val = valStr.substring(eqIdx + 1);
      parsed.push({
        key: { type: 'config', switch: item, subkey },
        value: { type: 'config', value: val }
      });
      i += 2;
    } else if (item.startsWith('-') && item.includes('=')) {
      const eqIdx = item.indexOf('=');
      const key = item.substring(0, eqIdx);
      const val = item.substring(eqIdx + 1);
      parsed.push({
        key: { type: 'named', key },
        value: { type: 'single', value: val },
        originalSwitch: '='
      });
      i += 1;
    } else if (item.startsWith('-')) {
      // Check if next item exists and is a value (does not start with -)
      if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        parsed.push({
          key: { type: 'named', key: item },
          value: { type: 'single', value: args[i + 1] }
        });
        i += 2;
      } else {
        parsed.push({
          key: { type: 'flag', key: item },
          value: { type: 'none' }
        });
        i += 1;
      }
    } else {
      parsed.push({
        key: { type: 'positional', index: positionalCount++ },
        value: { type: 'single', value: item }
      });
      i += 1;
    }
  }
  return parsed;
}

function getArgKeyStr(key: ArgKey): string {
  switch (key.type) {
    case 'positional': return `pos:${key.index}`;
    case 'flag': return `flag:${key.key}`;
    case 'named': return `named:${key.key}`;
    case 'config': return `config:${key.switch}:${key.subkey}`;
  }
}

/**
 * Merges base CLI arguments and override arguments.
 * Override arguments take priority when keys match.
 */
export function mergeCliArgs(baseArgs: string[], overrideArgs: string[]): string[] {
  const baseParsed = parseArgs(baseArgs);
  const overrideParsed = parseArgs(overrideArgs);

  const mergedMap = new Map<string, ParsedArg>();
  const order: string[] = [];

  for (const arg of baseParsed) {
    const keyStr = getArgKeyStr(arg.key);
    mergedMap.set(keyStr, arg);
    order.push(keyStr);
  }

  for (const arg of overrideParsed) {
    const keyStr = getArgKeyStr(arg.key);
    if (mergedMap.has(keyStr)) {
      const existing = mergedMap.get(keyStr)!;
      existing.value = arg.value;
      if (arg.originalSwitch) {
        existing.originalSwitch = arg.originalSwitch;
      }
    } else {
      mergedMap.set(keyStr, arg);
      order.push(keyStr);
    }
  }

  const result: string[] = [];
  for (const keyStr of order) {
    const arg = mergedMap.get(keyStr)!;
    switch (arg.key.type) {
      case 'positional':
        if (arg.value.type === 'single') result.push(arg.value.value);
        break;
      case 'flag':
        result.push(arg.key.key);
        break;
      case 'named':
        if (arg.value.type === 'single') {
          if (arg.originalSwitch === '=') {
            result.push(`${arg.key.key}=${arg.value.value}`);
          } else {
            result.push(arg.key.key);
            result.push(arg.value.value);
          }
        }
        break;
      case 'config':
        if (arg.value.type === 'config') {
          result.push(arg.key.switch);
          result.push(`${arg.key.subkey}=${arg.value.value}`);
        }
        break;
    }
  }
  return result;
}

export interface CollapsedBorderInfo {
  borderTop: string;
  borderRight: string;
  borderBottom: string;
  borderLeft: string;
  borderTopLeftRadius: string;
  borderTopRightRadius: string;
  borderBottomLeftRadius: string;
  borderBottomRightRadius: string;
}

export interface ArgbColor {
  a: number; // 0.0 - 1.0
  r: number; // 0 - 255
  g: number; // 0 - 255
  b: number; // 0 - 255
  alphaPercent: number; // 0 - 100
  alphaHex: string; // '00' - 'ff'
  hexRgb: string; // '#8b5cf6'
  hexArgb: string; // '#ff8b5cf6' or '#808b5cf6'
  cssRgba: string; // 'rgba(139, 92, 246, 0.5)'
}

export function createArgbColor(a: number, r: number, g: number, b: number): ArgbColor {
  const clampedA = Math.min(1, Math.max(0, a));
  const clampedR = Math.min(255, Math.max(0, Math.round(r)));
  const clampedG = Math.min(255, Math.max(0, Math.round(g)));
  const clampedB = Math.min(255, Math.max(0, Math.round(b)));

  const aByte = Math.round(clampedA * 255);
  const aHex = aByte.toString(16).padStart(2, '0');
  const rHex = clampedR.toString(16).padStart(2, '0');
  const gHex = clampedG.toString(16).padStart(2, '0');
  const bHex = clampedB.toString(16).padStart(2, '0');

  const alphaPercent = Math.round(clampedA * 100);
  const hexRgb = `#${rHex}${gHex}${bHex}`;
  const hexArgb = `#${aHex}${rHex}${gHex}${bHex}`;
  const aFormatted = Number(clampedA.toFixed(3));
  const cssRgba = `rgba(${clampedR}, ${clampedG}, ${clampedB}, ${aFormatted})`;

  return {
    a: clampedA,
    r: clampedR,
    g: clampedG,
    b: clampedB,
    alphaPercent,
    alphaHex: aHex,
    hexRgb,
    hexArgb,
    cssRgba,
  };
}

export function parseArgbColor(input?: string): ArgbColor {
  const fallback = createArgbColor(1, 139, 92, 246);

  if (!input || typeof input !== 'string') return fallback;
  const str = input.trim().toLowerCase();

  // 1. rgba(...) or rgb(...)
  const rgbaMatch = str.match(/^rgba?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgbaMatch) {
    const r = Math.min(255, Math.max(0, parseInt(rgbaMatch[1], 10)));
    const g = Math.min(255, Math.max(0, parseInt(rgbaMatch[2], 10)));
    const b = Math.min(255, Math.max(0, parseInt(rgbaMatch[3], 10)));
    let a = rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1;
    if (isNaN(a)) a = 1;
    a = Math.min(1, Math.max(0, a));
    return createArgbColor(a, r, g, b);
  }

  // 2. Hex formats
  if (str.startsWith('#')) {
    const hex = str.slice(1);
    // #RGB -> 3 chars
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
        return createArgbColor(1, r, g, b);
      }
    }
    // #RGBA -> 4 chars (treat as #ARGB or #RGBA; standardize on #RGBA)
    if (hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = parseInt(hex[3] + hex[3], 16) / 255;
      if (!isNaN(r) && !isNaN(g) && !isNaN(b) && !isNaN(a)) {
        return createArgbColor(a, r, g, b);
      }
    }
    // #RRGGBB -> 6 chars
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
        return createArgbColor(1, r, g, b);
      }
    }
    // #AARRGGBB -> 8 chars (ARGB format: AA RR GG BB)
    if (hex.length === 8) {
      const a = parseInt(hex.slice(0, 2), 16) / 255;
      const r = parseInt(hex.slice(2, 4), 16);
      const g = parseInt(hex.slice(4, 6), 16);
      const b = parseInt(hex.slice(6, 8), 16);
      if (!isNaN(a) && !isNaN(r) && !isNaN(g) && !isNaN(b)) {
        return createArgbColor(a, r, g, b);
      }
    }
  }

  return fallback;
}

export function normalizeBorderColorToCss(color?: string): string {
  if (!color) return '#8b5cf6';
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = parseArgbColor(trimmed);
  if (parsed.a === 1) {
    return parsed.hexRgb;
  }
  return parsed.cssRgba;
}

/** 项目路径比较用的归一化键：忽略大小写、统一分隔符并去掉末尾斜杠，避免 Windows 下匹配失败。 */
export function projectPathKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
}

export function computeCollapsedBorders(
  slotLetter: string,
  areasStr: string,
  activeSlots: ({ id: string } | null)[],
  color: string,
  width: string = '1px',
): CollapsedBorderInfo {
  const normalizedWidth = typeof width === 'number' || (!width.endsWith('px') && !isNaN(Number(width))) ? `${width}px` : width || '1px';
  const matrix = areasStr
    .split('"')
    .map(s => s.trim())
    .filter(Boolean)
    .map(row => row.split(/\s+/).filter(Boolean));

  const totalRows = matrix.length;
  const totalCols = totalRows > 0 ? matrix[0].length : 0;
  const cssColor = normalizeBorderColorToCss(color);
  const solid = `${normalizedWidth} solid ${cssColor}`;

  if (totalRows === 0 || totalCols === 0) {
    return {
      borderTop: solid,
      borderRight: solid,
      borderBottom: solid,
      borderLeft: solid,
      borderTopLeftRadius: '4px',
      borderTopRightRadius: '4px',
      borderBottomLeftRadius: '4px',
      borderBottomRightRadius: '4px',
    };
  }

  let minR = totalRows;
  let maxR = -1;
  let minC = totalCols;
  let maxC = -1;

  for (let r = 0; r < totalRows; r++) {
    for (let c = 0; c < totalCols; c++) {
      if (matrix[r][c] === slotLetter) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }

  let hasTopNeighbor = minR > 0;
  if (minR > 0) {
    for (let c = minC; c <= maxC; c++) {
      const topLetter = matrix[minR - 1][c];
      const topSlotIdx = topLetter.charCodeAt(0) - 97;
      if (topSlotIdx < 0 || topSlotIdx >= activeSlots.length || activeSlots[topSlotIdx] === null) {
        hasTopNeighbor = false;
        break;
      }
    }
  }

  let hasLeftNeighbor = minC > 0;
  if (minC > 0) {
    for (let r = minR; r <= maxR; r++) {
      const leftLetter = matrix[r][minC - 1];
      const leftSlotIdx = leftLetter.charCodeAt(0) - 97;
      if (leftSlotIdx < 0 || leftSlotIdx >= activeSlots.length || activeSlots[leftSlotIdx] === null) {
        hasLeftNeighbor = false;
        break;
      }
    }
  }

  const isTopLeft = minR === 0 && minC === 0;
  const isTopRight = minR === 0 && maxC === totalCols - 1;
  const isBottomLeft = maxR === totalRows - 1 && minC === 0;
  const isBottomRight = maxR === totalRows - 1 && maxC === totalCols - 1;

  return {
    borderTop: hasTopNeighbor ? '0px' : solid,
    borderLeft: hasLeftNeighbor ? '0px' : solid,
    borderRight: solid,
    borderBottom: solid,
    borderTopLeftRadius: isTopLeft ? '4px' : '0px',
    borderTopRightRadius: isTopRight ? '4px' : '0px',
    borderBottomLeftRadius: isBottomLeft ? '4px' : '0px',
    borderBottomRightRadius: isBottomRight ? '4px' : '0px',
  };
}

export function composeTerminalFontFamily(latinFont?: string, cjkFont?: string): string {
  const specificFonts: string[] = [];
  
  // 1. 解析英文字体：按逗号切分，剔除提前出现的通用族关键字（如 monospace），防止其在前面过早截胡中文字符
  const rawLatin = (latinFont || 'Consolas, "Courier New"').trim();
  const latinTokens = rawLatin.split(',').map(s => s.trim()).filter(Boolean);
  for (const token of latinTokens) {
    const lower = token.toLowerCase();
    if (lower === 'monospace' || lower === 'sans-serif' || lower === 'serif') {
      continue;
    }
    const clean = token.replace(/^['"]|['"]$/g, '').trim();
    if (clean) {
      specificFonts.push(clean.includes(' ') ? `"${clean}"` : clean);
    }
  }

  // 2. 解析中文字体：紧跟英文字体之后，优先于通用族 monospace 生效
  const rawCjk = (cjkFont || '').trim();
  if (rawCjk && rawCjk !== 'None' && rawCjk !== 'None (System Default)' && rawCjk.toLowerCase() !== 'monospace') {
    const cleanCjk = rawCjk.replace(/^['"]|['"]$/g, '').trim();
    if (cleanCjk) {
      specificFonts.push(cleanCjk.includes(' ') ? `"${cleanCjk}"` : cleanCjk);
    }
  }

  // 3. 通用等宽族 monospace 严格置于最末尾作为终极兜底
  specificFonts.push('monospace');
  return specificFonts.join(', ');
}

/**
 * 组装 mcode 恢复会话参数。
 * 剔除与恢复已有会话冲突的参数（如 --mode, -c, --continue, 旧的 --session / --resume 等），
 * 保留其他有效参数（如 --model, -m, --ptc 等），并正确注入 [--session, sessionId]。
 */
export function buildMcodeResumeArgs(args: string[] | undefined, sessionId: string): string[] {
  const result: string[] = [];
  if (args && args.length > 0) {
    let i = 0;
    while (i < args.length) {
      const item = args[i];
      if (!item) {
        i++;
        continue;
      }
      // 1. 过滤 --mode (以及 --mode=xxx)
      if (item === '--mode') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--mode=')) {
        i++;
        continue;
      }
      // 2. 过滤旧的 --session (以及 --session=xxx)
      if (item === '--session') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--session=')) {
        i++;
        continue;
      }
      // 3. 过滤旧的 --resume (以及 --resume=xxx)
      if (item === '--resume') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--resume=')) {
        i++;
        continue;
      }
      // 4. 过滤 -c 和 --continue
      if (item === '-c' || item === '--continue') {
        i++;
        continue;
      }

      result.push(item);
      i++;
    }
  }

  result.push('--session', sessionId);
  return result;
}

/**
 * 组装 opencode 恢复会话参数。
 * 剔除旧的 -s, --session, -c, --continue 等，并注入 [-s, sessionId]。
 */
export function buildOpencodeResumeArgs(args: string[] | undefined, sessionId: string): string[] {
  const result: string[] = [];
  if (args && args.length > 0) {
    let i = 0;
    while (i < args.length) {
      const item = args[i];
      if (!item) {
        i++;
        continue;
      }
      if (item === '-s' || item === '--session') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--session=') || item.startsWith('-s=')) {
        i++;
        continue;
      }
      if (item === '-c' || item === '--continue') {
        i++;
        continue;
      }
      result.push(item);
      i++;
    }
  }
  result.push('-s', sessionId);
  return result;
}

/**
 * 剥离用户粘贴的 URL 中的括号备注、各种注释符号以及随附文字
 */
export function cleanBaseUrlComment(raw: string): string {
  let s = raw.trim();
  if (!s) return '';

  // 1. 去除包裹的引号与反引号
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();

  // 2. 去除 Markdown 列表前缀，如 "- https://...", "* https://...", "1. https://..."
  s = s.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim();

  // 3. 处理注释符号：
  // 3.1 处理 '#'
  const hashIdx = s.indexOf('#');
  if (hashIdx !== -1) {
    s = s.substring(0, hashIdx).trim();
  }

  // 3.2 处理 '//'（跳过 http:// 或 https:// 协议头的斜杠）
  const schemeOffset = s.startsWith('https://') ? 8 : s.startsWith('http://') ? 7 : 0;
  const doubleSlashIdx = s.indexOf('//', schemeOffset);
  if (doubleSlashIdx !== -1) {
    s = s.substring(0, doubleSlashIdx).trim();
  }

  // 3.3 处理 /* ... */ 块注释
  const blockCommentIdx = s.indexOf('/*');
  if (blockCommentIdx !== -1) {
    s = s.substring(0, blockCommentIdx).trim();
  }

  // 3.4 处理 SQL / 连字符注释 '--'
  const sqlCommentIdx = s.indexOf(' --', schemeOffset);
  if (sqlCommentIdx !== -1) {
    s = s.substring(0, sqlCommentIdx).trim();
  }

  // 3.5 处理分号注释 ';' 或 '；'
  const semiIdx = s.search(/[;；]/);
  if (semiIdx !== -1) {
    s = s.substring(0, semiIdx).trim();
  }

  // 4. 清理各种括号备注：()、（）、[]、【】、<>、{}
  const bracketIdx = s.search(/[([（【<{《“‘]/);
  if (bracketIdx !== -1) {
    s = s.substring(0, bracketIdx).trim();
  }

  // 5. 空白字符切分：URL 不含空格，空格后若有说明文字切除
  const spaceIdx = s.search(/[\s\u3000]/);
  if (spaceIdx !== -1) {
    s = s.substring(0, spaceIdx).trim();
  }

  // 6. 清除末尾残留的标点符号
  s = s.replace(/[,/，。_:\-：]+$/, '').trim();

  return s;
}

/**
 * 组装 agy 恢复会话参数。
 * 剔除旧的 --conversation / -c / --continue / --new-project 等，
 * 保留其他有效参数（如 --model, --dangerously-skip-permissions 等），并注入 [--conversation, sessionId]。
 */
export function buildAgyResumeArgs(args: string[] | undefined, sessionId: string): string[] {
  const result: string[] = [];
  if (args && args.length > 0) {
    let i = 0;
    while (i < args.length) {
      const item = args[i];
      if (!item) {
        i++;
        continue;
      }
      // 1. 过滤旧的 --conversation (以及 --conversation=xxx)
      if (item === '--conversation') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--conversation=')) {
        i++;
        continue;
      }
      // 2. 过滤 -c, --continue, --new-project
      if (item === '-c' || item === '--continue' || item === '--new-project') {
        i++;
        continue;
      }
      // 3. 过滤 prompt 运行模式参数
      if (item === '-p' || item === '--print' || item === '--prompt' || item === '-i' || item === '--prompt-interactive') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }

      result.push(item);
      i++;
    }
  }
  result.push('--conversation', sessionId);
  return result;
}

/**
 * 组装 zcode 恢复会话参数。
 * 剔除旧的 --resume / -r / -c / --continue 等冲突参数，
 * 保留其他有效参数（如 --model, --mode 等），并注入 [--resume, sessionId]。
 */
export function buildZcodeResumeArgs(args: string[] | undefined, sessionId: string): string[] {
  const result: string[] = [];
  if (args && args.length > 0) {
    let i = 0;
    while (i < args.length) {
      const item = args[i];
      if (!item) {
        i++;
        continue;
      }
      // 1. 过滤旧的 --resume (以及 --resume=xxx)
      if (item === '--resume') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--resume=')) {
        i++;
        continue;
      }
      // 2. 过滤 -r, -c, --continue
      if (item === '-r' || item === '-c' || item === '--continue') {
        i++;
        if (item !== '-r' && i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      // 3. 过滤 prompt 运行模式参数
      if (item === '-p' || item === '--print' || item === '--prompt') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }

      result.push(item);
      i++;
    }
  }
  result.push('--resume', sessionId);
  return result;
}

/**
 * 组装 traecli 恢复会话参数。
 * traecli 的 --resume 仅接受 `--resume=<SESSION_ID>` 形式（不带等号会被当作无值开关，
 * 自动恢复最近会话），因此必须作为单个参数注入。保留其他有效参数（如 --permission-mode）。
 */
export function buildTraecliResumeArgs(args: string[] | undefined, sessionId: string): string[] {
  const result: string[] = [];
  if (args && args.length > 0) {
    let i = 0;
    while (i < args.length) {
      const item = args[i];
      if (!item) {
        i++;
        continue;
      }
      if (item === '--resume') {
        i++;
        if (i < args.length && !args[i].startsWith('-')) {
          i++;
        }
        continue;
      }
      if (item.startsWith('--resume=')) {
        i++;
        continue;
      }
      result.push(item);
      i++;
    }
  }
  result.push(`--resume=${sessionId}`);
  return result;
}

export function isUuidFormat(s: string | undefined | null): boolean {
  if (!s || typeof s !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim());
}

export type AgentType = 'opencode' | 'mcode' | 'agy' | 'zcode' | 'traecli';

export function isTraecliText(text: string | undefined | null): boolean {
  const str = (text || '').toLowerCase();
  if (!str) return false;
  return (
    str.includes('traecli') ||
    str.includes('trae-cli') ||
    str.includes('trae cli') ||
    str.includes('traex') ||
    str.includes('trae-agent')
  );
}

/**
 * 解析可用的 traecli 启动命令名：
 * 1) 若已有命令文本中显式包含 trae-cli / traecli / traex / trae-agent，优先保留；
 * 2) 否则从已登记工具列表提取可执行文件名（去掉 Windows .cmd/.bat/.exe 后缀）；
 * 3) 最后兜底为 'traecli'。
 */
export function resolveTraecliCommand(
  cliTools?: ReadonlyArray<{ name?: string; path?: string }>,
  existingText?: string | null,
): string {
  const text = (existingText || '').trim();
  if (text) {
    const match = text.match(/(?:^|[\s"'\\/])(trae-cli|traecli|traex|trae-agent)(?:\.(?:cmd|bat|exe))?(?:$|[\s"'])/i);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  if (cliTools && cliTools.length > 0) {
    const matched = cliTools.find((t) => isTraecliText(`${t.name || ''} ${t.path || ''}`));
    if (matched?.path) {
      const base = matched.path
        .trim()
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.(cmd|bat|exe)$/i, '');
      if (base && isTraecliText(base) && !/\s/.test(base)) {
        return base;
      }
      if (matched.path.trim()) {
        return /\s/.test(matched.path.trim()) ? `"${matched.path.trim()}"` : matched.path.trim();
      }
    }
  }
  return 'traecli';
}

/**
 * 从终端标题 / 启动命令 / 参数中识别 Agent 类型。
 *
 * 判定顺序必须与恢复会话时的优先级保持一致：traecli → agy → zcode → mcode → opencode。
 * 其中 traecli 必须先于 agy 判定：traecli 的会话 ID 也是标准 UUID 形态，
 * 若先按 UUID 归类成 agy，会导致恢复会话和灯态轮询走进 agy 数据源。
 * 其中 zcode 必须先于 mcode 判定：zcode 模板名常带模型厂商后缀
 * （如 "zcode MiniMax-M3.1-Flash"），小写后包含 "minimax"，
 * 若先判 mcode 会把 zcode 终端误判成 mcode，导致灯态监控去找 mcode 会话而始终停在"停顿中"。
 */
export function detectAgentTypeFromText(text: string | undefined | null): AgentType | undefined {
  const str = (text || '').toLowerCase();
  if (!str) return undefined;
  if (isTraecliText(str)) return 'traecli';
  if (str.includes('agy') || str.includes('antigravity')) return 'agy';
  if (str.includes('zcode')) return 'zcode';
  if (str.includes('mcode') || str.includes('minimax')) return 'mcode';
  if (str.includes('opencode')) return 'opencode';
  return undefined;
}

/**
 * 规范化 Antigravity CLI 的 Base URL
 * agy 必须为站点根路径，移除 /models, /v1, /v1beta, /gemini 等后缀
 */
export function normalizeAgyBaseUrl(url: string): string {
  const cleaned = cleanBaseUrlComment(url);
  let trimmed = cleaned.replace(/\/+$/, '');
  if (!trimmed) return '';
  let changed = true;
  while (changed) {
    const before = trimmed;
    trimmed = trimmed.replace(/\/models$/, '');
    trimmed = trimmed.replace(/\/v1beta$/, '');
    trimmed = trimmed.replace(/\/v1alpha$/, '');
    trimmed = trimmed.replace(/\/v1$/, '');
    trimmed = trimmed.replace(/\/v2$/, '');
    trimmed = trimmed.replace(/\/gemini$/, '');
    trimmed = trimmed.replace(/\/antigravity$/, '');
    trimmed = trimmed.replace(/\/+$/, '');
    changed = before !== trimmed;
  }
  return trimmed;
}

/**
 * 解析命令行文本为参数数组：支持双引号 `"..."`（仅 `\"` 转义引号，保留 Windows 反斜杠）
 * 与单引号 `'...'`，引号外按空白字符切分。
 */
export function splitCommandLine(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (quote === '"' && ch === '\\' && text[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * 将命令与参数数组格式化为单行文本，含空格、引号或空串时自动加双引号包裹。
 */
export function formatCommandLine(parts: string[]): string {
  return parts
    .map((p) => {
      if (p.length === 0 || /[\s"']/.test(p)) {
        return `"${p.replace(/"/g, '\\"')}"`;
      }
      return p;
    })
    .join(' ');
}

/**
 * 解析多行环境变量文本（支持 .env / export / $env: / set 前缀、注释、引号与首个等号拆分）。
 * 同名键后者覆盖前者，并保留首次出现的键顺序。
 */
export function parseEnvText(raw: string): Array<{ k: string; v: string }> {
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  const map = new Map<string, string>();
  const order: string[] = [];

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      continue;
    }

    line = line.replace(/^(?:export\s+|\$env:|set\s+)/i, '').trim();
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }

    const key = line.slice(0, eqIdx).trim();
    if (!key) {
      continue;
    }

    let val = line.slice(eqIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }

    if (!map.has(key)) {
      order.push(key);
    }
    map.set(key, val);
  }

  return order.map((k) => ({ k, v: map.get(k) ?? '' }));
}

const SENSITIVE_ENV_KEY_RE = /(?:key|token|secret|password)/i;

/**
 * 对含敏感关键字（KEY / TOKEN / SECRET / PASSWORD）的环境变量值做脱敏展示。
 */
export function maskSensitiveEnvValue(key: string, value: string): string {
  if (!value) return '';
  if (!SENSITIVE_ENV_KEY_RE.test(key)) {
    return value;
  }
  if (value.length <= 6) {
    return '••••••';
  }
  return `${value.slice(0, 3)}••••${value.slice(-2)}`;
}

