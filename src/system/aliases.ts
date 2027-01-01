/**
 * Names people type for real Windows apps, and the words those apps are
 * actually called.
 *
 * Each row is [what people type, the app name fragments it means]. A fragment
 * matches an app whose name, without the vendor and version ("Microsoft",
 * "Adobe", "2025", "(x64)"), is exactly the fragment, or more loosely whose
 * name contains the fragment's words. That way "word" finds Word whether
 * Office calls it "Word" or "Microsoft Word", and never WordPad. When a row
 * has several fragments, the first is what most people mean.
 *
 * Both columns are written in normalised form: lower case, words separated
 * by single spaces. What people type is also matched with the spaces
 * removed, so "vs code" and "vscode" are the same entry.
 */
export const APP_ALIASES: readonly (readonly [typed: readonly string[], targets: readonly string[]])[] = [
  // Office
  [['word', 'ms word', 'winword'], ['word']],
  [['excel', 'ms excel'], ['excel']],
  [['powerpoint', 'ppt', 'pptx'], ['powerpoint']],
  [['outlook'], ['outlook']],
  [['onenote'], ['onenote']],
  [['teams', 'ms teams'], ['teams']],

  // Developer tools
  [['vscode', 'vs code', 'code'], ['visual studio code']],
  [['vs'], ['visual studio']],
  [['cmd', 'command prompt', 'command line'], ['command prompt']],
  [['powershell', 'pwsh'], ['powershell']],
  [['terminal', 'wt'], ['terminal']],
  [['git bash'], ['git bash']],
  [['docker'], ['docker desktop', 'docker']],
  [['postman'], ['postman']],

  // Adobe
  [['ps', 'photoshop'], ['photoshop']],
  [['ai', 'illustrator'], ['illustrator']],
  [['pr', 'premiere'], ['premiere pro', 'premiere']],
  [['lr', 'lightroom'], ['lightroom']],

  // Browsers
  [['chrome'], ['chrome']],
  [['edge', 'msedge'], ['edge']],
  [['firefox'], ['firefox']],
  [['brave'], ['brave']],

  // Windows itself, including the Mac names people bring with them
  [['settings', 'system settings', 'preferences', 'system preferences', 'control'], ['settings']],
  [['store', 'app store', 'ms store'], ['store']],
  [['explorer', 'finder', 'files', 'file explorer', 'windows explorer'], ['file explorer', 'windows explorer']],
  [['task manager', 'activity monitor', 'taskmgr'], ['task manager']],
  [['calc', 'calculator'], ['calculator']],
  [['mail', 'email'], ['outlook', 'mail']],
  [['photos', 'preview'], ['photos']],
  [['notes'], ['sticky notes', 'onenote']],
  [['music'], ['media player', 'spotify']],
  [['snip', 'screenshot', 'snipping tool'], ['snipping tool']],
  [['paint', 'mspaint'], ['paint']],
  [['notepad', 'textedit'], ['notepad']],
  [['control panel'], ['control panel']],
  [['regedit', 'registry'], ['registry editor']],

  // Popular third-party apps
  [['whatsapp'], ['whatsapp']],
  [['zoom'], ['zoom']],
  [['discord'], ['discord']],
  [['spotify'], ['spotify']],
  [['steam'], ['steam']],
  [['obs'], ['obs studio', 'obs']],
  [['vlc'], ['vlc media player', 'vlc']],
  [['7zip', '7z'], ['7 zip']],
  [['winrar', 'rar'], ['winrar']],
  [['figma'], ['figma']],
  [['notion'], ['notion']],
  [['slack'], ['slack']],
];
