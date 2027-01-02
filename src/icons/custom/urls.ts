/**
 * The only places icon URLs are made. They are built from a sha1 and a pack id
 * and nothing else, never from text a pack or a page supplied: the page's
 * Content-Security-Policy allows remote pictures, so this is what keeps every
 * custom or pack icon local (tests/unit/icon-resolve.test.ts checks it).
 * main.cjs serves both hosts from electron/icons.cjs before its generic file
 * branch.
 */

const HASH = /^[a-f0-9]{40}$/;
const PACK_ID = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
/** What is in the picture (electron/iconmeta.cjs iconQuery), read back by src/icons/iconFit.ts. */
const META = /^s=\d{1,4}x\d{1,4}&box=(none|\d{1,4},\d{1,4},\d{1,4},\d{1,4})&oc=[01]$/;

export const isIconHash = (h: unknown): h is string => typeof h === 'string' && HASH.test(h);
export const isPackId = (id: unknown): id is string => typeof id === 'string' && PACK_ID.test(id);

const withMeta = (url: string, m?: string) => (m && META.test(m) ? `${url}?${m}` : url);

/** yourmac-file://custom-icon/<sha1>.png, or null for anything that is not a sha1. */
export function customIconUrl(h: string, m?: string): string | null {
  return isIconHash(h) ? withMeta(`yourmac-file://custom-icon/${h}.png`, m) : null;
}

/** yourmac-file://pack-icon/<pack id>/<sha1>.png, or null for anything that is not a pack id and a sha1. */
export function packIconUrl(id: string, h: string, m?: string): string | null {
  return isPackId(id) && isIconHash(h) ? withMeta(`yourmac-file://pack-icon/${id}/${h}.png`, m) : null;
}
