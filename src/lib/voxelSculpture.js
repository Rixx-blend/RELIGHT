/**
 * « Sculpture de voxels magnétiques » : animation de chargement en Canvas 2D.
 * Module autonome (sans React), piloté par VoxelLoader.jsx.
 *
 * Phase 1 « assemblage » : des cubes arrondis, dispersés, sont attirés par des
 *   ressorts vers les cellules de la silhouette (grille GRID × GRID).
 * Phase 2 « explosion » : une onde de choc part du centre de la silhouette, les
 *   cubes s'éloignent, tournent et disparaissent en EXPLODE_DURATION secondes.
 *
 * Le calcul est fait sur requestAnimationFrame : le thread principal reste libre
 * pour l'inférence (Web Worker / WASM) du modèle de profondeur.
 */

const GRID = 60;                 // résolution de l'analyse de l'image
const PARTICLES_DESKTOP = 800;
const PARTICLES_MOBILE = 400;
const EXPLODE_DURATION = 0.5;    // s : disparition de chaque cube
const EXPLODE_SPREAD = 0.1;      // s : délai maximal entre le centre et le bord (onde de choc)
const CUBE_RADIUS = 3;           // px CSS : border-radius des cubes
const COLORS = {
  white: '#ffffff',
  cyan: '#22d3ee',
  violet: '#a855f7',
  neon: '#e879f9',
};

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

// ---------- Utilitaires couleur / géométrie ----------

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Sprite pré-rendu d'un cube arrondi : dégradé de lumière + reflet. */
function makeSprite(hex, sizeCss, dpr) {
  const px = Math.max(2, Math.ceil(sizeCss * dpr));
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d');

  const base = hexToRgb(hex);
  const hi = mixRgb(base, WHITE, 0.45);
  const lo = mixRgb(base, BLACK, 0.35);
  const r = Math.min(CUBE_RADIUS * dpr, px / 2);

  const grad = g.createLinearGradient(0, 0, px, px);
  grad.addColorStop(0, `rgb(${hi.join(',')})`);
  grad.addColorStop(1, `rgb(${lo.join(',')})`);
  roundRectPath(g, 0, 0, px, px, r);
  g.fillStyle = grad;
  g.fill();

  // Reflet doux en haut à gauche
  roundRectPath(g, px * 0.18, px * 0.14, px * 0.4, px * 0.2, r * 0.6);
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.fill();

  return canvas;
}

// ---------- Analyse de l'image ----------

/**
 * Réduit l'image à une grille GRID × GRID et calcule un score de « silhouette » :
 * contours forts (gradient) + biais vers le centre. Renvoie aussi la luminance.
 */
function analyzeImage(img) {
  const c = document.createElement('canvas');
  c.width = GRID;
  c.height = GRID;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, GRID, GRID);
  const data = g.getImageData(0, 0, GRID, GRID).data;

  const lum = new Float32Array(GRID * GRID);
  for (let i = 0; i < lum.length; i++) {
    const o = i * 4;
    lum[i] = (0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]) / 255;
  }

  const at = (x, y) => lum[Math.min(GRID - 1, Math.max(0, y)) * GRID + Math.min(GRID - 1, Math.max(0, x))];

  const grad = new Float32Array(lum.length);
  let maxG = 1e-6;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const gx = at(x + 1, y) - at(x - 1, y);
      const gy = at(x, y + 1) - at(x, y - 1);
      const m = Math.hypot(gx, gy);
      grad[y * GRID + x] = m;
      if (m > maxG) maxG = m;
    }
  }

  const score = new Float32Array(lum.length);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const i = y * GRID + x;
      const dx = (x + 0.5) / GRID - 0.5;
      const dy = (y + 0.5) / GRID - 0.5;
      const centre = 1 - Math.min(1, Math.hypot(dx, dy) * 1.6);
      score[i] = 0.65 * (grad[i] / maxG) + 0.35 * centre;
    }
  }

  return { lum, score };
}

/** Choisit les cellules cibles (les plus « signifiantes ») et leur couleur. */
function pickTargets(analysis, count, W, H) {
  const { lum, score } = analysis;
  const cells = new Array(lum.length);
  for (let i = 0; i < lum.length; i++) {
    cells[i] = { i, s: score[i] * (0.75 + Math.random() * 0.5) };
  }
  cells.sort((a, b) => b.s - a.s);

  const cw = W / GRID;
  const ch = H / GRID;
  return cells.slice(0, count).map(({ i }) => {
    const L = lum[i];
    let key;
    if (L > 0.72) key = Math.random() < 0.5 ? 'white' : 'cyan';
    else if (L > 0.4) key = Math.random() < 0.6 ? 'cyan' : 'violet';
    else key = Math.random() < 0.5 ? 'violet' : 'neon';
    return {
      tx: ((i % GRID) + 0.5) * cw,
      ty: (Math.floor(i / GRID) + 0.5) * ch,
      key,
    };
  });
}

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

// ---------- Moteur d'animation ----------

