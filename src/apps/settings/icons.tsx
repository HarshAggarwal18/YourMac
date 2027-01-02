/**
 * Settings › Appearance › Icons: your own app icons, and your icon and pointer
 * packs (docs/packs.md). Import a folder or a .zip, see what each pack holds,
 * drag packs to choose which one wins, export your own icons as a pack.
 */
import { GripVertical } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { packsSupported, resetIcons, setOverride, setPackEnabled, setPackOrder } from '../../icons/custom/backend';
import { useIcons } from '../../icons/custom/store';
import type { IconOverride, PackSummary } from '../../icons/custom/types';
import { customIconUrl, packIconUrl } from '../../icons/custom/urls';
import { formatSize } from '../../system/fs';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { Group, Row, Toggle } from './ui';
import './icons.css';

const alert = (title: string, message?: string) => sys().showAlert({ appId: 'settings', title, message, buttons: [{ label: 'OK', primary: true }] });
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const KEY_KIND: Record<string, string> = { app: 'YourMac app', aumid: 'Windows app', exe: 'Program', name: 'App name' };

function pointerLine(p: NonNullable<PackSummary['sections']['pointers']>): string {
  const n = p.roles.length;
  const check = p.verified === true ? 'checked by Windows' : p.verified === false ? 'Windows couldn’t load them' : 'not checked by Windows yet';
  return `${n} pointer${n === 1 ? '' : 's'} (${check})`;
}

