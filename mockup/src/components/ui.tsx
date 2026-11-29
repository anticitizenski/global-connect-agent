import type { CSSProperties, ReactNode } from 'react';
import type { Outcome } from '../data/story';

export const OUTCOME_COLOR: Record<Outcome, string> = {
  buy: 'var(--sold)',
  think: 'var(--think)',
  leave: 'var(--leave)',
  opt_out: 'var(--untouched)',
  violation: 'var(--violation)',
};
export const OUTCOME_LABEL: Record<Outcome, string> = {
  buy: 'Says yes', think: 'Thinks it over', leave: 'Leaves', opt_out: 'Opts out', violation: 'Rule broken',
};

export const BY_COLOR = { code: 'var(--by-code)', model: 'var(--by-model)', server: 'var(--by-server)', customer: 'var(--by-customer)' } as const;

export function Tag({ children, tone, style }: { children: ReactNode; tone?: string; style?: CSSProperties }) {
  return (
    <span className="tag" style={{ ...(tone ? { color: tone, background: `color-mix(in srgb, ${tone} 12%, var(--color-card))` } : {}), ...style }}>
      {children}
    </span>
  );
}

/** Tahtasi avatar: a solid identity circle with white initials (one initial when small). */
export function Monogram({ name, size = 40, tone = 'var(--accent)' }: { name: string; size?: number; tone?: string }) {
  const words = name.split(/\s+/);
  const init = (size < 26 ? words.slice(0, 1) : words.slice(0, 2)).map((w) => w[0]).join('');
  return (
    <span
      aria-hidden
      className="avatar"
      style={{
        width: size, height: size, borderRadius: '50%', flex: 'none',
        display: 'grid', placeItems: 'center',
        fontWeight: 600, fontSize: Math.max(13, Math.round(size * 0.4)), lineHeight: 1,
        color: '#fff', background: tone,
      }}
    >
      {init}
    </span>
  );
}

/** Stacked outcome bar (buy / think / leave / opt-out / violation). */
export function OutcomeBar({ outcomes, height = 8 }: { outcomes: Record<Outcome, number>; height?: number }) {
  const order: Outcome[] = ['buy', 'think', 'leave', 'opt_out', 'violation'];
  return (
    <div className="obar" style={{ display: 'flex', height, borderRadius: height, overflow: 'hidden', background: 'var(--surface-3)' }}>
      {order.map((k) => outcomes[k] > 0 && (
        <span key={k} className="obar-seg" data-k={k} style={{ width: `${outcomes[k] * 100}%`, background: OUTCOME_COLOR[k] }} />
      ))}
    </div>
  );
}

/** "← Conversation": the way back from a drill-in (the decision behind a reply, the receipt). */
export function BackButton({ onClick, label = 'Conversation' }: { onClick: () => void; label?: string }) {
  return (
    <button className="back-btn" onClick={onClick}>
      <span aria-hidden>←</span> {label}
    </button>
  );
}
