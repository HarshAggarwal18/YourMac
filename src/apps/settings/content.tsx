import { del } from 'idb-keyval';
import { Moon, Sun, SunDim, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppIcon } from '../../icons/AppIcon';
import { resetIcons } from '../../icons/custom/backend';
import { Avatar } from '../../shell/Screens';
import { useTheme, useWallpaperColor } from '../../shell/theme';
import { fs, formatSize, type Volume } from '../../system/fs';
import { useBattery, useOnline } from '../../system/hooks';
import { enterImmersive, leaveImmersive } from '../../system/fullscreen';
import { isShellMode, native } from '../../system/native';
import { power } from '../../system/power';
import { ACCENTS, useSettings, type Accent, type HotCornerAction } from '../../system/settings';
import { pcLabel } from '../../system/shortcuts';
import { sys } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import { accentHex, THEMES, themeSwatch, type IconStyle, type ThemeDef } from '../../system/themes';
import { WALLPAPERS, saveCustomWallpaper } from '../../system/wallpapers';
import { APPS } from '../registry';
import { GLOBAL_SHORTCUTS, RESERVED_BY_WINDOWS } from '../../shell/native/keymap';
import { useWindowsLook } from '../../shell/native/windowsLook';
import { IconsSection } from './icons';
import { DeepThemeGroup } from './DeepThemePane';
import { Group, Row, Select, Slider, Toggle } from './ui';

const s = () => useSettings.getState();

