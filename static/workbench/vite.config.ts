import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the bundle works when Forge serves it from the resource path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'build', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
  server: { port: 5173 },
});
