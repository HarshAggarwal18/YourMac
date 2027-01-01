import { useEffect, useState } from 'react';
import { useSurfaceWindow } from './surface';

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
}

export interface BatteryState {
  level: number;
  charging: boolean;
  /** False on desktops that report a permanent full, charging "battery". */
  present: boolean;
}

/** Real battery status where the browser exposes it (Chromium, Electron). */
export function useBattery(): BatteryState | null {
  const [state, setState] = useState<BatteryState | null>(null);
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    if (!nav.getBattery) return;
    let mgr: BatteryManagerLike | null = null;
    const update = () => {
      if (!mgr) return;
      const present = !(mgr.charging && mgr.level === 1 && mgr.chargingTime === 0 && mgr.dischargingTime === Infinity);
      setState({ level: mgr.level, charging: mgr.charging, present });
    };
    nav
      .getBattery()
      .then((b) => {
        mgr = b;
        update();
        ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange'].forEach((ev) => b.addEventListener(ev, update));
      })
      .catch(() => undefined);
    return () => {
      ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange'].forEach((ev) => mgr?.removeEventListener(ev, update));
    };
  }, []);
  return state;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  const win = useSurfaceWindow();
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    win.addEventListener('online', on);
    win.addEventListener('offline', off);
    return () => {
      win.removeEventListener('online', on);
      win.removeEventListener('offline', off);
    };
  }, [win]);
  return online;
}

export function formatClock(d: Date, opts: { h24: boolean; seconds: boolean; date: boolean }): string {
  const time = d.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: opts.seconds ? '2-digit' : undefined,
    hour12: !opts.h24,
  });
  if (!opts.date) return time;
  const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).replace(/,/g, '');
  return `${day}\u2002${time}`;
}
