<div align="center">

<img src="quicksnag/src-tauri/icons/128x128@2x.png" alt="" width="88">

# QuickSnag

**Capture, annotate and share your screen on Windows.**<br>
Images, animated GIFs, videos, scrolling pages and text, from a single shortcut.

<a href="../../releases/latest/download/QuickSnag-setup.exe"><img src="docs/images/download-button.svg" alt="Download QuickSnag for Windows" width="320"></a>

[All releases](../../releases) · [How to use it](#usage) · [All features](#features) · [Build it yourself](#run--build)

</div>

<img src="docs/images/hero.webp" alt="The QuickSnag annotation editor in front of the capture history">

## One shortcut, one selection

Press **Alt+Shift+S**: the screen freezes. Pick a window, an element or any area, then choose what to make of it.
The capture is copied to the clipboard and filed in the history.

<img src="docs/images/capture.webp" alt="An area selected on the screen, with the choice between image, GIF, video, scrolling, text and pin">

## What it does

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/annotate.webp" alt="Curved arrow, callout, magnifier, step numbers and blurred email on a capture">
<h3>Annotate</h3>
Straight and curved arrows, shapes, text, callouts, step numbers, highlighter, blur, spotlight and magnifier. Annotations stay editable, and your styles can be saved.
</td>
<td width="50%" valign="top">
<img src="docs/images/record.webp" alt="Recording an area of the screen, with the control bar below it">
<h3>Record</h3>
GIF or MP4, with the computer sound and the microphone. Zoom and circles on clicks, preset sizes, and trimming of the start and end of videos.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/images/text.webp" alt="Text recognised inside a frame drawn on a capture">
<h3>Copy text from an image</h3>
Text is recognised offline, using the Windows engine. Take all of it, or draw a frame around the part you need.
</td>
<td width="50%" valign="top">
<img src="docs/images/history.webp" alt="Capture history in the dark theme">
<h3>Find everything again</h3>
Every capture goes to the history, ready to copy, edit or open. The Save button puts an image on the desktop or in the folder of your choice.
</td>
</tr>
</table>

### And also

- **Scrolling capture**: the page scrolls by itself and the pieces are stitched together.
- **Pinning**: keep a capture on top of the other windows.
- **Made to fit you**: [your own shortcuts, sizes, formats and folders](docs/images/settings.webp), in a light or dark theme, in English or French.
- **Sync** of settings and styles between PCs through OneDrive, Google Drive or Dropbox.
- **Built-in updates** from the GitHub releases.

<sub>The screenshots show sample content.</sub>

## Usage

- Default shortcut: **Alt+Shift+S** (configurable). Optional separate shortcuts for each capture type.
- When pressed, the screen freezes. Hover = window or element under the mouse (wheel to go up or down a level), drag = free area.
  Enter confirms, Esc or right-click cancels.
- "Ask" mode: choose Image (I), GIF (G), Video (V), Scrolling (S), Text (T) or Pin (P).
- Recording: floating bar with pause, cancel and stop. The global shortcut also stops the recording.
- Scrolling: the area scrolls by itself (simulated wheel) and the pieces are stitched together. Esc stops it.
- Notification area icon: left-click = history.

## Features

- PNG or JPG images (adjustable quality), GIF (multithreaded NeuQuant, identical frames merged), MP4 H.264 (Media Foundation, no dependency).
- GIF and video: preset sizes (HD, Full HD, QHD, 4K, square, vertical), a frame to move and resize, then a 3, 2, 1 countdown (with beeps, which can be turned off) before recording. Once the recording ends, the frame stays ready for another take. The last recorded area is offered again, in the same place and on the same screen.
- Video: computer and microphone sound, chosen from the recording bar or the settings, with a choice of microphone (WASAPI, stereo AAC, in sync with the picture).
- Clicks: disc, ring or glow on each click (3 intensities) and zoom (×1.12, ×1.25 or ×1.5) that follows the mouse, then releases after 2.5 s. Both can be turned on from the recording bar or the settings (GIF and video).
- Video trimming from the history: the clip is re-encoded and saved as a new capture, and the original is kept.
- Pinned capture: drag to move, wheel to resize, Ctrl + wheel for opacity, double-click to close, right-click for the menu.
- The QuickSnag window is hidden as soon as a capture starts (can be turned off).
- Cursor included or not (separately for images and videos).
- Scaling in % (width/height, linked or not), then a maximum size that keeps the proportions.
- Automatic copy to the clipboard (image, or file for GIF/MP4), automatic opening in the editor.
- Two folders of your choice: a temporary one for the history (50 items by default, the oldest are deleted from the disk), and one for the images saved from the editor (the desktop by default), where nothing is ever deleted.
- Editor: arrow, curved arrow (two bend points), line, rectangle, ellipse, text, callout, highlighter, step number, stamp, image, blur (pixelation), spotlight, magnifier, pen, crop.
  Undo/redo, zoom, custom styles you can save. The original is kept (`*.original.png`) and annotations stay editable (`*.annotations.json`).
- Sync of settings and styles through a OneDrive / Google Drive / Dropbox folder, like WinPaste:
  each PC writes its own `QuickSnag-Sync/devices/<id>.json` file, the most recent settings win, and styles are merged.

Data: `%APPDATA%\com.quicksnag.app` (settings, styles, history); captures are stored in `%LOCALAPPDATA%\com.quicksnag.app\Captures` by default.

## Known limitations

- No Authenticode code signature (SmartScreen will show a warning during installation).
- Screens with different scaling: only tested on 3 screens at 150%.
- Scrolling capture: difficult on pages with an animated or translucent background, and in apps that do not scroll with the wheel.

## Run / build

Made with [Tauri 2](https://tauri.app) (Rust + WebView2), React 19 and TypeScript.

```powershell
cd quicksnag
npm install
npm run tauri dev      # development
npm run tauri build    # NSIS installer in src-tauri/target/release/bundle/nsis/
```

Tests: `cd quicksnag/src-tauri; cargo test` and `cd quicksnag; npx tsc --noEmit`.

To build the installer locally, the update signing key must be provided:
`$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw $HOME\.tauri\quicksnag.key; $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""`.

## Publish a release

Releases are built by GitHub Actions and signed so that the built-in updater can verify them.

1. Change the version in `quicksnag/src-tauri/tauri.conf.json`, `quicksnag/src-tauri/Cargo.toml` and `quicksnag/package.json`.
2. Commit, then push a tag: `git tag v0.1.1; git push origin v0.1.1`.
3. The `.github/workflows/release.yml` workflow builds the installer and publishes the release with `latest.json`.

The app checks for updates 15 s after it starts, then every hour: a banner appears in the window, an entry to update to
version X is added to the notification area menu, and Settings > Updates lets you check manually.
The repository must contain the secrets `TAURI_SIGNING_PRIVATE_KEY` (content of `~/.tauri/quicksnag.key`)
and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (a space: no password). The private key must never be in the repository.

<details>
<summary><b>Code layout</b></summary>

| File | Role |
|---|---|
| `src-tauri/src/lib.rs` | State, Tauri commands, windows, shortcuts, notification area, `snap://` protocol |
| `capture.rs` | GDI capture, cursor, window list, UI Automation elements |
| `record.rs` | GIF / MP4 recording |
| `clicks.rs` | Click tracking, zoom and circles while recording |
| `trim.rs` | Video trimming |
| `ocr.rs`, `pin.rs` | Text recognition, pinned captures |
| `scroll.rs` | Scrolling capture and stitching |
| `history.rs`, `settings.rs`, `sync.rs`, `clip.rs`, `i18n.rs` | History, settings, sync, clipboard, menu translations |
| `src/Overlay.tsx` | Area selection |
| `src/RecBar.tsx` | Recording bar and notifications |
| `src/Pin.tsx`, `src/Trim.tsx` | Pinned capture, video trimming |
| `src/Editor.tsx` | Konva editor |
| `src/History.tsx`, `src/SettingsPanel.tsx`, `src/MainWindow.tsx` | Main window |
| `src/i18n.ts` | FR / EN texts |

Icon: `quicksnag/src-tauri/icon-src/icon.svg`, to be converted with `npx tauri icon`; installer images: `icon-src/installer-art.ps1`.

</details>
