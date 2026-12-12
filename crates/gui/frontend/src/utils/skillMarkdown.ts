export interface ParsedSkillMarkdown {
  frontmatter: Record<string, string>;
  body: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * 解析 Markdown 文档顶部的 YAML Frontmatter（支持 CRLF 与单/多行标量），
 * 返回提取后的字段字典与去掉 frontmatter 的正文部分。
 */
export function parseSkillMarkdown(raw: string): ParsedSkillMarkdown {
  if (!raw) return { frontmatter: {}, body: '' };
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { frontmatter: {}, body: normalized };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      closingIdx = i;
      break;
    }
  }
  if (closingIdx === -1) {
    return { frontmatter: {}, body: normalized };
  }

  const fmLines = lines.slice(1, closingIdx);
  const frontmatter: Record<string, string> = {};

  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i];
    if (!line.trim() || /^\s/.test(line) || line.trim().startsWith('#')) {
      i += 1;
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      i += 1;
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const valPart = line.slice(colonIdx + 1).trim();

    if (valPart === '' || valPart === '|' || valPart === '|-' || valPart === '|+' || valPart === '>' || valPart === '>-' || valPart === '>+') {
      const isLiteral = valPart.startsWith('|');
      i += 1;
      const collected: string[] = [];
      let minIndent: number | null = null;
      while (i < fmLines.length) {
        const next = fmLines[i];
        if (next.trim() === '') {
          if (collected.length > 0) collected.push('');
          i += 1;
          continue;
        }
        const indentMatch = next.match(/^([ \t]+)/);
        if (!indentMatch) break;
        const indent = indentMatch[1].length;
        minIndent = minIndent === null ? indent : Math.min(minIndent, indent);
        collected.push(next);
        i += 1;
      }
      if (collected.length > 0) {
        const base = minIndent ?? 0;
        const stripped = collected.map((seg) => (seg.trim() === '' ? '' : seg.slice(base)));
        const joined = isLiteral
          ? stripped.join('\n').trim()
          : stripped
              .map((seg) => seg.trim())
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim();
        if (joined) frontmatter[key] = unquoteYamlScalar(joined);
      }
      continue;
    }

    const unquoted = unquoteYamlScalar(valPart);
    if (unquoted) {
      frontmatter[key] = unquoted;
    }
    i += 1;
  }

  const body = lines.slice(closingIdx + 1).join('\n').replace(/^\n+/, '');
  return { frontmatter, body };
}
