import React, { useMemo } from 'react';
import { openUrl } from '../api';

interface MarkdownPreviewProps {
  content: string;
  onNavigateRelativePath?: (relPath: string) => void;
  className?: string;
}

type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'alert'; variant: 'note' | 'tip' | 'important' | 'warning' | 'caution'; lines: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; items: { text: string; checked?: boolean }[] }
  | { type: 'spacer' }
  | { type: 'paragraph'; text: string };

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].startsWith('```')) i += 1;
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule -> vertical spacer (no divider clutter)
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'spacer' });
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('```')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote / GitHub Alert
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      if (quoteLines.length > 0) {
        const alertMatch = quoteLines[0].match(ALERT_RE);
        if (alertMatch) {
          const variant = alertMatch[1].toLowerCase() as 'note' | 'tip' | 'important' | 'warning' | 'caution';
          const bodyLines = [alertMatch[2], ...quoteLines.slice(1)].filter((l) => l.length > 0);
          blocks.push({ type: 'alert', variant, lines: bodyLines });
        } else {
          blocks.push({ type: 'blockquote', lines: quoteLines });
        }
      }
      continue;
    }

    // Ordered or Unordered list
    const isUl = /^\s*[-*+]\s+/.test(line);
    const isOl = /^\s*\d+\.\s+/.test(line);
    if (isUl || isOl) {
      const ordered = isOl;
      const items: { text: string; checked?: boolean }[] = [];
      const itemRe = ordered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
      while (i < lines.length) {
        const m = lines[i].match(itemRe);
        if (!m) break;
        let itemText = m[1];
        let checked: boolean | undefined;
        const taskMatch = itemText.match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          checked = taskMatch[1].toLowerCase() === 'x';
          itemText = taskMatch[2];
        }
        items.push({ text: itemText, checked });
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph (coalesce consecutive non-block lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^```/.test(next) ||
        /^(#{1,4})\s+/.test(next) ||
        nextTrim.startsWith('>') ||
        /^\s*[-*+]\s+/.test(next) ||
        /^\s*\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrim) ||
        (next.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

function isExternalUrl(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function isRelativeDocPath(href: string): boolean {
  if (!href || href.startsWith('#')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return false;
  return true;
}

function renderInline(
  text: string,
  keyPrefix: string,
  onNavigateRelativePath?: (relPath: string) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match `code`, [label](href), **bold**, *italic*
  const tokenRe = /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|__[^_]+__|(?<!\*)\*[^*]+\*(?!\*))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key} className="markdown-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const splitIdx = token.indexOf('](');
      const label = token.slice(1, splitIdx);
      const href = token.slice(splitIdx + 2, -1).trim();
      if (isExternalUrl(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            className="markdown-inline-link"
            onClick={(e) => {
              e.preventDefault();
              openUrl(href).catch(() => {});
            }}
            title={href}
          >
            {label}
          </a>,
        );
      } else if (isRelativeDocPath(href) && onNavigateRelativePath) {
        const cleanHref = href.split('#')[0];
        nodes.push(
          <button
            key={key}
            type="button"
            className="markdown-rel-link"
            onClick={() => onNavigateRelativePath(cleanHref)}
            title={href}
          >
            {label}
          </button>,
        );
      } else {
        nodes.push(
          <span key={key} className="markdown-plain-link">
            {label}
          </span>,
        );
      }
    } else if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownPreview({ content, onNavigateRelativePath, className }: MarkdownPreviewProps) {
  const blocks = useMemo(() => parseBlocks(content), [content]);

  return (
    <div className={`markdown-preview ${className ?? ''}`}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        switch (block.type) {
          case 'heading': {
            const inner = renderInline(block.text, key, onNavigateRelativePath);
            if (block.level === 1) return <h1 key={key} className="md-h1">{inner}</h1>;
            if (block.level === 2) return <h2 key={key} className="md-h2">{inner}</h2>;
            if (block.level === 3) return <h3 key={key} className="md-h3">{inner}</h3>;
            return <h4 key={key} className="md-h4">{inner}</h4>;
          }
          case 'code':
            return (
              <div key={key} className="md-code-block">
                {block.lang && <div className="md-code-lang">{block.lang}</div>}
                <pre>
                  <code>{block.text}</code>
                </pre>
              </div>
            );
          case 'alert':
            return (
              <div key={key} className={`md-alert is-${block.variant}`}>
                <div className="md-alert-title">{block.variant.toUpperCase()}</div>
                <div className="md-alert-body">
                  {block.lines.map((line, li) => (
                    <p key={`${key}-${li}`}>{renderInline(line, `${key}-${li}`, onNavigateRelativePath)}</p>
                  ))}
                </div>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="md-blockquote">
                {block.lines.map((line, li) => (
                  <p key={`${key}-${li}`}>{renderInline(line, `${key}-${li}`, onNavigateRelativePath)}</p>
                ))}
              </blockquote>
            );
          case 'table':
            return (
              <div key={key} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={`${key}-h-${hi}`}>
                          {renderInline(h, `${key}-h-${hi}`, onNavigateRelativePath)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r-${ri}`}>
                        {block.headers.map((_, ci) => (
                          <td key={`${key}-r-${ri}-${ci}`}>
                            {renderInline(row[ci] ?? '', `${key}-r-${ri}-${ci}`, onNavigateRelativePath)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag key={key} className="md-list">
                {block.items.map((item, ii) => (
                  <li key={`${key}-${ii}`} className={item.checked !== undefined ? 'is-task' : undefined}>
                    {item.checked !== undefined && (
                      <span className={`md-task-box ${item.checked ? 'is-checked' : ''}`}>
                        {item.checked ? '✓' : ''}
                      </span>
                    )}
                    <span>{renderInline(item.text, `${key}-${ii}`, onNavigateRelativePath)}</span>
                  </li>
                ))}
              </ListTag>
            );
          }
          case 'spacer':
            return <div key={key} className="md-spacer" />;
          case 'paragraph':
            return (
              <p key={key} className="md-p">
                {renderInline(block.text, key, onNavigateRelativePath)}
              </p>
            );
        }
      })}
    </div>
  );
}
