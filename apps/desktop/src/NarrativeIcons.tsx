import type { SVGProps } from 'react';
import type { SpatialDomainId } from './spatial-capabilities';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/**
 * Brand fallback mark: layered editorial ledger "N" (no purple glow).
 */
export function BrandLedgerMark({ size = 24, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <rect
        x="2.5"
        y="3.5"
        width="16"
        height="17"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.4"
        opacity="0.45"
      />
      <rect
        x="5.5"
        y="3.5"
        width="16"
        height="17"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M9.5 16.5V7.5L17.5 16.5V7.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/**
 * Spatial Core Emblem (S01): staggered matte plates with architectural calibration ticks.
 * Strictly follows NOVELOS_VISUAL_DIRECTION_V1.md (no glowing spheres / bubbles).
 */
export function SpatialCoreEmblem({ size = 112, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" fill="none" aria-hidden="true" {...props}>
      {/* Outer calibration ring ticks */}
      <g stroke="currentColor" strokeWidth="1" opacity="0.28">
        <line x1="64" y1="6" x2="64" y2="14" />
        <line x1="64" y1="114" x2="64" y2="122" />
        <line x1="6" y1="64" x2="14" y2="64" />
        <line x1="114" y1="64" x2="122" y2="64" />
        <circle cx="64" cy="64" r="54" strokeDasharray="2 6" />
      </g>
      {/* Layer 3 (deepest staggered plate) */}
      <polygon
        points="24,42 98,26 108,84 34,100"
        fill="#161C19"
        stroke="currentColor"
        strokeWidth="1.1"
        opacity="0.5"
      />
      {/* Layer 2 (middle staggered plate) */}
      <polygon
        points="20,52 96,36 106,90 30,106"
        fill="#1B211E"
        stroke="currentColor"
        strokeWidth="1.2"
        opacity="0.78"
      />
      {/* Layer 1 (top calibrated ledger plate) */}
      <polygon
        points="26,34 102,34 102,94 26,94"
        fill="#222A26"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      {/* Fine edge calibration ticks on top plate */}
      <g stroke="currentColor" strokeWidth="1" opacity="0.55">
        <line x1="36" y1="34" x2="36" y2="39" />
        <line x1="48" y1="34" x2="48" y2="38" />
        <line x1="64" y1="34" x2="64" y2="41" />
        <line x1="80" y1="34" x2="80" y2="38" />
        <line x1="92" y1="34" x2="92" y2="39" />
        <line x1="26" y1="64" x2="32" y2="64" />
        <line x1="96" y1="64" x2="102" y2="64" />
      </g>
      {/* Subtle geometric corner notches */}
      <path
        d="M26 42V34H34M94 34H102V42M102 86V94H94M34 94H26V86"
        stroke="#B8E7FF"
        strokeWidth="1.4"
        opacity="0.7"
      />
    </svg>
  );
}

/**
 * Five Domain geometric marks (I01):
 * - works: 书页阶梯 (stepped book-folio plates)
 * - knowledge: 索引切角 (chamfered index card)
 * - creation: 折稿形 (folded manuscript sheet)
 * - intelligence: 序列刻口 (sequenced notched plates)
 * - experience: 错位双框 (offset double frame)
 */
export function DomainIcon({
  domain,
  size = 20,
  ...props
}: IconProps & { domain: SpatialDomainId }) {
  switch (domain) {
    case 'works':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          {...props}
        >
          <path d="M4 6.5H15V19.5H4V6.5Z" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8 4.5H19V17.5" stroke="currentColor" strokeWidth="1.5" opacity="0.72" />
          <path d="M12 2.5H21V14.5" stroke="currentColor" strokeWidth="1.3" opacity="0.45" />
          <line x1="7" y1="10.5" x2="12" y2="10.5" stroke="currentColor" strokeWidth="1.4" />
          <line x1="7" y1="14" x2="11" y2="14" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      );
    case 'knowledge':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          {...props}
        >
          <path d="M4 5.5H15.5L20 10V19.5H4V5.5Z" stroke="currentColor" strokeWidth="1.6" />
          <path d="M15.5 5.5V10H20" stroke="currentColor" strokeWidth="1.4" />
          <line x1="7.5" y1="10.5" x2="12.5" y2="10.5" stroke="currentColor" strokeWidth="1.4" />
          <line x1="7.5" y1="14" x2="16.5" y2="14" stroke="currentColor" strokeWidth="1.4" />
          <line
            x1="7.5"
            y1="17"
            x2="13.5"
            y2="17"
            stroke="currentColor"
            strokeWidth="1.4"
            opacity="0.7"
          />
        </svg>
      );
    case 'creation':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          {...props}
        >
          <path d="M4.5 4.5L13 6.5V19.5L4.5 17.5V4.5Z" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13 6.5L19.5 4.5V17.5L13 19.5" stroke="currentColor" strokeWidth="1.6" />
          <line x1="7.5" y1="9.5" x2="10.5" y2="10.2" stroke="currentColor" strokeWidth="1.3" />
          <line x1="7.5" y1="13" x2="10.5" y2="13.7" stroke="currentColor" strokeWidth="1.3" />
          <line
            x1="15.5"
            y1="10"
            x2="17.5"
            y2="9.4"
            stroke="currentColor"
            strokeWidth="1.3"
            opacity="0.75"
          />
        </svg>
      );
    case 'intelligence':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          {...props}
        >
          <path
            d="M4 6H20V9.5H17.5V12H20V18H4V14.5H6.5V12H4V6Z"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <line x1="9" y1="9.5" x2="14.5" y2="9.5" stroke="currentColor" strokeWidth="1.4" />
          <line x1="9.5" y1="14.5" x2="15.5" y2="14.5" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="16.5" cy="6" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'experience':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          {...props}
        >
          <rect x="4" y="4.5" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.6" />
          <rect
            x="7.5"
            y="7.5"
            width="12.5"
            height="12.5"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.78"
          />
          <line x1="7.5" y1="11" x2="13" y2="11" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );
  }
}

export function SidebarToggleIcon({
  collapsed,
  size = 16,
  ...props
}: IconProps & { collapsed: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <line x1="5.75" y1="2.25" x2="5.75" y2="13.75" stroke="currentColor" strokeWidth="1.3" />
      {collapsed ? (
        <path
          d="M8.5 6L10.5 8L8.5 10"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M10.5 6L8.5 8L10.5 10"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function CompassIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
      <polygon points="8,3.8 9.6,8 8,12.2 6.4,8" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export function SearchIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <line
        x1="10.4"
        y1="10.4"
        x2="13.8"
        y2="13.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
