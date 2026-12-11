import { defineConfig } from 'vite';

export default defineConfig({
  // The system serves the result at /admin, and order.html at the buyer's order page.
  base: '/admin/',
  build: {
    outDir: '../dist/admin-ui',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: { input: { admin: 'index.html', order: 'order.html' } },
  },
});