export class VoxelSculpture {
  /** @param {HTMLCanvasElement} canvas  canvas superposé, en position absolue */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.phase = 'idle'; // idle | assembling | exploding
    this.particles = [];
    this.sprites = {};
    this.cssW = 0;
    this.cssH = 0;
    this.dpr = 1;
    this.cubeSize = 6;
    this.raf = 0;
    this.t0 = 0;
    this.last = 0;
    this.explodeAt = 0;
    this.finishAt = 0;
    this.center = { x: 0, y: 0 };
    this.ringMax = 0;
    this.onDone = null;
  }

  /** Dimensionne le canvas sur sa taille affichée (prend en compte le DPR). */
  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.cssW = r.width;
    this.cssH = r.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.cubeSize = Math.max(3, Math.min(this.cssW, this.cssH) / GRID * 0.85);
  }

  /** Lance la phase d'assemblage à partir de l'image source. */
  start(img) {
    this.stop();
    this.resize();
    if (!this.cssW || !this.cssH) return;

    const count = window.innerWidth < 640 ? PARTICLES_MOBILE : PARTICLES_DESKTOP;
    this.sprites = Object.fromEntries(
      Object.entries(COLORS).map(([key, hex]) => [key, makeSprite(hex, this.cubeSize, this.dpr)])
    );

    const targets = pickTargets(analyzeImage(img), count, this.cssW, this.cssH);
    this.particles = targets.map((t) => ({
      x: Math.random() * this.cssW,
      y: Math.random() * this.cssH,
      vx: 0,
      vy: 0,
      tx: t.tx,
      ty: t.ty,
      key: t.key,
      phase: Math.random() * Math.PI * 2,
      delay: Math.random() * 0.4,            // départ échelonné
      k: 34 + Math.random() * 20,            // raideur du ressort
      c: 5.5 + Math.random() * 3,            // amortissement
      rot: 0,
      vrot: 0,
      scale: 1,
      alpha: 1,
      edelay: 0,
      dirx: 0,
      diry: 0,
      speed: 0,
      launched: false,
    }));

    this.phase = 'assembling';
    this.t0 = performance.now();
    this.last = this.t0;
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Déclenche l'explosion (appelé quand la Depth Map est prête). */
  explode(onDone) {
    if (this.phase !== 'assembling') {
      onDone?.();
      return;
    }
    this.onDone = onDone ?? null;

    const n = Math.max(1, this.particles.length);
    let cx = 0;
    let cy = 0;
    for (const p of this.particles) {
      cx += p.tx;
      cy += p.ty;
    }
    cx /= n;
    cy /= n;
    this.center = { x: cx, y: cy };

    let maxD = 1;
    for (const p of this.particles) {
      maxD = Math.max(maxD, Math.hypot(p.tx - cx, p.ty - cy));
    }

    for (const p of this.particles) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      const dist = Math.hypot(p.tx - cx, p.ty - cy);
      // Onde de choc : les cubes proches du centre partent en premier.
      p.edelay = (dist / maxD) * EXPLODE_SPREAD;
      p.dirx = dx / d;
      p.diry = dy / d;
      p.speed = 320 + Math.random() * 620;
      p.vrot = (Math.random() - 0.5) * 14;
    }
    this.ringMax = Math.hypot(this.cssW, this.cssH) * 0.6;

    this.explodeAt = performance.now();
    this.finishAt = this.explodeAt + (EXPLODE_SPREAD + EXPLODE_DURATION) * 1000 + 60;
    this.phase = 'exploding';
  }

  /** Interrompt sans effet (erreur de chargement). */
  abort() {
    this.stop();
    this.phase = 'idle';
    this.onDone = null;
    this.clear();
  }

  destroy() {
    this.abort();
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  clear() {
    this.ctx.clearRect(0, 0, this.cssW, this.cssH);
  }

  loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const t = (now - this.t0) / 1000;
    const exploding = this.phase === 'exploding';
    const el = exploding ? (now - this.explodeAt) / 1000 : 0;

    this.update(dt, t, el, exploding);
    this.draw(t, el, exploding);

    if (exploding && now >= this.finishAt) {
      this.stop();
      this.clear();
      this.phase = 'idle';
      const done = this.onDone;
      this.onDone = null;
      done?.();
    }
  };

  update(dt, t, el, exploding) {
    for (const p of this.particles) {
      const e = exploding ? el - p.edelay : -1;

      if (e >= 0) {
        // Explosion : lancement, puis vitesse amortie, rotation et disparition.
        if (!p.launched) {
          p.launched = true;
          p.vx = p.dirx * p.speed;
          p.vy = p.diry * p.speed;
        }
        const drag = Math.exp(-2.2 * dt);
        p.vx *= drag;
        p.vy *= drag;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vrot * dt;
        const pr = Math.min(1, e / EXPLODE_DURATION);
        p.scale = 1 - pr * pr * pr;
        p.alpha = 1 - pr;
        continue;
      }

      // Assemblage : dérive douce, puis attraction par ressort.
      if (t < p.delay) {
        p.x += Math.sin(t * 1.3 + p.phase) * 18 * dt;
        p.y += Math.cos(t * 1.1 + p.phase) * 18 * dt;
        continue;
      }
      const ax = p.k * (p.tx - p.x) - p.c * p.vx + Math.sin(t * 0.8 + p.phase) * 4;
      const ay = p.k * (p.ty - p.y) - p.c * p.vy + Math.cos(t * 0.7 + p.phase) * 4;
      p.vx += ax * dt;
      p.vy += ay * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  draw(t, el, exploding) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    if (exploding && el < EXPLODE_SPREAD + EXPLODE_DURATION) {
      // Anneau de choc qui s'étend depuis le centre.
      const pr = Math.min(1, el / EXPLODE_DURATION);
      ctx.save();
      ctx.globalAlpha = (1 - pr) * 0.6;
      ctx.strokeStyle = COLORS.cyan;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.center.x, this.center.y, easeOutCubic(pr) * this.ringMax, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const p of this.particles) {
      if (p.alpha <= 0.01 || p.scale <= 0.01) continue;
      // Respiration subtile pendant l'attente (désactivée pendant l'explosion).
      const breath = exploding ? 0 : Math.sin(t * 2.6 + p.phase);
      const s = this.cubeSize * p.scale * (1 + 0.05 * breath);
      const a = exploding ? p.alpha : p.alpha * (0.88 + 0.12 * breath);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = a;
      ctx.drawImage(this.sprites[p.key], -s / 2, -s / 2, s, s);
      ctx.restore();
    }
  }
}
