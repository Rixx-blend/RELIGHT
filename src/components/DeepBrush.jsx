import { useCallback, useEffect, useRef, useState } from 'react';
import { applyH, jacobianAt, planeCorners, planeFromGuides, planeFromTwoVanishing, planeFromVanishing, planeGridLines } from '../lib/plane.js';
import { detectPlaneAuto, focalPx, readFocal35 } from '../lib/autoplane.js';

// Mode « Deep Brush » : peinture, motifs, lumière, texte et images plaqués selon le relief.
// Tout est calculé dans le navigateur (Canvas 2D), sans API ni modèle externe.

const MAX_SIDE = 960; // résolution de travail : garde le rendu fluide
const UNDO_LIMIT = 15;
const TEX_MAX = 1024; // taille max des textures plaquées

const BRUSH_TOOLS = new Set(['paint', 'warp', 'light', 'maskbrush', 'erase']);

/**
 * Échelle de référence du plan : racine de l'aire d'un pixel au centre de la photo.
 * Le pinceau garde sa taille sur le mur : là où le mur s'éloigne, l'empreinte à l'écran rétrécit.
 */
function planeRefScale(plane, w, h) {
  const J = jacobianAt(plane.H, w / 2, h / 2);
  return Math.sqrt(Math.abs(J.det)) || 1;
}

/** Distance dans le plan du mur, en unités de référence, pour un décalage image (dx, dy). */
function brushMetric(J, dx, dy, sRef) {
  const pu = J.a * dx + J.b * dy;
  const pv = J.c * dx + J.d * dy;
  return Math.hypot(pu, pv) / sRef;
}

const TOOLS = [
  { id: 'paint', label: 'Peinture', hint: 'La couleur suit les ombres et s’assombrit dans les creux.' },
  { id: 'warp', label: 'Motif (tampon)', hint: 'Le tampon se courbe selon le relief.' },
  { id: 'light', label: 'Lumière', hint: 'La lumière n’éclaire que les faces tournées vers elle.' },
  { id: 'guide', label: 'Lignes de fuite', hint: 'Glissez une ligne sur une arête du mur (joint, toit, bord). Deux lignes minimum par famille.' },
  { id: 'vp', label: 'Point de fuite', hint: 'Glissez le point de fuite là où les joints horizontaux convergent. Le plan se recalcule.' },
  { id: 'vpv', label: 'Point de fuite vertical', hint: 'Glissez-le là où les joints verticaux convergent : souvent très loin de la photo, en haut ou en bas, jamais près du point horizontal.' },
  { id: 'decal', label: 'Texte / image', hint: 'Glissez les coins pour suivre la perspective. Glissez à l’intérieur pour déplacer.' },
  { id: 'maskbrush', label: 'Pinceau de masque', hint: 'Peignez les zones à protéger (ciel, fenêtre). Mode « Retirer » pour lever une protection.' },
  { id: 'exclude', label: 'Premier plan (couleur)', hint: 'Cliquez un sujet d’une couleur proche pour le protéger (Maj + clic : retirer).' },
  { id: 'erase', label: 'Gomme', hint: 'Efface peinture et lumière.' },
];

const VIEWS = [
  { id: 'result', label: 'Image finale' },
  { id: 'shade', label: 'Ombres' },
  { id: 'normal', label: 'Reliefs' },
  { id: 'mask', label: 'Masque' },
];

const LIGHT_PRESETS = [
  { label: 'Chaud', color: '#ffb347' },
  { label: 'Froid', color: '#8fd3ff' },
  { label: 'Néon', color: '#ff2bd6' },
];

const DEMOS = [
  { id: 'brick', label: 'Mur de briques' },
  { id: 'drape', label: 'Tissu drapé' },
  { id: 'face', label: 'Sphère éclairée' },
];

const FONTS = [
  { id: 'sans', label: 'Sans gras', css: 'bold 300px Arial, Helvetica, sans-serif' },
  { id: 'serif', label: 'Serif', css: 'bold 300px Georgia, serif' },
  { id: 'mono', label: 'Monospace', css: 'bold 300px "Courier New", monospace' },
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/* ----------------------------- Scènes de démo ----------------------------- */

function addGrain(g, w, h, amount) {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

function makeDemo(kind, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');

  if (kind === 'brick') {
    g.fillStyle = '#7a3b2a';
    g.fillRect(0, 0, w, h);
    const bh = Math.round(h / 12);
    const bw = Math.round(w / 6);
    for (let row = 0, y = 0; y < h; row++, y += bh) {
      for (let x = -((row % 2) * bw) / 2; x < w; x += bw) {
        const t = 0.85 + Math.random() * 0.3;
        g.fillStyle = `rgb(${(122 * t) | 0},${(59 * t) | 0},${(42 * t) | 0})`;
        g.fillRect(x + 3, y + 3, bw - 6, bh - 6);
      }
    }
    addGrain(g, w, h, 26);
    const grd = g.createRadialGradient(w * 0.28, h * 0.55, 10, w * 0.3, h * 0.6, h * 0.22);
    grd.addColorStop(0, '#f2e6d0');
    grd.addColorStop(1, '#3d3d46');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(w * 0.3, h * 0.6, h * 0.22, 0, Math.PI * 2);
    g.fill();
  } else if (kind === 'drape') {
    const img = g.createImageData(w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x / w;
        const v = y / h;
        const folds = Math.sin(u * 18 + Math.sin(v * 5) * 1.6);
        const shade = clamp(0.55 + 0.35 * folds + 0.08 * Math.sin(v * 40 + u * 7), 0.15, 1);
        const i = (y * w + x) * 4;
        d[i] = 120 * shade;
        d[i + 1] = 40 * shade;
        d[i + 2] = 160 * shade;
        d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    addGrain(g, w, h, 10);
  } else {
    const img = g.createImageData(w, h);
    const d = img.data;
    const R = Math.min(w, h) * 0.38;
    const cx = w / 2;
    const cy = h / 2;
    const Lx = -0.6;
    const Ly = -0.35;
    const Lz = 0.72;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const dx = (x - cx) / R;
        const dy = (y - cy) / R;
        const r2 = dx * dx + dy * dy;
        if (r2 < 1) {
          const nz = Math.sqrt(1 - r2);
          const diff = Math.max(0, dx * Lx + dy * Ly + nz * Lz);
          const k = 0.15 + 0.85 * diff;
          const pore = (Math.random() - 0.5) * 18;
          d[i] = 224 * k + pore;
          d[i + 1] = 172 * k + pore;
          d[i + 2] = 140 * k + pore;
        } else {
          const t = y / h;
          d[i] = 30 + 20 * t;
          d[i + 1] = 28 + 18 * t;
          d[i + 2] = 40 + 25 * t;
        }
        d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }
  return c;
}

/* ----------------------------- Analyse de la scène ----------------------------- */

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        s += src[y * w + clamp(x + k, 0, w - 1)];
        c++;
      }
      tmp[y * w + x] = s / c;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        s += tmp[clamp(y + k, 0, h - 1) * w + x];
        c++;
      }
      out[y * w + x] = s / c;
    }
  }
  return out;
}

/** Luminance, carte d'ombres (basses et hautes fréquences) et normales (Sobel). */
/** Pente moyenne des normales lissées (|nx|+|ny|) pour un gain K : sert à caler la profondeur sur la luminance. */
function normalSpread(g, w, h, K) {
  const n = w * h;
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -g[i - w - 1] + g[i - w + 1] - 2 * g[i - 1] + 2 * g[i + 1] - g[i + w - 1] + g[i + w + 1];
      const gy = -g[i - w - 1] - 2 * g[i - w] - g[i - w + 1] + g[i + w - 1] + 2 * g[i + w] + g[i + w + 1];
      const vx = -gx * K;
      const vy = -gy * K;
      const len = Math.sqrt(vx * vx + vy * vy + 1);
      nx[i] = vx / len;
      ny[i] = vy / len;
    }
  }
  // Même lissage que les normales finales : c'est lui qui atténue la luminance.
  const snx = boxBlur(nx, w, h, 2);
  const sny = boxBlur(ny, w, h, 2);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(snx[i]) + Math.abs(sny[i]);
  return sum / n;
}

