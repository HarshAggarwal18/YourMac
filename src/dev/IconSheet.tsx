import { AppIcon, FileIcon, FolderIcon, Logo, NativeAppIcon } from '../icons/AppIcon';

const IDS = ['finder', 'launchpad', 'mission', 'browser', 'notes', 'calendar', 'reminders', 'music', 'terminal', 'calculator', 'camera', 'settings', 'textedit', 'preview', 'clock', 'activity', 'about', 'downloads', 'trash', 'trash-full', 'drive'];

/** Open the app with #icons to review the icon set. */
export function IconSheet() {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, padding: 32, background: 'linear-gradient(#8a7cf0,#f4a28c)', height: '100%', alignContent: 'flex-start' }}>
      {IDS.map((id) => (
        <div key={id} style={{ textAlign: 'center', color: '#fff', width: 96 }}>
          <AppIcon id={id} size={96} />
          <div>{id}</div>
        </div>
      ))}
      {['documents', 'desktop', 'pictures', 'music', 'movies', 'applications', 'home', undefined].map((s) => (
        <div key={s ?? 'plain'} style={{ textAlign: 'center', color: '#fff', width: 96 }}>
          <FolderIcon size={96} symbol={s} />
          <div>{s ?? 'folder'}</div>
        </div>
      ))}
      {['txt', 'md', 'pdf', 'json', 'mp3', 'zip'].map((e) => (
        <div key={e} style={{ textAlign: 'center', color: '#fff', width: 96 }}>
          <FileIcon size={96} ext={e} />
          <div>{e}</div>
        </div>
      ))}
      <div style={{ textAlign: 'center', color: '#fff', width: 96 }}>
        <NativeAppIcon size={96} />
        <div>native</div>
      </div>
      <div style={{ textAlign: 'center', color: '#fff', width: 96 }}>
        <Logo size={96} color="#fff" />
        <div>logo</div>
      </div>
    </div>
  );
}
