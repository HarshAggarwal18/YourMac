/** The start page has no URL. */
export const START = '';

/** Turn what was typed into a URL: a web address or a search. */
export function toUrl(input: string): string {
  const t = input.trim();
  if (!t) return START;
  if (/^(https?|data|blob|file):/i.test(t)) return t;
  if (/^localhost(:\d+)?(\/|$)/.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}
