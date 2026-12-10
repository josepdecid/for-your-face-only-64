import { defineConfig } from 'vite';

// Production builds get a Content-Security-Policy that blocks every network
// request, so the ROM and the photo can never leave the browser tab.
// It is left out of the dev server, whose client script and live-reload
// socket it would block.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  'media-src blob: mediastream:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const cspPlugin = {
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
};

export default defineConfig({
  // Relative asset paths, so the build works under https://<user>.github.io/<repo>/
  // whatever the repository is called.
  base: './',
  plugins: [cspPlugin],
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
});