function NativeHandoff({ page, label }: { page: string; label: string }) {
  if (!native) return null;
  return (
    <button className="btn" onClick={() => void native!.system.openSettings(page)}>
      {label}
    </button>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="st-note">{children}</p>;
}

// ------------------------------------------------------------------ Wi‑Fi

function NetworkPane() {
  const online = useOnline();
  const conn = (navigator as Navigator & { connection?: { type?: string; effectiveType?: string; downlink?: number; rtt?: number } }).connection;
  return (
    <>
      <Group>
        <Row label="Status" sub={online ? 'Connected to the internet' : 'Not connected'}>
          <span className={`st-dot${online ? ' on' : ''}`} />
        </Row>
        {conn?.type && <Row label="Connection type">{conn.type}</Row>}
        {conn?.effectiveType && <Row label="Effective speed class">{conn.effectiveType.toUpperCase()}</Row>}
        {conn?.downlink !== undefined && <Row label="Estimated bandwidth">{conn.downlink} Mb/s</Row>}
        {conn?.rtt !== undefined && <Row label="Estimated round trip">{conn.rtt} ms</Row>}
      </Group>
      <Note>Wi‑Fi networks, passwords and adapters are managed by Windows. YourMac reads only what the browser reports.</Note>
      <NativeHandoff page="network" label="Open Windows Network Settings…" />
    </>
  );
}

function BluetoothPane() {
  return (
    <>
      <Group>
        <Row label="Bluetooth" sub="Devices are paired and managed by Windows.">
          <NativeHandoff page="bluetooth" label="Open Windows Bluetooth Settings…" />
        </Row>
      </Group>
      {!native && <Note>The browser can’t list Bluetooth devices. Run the desktop build to jump to the Windows settings page.</Note>}
    </>
  );
}

// ------------------------------------------------------------------ Notifications

function NotificationsPane() {
  const muted = useSettings((x) => x.mutedApps);
  const focus = useSettings((x) => x.focusMode);
  const apps = APPS.filter((a) => a.load && !a.hidden);
  return (
    <>
      <Group>
        <Row label="Do Not Disturb" sub="Notifications are collected silently in Notification Center.">
          <Toggle value={focus} onChange={(v) => s().set({ focusMode: v })} />
        </Row>
        <Row label="Notification history">
          <button className="btn" onClick={() => sys().clearNotices()}>
            Clear All
          </button>
        </Row>
      </Group>
      <Group title="Application Notifications">
        {apps.map((a) => (
          <Row key={a.id} label={a.name} icon={<AppIcon id={a.id} size={26} />} sub={muted.includes(a.id) ? 'Off' : 'Banners'}>
            <Toggle
              value={!muted.includes(a.id)}
              onChange={(v) => s().set({ mutedApps: v ? muted.filter((m) => m !== a.id) : [...muted, a.id] })}
              label={`${a.name} notifications`}
            />
          </Row>
        ))}
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ Sound

function SoundPane() {
  const volume = useSettings((x) => x.volume);
  const muted = useSettings((x) => x.muted);
  return (
    <>
      <Group title="Output">
        <Row label="Output volume">
          <Slider value={muted ? 0 : volume} min={0} max={1} step={0.01} onChange={(v) => s().set({ volume: v, muted: false })} left={<Volume1 size={14} />} right={<Volume2 size={14} />} label="Output volume" />
        </Row>
        <Row label="Mute">
          <Toggle value={muted} onChange={(v) => s().set({ muted: v })} />
        </Row>
      </Group>
      <Note>
        <VolumeX size={12} /> This volume applies to Music and other YourMac apps. The Windows master volume is unchanged.
      </Note>
    </>
  );
}

// ------------------------------------------------------------------ Focus

function FocusPane() {
  const focus = useSettings((x) => x.focusMode);
  return (
    <Group footer="Focus silences notification banners. They still appear in Notification Center.">
      <Row label="Do Not Disturb" icon={<span className="st-pane-icon" style={{ background: '#5e5ce6', width: 26, height: 26, borderRadius: 7 }}><Moon size={15} color="#fff" /></span>}>
        <Toggle value={focus} onChange={(v) => s().set({ focusMode: v })} />
      </Row>
    </Group>
  );
}

// ------------------------------------------------------------------ General

function StorageBar() {
  const [vols, setVols] = useState<Volume[]>([]);
  useEffect(() => void fs.volumes().then(setVols).catch(() => undefined), []);
  return (
    <>
      {vols.map((v) => {
        const used = v.total !== undefined && v.free !== undefined ? v.total - v.free : 0;
        const pct = v.total ? (used / v.total) * 100 : 0;
        return (
          <Row key={v.path} label={v.name} sub={v.total ? `${formatSize(v.free ?? 0)} available of ${formatSize(v.total)}` : 'Size unknown'}>
            <div className="st-meter">
              <span style={{ width: `${Math.max(1, pct)}%` }} />
            </div>
          </Row>
        );
      })}
    </>
  );
}

function GeneralPane() {
  const set = useSettings();
  const confirmReset = (all: boolean) =>
    sys().showAlert({
      appId: 'settings',
      title: all ? 'Erase all content and settings?' : 'Reset all settings?',
      message: all
        ? 'Your files, notes, reminders and settings stored in this browser will be deleted. This can’t be undone.'
        : 'Appearance, Dock and other preferences go back to their defaults. Your files are kept.',
      buttons: [
        { label: 'Cancel' },
        {
          label: all ? 'Erase' : 'Reset',
          destructive: true,
          primary: true,
          action: async () => {
            if (all) {
              await del('yourmac.fs').catch(() => undefined);
              await del('yourmac.wallpaper.custom').catch(() => undefined);
              await resetIcons(false).catch(() => undefined);
              Object.keys(localStorage)
                .filter((k) => k.startsWith('yourmac.'))
                .forEach((k) => localStorage.removeItem(k));
              location.reload();
            } else {
              set.reset();
            }
          },
        },
      ],
    });
  return (
    <>
      <Group>
        <Row label="About" sub="Version, hardware and this project">
          <button className="btn" onClick={() => sys().launch('about')}>
            About This Mac
          </button>
        </Row>
        <Row label="Software Update" sub="YourMac is open source. New versions are published on GitHub.">
          <button className="btn" onClick={() => sys().launch('browser', { url: 'https://github.com/HarshAggarwal18/YourMac/releases' })}>
            Check on GitHub
          </button>
        </Row>
      </Group>
      <Group title="Storage">
        <StorageBar />
      </Group>
      <Group title="Date & Time">
        <Row label="24‑hour time">
          <Toggle value={set.clock24h} onChange={(v) => set.set({ clock24h: v })} />
        </Row>
        <Row label="Time zone" sub="Set by Windows">
          {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </Row>
      </Group>
      <Group title="Sharing">
        <Row label="Computer name" sub="Shown in Terminal and About This Mac">
          <input className="field st-field" value={set.computerName} onChange={(e) => set.set({ computerName: e.target.value })} aria-label="Computer name" />
        </Row>
      </Group>
      <Group title="Transfer or Reset">
        <Row label="Reset settings">
          <button className="btn" onClick={() => confirmReset(false)}>
            Reset…
          </button>
        </Row>
        {fs.kind === 'virtual' && (
          <Row label="Erase all content and settings">
            <button className="btn destructive" onClick={() => confirmReset(true)}>
              Erase…
            </button>
          </Row>
        )}
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ Appearance

function AppearancePane() {
  const appearance = useSettings((x) => x.appearance);
  const accent = useSettings((x) => x.accent);
  const theme = useSettings((x) => x.theme);
  const strength = useSettings((x) => x.themeStrength);
  const themeColor = useSettings((x) => x.themeColor);
  const iconStyle = useSettings((x) => x.iconStyle);
  const mode = useTheme();
  const wallpaperColor = useWallpaperColor();
  const modes: ['light' | 'dark' | 'auto', string][] = [
    ['auto', 'Auto'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];
  const looks: [IconStyle, string][] = [
    ['default', 'Default'],
    ['dark', 'Dark'],
    ['clear', 'Clear'],
    ['tinted', 'Tinted'],
  ];
  const pickTheme = (t: ThemeDef) => s().set(t.accent ? { theme: t.id, accent: t.accent } : { theme: t.id });
  return (
    <>
      <Group>
        <Row label="Appearance">
          <div className="st-modes">
            {modes.map(([m, label]) => (
              <button key={m} className={`st-mode${appearance === m ? ' on' : ''}`} onClick={() => s().set({ appearance: m, appearanceChosen: true })}>
                <span className={`st-mode-thumb mode-${m}`}>
                  <span className="mt-bar" />
                  <span className="mt-win" />
                </span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        </Row>
        <Row label="Accent color">
          <div className="st-accents">
            {(Object.keys(ACCENTS) as Accent[]).map((a) => (
              <button key={a} className={`st-accent${accent === a ? ' on' : ''}`} style={{ background: ACCENTS[a] }} onClick={() => s().set({ accent: a })} aria-label={a} title={a[0].toUpperCase() + a.slice(1)} />
            ))}
          </div>
        </Row>
      </Group>

      <Group
        title="Theme"
        footer="A theme colours every window, sidebar, menu, the Dock, Control Center and all apps. It works with Light and Dark appearance."
      >
        <div className="st-themes" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => {
            const sw = themeSwatch({ theme: t.id, mode, strength, customColor: themeColor, wallpaperColor });
            return (
              <button key={t.id} role="radio" aria-checked={theme === t.id} className={`st-theme${theme === t.id ? ' on' : ''}`} onClick={() => pickTheme(t)}>
                <span className="st-theme-thumb" style={{ background: sw.window }}>
                  <span className="tt-bar" style={{ background: sw.bar }}>
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="tt-side" style={{ background: sw.sidebar }}>
                    <b style={{ background: t.accent ? accentHex(t.accent, mode) : 'var(--accent)' }} />
                    <b style={{ background: sw.text }} />
                    <b style={{ background: sw.text }} />
                  </span>
                  <span className="tt-lines">
                    <b style={{ background: sw.text }} />
                    <b style={{ background: sw.text }} />
                  </span>
                  {t.id === 'custom' && <span className="tt-badge" style={{ background: themeColor }} />}
                  {t.id === 'wallpaper' && <span className="tt-badge" style={{ background: wallpaperColor ?? '#999' }} />}
                </span>
                <span>{t.name}</span>
              </button>
            );
          })}
        </div>
        {theme === 'custom' && (
          <Row label="Theme color" sub="Any colour; very bright colours are softened so text stays readable.">
            <input type="color" className="st-color" value={themeColor} aria-label="Theme color" onChange={(e) => s().set({ themeColor: e.target.value })} />
          </Row>
        )}
        <Row label="Tint strength" sub={theme === 'default' ? 'Choose a theme to tint windows.' : undefined}>
          <div className={theme === 'default' ? 'st-disabled' : undefined}>
            <Slider value={strength} min={0} max={100} step={5} onChange={(v) => s().set({ themeStrength: v })} left="Subtle" right="Vivid" label="Tint strength" />
          </div>
        </Row>
      </Group>

      <Group title="Icon & widget style" footer="Applies to the Dock, Launchpad, Spotlight, Finder and the app switcher.">
        <div className="st-looks" role="radiogroup" aria-label="Icon style">
          {looks.map(([l, label]) => (
            <button key={l} role="radio" aria-checked={iconStyle === l} className={`st-look${iconStyle === l ? ' on' : ''}`} onClick={() => s().set({ iconStyle: l })}>
              <span className="st-look-thumb">
                <AppIcon id="finder" size={40} look={l} custom={false} />
                <AppIcon id="notes" size={40} look={l} custom={false} />
              </span>
              <span>{label}</span>
            </button>
          ))}
        </div>
      </Group>

      <IconsSection />
      <DeepThemeGroup />
    </>
  );
}

// ------------------------------------------------------------------ Accessibility

function AccessibilityPane() {
  const set = useSettings();
  return (
    <Group title="Display">
      <Row label="Reduce motion" sub="Windows, the Dock and Mission Control move without animation.">
        <Toggle value={set.reduceMotion} onChange={(v) => set.set({ reduceMotion: v })} />
      </Row>
      <Row label="Reduce transparency" sub="Menus, the Dock and sidebars use solid backgrounds.">
        <Toggle value={set.reduceTransparency} onChange={(v) => set.set({ reduceTransparency: v })} />
      </Row>
      <Row label="Increase contrast" sub="Stronger borders, outlined controls and darker secondary text.">
        <Toggle value={set.increaseContrast} onChange={(v) => set.set({ increaseContrast: v })} />
      </Row>
    </Group>
  );
}

// ------------------------------------------------------------------ Control Center

function ControlCenterPane() {
  const set = useSettings();
  return (
    <>
      <Group title="Clock">
        <Row label="Show date">
          <Toggle value={set.showDate} onChange={(v) => set.set({ showDate: v })} />
        </Row>
        <Row label="Use a 24‑hour clock">
          <Toggle value={set.clock24h} onChange={(v) => set.set({ clock24h: v })} />
        </Row>
        <Row label="Display the time with seconds">
          <Toggle value={set.showSeconds} onChange={(v) => set.set({ showSeconds: v })} />
        </Row>
      </Group>
      <Group title="Battery">
        <Row label="Show percentage in the menu bar">
          <Toggle value={set.showBatteryPercent} onChange={(v) => set.set({ showBatteryPercent: v })} />
        </Row>
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ Desktop & Dock

const CORNER_ACTIONS: [HotCornerAction, string][] = [
  ['none', '—'],
  ['mission', 'Mission Control'],
  ['notifications', 'Notification Center'],
  ['launchpad', 'Launchpad'],
  ['desktop', 'Desktop'],
  ['spotlight', 'Spotlight'],
  ['lock', 'Lock Screen'],
  ['sleep', 'Put Display to Sleep'],
];

/** Shell mode: YourMac as the Windows desktop. Only in the Windows app. */
function WindowsDesktopGroup() {
  const hideTaskbar = useSettings((x) => x.hideTaskbar);
  const [autostart, setAutostart] = useState<boolean | null | undefined>(undefined);
  const desktop = native?.desktop;
  useEffect(() => {
    if (!desktop) return;
    void desktop.autostart().then(setAutostart, () => setAutostart(null));
  }, [desktop]);
  if (!desktop || !native?.shellAvailable) return null;
  const shell = isShellMode;
  const turnOff = () =>
    sys().showAlert({
      appId: 'settings',
      title: 'Stop using YourMac as your desktop?',
      message: 'YourMac restarts as one full-screen window and the Windows taskbar comes back.',
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Restart',
          primary: true,
          action: () =>
            void desktop.setMode('classic').catch((err: Error) => sys().notify({ appId: 'settings', title: 'Could not switch back', body: err.message })),
        },
      ],
    });
  const toggleAutostart = (on: boolean) =>
    void desktop.autostart(on).then(setAutostart, (err: Error) => sys().notify({ appId: 'settings', title: 'Could not change sign-in', body: err.message }));
  return (
    <Group
      title="YourMac as your desktop"
      footer={
        <>
          Ctrl+Alt+Shift+Backspace always restores the Windows taskbar and quits YourMac. Windows Explorer keeps running underneath, and nothing is
          installed into Windows.
        </>
      }
    >
      <Row
        label="Use YourMac as your desktop"
        sub={
          shell
            ? 'Windows programs appear in the Dock, the app switcher and Mission Control.'
            : 'Instead of one window: Windows programs get a place in the Dock, the app switcher and Mission Control. YourMac restarts to switch.'
        }
      >
        {shell ? (
          <Toggle value onChange={turnOff} label="Use YourMac as your desktop" />
        ) : (
          <button className="btn" onClick={() => void import('../../shell/ShellIntro').then((m) => m.openShellIntro())}>
            Turn On…
          </button>
        )}
      </Row>
      {shell && (
        <Row label="Hide the Windows taskbar" sub="It comes back when YourMac quits, and by itself if YourMac stops unexpectedly.">
          <Toggle value={hideTaskbar} onChange={(v) => s().set({ hideTaskbar: v })} label="Hide the Windows taskbar" />
        </Row>
      )}
      <Row label="Open YourMac when you sign in" sub={autostart === null ? 'Available in the installed app.' : 'Adds YourMac to your Windows startup apps, for your account only.'}>
        {autostart !== null && autostart !== undefined && <Toggle value={autostart} onChange={toggleAutostart} label="Open YourMac when you sign in" />}
      </Row>
    </Group>
  );
}

/**
 * Shell mode: how other apps' windows look, and the Windows settings that go
 * with it (src/shell/native/windowsLook.ts). The helper records every original
 * first and undoes it all when YourMac quits.
 */
function WindowsAppsGroup() {
  const buttons = useSettings((x) => x.windowButtons);
  const borders = useSettings((x) => x.windowBorders);
  const match = useSettings((x) => x.matchWindowsAppearance);
  const snap = useSettings((x) => x.windowsSnapTweaks);
  const appearance = useSettings((x) => x.appearance);
  const appearanceChosen = useSettings((x) => x.appearanceChosen);
  const needsSignIn = useWindowsLook((x) => x.needsSignIn);
  if (!native?.desktop || !native.shellAvailable) return null;
  const shell = isShellMode;
  // Explorer may read these values only when it starts (not verified), and YourMac
  // never restarts it and puts your values back when you sign out.
  const signIn = (k: (typeof needsSignIn)[number]) =>
    shell && needsSignIn.includes(k) ? ' Windows may pick up part of this only when File Explorer restarts, so it may not show while YourMac runs.' : '';
  return (
    <Group
      title="Windows apps"
      footer={
        <>
          {shell ? '' : 'These apply while YourMac is your desktop. '}Apps running as administrator, Store apps and full-screen windows keep their own
          buttons. Nothing is installed into Windows.
        </>
      }
    >
      <Row
        label="Mac-style window buttons on Windows apps"
        sub="Red, yellow and green buttons over each app’s own close, minimize and maximize buttons. They go away when YourMac quits."
      >
        <Toggle value={buttons} onChange={(v) => s().set({ windowButtons: v })} label="Mac-style window buttons on Windows apps" />
      </Row>
      <Row
        label="Mac-style window corners and borders"
        sub={`Rounded corners and a thin border that follows Light or Dark, with no accent colour on title bars. Undone when YourMac quits.${signIn('windowBorders')}`}
      >
        <Toggle value={borders} onChange={(v) => s().set({ windowBorders: v })} label="Mac-style window corners and borders" />
      </Row>
      <Row
        label="Match Windows light/dark mode to YourMac"
        sub={
          appearance === 'auto'
            ? 'Appearance is Auto, so YourMac follows Windows and changes nothing. Choose Light or Dark to have Windows apps follow YourMac.'
            : !appearanceChosen
              ? 'Windows’ own light/dark stays as it is until you choose Light or Dark in Appearance; then Chrome, Edge, File Explorer and other apps switch with YourMac. Undone when YourMac quits.'
              : `Chrome, Edge, File Explorer and other apps switch with YourMac’s Appearance. Your own Windows setting comes back when YourMac quits.${signIn('matchWindowsAppearance')}`
        }
      >
        <Toggle value={match} onChange={(v) => s().set({ matchWindowsAppearance: v })} label="Match Windows light/dark mode to YourMac" />
      </Row>
      <Row
        label="Turn off Windows Snap pop-up and Shake"
        sub={`No Snap layouts pop-up on the maximize button, no snap bar while dragging and no Shake to minimize. Undone when YourMac quits.${signIn('windowsSnapTweaks')}`}
      >
        <Toggle value={snap} onChange={(v) => s().set({ windowsSnapTweaks: v })} label="Turn off Windows Snap pop-up and Shake" />
      </Row>
    </Group>
  );
}

/**
 * What the minimize settings say about Windows apps: in shell mode they get the
 * same Genie or Scale effect (the helper plays it, Windows' own animation is off).
 */
function windowsAppsNote(): string | undefined {
  if (isShellMode) return 'Also applies to Windows apps.';
  if (native?.shellAvailable) return 'Also applies to Windows apps while YourMac is your desktop.';
  return undefined;
}

function DesktopPane() {
  const set = useSettings();
  const appsNote = windowsAppsNote();
  const corner = (k: keyof typeof set.hotCorners, label: string) => (
    <Row label={label}>
      <Select value={set.hotCorners[k]} options={CORNER_ACTIONS} onChange={(v) => set.set({ hotCorners: { ...set.hotCorners, [k]: v } })} label={label} />
    </Row>
  );
  return (
    <>
      <WindowsDesktopGroup />
      <WindowsAppsGroup />
      <Group title="Dock">
        <Row label="Size">
          <Slider value={set.dockSize} min={32} max={96} onChange={(v) => set.set({ dockSize: v, dockMagnifiedSize: Math.max(set.dockMagnifiedSize, v) })} left={<span className="st-small">Small</span>} right={<span className="st-small">Large</span>} label="Dock size" />
        </Row>
        <Row label="Magnification">
          <div className="hstack" style={{ gap: 12, width: 260 }}>
            <Toggle value={set.dockMagnification} onChange={(v) => set.set({ dockMagnification: v })} />
            <Slider value={set.dockMagnifiedSize} min={set.dockSize} max={128} onChange={(v) => set.set({ dockMagnifiedSize: v })} label="Magnified size" />
          </div>
        </Row>
        <Row label="Position on screen">
          <div className="segmented">
            {(['left', 'bottom', 'right'] as const).map((p) => (
              <button key={p} className={set.dockPosition === p ? 'on' : ''} onClick={() => set.set({ dockPosition: p })}>
                {p[0].toUpperCase() + p.slice(1)}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Minimize windows using" sub={appsNote}>
          <Select
            value={set.minimizeEffect}
            options={[
              ['genie', 'Genie Effect'],
              ['scale', 'Scale Effect'],
            ]}
            onChange={(v) => set.set({ minimizeEffect: v })}
          />
        </Row>
        <Row label="Double-click a window’s title bar to">
          <Select
            value={set.titlebarDoubleClick}
            options={[
              ['zoom', 'Zoom'],
              ['minimize', 'Minimize'],
              ['none', 'Do Nothing'],
            ]}
            onChange={(v) => set.set({ titlebarDoubleClick: v })}
          />
        </Row>
        <Row label="Minimize windows into application icon" sub={appsNote}>
          <Toggle value={set.minimizeToAppIcon} onChange={(v) => set.set({ minimizeToAppIcon: v })} />
        </Row>
        <Row label="Click the app in front to minimize it" sub="Clicking the Dock icon of the app you are using minimizes its windows.">
          <Toggle value={set.dockClickMinimizes} onChange={(v) => set.set({ dockClickMinimizes: v })} />
        </Row>
        <Row label="Automatically hide and show the Dock">
          <Toggle value={set.dockAutohide} onChange={(v) => set.set({ dockAutohide: v })} />
        </Row>
        <Row label="Show indicators for open applications">
          <Toggle value={set.showIndicators} onChange={(v) => set.set({ showIndicators: v })} />
        </Row>
        <Row label="Show suggested and recent apps in Dock">
          <Toggle value={set.showRecents} onChange={(v) => set.set({ showRecents: v })} />
        </Row>
      </Group>
      <Group title="Windows">
        <Row label="Tiled windows have margins" sub="Drag a window to a screen edge or corner to tile it.">
          <Toggle value={set.tilingMargins} onChange={(v) => set.set({ tilingMargins: v })} />
        </Row>
      </Group>
      <Group title="Hot Corners" footer="Move the pointer into a screen corner to start the action.">
        {corner('tl', 'Top left')}
        {corner('tr', 'Top right')}
        {corner('bl', 'Bottom left')}
        {corner('br', 'Bottom right')}
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ Displays

function DisplaysPane() {
  const set = useSettings();
  const win = useSurfaceWindow();
  const apply = (v: number) => {
    set.set({ brightness: v });
    if (native) void native.system.setBrightness(v);
  };
  return (
    <>
      <Group>
        <Row label="Resolution" sub={`Device pixel ratio ${win.devicePixelRatio}`}>
          {win.screen.width} × {win.screen.height}
        </Row>
        <Row label="Brightness">
          <Slider value={set.brightness} min={0.3} max={1} step={0.01} onChange={apply} left={<SunDim size={14} />} right={<Sun size={14} />} label="Brightness" />
        </Row>
        <Row label="Night Shift" sub="Warmer colors after dark are easier on the eyes.">
          <Toggle value={set.nightShift} onChange={(v) => set.set({ nightShift: v })} />
        </Row>
      </Group>
      {!native && (
        <Group>
          <Row label="Full screen at login" sub="Fills the screen and lets shortcuts like Ctrl+W reach YourMac instead of the browser. Hold Esc to leave.">
            <Toggle
              value={set.browserFullScreen}
              onChange={(v) => {
                set.set({ browserFullScreen: v });
                if (v) void enterImmersive();
                else leaveImmersive();
              }}
            />
          </Row>
        </Group>
      )}
      <Note>{native ? 'Brightness changes the built-in panel where Windows allows it; external monitors are dimmed with an overlay.' : 'In the browser, brightness is simulated with an overlay.'}</Note>
    </>
  );
}

// ------------------------------------------------------------------ Wallpaper

function WallpaperPane() {
  const current = useSettings((x) => x.wallpaper);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Group>
        <Row label="Desktop picture" sub={current === 'custom' ? 'Your photo' : WALLPAPERS.find((w) => w.id === current)?.name}>
          <button className="btn" onClick={() => input.current?.click()}>
            Add Photo…
          </button>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const r = new FileReader();
              r.onload = async () => {
                await saveCustomWallpaper(String(r.result));
                s().set({ wallpaper: 'custom' });
              };
              r.readAsDataURL(f);
            }}
          />
        </Row>
      </Group>
      <div className="st-wallpapers">
        {WALLPAPERS.map((w) => (
          <button key={w.id} className={`st-wp${current === w.id ? ' on' : ''}`} onClick={() => s().set({ wallpaper: w.id })} title={w.name}>
            <span className="st-wp-img" style={{ background: w.css }} />
            <span className="st-wp-name">{w.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Battery

function BatteryPane() {
  const b = useBattery();
  if (!b?.present)
    return (
      <>
        <Group>
          <Row label="Power source" sub="No battery was detected. This PC appears to run on mains power.">
            —
          </Row>
        </Group>
        <NativeHandoff page="power" label="Open Windows Power Settings…" />
      </>
    );
  return (
    <>
      <Group>
        <Row label="Battery level" sub={b.charging ? 'Charging' : 'On battery power'}>
          <div className="st-meter battery">
            <span style={{ width: `${b.level * 100}%` }} />
          </div>
          <span className="st-small" style={{ width: 40, textAlign: 'right' }}>
            {Math.round(b.level * 100)}%
          </span>
        </Row>
      </Group>
      <NativeHandoff page="power" label="Open Windows Power Settings…" />
    </>
  );
}

// ------------------------------------------------------------------ Lock screen

function LockScreenPane() {
  const set = useSettings();
  return (
    <>
      <Group>
        <Row label="Show the startup animation">
          <Toggle value={set.bootAnimation} onChange={(v) => set.set({ bootAnimation: v })} />
        </Row>
        <Row label="Lock the screen now" sub={`Shortcut: ${pcLabel('⌃⌘Q')}`}>
          <button className="btn" onClick={() => power.lock()}>
            Lock Screen
          </button>
        </Row>
      </Group>
      <Note>YourMac never asks for your password. To protect this PC, use Windows sign-in (Windows key + L locks Windows itself).</Note>
    </>
  );
}

// ------------------------------------------------------------------ Users

const AVATAR_COLORS = ['#5e5ce6', '#0a84ff', '#30b0c7', '#34c759', '#ff9f0a', '#ff375f', '#bf5af2', '#8e8e93'];

function UsersPane() {
  const set = useSettings();
  return (
    <>
      <div className="st-user-card">
        <Avatar size={64} />
        <div>
          <div className="st-user-name">{set.userName}</div>
          <div className="st-row-sub">Local account · stored only on this device</div>
        </div>
      </div>
      <Group>
        <Row label="Name">
          <input className="field st-field" value={set.userName} onChange={(e) => set.set({ userName: e.target.value })} aria-label="User name" />
        </Row>
        <Row label="Picture color">
          <div className="st-accents">
            {AVATAR_COLORS.map((c) => (
              <button key={c} className={`st-accent${set.avatarColor === c ? ' on' : ''}`} style={{ background: c }} onClick={() => set.set({ avatarColor: c })} aria-label={c} />
            ))}
          </div>
        </Row>
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ Keyboard

const SHORTCUTS: [string, string][] = [
  ['Spotlight', '⌘Space'],
  ['Switch apps', '⌘⇥'],
  ['Mission Control', '⌃↑'],
  ['Application windows', '⌃↓'],
  ['Next / previous desktop', '⌃→'],
  ['Show Desktop', 'F11'],
  ['Launchpad', 'F4'],
  ['Close window', '⌘W'],
  ['Quit app', '⌘Q'],
  ['Minimize', '⌘M'],
  ['Hide app', '⌘H'],
  ['Enter full screen', '⌃⌘F'],
  ['Force Quit', '⌥⌘⎋'],
  ['Lock screen', '⌃⌘Q'],
  ['Screenshot', '⇧⌘3'],
  ['Settings', '⌘,'],
];

function KeyboardPane() {
  const pc = useSettings((x) => x.pcKeyLabels);
  return (
    <>
      {isShellMode && (
        <Group title="Global shortcuts" footer={RESERVED_BY_WINDOWS}>
          {GLOBAL_SHORTCUTS.map(([label, keys]) => (
            <Row key={label} label={label}>
              <span className="st-keys">{keys}</span>
            </Row>
          ))}
        </Group>
      )}
      <Group title="Modifier keys" footer="Mac shortcuts are mapped to the keys on your PC keyboard.">
        <Row label="⌘ Command">Ctrl</Row>
        <Row label="⌥ Option">Alt</Row>
        <Row label="⌃ Control (with ⌘)">Ctrl + Alt</Row>
        <Row label="⇧ Shift">Shift</Row>
        <Row label="Show PC key names in menus" sub="Menus show Ctrl+C instead of ⌘C.">
          <Toggle value={pc} onChange={(v) => s().set({ pcKeyLabels: v })} />
        </Row>
      </Group>
      <Group title="Keyboard Shortcuts">
        {SHORTCUTS.map(([label, keys]) => (
          <Row key={label} label={label}>
            <span className="st-keys">
              {keys} <span className="st-small">({pcLabel(keys)})</span>
            </span>
          </Row>
        ))}
      </Group>
    </>
  );
}

export const PANE_CONTENT: Record<string, () => ReactNode> = {
  network: NetworkPane,
  bluetooth: BluetoothPane,
  notifications: NotificationsPane,
  sound: SoundPane,
  focus: FocusPane,
  general: GeneralPane,
  appearance: AppearancePane,
  accessibility: AccessibilityPane,
  controlcenter: ControlCenterPane,
  desktop: DesktopPane,
  displays: DisplaysPane,
  wallpaper: WallpaperPane,
  battery: BatteryPane,
  lockscreen: LockScreenPane,
  users: UsersPane,
  keyboard: KeyboardPane,
};