/** Gain K qui donne à la profondeur la même pente moyenne que la luminance (dichotomie). */
function matchGain(depth, lum, w, h) {
  const target = normalSpread(lum, w, h, 6);
  let lo = 0.5;
  let hi = 400;
  for (let it = 0; it < 10; it++) {
    const mid = Math.sqrt(lo * hi);
    if (normalSpread(depth, w, h, mid) < target) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

function analyze(imageData, depth = null) {
  const { width: w, height: h, data } = imageData;
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    lum[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) / 255;
  }

  const base = boxBlur(lum, w, h, 8);
  const shade = new Float32Array(n);
  for (let i = 0; i < n; i++) shade[i] = clamp(base[i] + (lum[i] - base[i]) * 2, 0, 1);

  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const nz = new Float32Array(n).fill(1);
  // Profondeur IA : pentes très faibles, donc relief quasi plat. On la ramène à l'amplitude
  // moyenne de la luminance avant de calculer les normales.
  // Profondeur IA = grands plis (lisses) ; luminance = détail fin (joints, grain). On additionne les deux.
  const Kd = depth ? 0.7 * matchGain(depth, lum, w, h) : 0;
  const K = 6;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -lum[i - w - 1] + lum[i - w + 1] - 2 * lum[i - 1] + 2 * lum[i + 1] - lum[i + w - 1] + lum[i + w + 1];
      const gy = -lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1];
      let vx = -gx * K;
      let vy = -gy * K;
      if (depth) {
        const dx = -depth[i - w - 1] + depth[i - w + 1] - 2 * depth[i - 1] + 2 * depth[i + 1] - depth[i + w - 1] + depth[i + w + 1];
        const dy = -depth[i - w - 1] - 2 * depth[i - w] - depth[i - w + 1] + depth[i + w - 1] + 2 * depth[i + w] + depth[i + w + 1];
        vx += -dx * Kd;
        vy += -dy * Kd;
      }
      const len = Math.sqrt(vx * vx + vy * vy + 1);
      nx[i] = vx / len;
      ny[i] = vy / len;
      nz[i] = 1 / len;
    }
  }

  // Lissage des normales : le grain de la pierre ne doit pas disperser le motif ni les ombres.
  const snx = boxBlur(nx, w, h, 2);
  const sny = boxBlur(ny, w, h, 2);
  for (let i = 0; i < n; i++) {
    const L = Math.sqrt(snx[i] * snx[i] + sny[i] * sny[i] + 1);
    nx[i] = snx[i] / L;
    ny[i] = sny[i] / L;
    nz[i] = 1 / L;
  }

  return {
    w,
    h,
    base: new Uint8ClampedArray(data),
    shade,
    nx,
    ny,
    nz,
    paint: new Uint8ClampedArray(n * 4),
    light: new Uint8ClampedArray(n * 4),
    mask: new Uint8Array(n),
    out: new ImageData(w, h),
  };
}

/** Sélection par couleur proche, à partir d'un point (baguette magique). */
function floodSelect(base, w, h, sx, sy, tol) {
  const region = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  const si = (sy * w + sx) * 4;
  const tr = base[si];
  const tg = base[si + 1];
  const tb = base[si + 2];
  const stack = [sy * w + sx];
  seen[sy * w + sx] = 1;
  while (stack.length) {
    const p = stack.pop();
    region[p] = 1;
    const x = p % w;
    const y = (p - x) / w;
    const neighbors = [];
    if (x > 0) neighbors.push(p - 1);
    if (x < w - 1) neighbors.push(p + 1);
    if (y > 0) neighbors.push(p - w);
    if (y < h - 1) neighbors.push(p + w);
    for (const q of neighbors) {
      if (seen[q]) continue;
      seen[q] = 1;
      const qi = q * 4;
      const dr = base[qi] - tr;
      const dg = base[qi + 1] - tg;
      const db = base[qi + 2] - tb;
      if (Math.sqrt(dr * dr + dg * dg + db * db) <= tol) stack.push(q);
    }
  }
  return region;
}

/* ----------------------------- Géométrie : perspective ----------------------------- */

/**
 * Homographie du carré unitaire (0,0)(1,0)(1,1)(0,1) vers le quadrilatère q (4 coins, ordre horaire).
 * Retourne une matrice 3x3 à plat (9 nombres) ou null.
 */
function squareToQuad(q) {
  const [x0, y0] = q[0];
  const [x1, y1] = q[1];
  const [x2, y2] = q[2];
  const [x3, y3] = q[3];
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
    // Parallélogramme : pas de perspective.
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  }
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1e-9) return null;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const id = 1 / det;
  return [
    A * id, -(b * i - c * h) * id, (b * f - c * e) * id,
    B * id, (a * i - c * g) * id, -(a * f - c * d) * id,
    C * id, -(a * h - b * g) * id, (a * e - b * d) * id,
  ];
}

function pointInQuad(q, x, y) {
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i];
    const [bx, by] = q[(i + 1) % 4];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross > 0) pos++;
    else if (cross < 0) neg++;
  }
  return pos === 0 || neg === 0;
}

/** Recalcule la matrice inverse et la boîte englobante d'un motif plaqué. */
function setupDecal(d, sc) {
  // Avec un plan, le motif est un rectangle du mur (redressé par la perspective) : les coins
  // déplacés à la souris sont ramenés sur ce rectangle, pour que le texte suive les joints.
  if (sc.plane) {
    const uv = d.corners.map(([x, y]) => applyH(sc.plane.H, x, y));
    const cu = uv.reduce((s, p) => s + p[0], 0) / 4;
    const cv = uv.reduce((s, p) => s + p[1], 0) / 4;
    const wu = ((uv[1][0] - uv[0][0]) + (uv[2][0] - uv[3][0])) / 2;
    const hv = ((uv[3][1] - uv[0][1]) + (uv[2][1] - uv[1][1])) / 2;
    const aspect = d.tex.h / d.tex.w;
    const w = Math.abs(wu) > 1e-6 ? Math.abs(wu) : Math.abs(hv) / aspect;
    const hh = w * aspect;
    if (isFinite(w) && isFinite(hh) && w > 1e-6) {
      const cand = [[cu - w / 2, cv - hh / 2], [cu + w / 2, cv - hh / 2], [cu + w / 2, cv + hh / 2], [cu - w / 2, cv + hh / 2]]
        .map(([u, v]) => applyH(sc.plane.Hinv, u, v));
      // Plan trop extrême : on garde les coins de l'utilisateur plutôt qu'un rectangle démesuré.
      const sane = cand.every(([x, y]) => isFinite(x) && isFinite(y) && x > -sc.w && x < 2 * sc.w && y > -sc.h && y < 2 * sc.h);
      if (sane) d.corners = cand;
    }
  }
  const H = squareToQuad(d.corners);
  d.inv = H ? invert3(H) : null;
  const xs = d.corners.map((c) => c[0]);
  const ys = d.corners.map((c) => c[1]);
  d.bbox = [
    clamp(Math.floor(Math.min(...xs)), 0, sc.w - 1),
    clamp(Math.floor(Math.min(...ys)), 0, sc.h - 1),
    clamp(Math.ceil(Math.max(...xs)), 0, sc.w - 1),
    clamp(Math.ceil(Math.max(...ys)), 0, sc.h - 1),
  ];
  return d;
}

/** Options de rendu du motif : déformation par les plis, couleur, opacité, boîte élargie. */
function makeDecalOpts(d, s, sc) {
  const foldPx = s.fold * 0.06 * Math.min(sc.w, sc.h);
  const pad = Math.ceil(foldPx) + 2;
  const [bx0, by0, bx1, by1] = d.bbox;
  return {
    ...d,
    foldPx,
    color: hexToRgb(s.decalColor),
    opacity: s.decalOpacity,
    bbox: [
      clamp(bx0 - pad, 0, sc.w - 1),
      clamp(by0 - pad, 0, sc.h - 1),
      clamp(bx1 + pad, 0, sc.w - 1),
      clamp(by1 + pad, 0, sc.h - 1),
    ],
  };
}

