import type { CSSProperties } from 'react';

export function UiPluginIcon({
  size = 16,
  style,
}: {
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <rect
        x="14"
        y="3"
        width="7"
        height="7"
        rx="2"
        fill="currentColor"
        fillOpacity="0.18"
      />
      <path d="M10 4H5.2A2.2 2.2 0 0 0 3 6.2v12.6A2.2 2.2 0 0 0 5.2 21h12.6a2.2 2.2 0 0 0 2.2-2.2V14" />
      <path d="M10 4v7.8A2.2 2.2 0 0 0 12.2 14H20" />
    </svg>
  );
}
