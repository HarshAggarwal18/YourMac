import { useEffect, useState } from 'react';
import { useSettings } from '../system/settings';
import { loadCustomWallpaper, wallpaperById } from '../system/wallpapers';
import { useTheme } from './theme';

/** The desktop picture. A wallpaper with a dark variant follows the appearance. */
export function Wallpaper({ blur = 0 }: { blur?: number }) {
  const id = useSettings((s) => s.wallpaper);
  const theme = useTheme();
  const [custom, setCustom] = useState<string | undefined>();
  useEffect(() => {
    if (id !== 'custom') return;
    const load = () => void loadCustomWallpaper().then(setCustom);
    load();
    window.addEventListener('yourmac:wallpaper', load);
    return () => window.removeEventListener('yourmac:wallpaper', load);
  }, [id]);
  const wp = wallpaperById(id);
  const background =
    id === 'custom' && custom ? `url("${custom}") center / cover no-repeat` : theme === 'dark' && wp.darkCss ? wp.darkCss : wp.css;
  return (
    <div className="wallpaper" data-testid="wallpaper">
      <div
        className="wallpaper-layer"
        style={{ background, filter: blur ? `blur(${blur}px) saturate(1.1)` : undefined, inset: blur ? -blur * 2 : 0 }}
      />
    </div>
  );
}
