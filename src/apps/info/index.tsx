/**
 * Get Info for an app: its icon, name, kind and where it lives, and the Mac
 * ways to change the icon. Drag a picture onto the icon, or select the icon
 * and paste (⌘V); double-click it (or Change Icon…) to choose a file; Delete
 * or Use Default Icon puts the app's own icon back. Opened from the Dock,
 * Launchpad, the desktop and Finder (src/icons/custom/actions.ts).
 */
import { useEffect, useRef, useState } from 'react';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { canCustomize, changeIcon, dropIcon, pasteIcon, restoreDefaultIcon, restorePackIcon, subjectName } from '../../icons/custom/actions';
import { useIconSource, useIcons } from '../../icons/custom/store';
import type { IconSubject } from '../../icons/custom/subject';
import { PATHS_MIME, dragPaths } from '../../shell/dnd';
import { programPathOf } from '../../shell/native/external';
import { useAppMenus } from '../../system/menus';
import { matches } from '../../system/shortcuts';
import { useSystem } from '../../system/store';
import type { AppProps } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './info.css';

function isSubject(v: unknown): v is IconSubject {
  const s = v as IconSubject | null;
  return !!s && typeof s === 'object' && ((s.kind === 'builtin' && typeof s.appId === 'string') || (s.kind === 'windows' && typeof s.name === 'string'));
}

export default function Info({ windowId, props }: AppProps) {
  const subject = isSubject(props.subject) ? props.subject : null;
  if (!subject) return <div className="info-panel">This app is no longer available.</div>;
  return <InfoPanel windowId={windowId} subject={subject} />;
}

function InfoPanel({ windowId, subject }: { windowId: string; subject: IconSubject }) {
  const win = useWindow();
  const name = subjectName(subject);
  const source = useIconSource(subject);
  const readOnly = useIcons((s) => !!s.snap.readOnly);
  const installed = useSystem((s) => (subject.kind === 'windows' && subject.target ? s.externalApps.find((a) => a.target === subject.target) : undefined));
  const [selected, setSelected] = useState(false);
  const [over, setOver] = useState(false);
  const well = useRef<HTMLButtonElement>(null);
  const editable = canCustomize(subject) && !readOnly;

  useEffect(() => {
    win.setTitle(`${name} Info`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  useAppMenus(windowId, () => [], []);

  const where =
    subject.kind === 'builtin'
      ? 'Part of YourMac'
      : (programPathOf(installed, subject.exe) ?? (subject.aumid ? `App ID: ${subject.aumid}` : subject.target && !subject.target.startsWith('shell:') ? subject.target : undefined));
  const kind = subject.kind === 'builtin' ? 'YourMac app' : (subject.kindLabel ?? 'Windows app');
  const sourceLine =
    source.kind === 'custom'
      ? 'Custom icon'
      : source.kind === 'pack'
        ? `From the “${source.packName}” icon pack`
        : source.kind === 'forced-default'
          ? `The app’s own icon${source.packName ? ` (the “${source.packName}” icon pack is not used for it)` : ''}`
          : 'The app’s own icon';

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!editable) return;
    const ev = e.nativeEvent;
    if (matches(ev, '⌘V')) {
      e.preventDefault();
      pasteIcon(subject);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      restoreDefaultIcon(subject);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      changeIcon(subject, well.current?.ownerDocument);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (!editable) return;
    e.preventDefault();
    // A picture file copied in File Explorer may come as a file; otherwise the main process reads the clipboard.
    const file = [...(e.clipboardData?.files ?? [])].find((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|svg|ico|icns|gif|bmp)$/i.test(f.name));
    pasteIcon(subject, file ?? null);
  };

  const accepts = (e: React.DragEvent) => editable && (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(PATHS_MIME));

  return (
    <div className="info-panel" data-testid="info">
      <div className="info-head">
        <button
          ref={well}
          type="button"
          className={`info-well${selected ? ' selected' : ''}${over ? ' over' : ''}`}
          aria-label={`${name} icon${editable ? '. Paste or drop a picture to change it.' : ''}`}
          onFocus={() => setSelected(true)}
          onBlur={() => setSelected(false)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onDoubleClick={() => editable && changeIcon(subject, well.current?.ownerDocument)}
          onDragEnter={(e) => accepts(e) && (e.preventDefault(), setOver(true))}
          onDragOver={(e) => {
            if (!accepts(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            setOver(false);
            if (!accepts(e)) return;
            e.preventDefault();
            const internal = dragPaths(e)[0];
            const file = e.dataTransfer.files?.[0];
            if (internal) dropIcon(subject, { path: internal });
            else if (file) dropIcon(subject, { file });
          }}
          data-testid="info-icon"
        >
          {subject.kind === 'builtin' ? <AppIcon id={subject.appId} size={64} /> : <NativeAppIcon src={installed?.icon} size={64} app={subject} />}
        </button>
        <div className="info-title">
          <div className="info-name" title={name}>
            {name}
          </div>
          <div className="info-kind">{kind}</div>
        </div>
      </div>

      <dl className="info-rows">
        {where && (
          <>
            <dt>Where:</dt>
            <dd className="info-select">{where}</dd>
          </>
        )}
        <dt>Icon:</dt>
        <dd data-testid="info-source">{sourceLine}</dd>
      </dl>

      <div className="info-actions">
        <button className="btn" disabled={!editable} onClick={() => changeIcon(subject, well.current?.ownerDocument)}>
          Change Icon…
        </button>
        <button className="btn" disabled={!editable} onClick={() => pasteIcon(subject)}>
          Paste
        </button>
        {source.kind === 'forced-default' && source.packName ? (
          <button className="btn" disabled={!editable} onClick={() => restorePackIcon(subject)}>
            Use Pack Icon
          </button>
        ) : (
          <button className="btn" disabled={!editable || source.kind === 'default' || source.kind === 'forced-default'} onClick={() => restoreDefaultIcon(subject)}>
            Use Default Icon
          </button>
        )}
      </div>
      <p className="info-note">
        {readOnly
          ? 'Your icons were saved by a newer version of YourMac, so they can’t be changed here.'
          : editable
            ? 'Drag a picture onto the icon, or select the icon and paste. PNG, JPEG, WebP, SVG, ICO and ICNS pictures work. Only YourMac shows this icon; Windows keeps its own.'
            : 'This app’s icon can’t be changed.'}
      </p>
    </div>
  );
}
