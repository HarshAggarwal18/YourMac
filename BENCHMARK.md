# Tide desktop comparison

The 0.6 checklist has 29 built, 35 partial and 23 missing capabilities. The screenshot and motion measurements below refer to the earlier 0.5 build.

[87 capability checks](comparison.csv) · [Runtime report](TESTING.md) · [Feature boundaries](FEATURES.md)

The list covers the requested desktop workflows and selected features from
three product references. A row marked **Built** means the named behavior
exists in code, **Partial** means limited scope or a delegated Windows action,
and **Missing** means Tide has no implementation. Each row counts once.
There are 28 built, 32 partial and 27 missing in 0.5, compared with 21, 32
and 34 in 0.4. These counts describe this checklist, with no visual similarity
score or claims about features outside it. Reference labels identify where
a goal came from. They do not imply the other products lack it.

## Screenshot measurements

| Sample | Desktop height | Shelf height | Shelf / desktop | Icon pitch | App tile width | Tile / shelf | Bottom gap |
|---|---:|---:|---:|---:|---:|---:|---:|
| Apple desktop illustration | 742 | ~51 | 6.87% | ~39.4 | ~29 | 57% | ~4 |
| MyDockFinder Steam | 1080 | ~94 | 8.70% | ~74 | ~60 | 64% | ~8 |
| Tide 0.4 | 900 | 63 | 7.00% | 60 | ~45 | 71% | 8 |
| Tide 0.5 | 900 | 62 | 6.89% | 48 | ~35 | 56% | 5 |

Lengths are image pixels on the horizontal dock at rest. Tile width uses a
square application tile, ignoring shadow. Pitch measures center to center.
Manual edges have roughly 1–2 px uncertainty. Apple’s annotated guide image
is 1146 × 902. Its desktop spans y=159–900, the shelf y=846–896 and the first
two app centers x≈90 and 130. MyDockFinder's screenshot is 1920 × 1080,
with the shelf y=978–1071. Tide uses 1440 × 900 at 96 DPI, the same wallpaper
and no open application windows in both captures. Tide 0.4 spans y=829–891
and 0.5 spans y=833–894. The menu bar shrank from 36 to 30 px. The Explorer
tooltip changed from 240 × 36 to 122 × 28. These are observations of
specific samples. Resolution, scaling, settings and app count change them.
No native Mac or MyDockFinder executable was benchmarked.

## Motion samples

Two scripted passes across the icons used the same 60 Hz capture setup and
different x endpoints to cover the first and last icons in each version.
Count an interval if over 100 pixels in the top of the dock changed by more
than 20 gray levels. The crop excludes the mouse pointer. Results include
compositor behavior and compression artifacts. The fast pass in 0.5 changed
in 66/66 intervals and the outbound pass in 88/90. In 0.4 the counts were
62/66 and 90/90. The combined difference of two intervals is inconclusive.
The first zoom in 0.5 changed visibly over about 183 ms, from the first
changed sample at 1.217 s through 1.400 s. This excludes input latency.

Reproduce with Python 3, NumPy and FFmpeg on the two supplied videos.

    python tools/measure-sweep.py Tide-0.4.0-baseline.mp4
    python tools/measure-sweep.py Tide-0.5.0-desktop.mp4

Read the counts for the threshold of 100. One capture per build cannot
establish responsiveness on Windows, refresh-rate support or CPU/GPU cost.

## Reference material

- [Apple desktop guide](https://support.apple.com/guide/mac-help/desktop-menu-bar-and-dock-mchlws12345m2/mac) and [measured image](https://ipcdn-web.apple.com/assets/v2/web/657f95b5-def7-4d03-8ce0-ae8434bd0891) guided shelf proportions, calendar date and bar contrast.
- [Apple Dock behavior](https://support.apple.com/guide/mac-help/use-the-dock-mh35859/mac) guided terminal utilities, app spacing and the drag-and-drop gap review.
- [MyDockFinder on Steam](https://store.steampowered.com/app/1787090/MyDockFinder/) and [measured image](https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1787090/ss_57a02ca396d2e5ef48159810e163fd83f120eb05.jpg?t=1751263441) guided consistent frames for third-party icons and status shortcuts. Real blur, GPU rendering and third-party minimize effects are still gaps.
- [Raycast for Windows](https://www.raycast.com/windows) guided pinned suggestions and keyboard actions. Tide adds numbered activation. It does not collect clipboard history or index all drives.

See FEATURES.md for more Apple workflow references. The package includes
original artwork. Product screenshots remain at their publishers' links.
