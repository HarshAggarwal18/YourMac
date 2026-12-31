# Contributing to YourMac

Thanks for helping. This guide covers setup, where things live and the few rules that keep the project healthy.

## Setup

```bash
npm install
npm run dev        # browser build at http://localhost:5173
npm run desktop:dev  # Electron window against the dev server (run `npm run dev` first)
```

Before opening a pull request, run:

```bash
npm run typecheck
npm test
npm run e2e
```

## Where things live

- `src/system/`: state (`store.ts`), settings, keyboard dispatch, the filesystem (`fs/`) and the native bridge types (`native.ts`).
- `src/shell/`: everything that isn't an app: menu bar, Dock, windows, desktop icons and overlays.
- `src/apps/<app>/`: one folder per app, registered in `src/apps/registry.ts` and loaded on demand.
- `electron/`: `main.cjs` implements the bridge, `preload.cjs` exposes it as `window.yourmac`, and `paths.cjs` maps YourMac paths to host paths.

### Adding an app

1. Create `src/apps/<id>/index.tsx` with a default export that takes `AppProps`.
2. Register it in `src/apps/registry.ts` (name, title bar style, size, file types it opens).
3. Add an icon in `src/icons/AppIcon.tsx`.
4. Register menus with `useAppMenus(windowId, () => [...], deps)`. Write shortcuts with Mac glyphs (`⇧⌘N`); they're mapped to the PC keyboard automatically.

### Adding a native feature

1. Add the method to `NativeBridge` in `src/system/native.ts`.
2. Implement it in `electron/main.cjs` with `handle('area:name', …)` and expose it in `electron/preload.cjs`.
3. Give the browser build a fallback, or a clear message when there isn't one.

## Rules

- **No Apple assets.** Don't add Apple icons, wallpapers, fonts (SF Pro, New York), sounds, screenshots or the Apple logo, even "for reference". Draw original artwork, and keep distinctive Apple product names out of app names.
- **Nothing fake.** If the host can't report something (battery, memory, processes), say so on screen instead of inventing a number.
- **No credential prompts.** Don't build screens that look like system password or account dialogs.
- **No telemetry.** YourMac doesn't phone home.
- **Keep the bridge narrow.** The page only gets the functions in `NativeBridge`. Validate arguments in the main process and keep `contextIsolation`, `sandbox` and the IPC sender check intact.

## Reporting bugs

Please include your OS, whether you used the browser or the desktop build, the steps to reproduce, and what you expected to happen. Screenshots help.

## Releasing

1. Set the new version in `package.json`, then run `npm install` so `package-lock.json` matches.
2. Add the version to `CHANGELOG.md` and write the release notes in `docs/releases/v<version>.md`.
3. On GitHub, open **Releases › Draft a new release**, create the tag `v<version>`, paste the notes and publish. With the GitHub CLI, run `gh release create v<version> --title "YourMac <version>" --notes-file docs/releases/v<version>.md`.

Publishing starts the CI workflow. It builds the Windows installer and zip on Windows, the Linux AppImage and the browser zip, then attaches them to the release with `SHA256SUMS.txt`.
