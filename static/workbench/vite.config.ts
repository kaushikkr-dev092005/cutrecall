import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the bundle works when Forge serves it from the resource path.
export default defineConfig({
  base: './',
  plugins: [react()],
  // @forge/bridge's Atlaskit dependencies hoist React 18 to the repo root; force one React 19 copy.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { outDir: 'build', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
  server: { port: 5173 },
});
