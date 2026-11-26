// Presets d'éclairage en un clic. Positions en UV [0,1] (x: gauche→droite, y: bas→haut), z: profondeur [0,1].

export const PRESETS = [
  {
    id: 'cyberpunk',
    label: 'Néon Cyberpunk',
    ambient: { color: '#1a0a2e', intensity: 0.3 },
    lights: [
      { x: 0.2, y: 0.5, z: 0.5, color: '#00d4ff', intensity: 1.2, radius: 0.6 },
      { x: 0.8, y: 0.5, z: 0.5, color: '#ff2bd6', intensity: 1.2, radius: 0.6 },
    ],
  },
  {
    id: 'sunset',
    label: 'Coucher de soleil',
    ambient: { color: '#ff9a4d', intensity: 0.35 },
    lights: [{ x: 0.9, y: 0.85, z: 0.6, color: '#ffb347', intensity: 1.4, radius: 1.0 }],
  },
  {
    id: 'studio',
    label: 'Studio dramatique',
    ambient: { color: '#ffffff', intensity: 0.05 },
    lights: [{ x: 0.2, y: 0.8, z: 0.7, color: '#ffffff', intensity: 1.6, radius: 0.9 }],
  },
  {
    id: 'moonlight',
    label: 'Clair de lune',
    ambient: { color: '#7f9cff', intensity: 0.25 },
    lights: [{ x: 0.8, y: 0.9, z: 0.9, color: '#cfe0ff', intensity: 0.9, radius: 1.2 }],
  },
];
