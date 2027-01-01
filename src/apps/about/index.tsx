import { useEffect, useState } from 'react';
import { Wallpaper } from '../../shell/Wallpaper';
import { useAppMenus } from '../../system/menus';
import { native, type SystemInfo } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import type { AppProps } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './about.css';

const REPO = 'https://github.com/HarshAggarwal18/YourMac';

const gb = (n: number) => `${Math.round(n / 1024 ** 3)} GB`;

/** What the browser says about the host, without guessing beyond it. */
function hostName(): string {
  const ua = navigator.userAgent;
  const m = /Windows NT (\d+\.\d+)/.exec(ua);
  if (m) return m[1] === '10.0' ? 'Windows 10 or 11' : `Windows NT ${m[1]}`;
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Linux/.test(ua)) return 'Linux';
  return navigator.platform || 'Unknown';
}

function browserName(): string {
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands;
  const b = brands?.find((x) => !/Not.?A.?Brand|Chromium/i.test(x.brand)) ?? brands?.find((x) => /Chromium/i.test(x.brand));
  if (b) return `${b.brand} ${b.version}`;
  const ua = navigator.userAgent;
  const f = /Firefox\/(\d+)/.exec(ua);
  if (f) return `Firefox ${f[1]}`;
  const s = /Version\/(\d+).*Safari/.exec(ua);
  if (s) return `Safari ${s[1]}`;
  return 'Web browser';
}

export default function About({ windowId }: AppProps) {
  const win = useWindow();
  const name = useSettings((s) => s.computerName);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  useEffect(() => {
    win.setTitle('');
    void native?.system.info().then(setInfo, () => setInfo(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useAppMenus(windowId, () => [], []);

  const dpr = window.devicePixelRatio || 1;
  const display = `${Math.round(screen.width * dpr)} × ${Math.round(screen.height * dpr)}${dpr !== 1 ? ` (${screen.width} × ${screen.height} at ${dpr}×)` : ''}`;
  const deviceMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const rows: [string, string][] = info
    ? [
        ['Processor', `${info.cpuModel.replace(/\s+/g, ' ').trim()}`],
        ['Memory', gb(info.totalMem)],
        ['Display', display],
        ['Startup Disk', info.disk ? `${gb(info.disk.total)} (${gb(info.disk.free)} free)` : 'System drive'],
        ['Host', `${info.platform === 'win32' ? 'Windows' : info.platform} ${info.release}`],
      ]
    : [
        ['Processor', navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} logical cores` : 'Not reported'],
        ['Memory', deviceMem ? `About ${deviceMem} GB` : 'Not reported by this browser'],
        ['Display', display],
        ['Startup Disk', 'YourMac HD'],
        ['Host', `${browserName()} on ${hostName()}`],
      ];

  return (
    <div className="about" data-testid="about" data-drag>
      <div className="about-device">
        <div className="about-screen">
          <Wallpaper />
        </div>
        <div className="about-chin" />
        <div className="about-stand" />
        <div className="about-foot" />
      </div>
      <h1>{name}</h1>
      <div className="about-version">Version {__APP_VERSION__}</div>
      <dl className="about-specs">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <button
        className="btn"
        data-no-drag
        onClick={() => {
          sys().launch('settings', { pane: 'general' });
        }}
      >
        More Info…
      </button>
      <footer className="about-foot-note" data-no-drag>
        Open-source software under the MIT License.
        <br />
        <a
          href={REPO}
          onClick={(e) => {
            e.preventDefault();
            if (native) void native.shell.openExternal(REPO);
            else sys().launch('browser', { url: REPO });
          }}
        >
          Source code on GitHub
        </a>
        <br />
        Not affiliated with Apple Inc.
      </footer>
    </div>
  );
}
