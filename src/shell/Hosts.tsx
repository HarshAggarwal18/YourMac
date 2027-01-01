import { useEffect, useRef } from 'react';
import { appFor } from '../apps/registry';
import { AppIcon } from '../icons/AppIcon';
import { useSettings } from '../system/settings';
import { sys, useSystem } from '../system/store';
import { fromScreen, useSurfaceWindow } from '../system/surface';
import { Menu } from './Menu';
import './hosts.css';

/** The open context menu. Its position is a screen point (see system/surface). */
export function ContextMenuHost() {
  const menu = useSystem((s) => s.contextMenu);
  const win = useSurfaceWindow();
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.menu')) sys().closeContextMenu();
    };
    const t = setTimeout(() => win.addEventListener('pointerdown', close, true), 0);
    return () => {
      clearTimeout(t);
      win.removeEventListener('pointerdown', close, true);
    };
  }, [menu, win]);
  if (!menu) return null;
  const p = fromScreen(win, menu.x, menu.y);
  return <Menu key={`${menu.x},${menu.y}`} items={menu.items} x={p.x} y={p.y} onClose={() => sys().closeContextMenu()} className="context-menu" autoFocus={false} />;
}

/** Modal alert in the style of a system dialog: icon, bold title, stacked buttons. */
export function AlertHost() {
  const alert = useSystem((s) => s.alert);
  const ref = useRef<HTMLDivElement>(null);
  const win = useSurfaceWindow();
  useEffect(() => {
    if (!alert) return;
    ref.current?.querySelector<HTMLButtonElement>('.alert-btn.primary')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const cancel = alert.buttons.find((b) => !b.primary);
        sys().showAlert(null);
        if (cancel && alert.buttons.length > 1) cancel.action?.();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const primary = alert.buttons.find((b) => b.primary) ?? alert.buttons[0];
        sys().showAlert(null);
        primary.action?.();
      }
    };
    win.addEventListener('keydown', onKey, true);
    return () => win.removeEventListener('keydown', onKey, true);
  }, [alert, win]);
  if (!alert) return null;
  const stacked = alert.buttons.length > 2;
  return (
    <div className="alert-backdrop" onPointerDown={(e) => e.stopPropagation()}>
      <div ref={ref} className="alert" role="alertdialog" aria-label={alert.title}>
        <AppIcon id={alert.appId ?? 'about'} size={64} />
        <div className="alert-title">{alert.title}</div>
        {alert.message && <div className="alert-message">{alert.message}</div>}
        <div className={`alert-buttons${stacked ? ' stacked' : ''}`}>
          {alert.buttons.map((b) => (
            <button
              key={b.label}
              className={`alert-btn${b.primary ? ' primary' : ''}${b.destructive ? ' destructive' : ''}`}
              onClick={() => {
                sys().showAlert(null);
                b.action?.();
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function relTime(t: number) {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
export { relTime };

export function Toasts() {
  const toasts = useSystem((s) => s.toasts);
  const notices = useSystem((s) => s.notices);
  const focusMode = useSettings((s) => s.focusMode);
  useEffect(() => {
    if (!toasts.length) return;
    const timers = toasts.map((id) => setTimeout(() => sys().dismissToast(id), 5200));
    return () => timers.forEach(clearTimeout);
  }, [toasts]);
  if (focusMode) return null;
  return (
    <div className="toasts">
      {toasts.map((id) => {
        const n = notices.find((x) => x.id === id);
        if (!n) return null;
        return (
          <div
            key={id}
            className="toast"
            role="status"
            onClick={() => {
              sys().dismissToast(id);
              n.action?.();
            }}
          >
            <button
              className="toast-close"
              aria-label="Dismiss"
              onClick={(e) => {
                e.stopPropagation();
                sys().dismissToast(id);
              }}
            >
              ×
            </button>
            <AppIcon id={n.appId} size={34} />
            <div className="toast-body">
              <div className="toast-head">
                <span className="toast-title">{n.title}</span>
                <span className="toast-time">{relTime(n.time)}</span>
              </div>
              {n.body && <div className="toast-text">{n.body}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Brightness and Night Shift, applied as screen-wide filters. */
export function ScreenFilter() {
  const brightness = useSettings((s) => s.brightness);
  const night = useSettings((s) => s.nightShift);
  return (
    <>
      {brightness < 1 && <div className="screen-filter" style={{ background: `rgba(0,0,0,${(1 - brightness) * 0.85})` }} />}
      {night && <div className="screen-filter" style={{ background: 'rgba(255, 140, 30, 0.13)', mixBlendMode: 'multiply' }} />}
    </>
  );
}

export function ForceQuit() {
  const open = useSystem((s) => s.overlay === 'forcequit');
  const windows = useSystem((s) => s.windows);
  const running = [...new Set(Object.values(windows).filter((w) => w.phase !== 'closing').map((w) => w.appId))];
  const selected = useRef<string | null>(null);
  if (!open) return null;
  return (
    <div className="alert-backdrop clear" onPointerDown={() => sys().setOverlay(null)}>
      <div className="forcequit" onPointerDown={(e) => e.stopPropagation()}>
        <div className="fq-title">Force Quit Applications</div>
        <div className="fq-hint">If an app doesn’t respond for a while, select its name and click Force Quit.</div>
        <div className="fq-list">
          {['finder', ...running.filter((a) => a !== 'finder')].map((a) => (
            <label key={a} className="fq-row">
              <input type="radio" name="fq" defaultChecked={a === 'finder'} onChange={() => (selected.current = a)} />
              <AppIcon id={a} size={20} />
              <span>{appFor(a)?.name}</span>
            </label>
          ))}
        </div>
        <div className="fq-actions">
          <span className="muted">You can open this window by pressing ⌥⌘⎋ (Ctrl+Alt+Esc).</span>
          <button
            className="btn primary"
            onClick={() => {
              const a = selected.current ?? 'finder';
              if (a === 'finder') {
                Object.values(sys().windows)
                  .filter((w) => w.appId === 'finder')
                  .forEach((w) => sys().remove(w.id));
              } else Object.values(sys().windows).filter((w) => w.appId === a).forEach((w) => sys().remove(w.id));
              sys().setOverlay(null);
            }}
          >
            {selected.current === 'finder' || !selected.current ? 'Relaunch' : 'Force Quit'}
          </button>
        </div>
      </div>
    </div>
  );
}
