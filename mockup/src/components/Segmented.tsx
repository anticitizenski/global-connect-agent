import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Tahtasi's SegmentedControl (src/design-system/SegmentedControl.tsx): one white thumb slides between options,
 * so switching reads as one object moving. Measured, not assumed (ResizeObserver); radio semantics; arrow keys,
 * Home and End move the selection and only the selected option is a tab stop. 10 / 7 px radii are a concentric pair.
 */
export function Segmented<T extends string>({ label, options, value, onChange, size = 'md', className }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const btns = useRef(new Map<T, HTMLButtonElement>());
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const tabStop = options.some((o) => o.value === value) ? value : options[0]?.value;

  useLayoutEffect(() => {
    const measure = () => {
      const b = btns.current.get(value);
      if (b) setThumb({ left: b.offsetLeft, width: b.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (wrap.current) ro.observe(wrap.current);
    btns.current.forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [value, options]);

  const onKey = (e: React.KeyboardEvent, cur: T) => {
    const k = e.key;
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(k)) return;
    e.preventDefault();
    const i = Math.max(0, options.findIndex((o) => o.value === cur));
    const step = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : -1;
    const next = options[k === 'Home' ? 0 : k === 'End' ? options.length - 1 : (i + step + options.length) % options.length];
    onChange(next.value);
    btns.current.get(next.value)?.focus();
  };

  return (
    <div className={`seg seg-${size}${className ? ' ' + className : ''}`} role="radiogroup" aria-label={label} ref={wrap}>
      {thumb && <span className="seg-thumb" style={{ transform: `translateX(${thumb.left - 3}px)`, width: thumb.width }} aria-hidden />}
      {options.map((o) => (
        <button
          key={o.value}
          ref={(el) => { if (el) btns.current.set(o.value, el); else btns.current.delete(o.value); }}
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === tabStop ? 0 : -1}
          className="seg-opt"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