/**
 * Échantillonne le motif au pixel (x, y).
 * Les normales déplacent légèrement le point d'échantillonnage : le motif épouse les plis.
 * Écrit r, g, b (0-255) et a (0-1) dans out. Retourne false hors du motif.
 */
function sampleDecal(d, sc, x, y, out) {
  if (!d.inv) return false;
  const idx = Math.round(y) * sc.w + Math.round(x);
  const xs = x - sc.nx[idx] * d.foldPx;
  const ys = y - sc.ny[idx] * d.foldPx;
  const m = d.inv;
  const den = m[6] * xs + m[7] * ys + m[8];
  if (Math.abs(den) < 1e-9) return false;
  const u = (m[0] * xs + m[1] * ys + m[2]) / den;
  const v = (m[3] * xs + m[4] * ys + m[5]) / den;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
  const tx = Math.min(d.tex.w - 1, Math.floor(u * d.tex.w));
  const ty = Math.min(d.tex.h - 1, Math.floor(v * d.tex.h));
  const t = (ty * d.tex.w + tx) * 4;
  const a = d.tex.data[t + 3] / 255;
  if (a <= 0) return false;
  if (d.kind === 'image') {
    out[0] = d.tex.data[t];
    out[1] = d.tex.data[t + 1];
    out[2] = d.tex.data[t + 2];
  } else {
    out[0] = d.color[0];
    out[1] = d.color[1];
    out[2] = d.color[2];
  }
  out[3] = a * d.opacity;
  return true;
}

/* ----------------------------- Textures ----------------------------- */

function makeTexture(canvas) {
  const g = canvas.getContext('2d');
  return { w: canvas.width, h: canvas.height, data: g.getImageData(0, 0, canvas.width, canvas.height).data };
}

function textTexture(text, fontId) {
  const c = document.createElement('canvas');
  c.width = TEX_MAX;
  c.height = 512;
  const g = c.getContext('2d');
  const label = text || ' ';
  const fontCss = FONTS.find((f) => f.id === fontId)?.css ?? FONTS[0].css;
  g.font = fontCss;
  const measured = g.measureText(label).width;
  const k = Math.min(1, (TEX_MAX * 0.9) / Math.max(1, measured));
  g.font = fontCss.replace('300px', `${300 * k}px`);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, c.width / 2, c.height / 2);
  // Recadrage sur la boîte réelle du texte : le quadrillage du motif suit alors le texte,
  // et non une grande zone vide (ce qui rendait les lettres petites dans leur quadrilatère).
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return makeTexture(c);
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.04) + 2;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const cropped = document.createElement('canvas');
  cropped.width = x1 - x0 + 1;
  cropped.height = y1 - y0 + 1;
  cropped.getContext('2d').drawImage(c, x0, y0, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height);
  return makeTexture(cropped);
}

function imageTexture(img) {
  const sw = img.naturalWidth;
  const sh = img.naturalHeight;
  const scale = Math.min(1, TEX_MAX / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return makeTexture(c);
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Veuillez choisir une image (PNG, JPG, WebP…).'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image illisible.'));
    };
    img.src = url;
  });
}

/* ----------------------------- Compositing ----------------------------- */

/** Composition « over » d'un pixel dans une couche RGBA (0-255). */
function over(layer, idx, rgb, a) {
  if (a <= 0) return;
  const p = idx * 4;
  const A = layer[p + 3] / 255;
  const na = a + A * (1 - a);
  layer[p] = (rgb[0] * a + layer[p] * A * (1 - a)) / na;
  layer[p + 1] = (rgb[1] * a + layer[p + 1] * A * (1 - a)) / na;
  layer[p + 2] = (rgb[2] * a + layer[p + 2] * A * (1 - a)) / na;
  layer[p + 3] = na * 255;
}

const hardLight = (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));

/** Facteur de relief : plus sombre dans les creux (normale inclinée), plus clair sur les bosses. */
const reliefFactor = (nz, relief) => clamp(1 - relief * (1 - nz) * 2, 0.3, 1.2);

/**
 * Assemble l'image : base, peinture, lumière, puis motif plaqué.
 * o = { keep, relief, decal }
 */
function compose(sc, view, o) {
  const { w, h, base, shade, nx, ny, nz, paint, light, mask, out } = sc;
  const ob = out.data;
  const n = w * h;

  if (view === 'original') {
    ob.set(base);
    return;
  }

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (view === 'shade') {
      const v = shade[i] * 255;
      ob[p] = v;
      ob[p + 1] = v;
      ob[p + 2] = v;
      ob[p + 3] = 255;
      continue;
    }
    if (view === 'normal') {
      ob[p] = (nx[i] * 0.5 + 0.5) * 255;
      ob[p + 1] = (ny[i] * 0.5 + 0.5) * 255;
      ob[p + 2] = nz[i] * 255;
      ob[p + 3] = 255;
      continue;
    }
    if (view === 'mask') {
      ob[p] = mask[i] ? 255 : 0;
      ob[p + 1] = mask[i] ? 80 : 0;
      ob[p + 2] = mask[i] ? 255 : 0;
      ob[p + 3] = 255;
      continue;
    }

    let r = base[p] / 255;
    let g = base[p + 1] / 255;
    let b = base[p + 2] / 255;

    if (!mask[i]) {
      const pa = paint[p + 3] / 255;
      if (pa > 0) {
        const sh = (1 - o.keep + o.keep * shade[i]) * reliefFactor(nz[i], o.relief);
        const pr = clamp((paint[p] / 255) * sh, 0, 1);
        const pg = clamp((paint[p + 1] / 255) * sh, 0, 1);
        const pb = clamp((paint[p + 2] / 255) * sh, 0, 1);
        r = r * (1 - pa) + pa * hardLight(r, pr);
        g = g * (1 - pa) + pa * hardLight(g, pg);
        b = b * (1 - pa) + pa * hardLight(b, pb);
      }
      const la = light[p + 3] / 255;
      if (la > 0) {
        const k = la * Math.pow(Math.max(0, nz[i]), 1.5);
        r += (light[p] / 255) * k;
        g += (light[p + 1] / 255) * k;
        b += (light[p + 2] / 255) * k;
      }
    }

    ob[p] = clamp(r, 0, 1) * 255;
    ob[p + 1] = clamp(g, 0, 1) * 255;
    ob[p + 2] = clamp(b, 0, 1) * 255;
    ob[p + 3] = 255;
  }

  // Motif plaqué : appliqué après la peinture, avec les mêmes ombres et le même relief.
  if (view === 'result' && o.decal) {
    const d = o.decal;
    const tmp = [0, 0, 0, 0];
    const [x0, y0, x1, y1] = d.bbox;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (mask[i]) continue;
        if (!sampleDecal(d, sc, x, y, tmp)) continue;
        const p = i * 4;
        const sh = (1 - o.keep + o.keep * shade[i]) * reliefFactor(nz[i], o.relief);
        const a = tmp[3];
        // Le motif est modulé par l'éclairage (pas de lumière dure) : le blanc reste lisible.
        const lit = 0.35 + 0.65 * clamp(sh, 0, 1);
        for (let c = 0; c < 3; c++) {
          const bv = ob[p + c] / 255;
          const target = clamp((tmp[c] / 255) * lit, 0, 1);
          ob[p + c] = (bv * (1 - a) + a * target) * 255;
        }
      }
    }
  }
}

