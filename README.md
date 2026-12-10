# For Your Face Only 64

Put your own face on the characters of your GoldenEye 007 (N64, US v1.0) ROM. You take a photo with your camera, line it up, and download the patched ROM. Everything runs in the browser: the production build ships a Content-Security-Policy that blocks all network access, and the site contains no game data.

## Development

```sh
npm install
npm run dev       # Vite dev server at http://localhost:5173
npm test          # codec tests; ROM tests run if ./GoldenEye 007.z64 (or $GE_ROM) exists
npm run build     # production build in dist/
npm run preview   # serve dist/ locally
```

## Layout

- `index.html`: page markup (Vite entry)
- `src/style.css`: styles
- `src/main.js`: UI (camera, character picker, fit editor, build and download)
- `src/core.js`: ROM handling, the game's texture format, quantizer, and the inflate safety check (no DOM)
- `src/headmodel.js`: reads the game's 3D head models from the ROM (no DOM)
- `src/head3d.js`: the WebGL preview (the head from the ROM)
- `src/characters.js`: face texture ids, ROM offsets and slot sizes, and where each character's head model is
- `test/core.test.mjs`, `test/headmodel.test.mjs`: Node tests

## The 3D preview

The head in the preview is the game's own model, read from your ROM in the browser when you pick a character: each head is a compressed model file holding a node tree, N64 vertices and a Fast3D-style display list, which `src/headmodel.js` decodes into triangles with the game's texture coordinates, wrap modes and painted vertex colours. Hair, hats and glasses textures come from the ROM too. Nothing from the ROM is stored in this repository; `src/characters.js` only holds offsets, which follow the [n64decomp/007](https://github.com/n64decomp/007) file list. If a head cannot be read, the preview falls back to a generic ellipsoid head.

## Deploying to GitHub Pages

1. Push this folder to a GitHub repository with `main` as the default branch.
2. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Every push to `main` runs `.github/workflows/deploy.yml`, which tests, builds and publishes `dist/`.

The build uses relative asset paths (`base: './'`), so it works at `https://<user>.github.io/<repo>/` whatever the repository is called. ROM files (`*.z64`, `*.v64`, `*.n64`) are git-ignored and never committed.
