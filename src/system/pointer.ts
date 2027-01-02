/**
 * The pointer setting (System Settings › Appearance › Pointer) and what the
 * native helper is asked for. Pure: no store, no bridge, so it can be tested
 * and shared by the settings pane and src/shell/native/pointer.ts.
 *
 *   "windows"     Windows' own pointers (YourMac puts back whatever was there)
 *   "graphite"    YourMac's black pointer with a white outline (original design)
 *   "snow"        the same in white with a black outline
 *   "pack:<id>"   the pointers of a pointer pack the person imported
 *
 * The helper draws and installs the pointers (native/helper/src/win/cursors.rs),
 * records Windows' own first, and puts them back when YourMac quits, after a
 * crash and from the uninstaller.
 */

export type PointerChoice = 'windows' | 'graphite' | 'snow' | `pack:${string}`;

/** The same rule as the helper's and Electron's (packs contract: [a-z0-9-]{1,48}). */
export const PACK_ID = /^[a-z0-9-]{1,48}$/;

export function isPointerChoice(v: unknown): v is PointerChoice {
  if (v === 'windows' || v === 'graphite' || v === 'snow') return true;
  return typeof v === 'string' && v.startsWith('pack:') && PACK_ID.test(v.slice(5));
}

/** A stored value that is no longer understood falls back to YourMac's pointer. */
export const pointerChoice = (v: unknown): PointerChoice => (isPointerChoice(v) ? v : 'graphite');

/** What the helper is asked for: null means "put Windows' own pointers back" (cursors.restore). */
export function pointerRequest(choice: PointerChoice, shadow: boolean): { style: string; shadow: boolean } | null {
  if (choice === 'windows') return null;
  return { style: choice, shadow };
}

/** The pack id of a pack choice. */
export const packOf = (choice: PointerChoice): string | null => (choice.startsWith('pack:') ? choice.slice(5) : null);

/** cursors.status, as the helper reports it (native/helper/src/win/cursors.rs `status`). */
export interface PointerStatus {
  /** "graphite" | "snow" | "pack:<id>" while YourMac's scheme is in place, else null. */
  applied: string | null;
  /** The registry still holds YourMac's scheme. */
  ours: boolean;
  scheme: string | null;
  cursorBaseSize: number | null;
  dpi: number;
  effectiveSize: number;
  highContrast: boolean;
  /** Windows' accessibility pointer style (Settings › Accessibility › Mouse pointer and touch) is in use. */
  eoaActive: boolean;
  systemShadow: boolean | null;
  recorded: boolean;
  /** The person replaced YourMac's pointers in Windows; the last restore left theirs alone. */
  keptByPerson: boolean;
}

export function parseStatus(v: unknown): PointerStatus | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  return {
    applied: typeof o.applied === 'string' ? o.applied : null,
    ours: o.ours === true,
    scheme: typeof o.scheme === 'string' ? o.scheme : null,
    cursorBaseSize: typeof o.cursorBaseSize === 'number' ? o.cursorBaseSize : null,
    dpi: num(o.dpi, 96),
    effectiveSize: num(o.effectiveSize, 32),
    highContrast: o.highContrast === true,
    eoaActive: o.eoaActive === true,
    systemShadow: typeof o.systemShadow === 'boolean' ? o.systemShadow : null,
    recorded: o.recorded === true,
    keptByPerson: o.keptByPerson === true,
  };
}

/** Why YourMac leaves the pointers alone right now, in the person's words; null when it does not. */
export function pointerBlockedReason(st: Pick<PointerStatus, 'highContrast' | 'eoaActive'> | null): string | null {
  if (!st) return null;
  if (st.highContrast) return 'High contrast is on in Windows, so Windows’ own high-contrast pointers stay.';
  if (st.eoaActive)
    return 'You picked a pointer style in Windows’ accessibility settings (Mouse pointer and touch), so YourMac leaves your pointers alone.';
  return null;
}

/** One picture from cursors.preview. */
export interface PreviewRole {
  name: string;
  hotspot: [number, number];
  /** base64 PNG; null for a pack role that shows Windows' own pointer. */
  png: string | null;
}

/** The pointers the pane shows, in this order. */
export const PREVIEW_ROLES = ['Arrow', 'Hand', 'IBeam', 'Wait'] as const;

export function parsePreview(v: unknown): PreviewRole[] {
  const roles = v && typeof v === 'object' ? (v as { roles?: unknown }).roles : undefined;
  if (!Array.isArray(roles)) return [];
  const out: PreviewRole[] = [];
  for (const r of roles) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (typeof o.name !== 'string') continue;
    const hs = Array.isArray(o.hotspot) && o.hotspot.length === 2 && o.hotspot.every((n) => typeof n === 'number') ? (o.hotspot as [number, number]) : [0, 0];
    // Only plain base64 reaches an <img src>: nothing else can be smuggled into the data URL.
    const png = typeof o.png === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(o.png) ? o.png : null;
    out.push({ name: o.name, hotspot: [hs[0], hs[1]], png });
  }
  return out;
}

/** A pack as packs:list reports it (Electron, electron/packs.cjs), reduced to what the pointer pane needs. */
export interface PointerPackInfo {
  id: string;
  name: string;
  /** true: the helper checked every pointer; null: not checked (no helper). */
  verified: boolean | null;
}

export function pointerPacks(list: unknown): PointerPackInfo[] {
  if (!Array.isArray(list)) return [];
  const out: PointerPackInfo[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const o = p as { id?: unknown; name?: unknown; sections?: { pointers?: { verified?: unknown } } };
    const ptr = o.sections && typeof o.sections === 'object' ? o.sections.pointers : undefined;
    if (typeof o.id !== 'string' || !PACK_ID.test(o.id) || !ptr || typeof ptr !== 'object') continue;
    out.push({
      id: o.id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : o.id,
      verified: typeof ptr.verified === 'boolean' ? ptr.verified : null,
    });
  }
  return out;
}

/** 2 s, 4 s, 8 s ... at most a minute, for the nth failure in a row; null after 6. */
export const backoff = (failures: number) => (failures > 6 ? null : Math.min(60_000, 2000 * 2 ** (failures - 1)));
