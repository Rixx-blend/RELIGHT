import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Transformers.js charge ses fichiers WASM via import dynamique :
// on exclut le paquet de l'optimisation de dépendances pour éviter les erreurs de bundling.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  build: {
    target: 'es2022',
  },
});
