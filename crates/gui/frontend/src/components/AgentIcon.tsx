import React from 'react';
import { resolveAgentBrand, type InlineIconKey } from '../utils/agentBrands';

function renderInlineSvg(key: InlineIconKey, size: number) {
  switch (key) {
    case 'aider':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4L4.5 20" />
          <path d="M12 4l7.5 16" />
          <path d="M7.5 14h9" />
          <circle cx="12" cy="4" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'droid':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="6" width="16" height="12" rx="4" />
          <path d="M9 3v3M15 3v3" />
          <circle cx="9.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="14.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'auggie':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l8 16h-4l-1.5-3h-5L8 19H4l8-16z" />
          <path d="M10.4 12.5h3.2" />
        </svg>
      );
    case 'zed':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
          <path d="M7.5 8.5h9l-9 7h9" />
        </svg>
      );
    case 'crush':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12 3 20 8.5 17 19 7 19 4 8.5" />
          <path d="M9 12l3 3 3-3" />
        </svg>
      );
    case 'continue':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 7l5 5-5 5" />
          <path d="M13 7l5 5-5 5" />
        </svg>
      );
    case 'warp':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 17L10 6l4 7 6-7" />
          <path d="M4 18h16" />
        </svg>
      );
    case 'omp':
    case 'pi':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 7h14" />
          <path d="M9 7v11" />
          <path d="M15 7v8a3 3 0 003 3" />
        </svg>
      );
    case 'terminal':
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="5 8 10 12 5 16" />
          <line x1="12" y1="16" x2="19" y2="16" />
        </svg>
      );
  }
}

export interface AgentIconProps {
  command?: string;
  cliPath?: string;
  name?: string;
  alias?: string;
  size?: number;
  className?: string;
  title?: string;
}

export const AgentIcon: React.FC<AgentIconProps> = React.memo(({
  command,
  cliPath,
  name,
  alias,
  size = 16,
  className = '',
  title,
}) => {
  const brand = resolveAgentBrand({ command, cliPath, name, alias });
  const wrapClass = `agent-icon-wrap ${className}`.trim();

  if (brand.src) {
    return (
      <span
        className={wrapClass}
        style={{ width: size, height: size }}
        aria-hidden="true"
        data-agent-brand={brand.id}
        title={title}
      >
        <img
          src={brand.src}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          className={brand.mono ? 'agent-icon-img agent-icon-mono' : 'agent-icon-img'}
          draggable={false}
        />
      </span>
    );
  }

  return (
    <span
      className={`${wrapClass} agent-icon-mono-svg`}
      style={{ width: size, height: size }}
      aria-hidden="true"
      data-agent-brand={brand.id}
      title={title}
    >
      {renderInlineSvg(brand.inline || 'terminal', size)}
    </span>
  );
});

AgentIcon.displayName = 'AgentIcon';

export default AgentIcon;
