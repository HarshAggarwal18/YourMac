import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSettings } from '../system/settings';
import { pcLabel } from '../system/shortcuts';
import { useSurfaceWindow } from '../system/surface';
import type { MenuItem } from '../system/types';
import './menu.css';

type Item = Extract<MenuItem, { label: string }>;

interface MenuProps {
  items: MenuItem[];
  x: number;
  y: number;
  onClose: () => void;
  /** Called on ArrowLeft/Right at the top level (menu bar navigation). */
  onNavigate?: (dir: -1 | 1) => void;
  /** Width of the opener, so submenus can flip to the other side. */
  minWidth?: number;
  className?: string;
  /** Keyboard focus starts on the first item. */
  autoFocus?: boolean;
  level?: number;
}

function Shortcut({ value }: { value: string }) {
  const pc = useSettings((s) => s.pcKeyLabels);
  if (pc) return <span className="menu-shortcut">{pcLabel(value)}</span>;
  // Keep the modifiers and the key apart so they align like system menus.
  const m = value.match(/^([⌃⌥⇧⌘]*)(.*)$/)!;
  return (
    <span className="menu-shortcut" title={pcLabel(value)}>
      <span className="mods">{m[1]}</span>
      <span className="key">{m[2] === 'Space' ? 'Space' : m[2]}</span>
    </span>
  );
}

export function Menu({ items, x, y, onClose, onNavigate, minWidth, className, autoFocus, level = 0 }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [active, setActive] = useState<number>(autoFocus ? firstEnabled(items) : -1);
  const [openSub, setOpenSub] = useState<number>(-1);
  const subTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opened = useRef(performance.now());
  const win = useSurfaceWindow();
  const visible = items.filter((it) => !('label' in it) || !it.hidden);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + r.width > win.innerWidth - 4) nx = level > 0 ? x - r.width - (minWidth ?? 0) : win.innerWidth - r.width - 4;
    if (ny + r.height > win.innerHeight - 4) ny = Math.max(28, win.innerHeight - r.height - 4);
    setPos({ x: Math.max(4, nx), y: ny });
  }, [x, y, level, minWidth, win]);

  useEffect(() => {
    if (level > 0) return;
    const onKey = (e: KeyboardEvent) => {
      const list = visible;
      const move = (dir: 1 | -1) => {
        setActive((cur) => {
          let i = cur;
          for (let n = 0; n < list.length; n++) {
            i = (i + dir + list.length) % list.length;
            const it = list[i];
            if ('label' in it && !it.disabled) return i;
          }
          return cur;
        });
      };
      if (e.key === 'ArrowDown') move(1);
      else if (e.key === 'ArrowUp') move(-1);
      else if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') {
        const it = list[active];
        if (it && 'label' in it && it.submenu) setOpenSub(active);
        else onNavigate?.(1);
      } else if (e.key === 'ArrowLeft') {
        if (openSub >= 0) setOpenSub(-1);
        else onNavigate?.(-1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        const it = list[active];
        if (it && 'label' in it && !it.disabled) {
          if (it.submenu) setOpenSub(active);
          else {
            onClose();
            it.action?.();
          }
        }
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    win.addEventListener('keydown', onKey, true);
    return () => win.removeEventListener('keydown', onKey, true);
  });

  const choose = (it: Item) => {
    if (it.disabled || it.submenu) return;
    // A release right after the menu opened belongs to the click that opened it.
    if (performance.now() - opened.current < 180) return;
    onClose();
    it.action?.();
  };

  const hover = (i: number, it: MenuItem) => {
    setActive(i);
    if (subTimer.current) clearTimeout(subTimer.current);
    const hasSub = 'label' in it && it.submenu && !it.disabled;
    subTimer.current = setTimeout(() => setOpenSub(hasSub ? i : -1), hasSub ? 90 : 160);
  };

  const anyChecked = visible.some((it) => 'label' in it && (it.checked !== undefined || it.icon));

  return (
    <div
      ref={ref}
      className={`menu ${className ?? ''}`}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {visible.map((it, i) => {
        if ('separator' in it) return <div key={i} className="menu-sep" role="separator" />;
        const isActive = i === active && !it.disabled;
        return (
          <div
            key={i}
            role="menuitem"
            aria-disabled={it.disabled || undefined}
            className={`menu-item${isActive ? ' active' : ''}${it.disabled ? ' disabled' : ''}${openSub === i ? ' sub-open' : ''}`}
            onMouseEnter={() => hover(i, it)}
            onMouseLeave={() => openSub !== i && setActive(-1)}
            onMouseUp={() => choose(it)}
            data-label={it.label}
          >
            {anyChecked && <span className="menu-check">{it.checked ? '✓' : it.icon ?? ''}</span>}
            <span className="menu-label">{it.label}</span>
            {it.shortcut && <Shortcut value={it.shortcut} />}
            {it.submenu && <span className="menu-arrow">›</span>}
            {it.submenu && openSub === i && (
              <SubMenu items={it.submenu} parent={ref} index={i} onClose={onClose} level={level + 1} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function SubMenu({
  items,
  parent,
  index,
  onClose,
  level,
}: {
  items: MenuItem[];
  parent: React.RefObject<HTMLDivElement | null>;
  index: number;
  onClose: () => void;
  level: number;
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const row = parent.current?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"], :scope > [role="separator"]')[index];
    const box = parent.current?.getBoundingClientRect();
    if (row && box) {
      const r = row.getBoundingClientRect();
      setAnchor({ x: box.right - 3, y: r.top - 5, w: box.width });
    }
  }, [parent, index]);
  if (!anchor) return null;
  return <Menu items={items} x={anchor.x} y={anchor.y} onClose={onClose} level={level} minWidth={anchor.w - 6} />;
}

function firstEnabled(items: MenuItem[]): number {
  return items.findIndex((it) => 'label' in it && !it.disabled && !it.hidden);
}
