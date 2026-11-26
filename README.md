# Relight

Relighting 2D en temps réel dans le navigateur.

- Stack : React 18, Vite 6, Tailwind CSS v4, Transformers.js (depth-anything-small), WebGL 1 (GLSL ES 1.00).
- `src/lib/shaders.js` : shader de relighting (normales hybrides, ombres, SSS, rim, ACES).
- `src/lib/depth.js` : estimation de la carte de profondeur dans le navigateur.
- `src/lib/renderer.js` : classe Relighter (WebGL, uniforms, export).
- `src/lib/voxelSculpture.js` + `src/components/VoxelLoader.jsx` : animation de chargement voxels.
- `src/components/ControlPanel.jsx` : panneau de réglages (ambiance, lumières, finitions).
- `src/App.jsx` : layout principal.

## Lancer en local

```bash
npm install --ignore-scripts
npm run dev
```

Build : `npx vite build`.
