// Общие элементы интерфейса: иконки, переключатель, сегменты, флаг, график.
import { motion, AnimatePresence } from 'framer-motion';
import { useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import * as Flags from 'country-flag-icons/react/3x2';
import type { Toast } from '../store';
import { countryCode } from '../util';

const ICONS: Record<string, ReactNode> = {
  home: <>
    <path className="tint" d="M3 10.6q0-1 .9-1.7l6.6-5.3q1.5-1.2 3 0l6.6 5.3q.9.7.9 1.7V18a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" />
    <path className="detail" d="M9 16.8h6" />
  </>,
  globe: <>
    <circle className="tint" cx="12" cy="12" r="9.3" />
    <ellipse className="detail" cx="12" cy="12" rx="4" ry="9.3" />
    <path d="M3 12h18" />
  </>,
  route: <>
    <circle className="tint" cx="5.5" cy="19" r="2.6" />
    <circle className="tint" cx="18.5" cy="5" r="2.6" />
    <path className="trace" pathLength="1" d="M8.1 19h8.4a3.5 3.5 0 0 0 0-7h-9a3.5 3.5 0 0 1 0-7h8.4" />
  </>,
  apps: <>
    <rect className="tint" x="3" y="3" width="7" height="7" rx="2.2" />
    <rect className="detail tint" x="14" y="3" width="7" height="7" rx="2.2" />
    <rect x="3" y="14" width="7" height="7" rx="2.2" />
    <rect className="tint" x="14" y="14" width="7" height="7" rx="2.2" />
  </>,
  cloud: <>
    <path className="tint" d="M6.7 19a4.8 4.8 0 0 1-.9-9.5 6.4 6.4 0 0 1 12.5-.3 5 5 0 0 1-.8 9.8Z" />
    <path className="detail" d="M9 12.6l2 2 4-4.3" />
  </>,
  activity: <path className="trace" pathLength="1" d="M2 12h4l3.4-8 5.1 16 3.3-8H22" />,
  settings: <>
    <path className="tint" d="m10 3 4 0 .7 2.2 1.8.8 2.1-1 2.2 3.6-1.7 1.7v3.4l1.7 1.7-2.2 3.6-2.1-1-1.8.8L14 21h-4l-.7-2.2-1.8-.8-2.1 1-2.2-3.6 1.7-1.7v-3.4L3.2 8.6 5.4 5l2.1 1 1.8-.8Z" />
    <circle className="detail" cx="12" cy="12" r="3.1" />
  </>,
  power: (
    <>
      <path d="M12 3v8" />
      <path d="M6.3 6.8a8 8 0 1 0 11.4 0" />
    </>
  ),
  play: <path d="M7 5.2Q7 3.5 8.5 4.4l11 6.7q1.4.9 0 1.8l-11 6.7Q7 20.5 7 18.8Z" fill="currentColor" fillOpacity=".2" />,
  arrow: <path d="M3 12h17m-7-7 7 7-7 7" />,
  transfer: <path d="M12 3v17m-7-7 7 7 7-7M5 4h14" />,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  check: <path d="m5 12 5 5L20 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <path d="M20 11a8 8 0 0 0-14.9-4M4 4v4h4M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  shield: <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  warning: <path d="M12 3 2 20h20zM12 10v4M12 17h.01" />,
};

export function Icon({ name, size = 18, className }: { name: keyof typeof ICONS | string; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" data-icon={name} className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      {ICONS[name]}
    </svg>
  );
}

export function Toggle({ on, onChange, disabled, label }: { label?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button aria-label={label} className={`toggle ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} aria-pressed={on}>
      <motion.span className="knob" layout transition={{ type: 'spring', stiffness: 600, damping: 32 }} />
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  accentValue,
  allowReselect,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean; title?: string }[];
  onChange: (v: T) => unknown;
  allowReselect?: boolean;
  size?: 'sm' | 'md';
  accentValue?: T;
}) {
  const [pending, setPending] = useState<T | null>(null);
  const latest = useRef<T | null>(null);
  const request = useRef<Promise<unknown> | null>(null);
  const selected = pending ?? value;
  async function select(next: T, button: HTMLButtonElement) {
    if (latest.current === next || (!allowReselect && latest.current === null && next === value)) return;
    // Capture only the clicked control, before React moves the thumb.
    const from = button.parentElement?.querySelector<HTMLButtonElement>('button.active');
    if (from && from !== button && button.offsetWidth) {
      button.style.setProperty('--slide-x', (from.offsetLeft - button.offsetLeft) + 'px');
      button.style.setProperty('--slide-scale', String(from.offsetWidth / button.offsetWidth));
    } else {
      button.style.removeProperty('--slide-x');
      button.style.removeProperty('--slide-scale');
    }
    const result = onChange(next);
    if (!(result instanceof Promise)) return;
    request.current = result;
    latest.current = next;
    setPending(next);
    try {
      await result;
    } finally {
      if (latest.current === next && request.current === result) {
        request.current = null;
        latest.current = null;
        setPending(null);
      }
    }
  }
  return (
    <div aria-busy={pending !== null} className={`segmented ${size}`} title={options.find((option) => option.disabled)?.title}>
      {options.map((o) => (
        <button key={o.value} className={o.value === selected ? 'active' : ''} disabled={o.disabled} aria-pressed={o.value === selected}
          data-pending={pending === o.value || undefined} title={o.title}
          style={o.disabled ? { opacity: 0.45 } : undefined} onClick={(event) => void select(o.value, event.currentTarget)}>
          {o.value === selected && (
            <span className={`thumb ${o.value === accentValue ? 'accent' : ''}`} />
          )}
          <span className="label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Флаг страны узла: SVG (Windows не рисует эмодзи-флаги), без страны — буквенный значок. */
export function Flag({ name, code, active, size = 'md' }: { name?: string; code?: string; active?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  const cc = (code || countryCode(name || '')).replace('UK', 'GB');
  const Svg = (Flags as Record<string, ComponentType<{ title?: string; className?: string }>>)[cc];
  if (!Svg) return <span className={`flag ${active ? 'active' : ''}`}>{cc === '··' ? '?' : cc}</span>;
  return (
    <span className={`flag-icon ${size} ${active ? 'active' : ''}`} title={cc}>
      <Svg />
    </span>
  );
}

/** Плавный график двух серий (загрузка/отдача) по последним точкам. */
export function Sparkline({ down, up, height = 56 }: { down: number[]; up: number[]; height?: number }) {
  const w = 600;
  const max = Math.max(1, ...down, ...up) * 1.15;
  const pts = (arr: number[]) =>
    arr.map((v, i) => `${((i / Math.max(1, arr.length - 1)) * w).toFixed(1)},${(height - (v / max) * (height - 4) - 2).toFixed(1)}`).join(' L');
  const area = down.length > 1 ? `M0,${height} L${pts(down)} L${w},${height} Z` : '';
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ height }}>
      {area && <path d={area} className="spark-area" />}
      {down.length > 1 && <path d={`M${pts(down)}`} className="spark-down" />}
      {up.length > 1 && <path d={`M${pts(up)}`} className="spark-up" />}
    </svg>
  );
}

export function Card({ children, className = '', delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  return (
    <div className={`card rise ${className}`} style={{ animationDelay: `${delay}s` }}>
      {children}
    </div>
  );
}

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * Плавное раскрытие и скрытие блока по высоте. Анимируется сама высота, а не масштаб,
 * поэтому содержимое не сплющивается, а соседние элементы сдвигаются без рывка.
 */
export function Collapse({ open, children, className = '' }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className={`collapse ${className}`}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1, transition: { height: { duration: 0.28, ease: EASE }, opacity: { duration: 0.2, delay: 0.05 } } }}
          exit={{ height: 0, opacity: 0, transition: { height: { duration: 0.24, ease: EASE }, opacity: { duration: 0.14 } } }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// Появление списков делает CSS (.stagger > * в styles.css); варианты оставлены пустыми,
// чтобы содержимое никогда не зависло невидимым.
export const listVariants = { hidden: {}, show: {} };
export const itemVariants = { hidden: {}, show: {} };

const noticeIcons = { error: 'warning', info: 'power', success: 'check', update: 'refresh' };
const noticeTitles = { error: 'Ошибка', info: 'Halo VPN', success: 'Готово', update: 'Обновление' };

export function Toasts({ items, onClose }: { items: Toast[]; onClose: (id: number) => void }) {
  return (
    <div className="toasts">
      <AnimatePresence>
        {items.map((t) => (
          <motion.div
            key={t.id}
            className={`toast toast-${t.kind}`}
            role={t.kind === 'error' ? 'alert' : 'status'}
            layout="position"
            initial={{ opacity: 0, x: 40, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1, transition: { type: 'spring', stiffness: 400, damping: 30 } }}
            exit={{ opacity: 0, x: 40, scale: 0.96, transition: { duration: 0.18, ease: 'easeIn' } }}
          >
            <span className="toast-icon"><Icon name={noticeIcons[t.kind]} size={18} /></span>
            <div className="toast-copy">
              <strong>{t.title && t.title !== 'Halo VPN' ? t.title : noticeTitles[t.kind]}</strong>
              <span>{t.message}</span>
            </div>
            {t.action && (
              <button className="btn btn-accent sm" onClick={() => { onClose(t.id); t.action?.run(); }}>
                {t.action.label}
              </button>
            )}
            <button className="icon-btn" aria-label="Закрыть уведомление" onClick={() => onClose(t.id)}>
              <Icon name="x" size={14} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export function PingSlider({ label, value, disabled, onSave }: {
  label: string;
  value: number;
  disabled?: boolean;
  onSave: (ms: number) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const ms = draft ?? value;
  async function commit(input: HTMLInputElement) {
    const next = input.valueAsNumber;
    if (pending.current) return;
    if (next === value) { setDraft(null); return; }
    pending.current = true;
    setSaving(true);
    try { await onSave(next); }
    finally {
      pending.current = false;
      setSaving(false);
      setDraft(null);
    }
  }
  return (
    <label className="ping-slider">
      <span className="row-between"><b>{label}</b><span className="mono accent">{ms} мс</span></span>
      <input type="range" style={{ '--ping-fill': (ms / 5) + '%' } as CSSProperties} min="0" max="500" step="10" value={ms} disabled={disabled || saving}
        aria-label={label} aria-valuetext={ms + ' мс'}
        onChange={(e) => setDraft(e.currentTarget.valueAsNumber)}
        onPointerUp={(e) => void commit(e.currentTarget)}
        onKeyUp={(e) => void commit(e.currentTarget)}
        onPointerCancel={() => setDraft(null)}
        onBlur={(e) => void commit(e.currentTarget)} />
      <span className="ping-scale" aria-hidden="true">{[0, 100, 200, 300, 400, 500].map((n) => <span key={n}>{n}</span>)}</span>
      <span className="muted">Halo сменит сервер, если пинг другого узла ниже более чем на {ms} мс.</span>
    </label>
  );
}
