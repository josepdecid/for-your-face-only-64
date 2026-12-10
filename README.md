# For Your Face Only 64

Put your own face on the characters of your GoldenEye 007 (N64, US v1.0) ROM. Take a photo, line it up, preview it on the game's own 3D head and download a patched ROM. Everything runs in your browser: the production build ships a Content-Security-Policy that blocks all network access, and the site contains no game data.

**Live site:** <https://josepdecid.com/for-your-face-only-64/>

![The landing page: a "Top secret, eyes only" banner, the title, and the first file, "Insert cartridge"](docs/landing.png)

## What you need

- A **US (NTSC) v1.0 GoldenEye 007 ROM** that you legally own, as `.z64`, `.v64` or `.n64` (byte order is converted automatically). Copies you already patched with this tool also work.
- A current Chrome, Edge, Firefox or Safari (the build step needs `CompressionStream`).
- Optionally a camera. You can use existing photos instead.
- An emulator or flash cart to play the result.

## How it works

The page is a five-file dossier. Each step unlocks the next.

1. **Insert cartridge.** Drop in your ROM. It is checked against the original release (SHA-1) and every face texture is decoded, so you know early if the ROM is unsupported or modified in a way the tool cannot read.
2. **Subject photographs.** Take a front photo (and an optional side profile) with the camera, or load existing images. A guide overlay shows where to put your eyes, mouth and ear, with a 3-second countdown. Add as many subjects as you like, for example your friends, each with their own code name and colour settings.
3. **Select targets.** Pick which characters get which subject's face: individual main and multiplayer characters, generic guards, scientists and civilians, or use *All main characters*, *Everyone* and *Random mix*.
4. **Disguise lab.** Fine-tune each texture next to a live 3D preview of the game's own head model.
   - Drag to move and scroll to zoom the photo. Shift+scroll stretches it wider, Alt+scroll taller.
   - Sliders for zoom, stretch, rotation, mirroring, and the blend area (width, height, position, edge softness).
   - Per-subject colour: brightness, contrast, saturation, warmth, matching the character's tone, and recolouring the leftover skin (ears, neck) to yours.
   - Choose, per texture, whether it is made from the front photo, the side photo, or the original art recoloured.
   - *Hold: show original* overlays the game's face so you can line up eyes and mouth. *Use for all* copies a fit to every similar texture.
5. **Extraction.** Build the patched ROM and download it. Only the face texture slots are rewritten, each within its original size, and the result is decoded again as a self-check before you get it.

### Your progress is saved

Subjects, photos, target assignments and every edit are autosaved in your browser's `localStorage`, so an accidental refresh does not lose your work. The ROM itself is never stored (it is large and not ours to keep), so after a refresh drop it in again and your edits reapply. **Clear all** under the title wipes the saved data and starts fresh. If the browser's storage is full or disabled, a warning is shown instead.

## Privacy

- No network requests: the built page has `connect-src 'none'` in its CSP, so neither your ROM nor your photos can be uploaded, even by accident.
- The camera is used only inside the tab and is switched off as soon as the photo is taken.
- Photos are kept only in your own browser's `localStorage` until you press **Clear all**.
- The repository contains no game data. `src/characters.js` only holds texture ids, ROM offsets and slot sizes. ROM files (`*.z64`, `*.v64`, `*.n64`) are git-ignored.

## Limitations

- US v1.0 only. Other regions and revisions are rejected.
- Textures are tiny (the game's faces are as small as 32×64 pixels, with a limited palette), so the result is a likeness in the N64 style, not a photo.
- The ROM is not saved between sessions; you need to load it each visit.

## Development

```sh
npm install
npm run dev       # Vite dev server at http://localhost:5173
npm test          # codec tests; ROM tests run if ./GoldenEye 007.z64 (or $GE_ROM) exists
npm run build     # production build in dist/
npm run preview   # serve dist/ locally
```

### The 3D preview

The head in the preview is the game's own model, read from your ROM in the browser when you pick a character: each head is a compressed model file holding a node tree, N64 vertices and a Fast3D-style display list, which `src/headmodel.js` decodes into triangles with the game's texture coordinates, wrap modes and painted vertex colours. Hair, hats and glasses textures come from the ROM too. Nothing from the ROM is stored in this repository; `src/characters.js` only holds offsets, which follow the [n64decomp/007](https://github.com/n64decomp/007) file list. If a head cannot be read, the preview falls back to a generic ellipsoid head, with sliders to match its shape to the game.

## Disclaimer

Bring your own legally obtained ROM. This project contains no game data and is not affiliated with any rights holder.
