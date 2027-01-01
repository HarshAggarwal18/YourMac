/**
 * Asks before YourMac becomes the desktop (shell mode), and says exactly what
 * changes on Windows. Shown once in the Windows app, and again from System
 * Settings › Desktop & Dock. Nothing changes until the person agrees.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { AppIcon } from '../icons/AppIcon';
import { native } from '../system/native';
import { useSystem } from '../system/store';
import './shell-intro.css';

const useShellIntro = create<{ open: boolean }>(() => ({ open: false }));
// native.shellSeen is read once when the window loads; this stops the dialog
// coming back after a lock and unlock in the same session.
let autoShown = false;

export const canUseShellMode = () => !!native?.desktop && !!native.shellAvailable && native.mode !== 'shell';

export function openShellIntro() {
  if (canUseShellMode()) useShellIntro.setState({ open: true });
}

export function ShellIntro() {
  const open = useShellIntro((s) => s.open);
  const phase = useSystem((s) => s.phase);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [atLogin, setAtLogin] = useState(true);
  const [state, setState] = useState<'ask' | 'working' | 'error'>('ask');
  const [error, setError] = useState('');

  // Once, the first time the Windows app reaches the desktop.
  useEffect(() => {
    if (phase !== 'desktop' || !canUseShellMode() || native?.shellSeen || autoShown) return;
    const t = setTimeout(() => {
      autoShown = true;
      useShellIntro.setState({ open: true });
    }, 1200);
    return () => clearTimeout(t);
  }, [phase]);

  useEffect(() => {
    if (!open) return;
    setState('ask');
    // The box starts ticked; if YourMac already opens at sign-in it stays that way.
    setAtLogin(true);
    void native!.desktop!.autostart().then(
      (on) => setAutostart(on),
      () => setAutostart(null),
    );
  }, [open]);

  if (!open || phase !== 'desktop') return null;

  const notNow = () => {
    useShellIntro.setState({ open: false });
    void native!.desktop!.seen().catch(() => undefined);
  };
  const turnOn = async () => {
    setState('working');
    try {
      // Only touch the sign-in setting if the box says something different.
      if (autostart !== null && atLogin !== autostart) await native!.desktop!.autostart(atLogin);
      // YourMac restarts itself in shell mode.
      await native!.desktop!.setMode('shell');
    } catch (err) {
      setError((err as Error).message);
      setState('error');
    }
  };

  return (
    <div className="alert-backdrop" onPointerDown={(e) => e.stopPropagation()}>
      <div className="shell-intro" role="dialog" aria-modal="true" aria-labelledby="shell-intro-title">
        <AppIcon id="finder" size={56} />
        <h2 id="shell-intro-title">Use YourMac as your desktop?</h2>
        <p>
          YourMac can be your whole desktop instead of one window. Your Windows programs open in their own windows and get a place in the Dock,
          the app switcher, Mission Control and the menu bar.
        </p>
        <p className="si-head">While YourMac is your desktop:</p>
        <ul>
          <li>The Windows taskbar is hidden. It comes back when you quit YourMac, and by itself if YourMac stops unexpectedly.</li>
          <li>The menu bar and the Dock keep their space on every screen, so maximized windows fit between them.</li>
          <li>
            YourMac answers Alt+Tab, the Windows key, Win+Tab, Win+D, Win+S, Win+A and Win+N, whichever app is in front. Ctrl+Alt+Del and Win+L
            stay with Windows.
          </li>
          <li>
            <b>Ctrl+Alt+Shift+Backspace</b> always takes you straight back to plain Windows.
          </li>
        </ul>
        <p className="si-small">Windows Explorer keeps running and nothing is installed into Windows. You can turn this off in System Settings › Desktop &amp; Dock.</p>
        {autostart !== null && (
          <label className="si-check">
            <input type="checkbox" checked={atLogin} onChange={(e) => setAtLogin(e.target.checked)} disabled={state === 'working'} />
            Open YourMac when I sign in to Windows
          </label>
        )}
        {state === 'error' && <p className="si-error">Could not switch: {error}</p>}
        <div className="alert-buttons">
          <button className="alert-btn" onClick={notNow} disabled={state === 'working'}>
            Not Now
          </button>
          <button className="alert-btn primary" onClick={() => void turnOn()} disabled={state === 'working'}>
            {state === 'working' ? 'Restarting…' : 'Use as Desktop'}
          </button>
        </div>
      </div>
    </div>
  );
}
