import { defineConfig } from 'vite';

export default defineConfig({
  // The system serves the result at /admin.
  base: '/admin/',
  build: { outDir: '../dist/admin-ui', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
