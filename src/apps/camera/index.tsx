import { Camera as CameraIcon, CameraOff, Sparkles, Video } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openEntry } from '../../shell/open';
import { fs, onFsChange, paths, type FsEntry } from '../../system/fs';
import { useAppMenus } from '../../system/menus';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { docOf, eventPoint } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './camera.css';

/** Effects are plain CSS filters, applied the same way to the saved photo. */
const EFFECTS: { name: string; filter: string }[] = [
  { name: 'Normal', filter: 'none' },
  { name: 'Mono', filter: 'grayscale(1) contrast(1.1)' },
  { name: 'Sepia', filter: 'sepia(0.85) contrast(1.05)' },
  { name: 'Vivid', filter: 'saturate(1.9) contrast(1.1)' },
  { name: 'Cool', filter: 'hue-rotate(185deg) saturate(1.2)' },
  { name: 'Faded', filter: 'contrast(0.8) brightness(1.15) saturate(0.6)' },
  { name: 'Noir', filter: 'grayscale(1) contrast(1.8) brightness(0.9)' },
  { name: 'Negative', filter: 'invert(1)' },
  { name: 'Glow', filter: 'brightness(1.25) contrast(0.9) saturate(1.3) blur(0.6px)' },
];

type Mode = 'photo' | 'video';
type Status = 'starting' | 'live' | { error: string; detail: string };

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
};

function explain(err: unknown): { error: string; detail: string } {
  const name = (err as DOMException)?.name;
  if (!navigator.mediaDevices?.getUserMedia)
    return { error: 'Camera not available', detail: 'This browser only allows camera access on secure (https or localhost) pages.' };
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return { error: 'Camera access was denied', detail: 'Allow camera access for this page in your browser or in Windows Settings › Privacy › Camera, then try again.' };
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { error: 'No camera found', detail: 'Connect a camera and try again.' };
  if (name === 'NotReadableError') return { error: 'The camera is in use', detail: 'Another app is using the camera. Close it and try again.' };
  return { error: 'The camera couldn’t be started', detail: String((err as Error)?.message ?? err) };
}

