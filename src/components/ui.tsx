// Общие элементы интерфейса: иконки, переключатель, сегменты, флаг, график.
import { motion, AnimatePresence } from 'framer-motion';
import { useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import * as Flags from 'country-flag-icons/react/3x2';
import type { Toast } from '../store';
import { countryCode } from '../util';

const ICONS: Record<string, ReactNode> = {
  home: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="5" r="2.5" />
      <path d="M8.5 19H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5" />
    </>
  ),
  apps: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </>
  ),
  cloud: <path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18z" />,
  activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  power: (
    <>
      <path d="M12 3v8" />
      <path d="M6.3 6.8a8 8 0 1 0 11.4 0" />
    </>
  ),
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
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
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
