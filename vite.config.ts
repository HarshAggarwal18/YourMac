import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// `base: './'` keeps asset URLs relative so the same build works on
// GitHub Pages, from a file:// URL inside Electron, and on a dev server.
export default defineConfig({
  base: './',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // Pre-bundle these up front so the dev server never re-optimizes mid-load
  // (which can leave two copies of React on the page).
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'zustand', 'zustand/middleware', 'idb-keyval', 'lucide-react'],
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['tests/unit/**/*.test.ts'] },
});
