# Your own icons and packs

YourMac lets you change the icon of any app, YourMac's own apps and your
real Windows apps alike, and lets you add **packs**: folders of icons and
pointers that you made yourself or downloaded. This page explains how,
step by step. You don't need to know how to program.

- [Change the icon of one app](#change-the-icon-of-one-app)
- [What a pack is](#what-a-pack-is)
- [The quickest icon pack: a folder of pictures](#the-quickest-icon-pack-a-folder-of-pictures)
- [The quickest pointer pack: a folder of pointer files](#the-quickest-pointer-pack-a-folder-of-pointer-files)
- [A pack with a pack.json file](#a-pack-with-a-packjson-file)
- [Pictures YourMac can use](#pictures-yourmac-can-use)
- [Import, order, remove and export packs](#import-order-remove-and-export-packs)
- [Where YourMac keeps them](#where-yourmac-keeps-them)
- [Your packs are your own content](#your-packs-are-your-own-content)

## Change the icon of one app

1. Right-click (or two-finger click on your touchpad) the app in the Dock,
   in Launchpad, on the desktop or in Finder.
2. Choose **Get Info**. A small window shows the app's icon.
3. Give it a new icon in any of these ways:
   - Click **Change Icon…** and pick a picture file.
   - Drag a picture file from File Explorer or Finder onto the icon.
   - Copy a picture (in a browser: right-click it, **Copy image**), click the
     icon in Get Info and press Ctrl+V (or click **Paste**).
4. To go back to the app's own icon, click **Use Default Icon**.

**Change Icon…** and **Use Default Icon** are also in the right-click menu
of the Dock and of Launchpad. Your icons are listed in
**System Settings › Appearance › Icons**, where **Reset All…** puts every
app's own icon back.

## What a pack is

A pack is a folder, or a `.zip` file of a folder, that holds:

- **icons**: pictures for apps, and/or
- **pointers**: mouse pointers (arrow, text cursor, busy, and so on).

A pack can have icons only, pointers only, or both. You add packs in
**System Settings › Appearance › Icons** (**Import Folder…** or
**Import Zip…**). You choose a pointer pack in
**System Settings › Appearance › Pointer**.

## The quickest icon pack: a folder of pictures

Make a folder, put pictures in it, and **name each picture after the app it
is for**. That's all.

```
My Icons/
  Google Chrome.png
  Microsoft Edge.png
  Word.png
  Excel.png
  PowerPoint.png
  Visual Studio Code.png
  File Explorer.png
  finder.png
```

YourMac matches a picture to an app when the file name (without `.png`)
is any one of these, ignoring upper and lower case and extra spaces:

| The file name is…                             | Example               |
| --------------------------------------------- | --------------------- |
| the app's name as Windows shows it            | `Google Chrome.png`   |
| the program's file name without `.exe`        | `chrome.png`, `msedge.png`, `winword.png` |
| the app's Windows app id (Microsoft Store apps) | `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App.png` |
| a YourMac app's name or id: `finder`, `notes`, `settings`, `terminal`, `calculator`, `calendar`, `browser`, `music`, … | `finder.png` |

A picture named after a YourMac app is also used for the Windows app that
YourMac uses in its place: `finder.png` is used for File Explorer too.

Tip: to find an app's exact name, right-click it in the Dock and choose
**Get Info**.

## The quickest pointer pack: a folder of pointer files

Pointers are Windows pointer files: `.cur` (still) and `.ani` (animated).
Put them in a folder and name each one after what it does. YourMac
recognises these words in the file name:

| Pointer (Windows' name)      | File name contains any of                |
| ---------------------------- | ---------------------------------------- |
| Normal Select (`Arrow`)      | `arrow`, `normal`                         |
| Help Select (`Help`)         | `help`                                    |
| Working in Background (`AppStarting`) | `working`, `appstarting`         |
| Busy (`Wait`)                | `busy`, `wait`                            |
| Precision Select (`Crosshair`) | `cross`, `crosshair`, `precision`       |
| Text Select (`IBeam`)        | `text`, `beam`, `ibeam`                   |
| Handwriting (`NWPen`)        | `pen`, `handwriting`                      |
| Unavailable (`No`)           | `unavailable`, `no`                       |
| Vertical Resize (`SizeNS`)   | `ns`, `vertical`                          |
| Horizontal Resize (`SizeWE`) | `ew`, `we`, `horizontal`                  |
| Diagonal Resize 1 (`SizeNWSE`) | `nwse`, `dgn1`, `diagonal 1`            |
| Diagonal Resize 2 (`SizeNESW`) | `nesw`, `dgn2`, `diagonal 2`            |
| Move (`SizeAll`)             | `move`                                    |
| Alternate Select (`UpArrow`) | `up`, `uparrow`, `alternate`              |
| Link Select (`Hand`)         | `link`, `hand`                            |
| Location Select (`Pin`)      | `pin`, `location`                         |
| Person Select (`Person`)     | `person`                                  |

For example `aero_busy.ani` is Busy and `Link Select.cur` is Link Select.
When two files fit the same pointer, the one with the shorter name is used
(`arrow.cur` before `arrow_large.cur`). Pointers the pack doesn't have stay
YourMac's own.

Windows checks every pointer file when you import the pack. If Windows
can't load one, the pack is not imported and YourMac tells you which file
is the problem. Windows can only check them while YourMac is your desktop;
at other times the pack is imported anyway, marked "not checked by Windows
yet" in Settings.

## A pack with a pack.json file

For more control (a name for the pack, one picture for several apps,
pictures for the Dark look, pointers drawn as PNG pictures), add a text
file named `pack.json` to the top of the folder. You can write it in
Notepad. Here is a complete example with icons and pointers:

```
Soft Glass/
  pack.json
  LICENSE.txt
  icons/
    chrome.png
    chrome-dark.png
    office-word.svg
    terminal.png
  pointers/
    arrow.cur
    busy.ani
    hand-32.png
    hand-64.png
    working-1.png
    working-2.png
```

```json
{
  "format": "yourmac-pack",
  "version": 1,
  "name": "Soft Glass",
  "author": "Your Name",
  "license": "CC-BY-4.0",
  "licenseFile": "LICENSE.txt",

  "icons": {
    "looks": "keep",
    "filenameMatching": true,
    "entries": [
      {
        "match": { "exe": ["chrome.exe"], "name": ["Google Chrome"] },
        "file": "icons/chrome.png",
        "variants": { "dark": "icons/chrome-dark.png" }
      },
      {
        "match": { "exe": "winword.exe", "name": "Microsoft Word*" },
        "file": "icons/office-word.svg"
      },
      {
        "match": { "app": "terminal", "name": ["Windows Terminal", "Terminal"] },
        "file": "icons/terminal.png"
      }
    ]
  },

  "pointers": {
    "roles": {
      "Arrow": "pointers/arrow.cur",
      "Wait": "pointers/busy.ani",
      "Hand": { "png": ["pointers/hand-32.png", "pointers/hand-64.png"], "hotspot": [11, 2], "grid": 32 },
      "AppStarting": { "frames": ["pointers/working-1.png", "pointers/working-2.png"], "jiffies": 6, "hotspot": [1, 1], "grid": 32 }
    },
    "fallback": "yourmac"
  }
}
```

What each part means:

- `format` and `version`: always `"yourmac-pack"` and `1`.
- `name`: the pack's name (required). `author`, `license` and
  `licenseFile` are optional and shown in Settings.
- `icons` (optional):
  - `entries`: a list. Each has `match` (which apps) and `file` (the
    picture, a path inside the pack, with `/` between folders).
  - `match` can use any of: `name` (the app's name), `exe` (the program's
    file name, like `chrome.exe`), `aumid` (a Windows app id) and `app` (a
    YourMac app: `finder`, `notes`, …). Each is one text or a list of
    texts; any one matching is enough. Upper and lower case don't matter.
    In `name`, `exe` and `aumid`, `*` means "any letters" and `?` means
    "one letter" (`"Microsoft Word*"`).
  - When several entries fit an app, the most exact one wins: Windows app
    id, then YourMac app, then program file name, then name; an exact text
    beats one with `*` or `?`. On a tie, the entry listed first wins.
  - `variants` (optional): other pictures for the **Dark**, **Clear** or
    **Tinted** icon style (System Settings › Appearance › Icon & widget
    style): `"dark"`, `"clear"`, `"tinted"`.
  - `looks`: `"keep"` (the default) shows your pictures exactly as they
    are; `"follow"` lets the Clear and Tinted styles recolour them like
    YourMac's own icons.
  - `filenameMatching`: `true` also matches the pack's other pictures by
    their file names, as described above. It is on when there are no
    `entries`, and off otherwise unless you turn it on.
- `pointers` (optional):
  - `roles`: which file is which pointer. The names on the left are the
    ones in brackets in the pointer table above (`Arrow`, `Hand`, …).
  - A pointer is either a `.cur` or `.ani` file, or PNG pictures:
    - `"png"`: one square PNG per size (at most 8), for example 32 and 64
      pixels. YourMac makes a Windows pointer from them.
    - `"frames"`: square PNG pictures of the same size, shown one after the
      other as an animation (at most 256). `"jiffies"` is the time each
      frame is shown, in 60ths of a second (1 to 600, normally 3).
    - `"hotspot"`: the point that clicks, as `[across, down]` from the top
      left corner, measured on a `"grid"` of that many pixels (by default
      the width of the first picture). It scales with every size.
  - `fallback`: what pointers the pack doesn't have look like: `"yourmac"`
    (YourMac's own, the default) or `"windows"` (Windows' own).
- `windowButtons`: reserved for later. A pack may have it, but YourMac
  doesn't use it yet and says so when you import.

If `pack.json` has a mistake (for example a missing comma), YourMac tells
you when you import it. Entries that point to a missing file are skipped,
and YourMac lists them.

YourMac also reads two older forms, so packs made for them keep working:
an `icon-pack.json` file (`"format": "yourmac-icon-pack"`), and a
`pack.json` that starts with `"type": "pointers"`. When you import a pack,
YourMac keeps its own copy with one `pack.json` in the form shown above.

## Pictures YourMac can use

| Type | Notes |
| ---- | ----- |
| PNG  | Best choice. Use a transparent background. |
| JPEG | No transparency, so the picture fills its square. |
| WebP, GIF, BMP | GIF: the first frame is used. |
| SVG  | Needs a size (a `viewBox`, or a `width` and `height`). Scripts, links to other files and stylesheets are never used; files with a DTD or entities are refused. At most 1 MB. |
| ICO  | The largest picture inside is used. |
| ICNS | The largest PNG picture inside is used. Old ICNS files that only hold JPEG 2000 pictures can't be read: save the icon as a PNG first. |

Sizes:

- Square pictures look best. Other shapes are fitted into a square,
  centred, with transparent space around them.
- 512 × 512 pixels or larger is ideal. Pictures smaller than 128 pixels
  work but may look blurry (YourMac warns you). The smallest is 16 pixels
  and the largest 4096 pixels on a side.
- A picture file can be up to 8 MB (ICO and ICNS up to 16 MB).
- A completely transparent picture is refused.

YourMac turns every picture into a 512 × 512 PNG when you add it, in a
separate, locked-down part of the app that can't reach the internet or
your files.

Pointer files: `.cur` and `.ani` files up to 8 MB, with pictures of at
most 256 pixels; an `.ani` file has at most 256 frames. Pointer PNG
pictures must be square and at most 256 pixels.

Packs as a whole: a `.zip` file up to 200 MB that unpacks to at most
300 MB, with at most 2000 files, each at most 16 MB; password-protected
zip files aren't supported. In a folder, YourMac looks at most 4 folders
deep and ignores hidden files. You can have up to 20 packs.

## Import, order, remove and export packs

All of this is in **System Settings › Appearance › Icons**:

- **Import Folder…** or **Import Zip…**: pick the pack. YourMac copies it,
  so you can move or delete the original afterwards.
- **Order**: when two packs have an icon for the same app, the pack higher
  in the list wins. Drag a pack up or down (or use its arrow buttons).
  Your own icons from Get Info always win over packs.
- **On/off switch**: turns a pack's icons off without removing it.
- **Remove…**: moves the pack's copy to the Recycle Bin. If you use its
  pointers, choose another pointer first in
  System Settings › Appearance › Pointer.
- **Export as Pack…** (next to your own icons): saves every icon you set
  with Get Info as a pack `.zip` file, to back them up or use them on
  another PC. Import it there with **Import Zip…**.

## Where YourMac keeps them

On Windows:

- Packs: `%LOCALAPPDATA%\YourMac\Packs\` (one folder per pack).
- Your own icons from Get Info: `%LOCALAPPDATA%\YourMac\CustomIcons\`.

You can paste these paths into the File Explorer address bar to see them.
Please change packs through Settings rather than by editing these folders.
Uninstalling YourMac puts Windows' own pointers back.

## Your packs are your own content

Packs are made by you or by other people, not by YourMac. YourMac only
shows the pictures and pointers you chose to import. Please use only
pictures you have the right to use, respect the licence of packs you
download, and don't share packs that contain other people's work without
their permission. YourMac doesn't come with any pack.
