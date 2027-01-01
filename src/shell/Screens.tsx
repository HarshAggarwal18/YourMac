import { useEffect, useState } from 'react';
import { Logo } from '../icons/AppIcon';
import { enterImmersive } from '../system/fullscreen';
import { power } from '../system/power';
import { useSettings } from '../system/settings';
import { sys, useSystem } from '../system/store';
import { useSurfaceWindow } from '../system/surface';
import { Wallpaper } from './Wallpaper';
import { useNow } from './useScreen';
import './screens.css';

export function BootScreen() {
  const animate = useSettings((s) => s.bootAnimation);
  const [progress, setProgress] = useState(0);
  const win = useSurfaceWindow();
  useEffect(() => {
    const total = animate ? 2400 : 200;
    const start = win.performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / total);
      // Progress moves in uneven steps, like a real start-up.
      const eased = t < 0.3 ? t * 1.4 : t < 0.7 ? 0.42 + (t - 0.3) * 0.6 : 0.66 + (t - 0.7) * 1.13;
      setProgress(Math.min(1, eased));
      if (t < 1) raf = win.requestAnimationFrame(tick);
      else setTimeout(() => sys().setPhase('locked'), animate ? 350 : 0);
    };
    raf = win.requestAnimationFrame(tick);
    return () => win.cancelAnimationFrame(raf);
  }, [animate, win]);
  return (
    <div className="boot" data-testid="boot">
      <Logo size={84} color="#fff" />
      <div className="boot-bar">
        <div className="boot-fill" style={{ width: `${progress * 100}%` }} />
      </div>
    </div>
  );
}

export function Avatar({ size = 72 }: { size?: number }) {
  const name = useSettings((s) => s.userName);
  const color = useSettings((s) => s.avatarColor);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return (
    <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: `linear-gradient(${color}, color-mix(in srgb, ${color} 60%, #000))` }}>
      {initials || '?'}
    </div>
  );
}

export function LockScreen({ firstLogin }: { firstLogin: boolean }) {
  const name = useSettings((s) => s.userName);
  const h24 = useSettings((s) => s.clock24h);
  const now = new Date(useNow(1000));
  const [leaving, setLeaving] = useState(false);
  const win = useSurfaceWindow();

  const unlock = () => {
    if (leaving) return;
    setLeaving(true);
    void enterImmersive();
    setTimeout(() => sys().setPhase('desktop'), 380);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') unlock();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  });

  const time = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: !h24 }).replace(/\s?[AP]M$/i, '');
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div className={`lock${leaving ? ' leaving' : ''}`} data-testid="lock" onDoubleClick={unlock}>
      <Wallpaper blur={firstLogin ? 18 : 0} />
      <div className="lock-clock">
        <div className="lock-date">{date}</div>
        <div className="lock-time">{time}</div>
      </div>
      <div className="lock-user">
        <button className="lock-avatar" onClick={unlock} aria-label={`Log in as ${name}`}>
          <Avatar size={72} />
        </button>
        <div className="lock-name">{name}</div>
        <button className="lock-pill" onClick={unlock} data-testid="unlock">
          {firstLogin ? 'Click to log in' : 'Click to unlock'}
          <span className="lock-arrow">→</span>
        </button>
      </div>
      {firstLogin && (
        <div className="lock-power">
          <button onClick={() => power.sleep()}>
            <span className="lock-power-icon">☾</span>Sleep
          </button>
          <button onClick={() => power.restart()}>
            <span className="lock-power-icon">↻</span>Restart
          </button>
          <button onClick={() => power.shutDown()}>
            <span className="lock-power-icon">⏻</span>Shut Down
          </button>
        </div>
      )}
    </div>
  );
}

export function BlackScreen({ kind }: { kind: 'sleep' | 'off' | 'restart' }) {
  const win = useSurfaceWindow();
  useEffect(() => {
    if (kind === 'restart') return;
    const wake = () => sys().setPhase(kind === 'off' ? 'boot' : 'locked');
    const t = setTimeout(() => {
      win.addEventListener('keydown', wake, { once: true });
      win.addEventListener('pointerdown', wake, { once: true });
    }, 600);
    return () => {
      clearTimeout(t);
      win.removeEventListener('keydown', wake);
      win.removeEventListener('pointerdown', wake);
    };
  }, [kind, win]);
  return (
    <div className={`black black-${kind}`} data-testid={`screen-${kind}`}>
      {kind === 'off' && (
        <div className="power-on">
          <button className="power-btn" aria-label="Start">
            ⏻
          </button>
          <div>Press any key to start YourMac</div>
        </div>
      )}
    </div>
  );
}

export function usePhase() {
  return useSystem((s) => s.phase);
}
