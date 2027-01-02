import { useWallpaperBackground } from './useWallpaper';

/** The desktop picture. A wallpaper with a dark variant follows the appearance. */
export function Wallpaper({ blur = 0 }: { blur?: number }) {
  const background = useWallpaperBackground();
  return (
    <div className="wallpaper" data-testid="wallpaper">
      <div
        className="wallpaper-layer"
        style={{ background, filter: blur ? `blur(${blur}px) saturate(1.1)` : undefined, inset: blur ? -blur * 2 : 0 }}
      />
    </div>
  );
}