function drawDecalOverlay(ctx, d, canvas) {
  const lw = Math.max(1.5, canvas.width / 400);
  const hr = Math.max(6, canvas.width * 0.012);
  ctx.save();
  ctx.lineWidth = lw;
  ctx.strokeStyle = '#c084fc';
  ctx.beginPath();
  d.corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  d.corners.forEach(([x, y]) => {
    ctx.beginPath();
    ctx.arc(x, y, hr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

/** Le plan courant vient-il des lignes tracées à la main ? */
const hasGuidePlane = (sc) => !!sc.guidePlane;

/** Lignes tracées à la main (segments), en vert pour l'horizontal et en bleu pour le vertical. */
function drawVp(ctx, sc) {
  const { x, y } = sc.vp;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.moveTo(x - 16, y);
  ctx.lineTo(x + 16, y);
  ctx.moveTo(x, y - 16);
  ctx.lineTo(x, y + 16);
  ctx.stroke();
  ctx.restore();
}

/** Point de fuite vertical : marqueur losange, pour le distinguer du point horizontal. */
function drawVpV(ctx, sc) {
  const { x, y } = sc.vpV;
  ctx.save();
  ctx.strokeStyle = 'rgba(96,165,250,0.95)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y - 12);
  ctx.lineTo(x + 12, y);
  ctx.lineTo(x, y + 12);
  ctx.lineTo(x - 12, y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawGuides(ctx, sc, canvas, temp) {
  const g = sc.guides;
  if (!g) return;
  const lw = Math.max(1.5, canvas.width / 500);
  ctx.save();
  ctx.lineWidth = lw;
  const segs = [
    ...g.h.map((s) => [s, '#34d399']),
    ...g.v.map((s) => [s, '#60a5fa']),
  ];
  if (temp) segs.push([temp, temp.family === 'h' ? '#6ee7b7' : '#93c5fd']);
  for (const [s, color] of segs) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(s.x1, s.y1, lw * 2, 0, Math.PI * 2);
    ctx.arc(s.x2, s.y2, lw * 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Affiche les lignes de fuite détectées (vert, bleu) et la grille du plan. */
function drawPlaneOverlay(ctx, sc, canvas) {
  const p = sc.plane;
  const maxDim = Math.max(canvas.width, canvas.height);
  ctx.save();
  ctx.lineWidth = Math.max(1, canvas.width / 900);
  const families = [
    [p.families.a, '#34d399'],
    [p.families.b, '#60a5fa'],
  ];
  ctx.globalAlpha = 0.35;
  for (const [lines, color] of families) {
    ctx.strokeStyle = color;
    for (const L of lines) {
      const x0 = L.nx * L.d;
      const y0 = L.ny * L.d;
      const tx = -L.ny;
      const ty = L.nx;
      ctx.beginPath();
      ctx.moveTo(x0 - tx * 2 * maxDim, y0 - ty * 2 * maxDim);
      ctx.lineTo(x0 + tx * 2 * maxDim, y0 + ty * 2 * maxDim);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 0.6;
  ctx.strokeStyle = '#f0abfc';
  for (const poly of planeGridLines(p, sc, 10)) {
    ctx.beginPath();
    poly.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  ctx.restore();
}

/* ----------------------------- Interface ----------------------------- */

function Slider({ label, value, min, max, step, onChange, format }) {
  return (
    <label className="block space-y-1">
      <div className="flex justify-between text-[11px] text-neutral-400">
        <span>{label}</span>
        <span className="tabular-nums">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-violet-500"
      />
    </label>
  );
}

const pct = (v) => `${Math.round(v * 100)} %`;

export default function DeepBrush() {
  const canvasRef = useRef(null);
  const fileRef = useRef(null);
  const decalFileRef = useRef(null);
  const sceneRef = useRef(null);
  const decalRef = useRef(null); // motif plaqué courant (coins, texture, matrice)
  const undoRef = useRef([]);
  const drawingRef = useRef(false);
  const lastRef = useRef(null);
  const strokeRef = useRef(null); // tampon Motif pré-rendu
  const decalDragRef = useRef(null);
  const rafRef = useRef(0);

  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [tool, setTool] = useState('paint');
  const [view, setView] = useState('result');
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [text, setText] = useState('★');
  const [color, setColor] = useState('#ff3d7f');
  const [lightColor, setLightColor] = useState('#ffb347');
  const [size, setSize] = useState(40);
  const [opacity, setOpacity] = useState(0.9);
  const [hardness, setHardness] = useState(0.6);
  const [deform, setDeform] = useState(0.6);
  const [keep, setKeep] = useState(0.7);
  const [relief, setRelief] = useState(0.5);
  const [tolerance, setTolerance] = useState(28);
  const [maskMode, setMaskMode] = useState('add');
  const [decalText, setDecalText] = useState('Hello');
  const [decalFont, setDecalFont] = useState('sans');
  const [decalColor, setDecalColor] = useState('#ffffff');
  const [decalOpacity, setDecalOpacity] = useState(1);
  const [fold, setFold] = useState(0.3);
  const [hasDecal, setHasDecal] = useState(false);
  const [depthBusy, setDepthBusy] = useState(false);
  const [planeInfo, setPlaneInfo] = useState(null); // { ok, tilt } ou { ok: false, error }
  const [showGrid, setShowGrid] = useState(true);
  const [guideFamily, setGuideFamily] = useState('h'); // 'h' horizontale, 'v' verticale
  const guideDragRef = useRef(null);
  const vpDragRef = useRef(false);
  const vpvDragRef = useRef(false);
  const hoverRef = useRef(null); // position du curseur sur la scène, pour le contour du pinceau
  const overlayRef = useRef(null);
  // Débogage (lecture seule) : coins du motif et point de fuite, pour les tests.
  useEffect(() => {
    window.__deepBrush = {
      decal: () => (decalRef.current ? decalRef.current.corners : null),
      vp: () => sceneRef.current?.vp ?? null,
      vpV: () => sceneRef.current?.vpV ?? null,
      tilt: () => sceneRef.current?.plane?.tiltDeg ?? null,
    };
  });
  const [undoCount, setUndoCount] = useState(0);
  const [message, setMessage] = useState('');

  // Valeurs courantes, lisibles depuis les gestionnaires de pointeur et la boucle de rendu.
  const settingsRef = useRef({});
  settingsRef.current = {
    tool, view, holdOriginal, text, color, lightColor, size, opacity, hardness, deform,
    keep, relief, tolerance, maskMode, decalColor, decalOpacity, fold, showGrid, guideFamily,
  };

  const renderNow = useCallback(() => {
    const sc = sceneRef.current;
    const canvas = canvasRef.current;
    if (!sc || !canvas) return;
    const s = settingsRef.current;
    const v = s.holdOriginal ? 'original' : s.view;
    const d = decalRef.current;
    const dec = d ? makeDecalOpts(d, s, sc) : null;
    compose(sc, v, { keep: s.keep, relief: s.relief, decal: dec });
    const ctx = canvas.getContext('2d');
    ctx.putImageData(sc.out, 0, 0);
    if (s.showGrid && sc.plane && (!sc.plane.weak || sc.guidePlane) && v === 'result') drawPlaneOverlay(ctx, sc, canvas);
    if (v === 'result') drawGuides(ctx, sc, canvas, guideDragRef.current);
    if (v === 'result' && sc.vp) drawVp(ctx, sc);
    if (v === 'result' && sc.vpV) drawVpV(ctx, sc);
    if (d && s.tool === 'decal' && v === 'result') drawDecalOverlay(ctx, d, canvas);
  }, []);

  const scheduleRender = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(renderNow);
  }, [renderNow]);

  useEffect(() => {
    scheduleRender();
  }, [view, holdOriginal, keep, relief, decalColor, decalOpacity, fold, tool, showGrid, ready, scheduleRender]);

  /** Détection automatique du plan : point de fuite horizontal, focale si elle est connue. */
  const runAutoPlane = (sc) => {
    const auto = detectPlaneAuto(sc.base, sc.w, sc.h, { focal: sc.focal || 0 });
    if (auto.ok) {
      sc.autoPlane = auto.plane;
      sc.plane = auto.plane;
      sc.guidePlane = false;
      sc.vp = { x: auto.vH[0], y: auto.vH[1] };
      sc.vpV = null;
      setPlaneInfo({ ok: true, tilt: auto.plane.tiltDeg, weak: !sc.focal });
      setMessage(sc.focal ? '' : 'Focale inconnue (pas d’EXIF) : inclinaison approximative. Ajustez le point de fuite si besoin.');
    } else {
      sc.autoPlane = null;
      sc.plane = null;
      sc.vp = null;
      setPlaneInfo({ ok: false, error: auto.reason });
    }
    scheduleRender();
  };

  /** Charge une photo comme nouvelle scène. */
  const loadSource = useCallback((src, f35 = null) => {
    const sw = src.naturalWidth || src.width;
    const sh = src.naturalHeight || src.height;
    const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const w = Math.round(sw * scale);
    const h = Math.round(sh * scale);
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(src, 0, 0, w, h);
    const scene = analyze(tctx.getImageData(0, 0, w, h));
    scene.srcCanvas = tmp;
    scene.depthOn = false;
    scene.focal = f35 ? focalPx(f35, w, h) : null;
    scene.guides = { h: [], v: [] };
    sceneRef.current = scene;
    // Détection automatique du plan dès l'ouverture de la photo.
    runAutoPlane(scene);
    decalRef.current = null;
    setHasDecal(false);
    undoRef.current = [];
    setUndoCount(0);
    const canvas = canvasRef.current;
    canvas.width = w;
    canvas.height = h;
    setReady(true);
    setMessage('');
  }, []);

  const openPhoto = (file) => {
    Promise.all([readImage(file), file.arrayBuffer().then(readFocal35).catch(() => null)])
      .then(([img, f35]) => loadSource(img, f35))
      .catch((err) => setMessage(err.message));
  };

  /** Pose un motif (texte ou image) : garde les coins existants s'il y en a déjà un. */
  const placeDecal = (tex, kind) => {
    const sc = sceneRef.current;
    if (!sc) return;
    const prev = decalRef.current;
    let corners;
    if (prev) {
      corners = prev.corners.map((c) => [c[0], c[1]]);
    } else {
      // Par défaut, le motif se cale sur le plan du mur détecté ; sinon, au centre.
      const auto = sc.plane ? planeCorners(sc.plane, sc, tex.h / tex.w) : null;
      if (auto) {
        corners = auto.corners;
      } else {
        const cx = sc.w / 2;
        const cy = sc.h / 2;
        const hw = sc.w * 0.18;
        const hh = hw * (tex.h / tex.w);
        corners = [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]];
      }
    }
    decalRef.current = setupDecal({ kind, tex, corners, color: null }, sc);
    setHasDecal(true);
    setTool('decal');
    scheduleRender();
  };

  const onPhotoFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    openPhoto(file);
  };

  const onDecalFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    readImage(file)
      .then((img) => placeDecal(imageTexture(img), 'image'))
      .catch((err) => setMessage(err.message));
  };

  const onDragOver = (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    setDragging(true);
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!sceneRef.current) {
      openPhoto(file);
      return;
    }
    readImage(file)
      .then((img) => placeDecal(imageTexture(img), 'image'))
      .catch((err) => setMessage(err.message));
  };

  const loadDemo = (kind) => loadSource(makeDemo(kind, 960, 640));

  /** Relance la détection du plan sur la photo courante. */
  const detectNow = () => {
    const sc = sceneRef.current;
    if (!sc) return;
    if (!hasGuidePlane(sc)) runAutoPlane(sc);
  };

  /** Recalcule le plan à partir des lignes tracées à la main, dès qu'il y en a assez. */
  const updateGuidePlane = (sc) => {
    const g = sc.guides;
    if (!g) return;
    if (g.h.length < 2 || g.v.length < 2) {
      if (!hasGuidePlane(sc)) {
        setPlaneInfo({ ok: false, error: `Lignes tracées : horizontales ${g.h.length}/2, verticales ${g.v.length}/2.` });
      }
      return;
    }
    const det = planeFromGuides(g.h, g.v, sc.w, sc.h);
    if (det.ok) {
      sc.plane = det;
      sc.guidePlane = true;
      setPlaneInfo({ ok: true, tilt: det.tiltDeg, manual: true });
    } else {
      setPlaneInfo({ ok: false, error: det.reason });
    }
  };

  /** Pas de plan automatique : on propose le meilleur point de fuite trouvé, à corriger à la poignée. */
  const suggestVp = (sc, det) => {
    const c = det.vpCandidates?.[0];
    if (!c) return;
    sc.vp = { x: c.x, y: c.y };
    updateVp(sc);
    setPlaneInfo({ ok: true, tilt: sc.plane.tiltDeg, weak: true });
    setMessage('Point de fuite suggéré : glissez la poignée sur le point où convergent les joints.');
  };

  /** Plan recalculé à partir du point de fuite placé à la main. */
  const updateVp = (sc) => {
    if (!sc.vp) return;
    let det = sc.vpV ? planeFromTwoVanishing(sc.vp, sc.vpV, sc.w, sc.h, sc.focal || 0) : null;
    if (!det || !det.ok) {
      if (sc.vpV) setMessage('Point vertical ignoré : il est trop proche du point horizontal. Placez-le loin de la photo (en haut ou en bas).');
      det = planeFromVanishing(sc.vp, sc.w, sc.h, sc.focal || 0);
    }
    if (det.ok) {
      sc.plane = det;
      sc.guidePlane = true;
      setPlaneInfo({ ok: true, tilt: det.tiltDeg, manual: true });
      refitDecal(); // le texte suit le nouveau plan
    } else {
      setPlaneInfo({ ok: false, error: det.reason });
    }
  };

  const clearGuides = () => {
    const sc = sceneRef.current;
    if (!sc) return;
    sc.vp = null;
    sc.vpV = null;
    sc.guides = { h: [], v: [] };
    sc.guidePlane = false;
    sc.plane = sc.autoPlane;
    setPlaneInfo(sc.autoPlane
      ? { ok: true, tilt: sc.autoPlane.tiltDeg, weak: !!sc.autoPlane.weak }
      : { ok: false, error: 'Lignes effacées. Tracez-en à la main ou recalculez le plan.' });
    scheduleRender();
  };

  /** Profondeur IA (Depth Anything, dans le navigateur) : remplace la luminance pour les normales (plis). */
  const runDepth = async () => {
    const sc = sceneRef.current;
    if (!sc?.srcCanvas || depthBusy) return;
    setDepthBusy(true);
    setMessage('Chargement du modèle de profondeur (premier usage : téléchargement)…');
    try {
      const { estimateDepth } = await import('../lib/depth.js');
      const dc = await estimateDepth(sc.srcCanvas, () => {});
      const dctx = dc.getContext('2d');
      const dd = dctx.getImageData(0, 0, sc.w, sc.h).data;
      const depth = new Float32Array(sc.w * sc.h);
      for (let i = 0; i < depth.length; i++) depth[i] = dd[i * 4] / 255;
      const img = sc.srcCanvas.getContext('2d').getImageData(0, 0, sc.w, sc.h);
      const fresh = analyze(img, depth);
      sc.nx = fresh.nx;
      sc.ny = fresh.ny;
      sc.nz = fresh.nz;
      sc.depthOn = true;
      refitDecal(); // le texte reste calé sur le plan après la nouvelle carte
      setMessage('Profondeur IA appliquée : les plis suivent la géométrie.');
      scheduleRender();
    } catch (e) {
      setMessage(`Profondeur IA indisponible : ${e?.message ?? e}`);
    } finally {
      setDepthBusy(false);
    }
  };

  /** Recale le motif courant sur le plan détecté (perspective du mur). */
  const refitDecal = () => {
    const sc = sceneRef.current;
    const d = decalRef.current;
    if (!sc || !d || !sc.plane) return;
    // Largeur par défaut d'abord ; si le plan la refuse, on essaie des largeurs plus petites
    // plutôt que de laisser le texte à son ancien emplacement.
    let auto = null;
    for (const frac of [0.4, 0.25, 0.15]) {
      auto = planeCorners(sc.plane, sc, d.tex.h / d.tex.w, frac);
      if (auto) break;
    }
    if (!auto) {
      setMessage('Plan trop incliné pour caler le motif : déplacez le point de fuite.');
      return;
    }
    d.corners = auto.corners;
    setupDecal(d, sc);
    scheduleRender();
  };

  /** Texte : ajouté ou mis à jour sur le motif courant. */
  const updateText = (value) => {
    setDecalText(value);
    const sc = sceneRef.current;
    if (!sc) return;
    placeDecal(textTexture(value, decalFont), 'text');
  };

  const changeFont = (id) => {
    setDecalFont(id);
    if (sceneRef.current) placeDecal(textTexture(decalText, id), 'text');
  };

  const removeDecal = () => {
    decalRef.current = null;
    setHasDecal(false);
    scheduleRender();
  };

  /** Grave le motif dans la couche de peinture (il peut alors être gommé). */
  const bakeDecal = () => {
    const sc = sceneRef.current;
    const d = decalRef.current;
    if (!sc || !d) return;
    const opts = makeDecalOpts(d, settingsRef.current, sc);
    pushUndo();
    const tmp = [0, 0, 0, 0];
    const [x0, y0, x1, y1] = opts.bbox;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * sc.w + x;
        if (sc.mask[i]) continue;
        if (!sampleDecal(opts, sc, x, y, tmp)) continue;
        over(sc.paint, i, [tmp[0], tmp[1], tmp[2]], tmp[3]);
      }
    }
    decalRef.current = null;
    setHasDecal(false);
    scheduleRender();
  };

  // Ctrl+Z : annuler.
  const undo = useCallback(() => {
    const sc = sceneRef.current;
    const snap = undoRef.current.pop();
    if (!sc || !snap) return;
    sc.paint.set(snap.paint);
    sc.light.set(snap.light);
    sc.mask.set(snap.mask);
    setUndoCount(undoRef.current.length);
    scheduleRender();
  }, [scheduleRender]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  function pushUndo() {
    const sc = sceneRef.current;
    undoRef.current.push({ paint: sc.paint.slice(), light: sc.light.slice(), mask: sc.mask.slice() });
    if (undoRef.current.length > UNDO_LIMIT) undoRef.current.shift();
    setUndoCount(undoRef.current.length);
  }

  /** Prépare le tampon Motif : texte rendu dans un petit canvas, à la taille du pinceau. */
  const prepareStamp = (s) => {
    const S = Math.max(8, Math.ceil(s.size) + 2);
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const g = c.getContext('2d');
    const label = s.text || '★';
    g.font = `bold ${S * 0.8}px sans-serif`;
    const measured = g.measureText(label).width;
    if (measured > S * 0.9) g.font = `bold ${S * 0.8 * ((S * 0.9) / measured)}px sans-serif`;
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, S / 2, S / 2);
    strokeRef.current = { S, data: g.getImageData(0, 0, S, S).data };
  };

  /** Applique une empreinte du pinceau au point (x, y), en coordonnées de la scène. */
  const dab = (sc, x, y) => {
    const s = settingsRef.current;
    const r = s.size / 2;
    const x0 = Math.max(0, Math.floor(x - r));
    const x1 = Math.min(sc.w - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r));
    const y1 = Math.min(sc.h - 1, Math.ceil(y + r));
    const rgb = hexToRgb(s.color);
    const lrgb = hexToRgb(s.lightColor);
    const exp = 1 + (1 - s.hardness) * 3;
    const stamp = strokeRef.current;
    // Sur un plan détecté, le tampon est déformé par la perspective locale du mur.
    const J = sc.plane ? jacobianAt(sc.plane.H, x, y) : null;
    const sRef = sc.plane ? planeRefScale(sc.plane, sc.w, sc.h) : 1;
    const ws = J && Math.abs(J.det) > 1e-12 ? r * sRef : r;

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px - x;
        const dy = py - y;
        const d = J ? brushMetric(J, dx, dy, sRef) : Math.sqrt(dx * dx + dy * dy);
        if (d > r) continue;
        const idx = py * sc.w + px;

        if (s.tool === 'maskbrush') {
          sc.mask[idx] = s.maskMode === 'add' ? 1 : 0;
          continue;
        }
        if (s.tool === 'erase') {
          const a = Math.pow(1 - d / r, exp) * s.opacity;
          sc.paint[idx * 4 + 3] *= 1 - a;
          sc.light[idx * 4 + 3] *= 1 - a;
          continue;
        }
        if (sc.mask[idx]) continue; // le premier plan bloque la peinture

        const a = Math.pow(1 - d / r, exp) * s.opacity;
        if (s.tool === 'paint') {
          over(sc.paint, idx, rgb, a);
        } else if (s.tool === 'light') {
          over(sc.light, idx, lrgb, a);
        } else if (s.tool === 'warp' && stamp) {
          const ox = dx - sc.nx[idx] * s.deform * r * 2.5;
          const oy = dy - sc.ny[idx] * s.deform * r * 2.5;
          const u = J ? (J.a * ox + J.b * oy) / ws : ox / r;
          const v = J ? (J.c * ox + J.d * oy) / ws : oy / r;
          if (Math.abs(u) > 1 || Math.abs(v) > 1) continue;
          const tx = Math.round((u * 0.5 + 0.5) * (stamp.S - 1));
          const ty = Math.round((v * 0.5 + 0.5) * (stamp.S - 1));
          const ta = stamp.data[(ty * stamp.S + tx) * 4 + 3] / 255;
          if (ta > 0.05) over(sc.paint, idx, rgb, ta * s.opacity);
        }
      }
    }
  };

  const strokeTo = (x, y) => {
    const sc = sceneRef.current;
    const last = lastRef.current;
    const s = settingsRef.current;
    const dist = Math.hypot(x - last.x, y - last.y);
    const step = Math.max(1, s.size * 0.12);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let k = 1; k <= steps; k++) {
      dab(sc, last.x + ((x - last.x) * k) / steps, last.y + ((y - last.y) * k) / steps);
    }
    lastRef.current = { x, y };
    scheduleRender();
  };

  const toScene = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    };
  };

  const onPointerDown = (e) => {
    const sc = sceneRef.current;
    if (!sc) return;
    const { x, y } = toScene(e);
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= sc.w || iy >= sc.h) return;
    const canvas = canvasRef.current;

    if (tool === 'vp') {
      sc.vp = { x, y };
      vpDragRef.current = true;
      canvas.setPointerCapture(e.pointerId);
      updateVp(sc);
      scheduleRender();
      return;
    }

    if (tool === 'vpv') {
      if (!sc.vp) {
        setMessage('Placez d’abord le point de fuite horizontal.');
        return;
      }
      sc.vpV = { x, y };
      vpvDragRef.current = true;
      canvas.setPointerCapture(e.pointerId);
      updateVp(sc);
      scheduleRender();
      return;
    }

    if (tool === 'guide') {
      guideDragRef.current = { x1: x, y1: y, x2: x, y2: y, family: settingsRef.current.guideFamily };
      canvas.setPointerCapture(e.pointerId);
      scheduleRender();
      return;
    }

    if (tool === 'decal') {
      const d = decalRef.current;
      if (!d) return;
      const tol = Math.max(10, canvas.width * 0.02);
      const hit = d.corners.findIndex(([cx, cy]) => Math.hypot(x - cx, y - cy) < tol);
      if (hit >= 0) {
        decalDragRef.current = { mode: 'corner', i: hit };
        canvas.setPointerCapture(e.pointerId);
      } else if (pointInQuad(d.corners, x, y)) {
        decalDragRef.current = { mode: 'move', sx: x, sy: y, orig: d.corners.map((c) => [c[0], c[1]]) };
        canvas.setPointerCapture(e.pointerId);
      }
      return;
    }

    if (tool === 'exclude') {
      pushUndo();
      const region = floodSelect(sc.base, sc.w, sc.h, ix, iy, tolerance);
      const add = !e.shiftKey;
      for (let i = 0; i < region.length; i++) {
        if (region[i]) sc.mask[i] = add ? 1 : 0;
      }
      scheduleRender();
      return;
    }

    pushUndo();
    if (tool === 'warp') prepareStamp(settingsRef.current);
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastRef.current = { x, y };
    strokeTo(x, y);
  };

  /** Contour du pinceau, dessiné sur un calque séparé : suit la perspective du plan et la taille. */
  const drawBrushRing = () => {
    const overlay = overlayRef.current;
    const canvas = canvasRef.current;
    if (!overlay || !canvas) return;
    if (overlay.width !== canvas.width || overlay.height !== canvas.height) {
      overlay.width = canvas.width;
      overlay.height = canvas.height;
    }
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const sc = sceneRef.current;
    const hv = hoverRef.current;
    const s = settingsRef.current;
    if (!sc || !hv || !BRUSH_TOOLS.has(s.tool)) return;
    const r = s.size / 2;
    const J = sc.plane ? jacobianAt(sc.plane.H, hv.x, hv.y) : null;
    const planar = J && Math.abs(J.det) > 1e-12;
    // Taille constante sur le mur : le rayon du plan ne dépend pas de la position dans l'image.
    const R = planar ? r * planeRefScale(sc.plane, sc.w, sc.h) : r;
    const pts = [];
    for (let k = 0; k <= 48; k++) {
      const t = (k / 48) * Math.PI * 2;
      const cu = R * Math.cos(t);
      const cv = R * Math.sin(t);
      // Cercle du plan du mur ramené dans l'image : ellipse en perspective (même empreinte que le pinceau).
      const ox = planar ? (J.d * cu - J.b * cv) / J.det : cu;
      const oy = planar ? (-J.c * cu + J.a * cv) / J.det : cv;
      pts.push([hv.x + ox, hv.y + oy]);
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.stroke();
  };

  const onPointerMove = (e) => {
    if (!vpDragRef.current && !vpvDragRef.current && !guideDragRef.current && !decalDragRef.current && !drawingRef.current) {
      hoverRef.current = toScene(e);
      drawBrushRing();
    }
    if (vpDragRef.current) {
      const sc = sceneRef.current;
      if (!sc) return;
      const { x, y } = toScene(e);
      sc.vp = { x, y };
      updateVp(sc);
      scheduleRender();
      return;
    }
    if (vpvDragRef.current) {
      const sc = sceneRef.current;
      if (!sc) return;
      const { x, y } = toScene(e);
      sc.vpV = { x, y };
      updateVp(sc);
      scheduleRender();
      return;
    }
    if (guideDragRef.current) {
      const { x, y } = toScene(e);
      guideDragRef.current.x2 = x;
      guideDragRef.current.y2 = y;
      scheduleRender();
      return;
    }
    const drag = decalDragRef.current;
    if (drag) {
      const d = decalRef.current;
      const sc = sceneRef.current;
      if (!d || !sc) return;
      const { x, y } = toScene(e);
      if (drag.mode === 'corner') {
        d.corners[drag.i] = [x, y];
      } else {
        const dx = x - drag.sx;
        const dy = y - drag.sy;
        d.corners = drag.orig.map(([cx, cy]) => [cx + dx, cy + dy]);
      }
      setupDecal(d, sc);
      scheduleRender();
      return;
    }
    if (!drawingRef.current) return;
    const { x, y } = toScene(e);
    strokeTo(x, y);
  };

  const endStroke = () => {
    vpDragRef.current = false;
    vpvDragRef.current = false;
    const sc = sceneRef.current;
    const gd = guideDragRef.current;
    if (gd && sc) {
      guideDragRef.current = null;
      const len = Math.hypot(gd.x2 - gd.x1, gd.y2 - gd.y1);
      if (len > 12) {
        const seg = { x1: gd.x1, y1: gd.y1, x2: gd.x2, y2: gd.y2 };
        sc.guides[gd.family].push(seg);
        updateGuidePlane(sc);
      }
      scheduleRender();
    }
    drawingRef.current = false;
    decalDragRef.current = null;
    strokeRef.current = null;
  };

  const clearMask = () => {
    const sc = sceneRef.current;
    if (!sc) return;
    pushUndo();
    sc.mask.fill(0);
    scheduleRender();
  };

  const clearPaint = () => {
    const sc = sceneRef.current;
    if (!sc) return;
    pushUndo();
    sc.paint.fill(0);
    sc.light.fill(0);
    scheduleRender();
  };

  const exportPng = () => {
    const sc = sceneRef.current;
    const canvas = canvasRef.current;
    if (!sc || !canvas) return;
    const s = settingsRef.current;
    const d = decalRef.current;
    compose(sc, 'result', { keep: s.keep, relief: s.relief, decal: d ? makeDecalOpts(d, s, sc) : null });
    canvas.getContext('2d').putImageData(sc.out, 0, 0);
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'deep-brush.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, 'image/png');
    scheduleRender();
  };

  const hasScene = ready;
  const activeTool = TOOLS.find((t) => t.id === tool);

  return (
    <div
      className="relative flex min-h-screen flex-col bg-neutral-950 font-sans text-neutral-100"
      onDragOver={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-violet-950/70 text-sm text-violet-100">
          {hasScene ? 'Déposez l’image pour la plaquer sur la scène' : 'Déposez votre photo pour commencer'}
        </div>
      )}

      <header className="flex flex-wrap items-center gap-3 border-b border-white/5 bg-neutral-900/70 px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="grid h-6 w-6 place-items-center rounded bg-gradient-to-br from-fuchsia-500 to-violet-600 text-[10px] font-bold">
            DB
          </span>
          <span className="text-sm font-medium">Deep Brush</span>
        </div>

        <nav className="flex flex-wrap gap-1 rounded-lg bg-neutral-800/60 p-1">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              onClick={() => setView(v.id)}
              disabled={!hasScene}
              className={`rounded-md px-3 py-1 text-xs transition disabled:opacity-40 ${
                view === v.id ? 'bg-violet-600 text-white' : 'text-neutral-300 hover:bg-white/5'
              }`}
            >
              {v.label}
            </button>
          ))}
        </nav>

        <button
          onPointerDown={() => setHoldOriginal(true)}
          onPointerUp={() => setHoldOriginal(false)}
          onPointerLeave={() => setHoldOriginal(false)}
          disabled={!hasScene}
          className="rounded-md border border-white/10 px-3 py-1 text-xs text-neutral-300 hover:bg-white/5 disabled:opacity-40"
        >
          Maintenir : avant / après
        </button>

        <div className="ml-auto flex flex-wrap gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-md border border-white/10 px-3 py-1 text-xs hover:bg-white/5"
          >
            Importer une photo
          </button>
          <button
            onClick={() => decalFileRef.current?.click()}
            disabled={!hasScene}
            className="rounded-md border border-white/10 px-3 py-1 text-xs hover:bg-white/5 disabled:opacity-40"
          >
            Plaquer une image
          </button>
          <button
            onClick={exportPng}
            disabled={!hasScene}
            className="rounded-md bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          >
            Exporter PNG
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPhotoFile} />
          <input ref={decalFileRef} type="file" accept="image/*" className="hidden" onChange={onDecalFile} />
        </div>
      </header>

      <div className="flex flex-1 flex-col lg:flex-row">
        {/* Gauche : outils */}
        <aside className="w-full space-y-4 border-b border-white/5 bg-neutral-900/40 p-3 lg:w-56 lg:border-b-0 lg:border-r">
          <div className="space-y-1">
            <p className="px-1 text-[11px] uppercase tracking-wider text-neutral-500">Outils</p>
            {TOOLS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTool(t.id)}
                className={`block w-full rounded-md px-3 py-2 text-left text-sm transition ${
                  tool === t.id ? 'bg-violet-600/20 text-violet-200 ring-1 ring-violet-500/50' : 'text-neutral-300 hover:bg-white/5'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tool === 'maskbrush' && (
            <div className="flex gap-1">
              {['add', 'remove'].map((m) => (
                <button
                  key={m}
                  onClick={() => setMaskMode(m)}
                  className={`flex-1 rounded-md px-2 py-1.5 text-xs ${
                    maskMode === m ? 'bg-violet-600 text-white' : 'border border-white/10 text-neutral-300'
                  }`}
                >
                  {m === 'add' ? 'Protéger' : 'Retirer'}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <button
              onClick={undo}
              disabled={undoCount === 0}
              className="w-full rounded-md border border-white/10 px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
            >
              Annuler (Ctrl+Z)
            </button>
            <button
              onClick={clearMask}
              disabled={!hasScene}
              className="w-full rounded-md border border-white/10 px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
            >
              Effacer les protections
            </button>
            <button
              onClick={clearPaint}
              disabled={!hasScene}
              className="w-full rounded-md border border-white/10 px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
            >
              Tout effacer
            </button>
          </div>

          <div className="space-y-2">
            <p className="px-1 text-[11px] uppercase tracking-wider text-neutral-500">Scènes de test</p>
            {DEMOS.map((d) => (
              <button
                key={d.id}
                onClick={() => loadDemo(d.id)}
                className="block w-full rounded-md px-3 py-1.5 text-left text-xs text-neutral-300 hover:bg-white/5"
              >
                {d.label}
              </button>
            ))}
          </div>
        </aside>

        {/* Centre : image */}
        <main className="flex flex-1 flex-col items-center justify-center gap-3 p-4">
          {!hasScene && (
            <div className="max-w-sm text-center text-sm text-neutral-400">
              Choisissez une scène de test, importez une photo, ou glissez-la ici.
            </div>
          )}
          <div className="relative inline-block max-h-[72vh] max-w-full">
            <canvas
              ref={canvasRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endStroke}
              onPointerCancel={endStroke}
              onPointerLeave={() => {
                hoverRef.current = null;
                drawBrushRing();
              }}
              style={{ touchAction: 'none' }}
              className={`block max-h-[72vh] max-w-full rounded-lg shadow-2xl ${hasScene ? 'cursor-crosshair' : 'hidden'}`}
            />
            <canvas
              ref={overlayRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full rounded-lg"
            />
          </div>
          {message && <p className="text-xs text-rose-400">{message}</p>}
          <p className="text-center text-[11px] text-neutral-500">
            {hasScene ? activeTool?.hint : 'Aucune image chargée.'}
          </p>
        </main>

        {/* Droite : réglages */}
        <aside className="w-full space-y-5 border-t border-white/5 bg-neutral-900/40 p-4 lg:w-64 lg:border-l lg:border-t-0">
          <section className="space-y-3">
            <p className="text-[11px] uppercase tracking-wider text-neutral-500">Pinceau</p>
            <Slider label="Taille" value={size} min={4} max={160} step={1} onChange={setSize} format={(v) => `${v} px`} />
            <Slider label="Opacité" value={opacity} min={0.05} max={1} step={0.01} onChange={setOpacity} format={pct} />
            <Slider label="Dureté" value={hardness} min={0} max={1} step={0.01} onChange={setHardness} format={pct} />
            <Slider label="Déformation (tampon)" value={deform} min={0} max={1} step={0.01} onChange={setDeform} format={pct} />
            <Slider label="Tolérance (premier plan)" value={tolerance} min={4} max={80} step={1} onChange={setTolerance} />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-neutral-400">Couleur</span>
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="h-8 w-14 cursor-pointer rounded border border-white/10 bg-transparent"
              />
            </div>
            <label className="block space-y-1">
              <span className="text-xs text-neutral-400">Texte du tampon</span>
              <input
                type="text"
                value={text}
                maxLength={12}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded-md border border-white/10 bg-neutral-900 px-2 py-1.5 text-sm outline-none focus:border-violet-500"
              />
            </label>
          </section>

          <section className="space-y-3">
            <p className="text-[11px] uppercase tracking-wider text-neutral-500">Plan de surface</p>
            <p className="text-xs leading-relaxed text-neutral-400">
              {planeInfo?.ok
                ? `${planeInfo.manual ? 'Plan tracé à la main' : planeInfo.weak ? 'Plan incertain (une seule famille de lignes), tracez 2 lignes par famille' : 'Plan détecté'} · angle du mur ${Math.round(planeInfo.tilt)}°`
                : planeInfo?.error ?? 'Importez une photo pour détecter le plan.'}
            </p>
            <label className="flex items-center gap-2 text-xs text-neutral-300">
              <input
                type="checkbox"
                checked={showGrid}
                onChange={(e) => setShowGrid(e.target.checked)}
                className="accent-violet-500"
              />
              Afficher les lignes de fuite et la grille
            </label>
            <div className="flex gap-1">
              {[['h', 'Horizontale'], ['v', 'Verticale']].map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setGuideFamily(id)}
                  className={`flex-1 rounded-md px-2 py-1.5 text-xs ${
                    guideFamily === id ? 'bg-violet-600 text-white' : 'border border-white/10 text-neutral-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] leading-relaxed text-neutral-500">
              Outil « Lignes de fuite » : tracez 2 lignes par famille sur les arêtes du mur (joints, toit, bord). Le plan se calcule à mesure.
            </p>
            <div className="flex gap-2">
              <button
                onClick={clearGuides}
                disabled={!hasScene}
                className="flex-1 rounded-md border border-white/10 px-2 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
              >
                Effacer les lignes
              </button>
            </div>
            <div className="flex gap-2">
              <button
                onClick={detectNow}
                disabled={!hasScene}
                className="flex-1 rounded-md border border-white/10 px-2 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
              >
                Recalculer le plan
              </button>
              <button
                onClick={runDepth}
                disabled={!hasScene || depthBusy}
                className="flex-1 rounded-md border border-white/10 px-2 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
              >
                {depthBusy ? 'Profondeur…' : 'Profondeur IA'}
              </button>
              <button
                onClick={refitDecal}
                disabled={!hasDecal || !planeInfo?.ok}
                className="flex-1 rounded-md border border-white/10 px-2 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
              >
                Caler le motif
              </button>
            </div>
          </section>

          <section className="space-y-3">
            <p className="text-[11px] uppercase tracking-wider text-neutral-500">Texte / image plaqués</p>
            <label className="block space-y-1">
              <span className="text-xs text-neutral-400">Texte</span>
              <input
                type="text"
                value={decalText}
                maxLength={40}
                disabled={!hasScene}
                onChange={(e) => updateText(e.target.value)}
                className="w-full rounded-md border border-white/10 bg-neutral-900 px-2 py-1.5 text-sm outline-none focus:border-violet-500 disabled:opacity-40"
              />
            </label>
            <div className="flex gap-1">
              {FONTS.map((f) => (
                <button
                  key={f.id}
                  onClick={() => changeFont(f.id)}
                  disabled={!hasScene}
                  className={`flex-1 rounded-md px-1 py-1 text-[11px] disabled:opacity-40 ${
                    decalFont === f.id ? 'bg-violet-600 text-white' : 'border border-white/10 text-neutral-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-neutral-400">Couleur du texte</span>
              <input
                type="color"
                value={decalColor}
                onChange={(e) => setDecalColor(e.target.value)}
                className="h-8 w-14 cursor-pointer rounded border border-white/10 bg-transparent"
              />
            </div>
            <Slider label="Opacité" value={decalOpacity} min={0.05} max={1} step={0.01} onChange={setDecalOpacity} format={pct} />
            <Slider label="Plis suivis" value={fold} min={0} max={1} step={0.01} onChange={setFold} format={pct} />
            <div className="flex gap-2">
              <button
                onClick={bakeDecal}
                disabled={!hasDecal}
                className="flex-1 rounded-md bg-violet-600 px-2 py-1.5 text-xs text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Valider
              </button>
              <button
                onClick={removeDecal}
                disabled={!hasDecal}
                className="flex-1 rounded-md border border-white/10 px-2 py-1.5 text-xs hover:bg-white/5 disabled:opacity-40"
              >
                Retirer
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-neutral-500">
              Le motif suit la perspective des coins et se plie avec le relief. « Valider » le grave dans la peinture.
            </p>
          </section>

          <section className="space-y-3">
            <p className="text-[11px] uppercase tracking-wider text-neutral-500">Relief et lumière</p>
            <Slider label="Relief sur la peinture" value={relief} min={0} max={1} step={0.01} onChange={setRelief} format={pct} />
            <Slider label="Ombres préservées" value={keep} min={0} max={1} step={0.01} onChange={setKeep} format={pct} />
            <div className="space-y-2">
              <span className="text-xs text-neutral-400">Couleur de lumière</span>
              <div className="flex flex-wrap gap-1">
                {LIGHT_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => setLightColor(p.color)}
                    className="rounded-md border border-white/10 px-2 py-1 text-[11px] hover:bg-white/5"
                    style={{ boxShadow: lightColor === p.color ? `inset 0 0 0 1px ${p.color}` : undefined }}
                  >
                    <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: p.color }} />
                    {p.label}
                  </button>
                ))}
              </div>
              <input
                type="color"
                value={lightColor}
                onChange={(e) => setLightColor(e.target.value)}
                className="h-8 w-full cursor-pointer rounded border border-white/10 bg-transparent"
              />
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