function CustomIconList({ overrides }: { overrides: [string, IconOverride][] }) {
  const blobUrls = useIcons((s) => s.blobUrls);
  return (
    <div className="st-icons-list" role="list">
      {overrides.map(([key, o]) => {
        const src = 'default' in o ? null : native?.icons ? customIconUrl(o.h) : (blobUrls[o.h] ?? null);
        const kind = KEY_KIND[key.slice(0, key.indexOf(':'))] ?? '';
        return (
          <div className="st-icons-item" role="listitem" key={key}>
            <span className="st-icons-thumb">{src ? <img src={src} alt="" /> : null}</span>
            <span className="st-icons-label">
              <span>{o.label || key.slice(key.indexOf(':') + 1)}</span>
              <span className="st-row-sub">{'default' in o ? `${kind} · uses its own icon, not the pack’s` : kind}</span>
            </span>
            <button className="btn" onClick={() => void setOverride(key, null).catch((err) => alert('The icon couldn’t be changed', errorText(err)))}>
              {'default' in o ? 'Use Pack Icon' : 'Use Default'}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function IconsSection() {
  const snap = useIcons((s) => s.snap);
  const followLook = useSettings((s) => s.customIconsFollowLook);
  const userName = useSettings((s) => s.userName);
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [showList, setShowList] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  useEffect(() => {
    if (!native?.packs) return;
    const load = () => void native!.packs!.list().then(setPacks, () => setPacks([]));
    load();
    const offChanged = native.packs.onChanged(load);
    const offProgress = native.packs.onProgress((p) => setBusy(p.total ? `Converting icons… ${p.done} of ${p.total}` : 'Importing…'));
    return () => {
      offChanged();
      offProgress();
    };
  }, []);

  const overrides = Object.entries(snap.overrides).sort((a, b) => (a[1].label ?? a[0]).localeCompare(b[1].label ?? b[0]));
  const customCount = overrides.filter(([, o]) => !('default' in o)).length;
  const iconPacks = snap.packs; // priority order
  const rows = useMemo(() => {
    const byId = new Map(packs.map((p) => [p.id, p]));
    const ordered = iconPacks.map((p) => ({ icon: p, summary: byId.get(p.id) }));
    const rest = packs.filter((p) => !iconPacks.some((i) => i.id === p.id)).map((summary) => ({ icon: undefined, summary }));
    return [...ordered, ...rest];
  }, [packs, iconPacks]);

  const importPack = async (kind: 'folder' | 'zip') => {
    if (!native?.packs) return;
    setBusy('Importing…');
    try {
      const r = await native.packs.import({ kind });
      if (r.canceled) return;
      if (!r.ok) return alert('The pack couldn’t be imported', r.error);
      const list = await native.packs.list().catch(() => []);
      setPacks(list);
      const got = list.find((p) => p.id === r.id);
      const parts = [
        got?.sections.icons ? `${got.sections.icons.count} icon${got.sections.icons.count === 1 ? '' : 's'}` : '',
        got?.sections.pointers ? pointerLine(got.sections.pointers) : '',
      ].filter(Boolean);
      alert(`“${got?.name ?? 'The pack'}” was imported`, [parts.join(' and '), ...(r.warnings ?? []).slice(0, 8)].filter(Boolean).join('\n'));
    } catch (err) {
      alert('The pack couldn’t be imported', errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const removePack = (p: PackSummary) =>
    sys().showAlert({
      appId: 'settings',
      title: `Remove “${p.name}”?`,
      message: 'The pack is moved to the Recycle Bin. Apps go back to their own icons.' + (p.sections.pointers ? ' If its pointers are in use, choose other pointers first.' : ''),
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Remove',
          destructive: true,
          primary: true,
          action: () => void native?.packs?.remove({ id: p.id }).catch((err) => alert('The pack couldn’t be removed', errorText(err))),
        },
      ],
    });

  const move = (id: string, to: number) => {
    const ids = iconPacks.map((p) => p.id).filter((x) => x !== id);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id);
    void setPackOrder(ids).catch((err) => alert('The order couldn’t be changed', errorText(err)));
  };

  const exportIcons = async () => {
    if (!native?.packs) return;
    try {
      const r = await native.packs.export({ name: `${userName || 'My'}’s Icons`, author: userName });
      if (r) alert('Your icons were exported', `${r.count} icon${r.count === 1 ? '' : 's'} saved to ${r.path}. Import the file on another PC in Settings › Appearance › Icons.`);
    } catch (err) {
      alert('Your icons couldn’t be exported', errorText(err));
    }
  };

  const confirmReset = () =>
    sys().showAlert({
      appId: 'settings',
      title: 'Reset all custom icons?',
      message: 'Every app goes back to its own icon (or its icon pack’s). Your pictures are moved to the Recycle Bin. Packs stay installed.',
      buttons: [
        { label: 'Cancel' },
        { label: 'Reset', destructive: true, primary: true, action: () => void resetIcons(false).catch((err) => alert('The icons couldn’t be reset', errorText(err))) },
      ],
    });

  return (
    <>
      <Group
        title="Icons"
        footer="Your own icons come first, then icon packs from top to bottom. Only YourMac shows them: Windows keeps its own icons. Use only pictures you have the right to use."
      >
        <Row
          label="Custom icons"
          sub={customCount ? `${customCount} app${customCount === 1 ? '' : 's'} with your own icon` : 'None yet. Right-click an app in the Dock or Launchpad and choose Get Info.'}
        >
          <div className="st-btn-row">
            {overrides.length > 0 && (
              <button className="btn" onClick={() => setShowList((v) => !v)} aria-expanded={showList}>
                {showList ? 'Hide' : 'Show'}
              </button>
            )}
            {packsSupported && customCount > 0 && (
              <button className="btn" onClick={() => void exportIcons()}>
                Export as Pack…
              </button>
            )}
            {overrides.length > 0 && (
              <button className="btn" disabled={!!snap.readOnly} onClick={confirmReset}>
                Reset All…
              </button>
            )}
          </div>
        </Row>
        {showList && overrides.length > 0 && <CustomIconList overrides={overrides} />}
        <Row label="Apply icon style to custom icons" sub="Dark, Clear and Tinted recolour your own and pack icons too. Off: they are shown as they are.">
          <Toggle value={followLook} onChange={(v) => useSettings.getState().set({ customIconsFollowLook: v })} label="Apply icon style to custom icons" />
        </Row>
      </Group>

      <Group
        title="Icon & Pointer Packs"
        footer={
          packsSupported
            ? 'A pack is a folder or .zip of pictures named after apps (for example “Google Chrome.png”), pointer files (.cur, .ani), or both, with an optional pack.json. Drag packs to change which one wins. Pointers from a pack are chosen in the pointer settings.'
            : 'Icon and pointer packs need the YourMac desktop app.'
        }
      >
        {rows.map(({ icon, summary }, i) => {
          const id = icon?.id ?? summary!.id;
          const name = summary?.name ?? icon?.name ?? id;
          const sub = [
            summary?.author ? `by ${summary.author}` : icon?.author ? `by ${icon.author}` : '',
            icon ? `${icon.entries.length} icon${icon.entries.length === 1 ? '' : 's'}` : '',
            summary?.sections.pointers ? pointerLine(summary.sections.pointers) : '',
            summary?.sections.windowButtons ? 'window buttons (not supported yet)' : '',
            summary?.license ?? icon?.license ?? '',
            summary?.bytes ? formatSize(summary.bytes) : '',
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div
              key={id}
              className={`st-pack${dragId === id ? ' dragging' : ''}`}
              draggable={!!icon}
              onDragStart={(e) => {
                if (!icon) return;
                setDragId(id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', id);
              }}
              onDragEnd={() => setDragId(null)}
              onDragOver={(e) => {
                if (dragId && icon && dragId !== id) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId && icon && dragId !== id) move(dragId, iconPacks.findIndex((p) => p.id === id));
                setDragId(null);
              }}
              data-testid="icon-pack"
            >
              <Row
                icon={
                  icon ? (
                    <span className="st-pack-strip">
                      <GripVertical size={12} className="st-pack-grip" aria-hidden="true" />
                      {icon.entries.slice(0, 4).map((e) => {
                        const src = packIconUrl(icon.id, e.icon.h);
                        return src ? <img key={e.icon.h + e.file} src={src} alt="" /> : null;
                      })}
                    </span>
                  ) : undefined
                }
                label={name}
                sub={sub}
              >
                <div className="st-btn-row">
                  {icon && (
                    <>
                      <button className="btn st-icon-btn" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => move(id, i - 1)}>
                        ↑
                      </button>
                      <button className="btn st-icon-btn" aria-label={`Move ${name} down`} disabled={i >= iconPacks.length - 1} onClick={() => move(id, i + 1)}>
                        ↓
                      </button>
                      <Toggle value={icon.enabled} onChange={(v) => void setPackEnabled(id, v).catch((err) => alert('The pack couldn’t be changed', errorText(err)))} label={`Use ${name}`} />
                    </>
                  )}
                  {summary && (
                    <button className="btn" onClick={() => removePack(summary)}>
                      Remove…
                    </button>
                  )}
                </div>
              </Row>
            </div>
          );
        })}
        {packsSupported && (
          <Row label={busy ?? (rows.length ? 'Add another pack' : 'No packs yet')} sub={busy ? undefined : 'Folders and .zip files up to 200 MB, 2000 files'}>
            <div className="st-btn-row">
              <button className="btn" disabled={!!busy || !!snap.readOnly} onClick={() => void importPack('folder')}>
                Import Folder…
              </button>
              <button className="btn" disabled={!!busy || !!snap.readOnly} onClick={() => void importPack('zip')}>
                Import Zip…
              </button>
            </div>
          </Row>
        )}
      </Group>
    </>
  );
}