export default function Camera({ windowId }: AppProps) {
  const win = useWindow();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [status, setStatus] = useState<Status>('starting');
  const [mode, setMode] = useState<Mode>('photo');
  const [effect, setEffect] = useState(0);
  const [showEffects, setShowEffects] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [recording, setRecording] = useState<number | null>(null);
  const [shots, setShots] = useState<FsEntry[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [useTimer, setUseTimer] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | undefined>();
  const dir = paths.join(fs.dirs.pictures, 'Camera');

  const start = useCallback(async () => {
    setStatus('starting');
    stream.current?.getTracks().forEach((t) => t.stop());
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: deviceId ? { deviceId: { exact: deviceId } } : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      stream.current = s;
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play().catch(() => undefined);
      }
      setStatus('live');
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === 'videoinput'));
    } catch (err) {
      setStatus(explain(err));
    }
  }, [deviceId]);

  useEffect(() => {
    void start();
    return () => {
      recorder.current?.state === 'recording' && recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
    };
  }, [start]);

  // The strip of recent photos and videos from ~/Pictures/Camera.
  const loadShots = useCallback(async () => {
    const list = await fs.list(dir).catch(() => [] as FsEntry[]);
    const media = list.filter((e) => /\.(png|jpe?g|webm)$/i.test(e.name)).sort((a, b) => b.mtime - a.mtime).slice(0, 30);
    setShots(media);
    const urls: Record<string, string> = {};
    for (const e of media) if (!e.name.endsWith('.webm')) urls[e.path] = await fs.url(e.path).catch(() => '');
    setThumbs(urls);
  }, [dir]);
  useEffect(() => {
    void loadShots();
    return onFsChange((dirs) => {
      if ([...dirs].includes(dir)) void loadShots();
    });
  }, [loadShots, dir]);

  useEffect(() => {
    win.setTitle('Camera');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ensureDir = async () => {
    if (!(await fs.stat(dir))) await fs.mkdir(dir);
  };

  const capture = async () => {
    const v = video.current;
    if (!v || status !== 'live') return;
    const c = docOf(v).createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const ctx = c.getContext('2d')!;
    // Save what the preview shows: mirrored, with the effect.
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
    ctx.filter = EFFECTS[effect].filter;
    ctx.drawImage(v, 0, 0);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 350);
    if (!useSettings.getState().muted) shutterSound();
    try {
      await ensureDir();
      await fs.writeDataUrl(paths.join(dir, `Photo ${stamp()}.png`), c.toDataURL('image/png'));
    } catch (err) {
      sys().notify({ appId: 'camera', title: 'The photo couldn’t be saved', body: String((err as Error)?.message ?? err) });
    }
  };

  const takePhoto = () => {
    if (countdown !== null || status !== 'live') return;
    if (!useTimer) return void capture();
    let n = 3;
    setCountdown(n);
    const tick = () => {
      n -= 1;
      if (n === 0) {
        setCountdown(null);
        void capture();
      } else {
        setCountdown(n);
        window.setTimeout(tick, 1000);
      }
    };
    window.setTimeout(tick, 1000);
  };

  const toggleRecording = () => {
    if (recorder.current?.state === 'recording') {
      recorder.current.stop();
      return;
    }
    if (!stream.current || typeof MediaRecorder === 'undefined') return;
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream.current, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm' });
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      setRecording(null);
      const blob = new Blob(chunks, { type: 'video/webm' });
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          await ensureDir();
          await fs.writeDataUrl(paths.join(dir, `Movie ${stamp()}.webm`), String(reader.result));
        } catch (err) {
          sys().notify({ appId: 'camera', title: 'The movie couldn’t be saved', body: String((err as Error)?.message ?? err) });
        }
      };
      reader.readAsDataURL(blob);
    };
    r.start(1000);
    recorder.current = r;
    setRecording(Date.now());
  };

  const [, tick] = useState(0);
  useEffect(() => {
    if (recording === null) return;
    const t = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(t);
  }, [recording]);
  const elapsed = recording ? Math.floor((Date.now() - recording) / 1000) : 0;

  const shutter = () => (mode === 'photo' ? takePhoto() : toggleRecording());

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: mode === 'photo' ? 'Take Photo' : recording ? 'Stop Recording' : 'Record Video', shortcut: '⌘T', disabled: status !== 'live', action: shutter },
          { label: 'Open Photos Folder', action: () => openEntry({ path: dir, kind: 'dir', name: 'Camera' }) },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Photo', checked: mode === 'photo', disabled: recording !== null, action: () => setMode('photo') },
          { label: 'Video', checked: mode === 'video', disabled: recording !== null, action: () => setMode('video') },
          { separator: true },
          { label: 'Show Effects', checked: showEffects, action: () => setShowEffects((v) => !v) },
          { label: '3-Second Countdown', checked: useTimer, action: () => setUseTimer((v) => !v) },
        ],
      },
      {
        title: 'Camera',
        items: devices.length
          ? devices.map((d, i) => ({ label: d.label || `Camera ${i + 1}`, checked: (deviceId ?? devices[0]?.deviceId) === d.deviceId, action: () => setDeviceId(d.deviceId) }))
          : [{ label: 'No Cameras', disabled: true }],
      },
    ],
    [mode, status, recording, showEffects, useTimer, devices, deviceId, effect],
  );

  const err = typeof status === 'object' ? status : null;

  return (
    <div className="camera" data-testid="camera">
      <div className="cam-stage">
        <video ref={video} className="cam-video" muted playsInline style={{ filter: EFFECTS[effect].filter, opacity: status === 'live' ? 1 : 0 }} />
        {showEffects && status === 'live' && (
          <div className="cam-effects">
            {EFFECTS.map((fx, i) => (
              <button key={fx.name} className={`cam-fx${i === effect ? ' on' : ''}`} onClick={() => setEffect(i)}>
                <div className="cam-fx-swatch" style={{ filter: fx.filter }} />
                <span>{fx.name}</span>
              </button>
            ))}
          </div>
        )}
        {status === 'starting' && <div className="cam-msg">Starting camera…</div>}
        {err && (
          <div className="cam-msg error">
            <CameraOff size={42} strokeWidth={1.4} />
            <h3>{err.error}</h3>
            <p>{err.detail}</p>
            <button className="btn" onClick={() => void start()}>
              Try Again
            </button>
          </div>
        )}
        {countdown !== null && <div className="cam-count" key={countdown}>{countdown}</div>}
        {recording !== null && (
          <div className="cam-rec">
            <span /> {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
          </div>
        )}
        {flash && <div className="cam-flash" />}
      </div>

      <div className="cam-bar">
        <div className="cam-modes">
          <button className={mode === 'photo' ? 'on' : ''} onClick={() => setMode('photo')} disabled={recording !== null} title="Photo">
            <CameraIcon size={15} />
          </button>
          <button className={mode === 'video' ? 'on' : ''} onClick={() => setMode('video')} disabled={recording !== null} title="Video">
            <Video size={15} />
          </button>
        </div>
        <button
          className={`cam-shutter${mode === 'video' ? ' video' : ''}${recording !== null ? ' recording' : ''}`}
          onClick={shutter}
          disabled={status !== 'live'}
          aria-label={mode === 'photo' ? 'Take photo' : 'Record'}
          data-testid="camera-shutter"
        >
          {mode === 'photo' ? <CameraIcon size={20} /> : <span className="cam-rec-dot" />}
        </button>
        <button className={`btn cam-fx-btn${showEffects ? ' on' : ''}`} onClick={() => setShowEffects((v) => !v)} disabled={status !== 'live'}>
          <Sparkles size={13} /> Effects
        </button>
      </div>

      <div className="cam-strip">
        {shots.length === 0 && <div className="cam-strip-empty">Photos you take are saved to Pictures › Camera.</div>}
        {shots.map((e) => (
          <button
            key={e.path}
            className="cam-thumb"
            title={e.name}
            onDoubleClick={() => openEntry(e)}
            onClick={() => openEntry(e)}
            onContextMenu={(ev) => {
              ev.preventDefault();
              const p = eventPoint(ev.nativeEvent);
              sys().openContextMenu(p.x, p.y, [
                { label: 'Open', action: () => openEntry(e) },
                { label: 'Move to Trash', action: () => void fs.trash(e.path) },
              ]);
            }}
          >
            {thumbs[e.path] ? <img src={thumbs[e.path]} alt="" draggable={false} /> : <Video size={16} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A short synthesized click, so no recorded sound is shipped. */
function shutterSound() {
  try {
    const ctx = new AudioContext();
    const len = Math.floor(ctx.sampleRate * 0.08);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = 0.35 * useSettings.getState().volume;
    src.buffer = buf;
    src.connect(gain).connect(ctx.destination);
    src.start();
    src.onended = () => void ctx.close();
  } catch {
    /* audio unavailable */
  }
}
