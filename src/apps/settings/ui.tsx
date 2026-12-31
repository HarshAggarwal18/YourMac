import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

/** A rounded group of rows, like the boxes in System Settings. */
export function Group({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="st-group-wrap">
      {title && <h3 className="st-group-title">{title}</h3>}
      <div className="st-group">{children}</div>
      {footer && <p className="st-footer">{footer}</p>}
    </section>
  );
}

export function Row({ label, sub, children, icon }: { label: ReactNode; sub?: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="st-row">
      {icon && <span className="st-row-icon">{icon}</span>}
      <div className="st-row-label">
        <div>{label}</div>
        {sub && <div className="st-row-sub">{sub}</div>}
      </div>
      {children !== undefined && <div className="st-row-control">{children}</div>}
    </div>
  );
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <button role="switch" aria-checked={value} aria-label={label} className={`switch${value ? ' on' : ''}`} onClick={() => onChange(!value)} />;
}

export function Select<T extends string | number>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label?: string }) {
  return (
    <label className="st-select">
      <select
        aria-label={label}
        value={String(value)}
        onChange={(e) => {
          const hit = options.find(([v]) => String(v) === e.target.value);
          if (hit) onChange(hit[0]);
        }}
      >
        {options.map(([v, l]) => (
          <option key={String(v)} value={String(v)}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDown size={11} strokeWidth={2.5} />
    </label>
  );
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  left,
  right,
  label,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  left?: ReactNode;
  right?: ReactNode;
  label?: string;
}) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="st-slider">
      {left && <span className="st-slider-end">{left}</span>}
      <input
        type="range"
        className="slider"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--fill': `${fill}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {right && <span className="st-slider-end">{right}</span>}
    </div>
  );
}

export function PaneIcon({ color, children, size = 20 }: { color: string; children: ReactNode; size?: number }) {
  return (
    <span className="st-pane-icon" style={{ background: color, width: size, height: size, borderRadius: size * 0.26 }}>
      {children}
    </span>
  );
}
