import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Strict CSP in production builds only (the dev server needs inline scripts for hot reload).
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src https: wss:; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'" />`,
    ),
};

// Relative base so the app works under any GitHub Pages path (e.g. /MemeSniper/).
export default defineConfig({
  base: './',
  plugins: [react(), csp],
  build: { target: 'es2022', sourcemap: false },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
