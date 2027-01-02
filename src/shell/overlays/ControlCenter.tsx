import { Bluetooth, Monitor, Moon, Pause, Play, SkipBack, SkipForward, Sun, SunDim, Volume1, Volume2, Wifi, WifiOff } from 'lucide-react';
import { useEffect } from 'react';
import { usePlayer } from '../../apps/music/player';
import { AppIcon } from '../../icons/AppIcon';
import { useOnline } from '../../system/hooks';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys, useSystem } from '../../system/store';
import { forEachSurface } from '../../system/surface';
import { usePresence } from '../usePresence';

export function ControlCenter() {
  const open = useSystem((s) => s.overlay === 'control');
  const { mounted, closing } = usePresence(open, 160);
  if (!mounted) return null;
  return <Panel closing={closing} />;
}

function Slider({ value, onChange, icon, label }: { value: number; onChange: (v: number) => void; icon: React.ReactNode; label: string }) {
  return (
    <div className="cc-slider" aria-label={label}>
      <input
        type="range"
        min={0}
        max={100}
        value={Math.round(value * 100)}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
        style={{ '--fill': `${value * 100}%` } as React.CSSProperties}
      />
      <span className="cc-slider-icon">{icon}</span>
    </div>
  );
}

function Panel({ closing }: { closing: boolean }) {
  const s = useSettings();
  const online = useOnline();
  const wifi = online && (navigator as Navigator & { connection?: { type?: string } }).connection?.type === 'wifi';
  const player = usePlayer();
  const track = player.queue[player.index];

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.control-center, [data-testid="control-center-button"]')) sys().setOverlay(null);
    };
    // A click anywhere outside closes it, so listen on every surface (shell
    // mode: the menu bar, Dock and app windows are separate DOM windows).
    return forEachSurface((s) => {
      s.win.addEventListener('pointerdown', close, true);
      return () => s.win.removeEventListener('pointerdown', close, true);
    });
  }, []);

  const setBrightness = (v: number) => {
    const value = Math.max(0.25, v);
    s.set({ brightness: value });
    void native?.system.setBrightness(value);
  };

  const openPane = (pane: string) => {
    sys().setOverlay(null);
    sys().launch('settings', { pane });
  };

  return (
    <div className={`control-center cc-panel${closing ? ' closing' : ''}`} data-testid="control-center">
      <div className="cc-grid">
        <div className="cc-tile cc-connect">
          <button className="cc-row" onClick={() => openPane('network')}>
            <span className={`cc-circle${online ? ' on' : ''}`}>{online ? <Wifi size={15} /> : <WifiOff size={15} />}</span>
            <span className="cc-text">
              <b>{wifi ? 'Wi‑Fi' : 'Network'}</b>
              <small>{online ? 'Connected' : 'Not Connected'}</small>
            </span>
          </button>
          <button
            className="cc-row"
            onClick={() => {
              if (native) void native.system.openSettings('bluetooth');
              else openPane('bluetooth');
            }}
          >
            <span className="cc-circle">
              <Bluetooth size={15} />
            </span>
            <span className="cc-text">
              <b>Bluetooth</b>
              <small>{native ? 'Windows Settings' : 'Not available'}</small>
            </span>
          </button>
          <button className="cc-row" onClick={() => s.set({ appearance: s.appearance === 'dark' ? 'light' : 'dark', appearanceChosen: true })}>
            <span className={`cc-circle${s.appearance === 'dark' ? ' on' : ''}`}>
              <Moon size={15} />
            </span>
            <span className="cc-text">
              <b>Dark Mode</b>
              <small>{s.appearance === 'dark' ? 'On' : 'Off'}</small>
            </span>
          </button>
        </div>
        <div className="cc-col">
          <button className={`cc-tile cc-focus${s.focusMode ? ' on' : ''}`} onClick={() => s.set({ focusMode: !s.focusMode })}>
            <span className={`cc-circle${s.focusMode ? ' on purple' : ''}`}>
              <Moon size={15} fill={s.focusMode ? 'currentColor' : 'none'} />
            </span>
            <span className="cc-text">
              <b>Focus</b>
              <small>{s.focusMode ? 'Do Not Disturb' : 'Off'}</small>
            </span>
          </button>
          <div className="cc-pair">
            <button className={`cc-tile cc-small${s.nightShift ? ' on' : ''}`} onClick={() => s.set({ nightShift: !s.nightShift })}>
              <SunDim size={18} />
              <span>Night Shift</span>
            </button>
            <button
              className="cc-tile cc-small"
              onClick={() => {
                sys().setOverlay('desktop');
              }}
            >
              <Monitor size={18} />
              <span>Desktop</span>
            </button>
          </div>
        </div>
        <div className="cc-tile cc-wide">
          <div className="cc-label">Display</div>
          <Slider value={s.brightness} onChange={setBrightness} icon={<Sun size={13} />} label="Display brightness" />
        </div>
        <div className="cc-tile cc-wide">
          <div className="cc-label">Sound</div>
          <Slider value={s.volume} onChange={(v) => s.set({ volume: v })} icon={s.volume < 0.4 ? <Volume1 size={13} /> : <Volume2 size={13} />} label="Volume" />
        </div>
        <div className="cc-tile cc-wide cc-music">
          <AppIcon id="music" size={38} />
          <div className="cc-text grow">
            <b>{track ? track.title : 'Not Playing'}</b>
            <small>{track ? track.artist : 'Music'}</small>
          </div>
          <button className="cc-media" onClick={() => player.prev()} disabled={!track} aria-label="Previous">
            <SkipBack size={16} fill="currentColor" />
          </button>
          <button className="cc-media" onClick={() => (track ? player.toggle() : sys().launch('music'))} aria-label={player.playing ? 'Pause' : 'Play'}>
            {player.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>
          <button className="cc-media" onClick={() => player.next()} disabled={!track} aria-label="Next">
            <SkipForward size={16} fill="currentColor" />
          </button>
        </div>
      </div>
    </div>
  );
}
