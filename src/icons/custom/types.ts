/**
 * What window.yourmac.icons and window.yourmac.packs (electron/preload.cjs)
 * exchange with the main process (electron/icons.cjs, electron/packs.cjs).
 * See docs/packs.md for the pack format.
 */

/** A stored icon: its sha1 and what is in the picture ("s=512x512&box=…&oc=0", src/icons/iconFit.ts). */
export interface IconRef {
  h: string;
  m: string;
}

export interface ImportedIcon extends IconRef {
  /** The picture's own size before it was scaled to 512 px. */
  srcW: number;
  srcH: number;
  /** For example "may look blurry" for a small picture. */
  warning?: string;
}

/** Your own icon for an app, or "use the app's own icon even if a pack has one". */
export type IconOverride = (IconRef & { label?: string; at: number }) | { default: true; label?: string; at: number };

export type IconLook = 'dark' | 'clear' | 'tinted';

export interface PackEntry {
  /** Lower-case (cleanName) values; any one matching is enough. */
  match: { aumid?: string[]; exe?: string[]; name?: string[]; app?: string[] };
  /** Made from a file name: * and ? are not wildcards. */
  literal?: boolean;
  icon: IconRef;
  variants?: Partial<Record<IconLook, IconRef>>;
  /** The file it came from, as the pack named it. */
  file: string;
}

export interface IconPackInfo {
  id: string;
  name: string;
  author?: string;
  license?: string;
  looks: 'keep' | 'follow';
  enabled: boolean;
  importedAt: number;
  entries: PackEntry[];
}

export interface IconsSnapshot {
  version: 1;
  overrides: Record<string, IconOverride>;
  /** Packs with icons, first = highest priority. */
  packs: IconPackInfo[];
  /** The icon settings were saved by a newer YourMac: nothing can be changed. */
  readOnly?: boolean;
}

export interface IconsBridge {
  initial(): IconsSnapshot | null;
  state(): Promise<IconsSnapshot>;
  importImage(req: { bytes: Uint8Array; name?: string } | { path: string; name?: string }): Promise<ImportedIcon>;
  pickImage(): Promise<ImportedIcon | null>;
  fromClipboard(): Promise<ImportedIcon | null>;
  /** value: an icon hash, 'default' (ignore packs for this app) or null (back to normal). */
  setOverride(key: string, value: string | 'default' | null, label?: string): Promise<IconsSnapshot>;
  setPackOrder(ids: string[]): Promise<IconsSnapshot>;
  setPackEnabled(id: string, on: boolean): Promise<IconsSnapshot>;
  reset(req?: { packs?: boolean }): Promise<IconsSnapshot>;
  onChanged(cb: (snap: IconsSnapshot) => void): () => void;
}

/** One row of packs.list(). */
export interface PackSummary {
  id: string;
  name: string;
  author?: string;
  license?: string;
  sections: {
    icons?: { count: number };
    /** verified: Windows loaded every file (true), refused one (false), or could not check yet (null). */
    pointers?: { roles: string[]; verified: boolean | null };
    windowButtons?: { supported: false };
  };
  bytes: number;
  importedAt: number;
}

export interface PackImportResult {
  ok: boolean;
  id?: string;
  error?: string;
  warnings?: string[];
  /** The person closed the file dialog. */
  canceled?: boolean;
}

export interface PacksBridge {
  list(): Promise<PackSummary[]>;
  import(req: { kind: 'folder' | 'zip' }): Promise<PackImportResult>;
  remove(req: { id: string }): Promise<boolean>;
  export(req?: { name?: string; author?: string; license?: string }): Promise<{ path: string; count: number } | null>;
  onChanged(cb: () => void): () => void;
  onProgress(cb: (p: { id: string; done: number; total: number }) => void): () => void;
}
