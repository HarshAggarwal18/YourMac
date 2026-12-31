import { useEffect, useMemo, useRef, useState } from 'react';
import { appFor } from '../apps/registry';
import { Logo } from '../icons/AppIcon';
import { formatClock, useBattery, useOnline } from '../system/hooks';
import { menuBarFor } from '../system/menus';
import { power } from '../system/power';
import { useSettings } from '../system/settings';
import { activeAppId, sys, useSystem } from '../system/store';
import type { MenuDef } from '../system/types';
import { wallpaperById } from '../system/wallpapers';
import { Menu } from './Menu';
import { useShell } from './shellState';
import { BatteryGlyph, ControlCenterGlyph, FocusGlyph, SearchGlyph, WifiGlyph } from './StatusIcons';
import { useNow } from './useScreen';
import './menubar.css';

function systemMenu(): MenuDef {
  const name = useSettings.getState().userName;
  const s = sys();
  return {
    title: 'system',
    items: [
      { label: 'About This Mac', action: () => s.launch('about') },
      { separator: true },
      { label: 'System Settings…', action: () => s.launch('settings') },
      { separator: true },
      { label: 'Force Quit…', shortcut: '⌥⌘⎋', action: () => s.setOverlay('forcequit') },
      { separator: true },
      { label: 'Sleep', action: () => power.sleep() },
      { label: 'Restart…', action: () => power.confirm('restart') },
      { label: 'Shut Down…', action: () => power.confirm('shutdown') },
      { separator: true },
      { label: 'Lock Screen', shortcut: '⌃⌘Q', action: () => power.lock() },
      { label: `Log Out ${name}…`, shortcut: '⇧⌘Q', action: () => power.confirm('logout') },
    ],
  };
}

export function MenuBar() {
  const focusedId = useSystem((s) => s.focusedId);
  const windows = useSystem((s) => s.windows);
  const appMenus = useSystem((s) => (s.focusedId ? s.menus[s.focusedId] : undefined));
  const overlay = useSystem((s) => s.overlay);
  const fullscreen = useSystem((s) => !!s.spaces.find((sp) => sp.id === s.currentSpace)?.fullscreenWindow);
  const wallpaper = useSettings((s) => s.wallpaper);
  const focusMode = useSettings((s) => s.focusMode);
  const clock24h = useSettings((s) => s.clock24h);
  const showSeconds = useSettings((s) => s.showSeconds);
  const showDate = useSettings((s) => s.showDate);
  const showPercent = useSettings((s) => s.showBatteryPercent);
  const revealed = useShell((s) => s.menubarRevealed);
  const battery = useBattery();
  const online = useOnline();
  const now = useNow(showSeconds ? 1000 : 1000);
  const [open, setOpen] = useState<number | null>(null);
  const titleRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const appId = activeAppId({ focusedId, windows });
  // Rebuild the menus whenever the focused app's state changes.
  const menus = useMemo(
    () => [systemMenu(), ...menuBarFor(appId, focusedId, appMenus)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appId, focusedId, appMenus, windows, open],
  );

  useEffect(() => {
    if (open === null) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.menu, .menubar-title')) setOpen(null);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);

  useEffect(() => setOpen(null), [appId]);

  // Full-screen windows hide the menu bar until the pointer reaches the top.
  useEffect(() => {
    if (!fullscreen) {
      useShell.getState().set({ menubarRevealed: false });
      return;
    }
    const onMove = (e: PointerEvent) => {
      const r = useShell.getState().menubarRevealed;
      if (!r && e.clientY <= 2) useShell.getState().set({ menubarRevealed: true });
      else if (r && e.clientY > 40 && open === null) useShell.getState().set({ menubarRevealed: false });
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [fullscreen, open]);

  const darkTop = wallpaperById(wallpaper).darkTop;
  const hidden = (fullscreen && !revealed && open === null) || overlay === 'launchpad' || overlay === 'mission';

  const openAt = (i: number) => {
    const el = titleRefs.current[i];
    if (!el) return;
    setOpen(i);
  };
  const anchor = (i: number) => {
    const el = titleRefs.current[i];
    const r = el?.getBoundingClientRect();
    return { x: r ? r.left : 0, y: 24 };
  };

  return (
    <div
      className={`menubar${darkTop && !fullscreen ? ' on-dark' : ''}${fullscreen ? ' solid' : ''}${hidden ? ' hidden' : ''}`}
      data-testid="menubar"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="menubar-left">
        {menus.map((m, i) => (
          <button
            key={m.title + i}
            ref={(el) => {
              titleRefs.current[i] = el;
            }}
            className={`menubar-title${i === 0 ? ' logo' : ''}${i === 1 ? ' app-name' : ''}${open === i ? ' open' : ''}`}
            onPointerDown={(e) => {
              e.preventDefault();
              setOpen(open === i ? null : i);
            }}
            onPointerEnter={() => open !== null && open !== i && openAt(i)}
          >
            {i === 0 ? <Logo size={15} /> : m.title}
          </button>
        ))}
      </div>
      <div className="menubar-right">
        {focusMode && (
          <button className="menubar-status" title="Do Not Disturb" onClick={() => sys().toggleOverlay('control')}>
            <FocusGlyph />
          </button>
        )}
        {battery?.present && (
          <button className="menubar-status battery" title={`${Math.round(battery.level * 100)}%${battery.charging ? ', charging' : ''}`}>
            {showPercent && <span className="pct">{Math.round(battery.level * 100)}%</span>}
            <BatteryGlyph level={battery.level} charging={battery.charging} />
          </button>
        )}
        <button className="menubar-status" title={online ? 'Connected' : 'Not connected'} onClick={() => sys().launch('settings', { pane: 'network' })}>
          <WifiGlyph off={!online} />
        </button>
        <button className="menubar-status" title="Spotlight" data-testid="spotlight-button" onClick={() => sys().toggleOverlay('spotlight')}>
          <SearchGlyph />
        </button>
        <button
          className={`menubar-status${overlay === 'control' ? ' open' : ''}`}
          title="Control Center"
          data-testid="control-center-button"
          onClick={() => sys().toggleOverlay('control')}
        >
          <ControlCenterGlyph />
        </button>
        <button
          className={`menubar-status clock${overlay === 'notifications' ? ' open' : ''}`}
          data-testid="clock"
          onClick={() => sys().toggleOverlay('notifications')}
        >
          {formatClock(new Date(now), { h24: clock24h, seconds: showSeconds, date: showDate })}
        </button>
      </div>
      {open !== null && menus[open] && (
        <Menu
          key={open}
          items={menus[open].items}
          x={anchor(open).x}
          y={anchor(open).y}
          onClose={() => setOpen(null)}
          onNavigate={(dir) => setOpen((o) => ((o ?? 0) + dir + menus.length) % menus.length)}
          className="menubar-menu"
        />
      )}
    </div>
  );
}

export function appDisplayName(appId: string) {
  return appFor(appId)?.name ?? 'Finder';
}
