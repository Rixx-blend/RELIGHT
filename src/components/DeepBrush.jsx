import { useCallback, useEffect, useRef, useState } from 'react';

// Mode « Deep Brush » : peinture, motifs déformés par le relief et lumière directionnelle,
// le tout calculé dans le navigateur (Canvas 2D, sans API ni modèle externe).

const MAX_SIDE = 960; // résolution de travail : garde le rendu fluide au pinceau
const UNDO_LIMIT = 15;

const TOOLS = [
  { id: 'paint', label: 'Peinture', hint: 'La couleur suit les ombres de la photo.' },
  { id: 'warp', label: 'Motif / Texte', hint: 'Le tampon se courbe selon le relief.' },
  { id: 'light', label: 'Lumière', hint: 'La lumière n’éclaire que les faces tournées vers elle.' },
  { id: 'exclude', label: 'Premier plan', hint: 'Cliquez un sujet pour le protéger (Maj + clic : retirer).' },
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
    // Objet au premier plan, éclairé en haut à gauche.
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
    // Sphère stylisée, lumière latérale, pores sur la surface.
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

/* ----------------------------- Moteur d'analyse ----------------------------- */

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        const xx = clamp(x + k, 0, w - 1);
        s += src[y * w + xx];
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
        const yy = clamp(y + k, 0, h - 1);
        s += tmp[yy * w + x];
        c++;
      }
      out[y * w + x] = s / c;
    }
  }
  return out;
}

/** Calcule luminance, carte d'ombres (basses/hautes fréquences) et normales (Sobel). */
function analyze(imageData) {
  const { width: w, height: h, data } = imageData;
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    lum[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) / 255;
  }

  // Ombres : base lissée + détails amplifiés (plis, grain).
  const base = boxBlur(lum, w, h, 8);
  const shade = new Float32Array(n);
  for (let i = 0; i < n; i++) shade[i] = clamp(base[i] + (lum[i] - base[i]) * 2, 0, 1);

  // Relief : gradients Sobel sur la luminance → normales de surface.
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const nz = new Float32Array(n).fill(1);
  const K = 6;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -lum[i - w - 1] + lum[i - w + 1] - 2 * lum[i - 1] + 2 * lum[i + 1] - lum[i + w - 1] + lum[i + w + 1];
      const gy =
        -lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1];
      const vx = -gx * K;
      const vy = -gy * K;
      const len = Math.sqrt(vx * vx + vy * vy + 1);
      nx[i] = vx / len;
      ny[i] = vy / len;
      nz[i] = 1 / len;
    }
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

/** Sélection par similarité de couleur à partir d'un point (baguette magique). */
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

/** Assemble l'image : base + peinture (mode hard light, ombres préservées) + lumière (selon les normales). */
function compose(sc, view, keep) {
  const { w, h, base, shade, nx, ny, nz, paint, light, mask, out } = sc;
  const o = out.data;
  const n = w * h;

  if (view === 'original') {
    o.set(base);
    return;
  }

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (view === 'shade') {
      const v = shade[i] * 255;
      o[p] = v;
      o[p + 1] = v;
      o[p + 2] = v;
      o[p + 3] = 255;
      continue;
    }
    if (view === 'normal') {
      o[p] = (nx[i] * 0.5 + 0.5) * 255;
      o[p + 1] = (ny[i] * 0.5 + 0.5) * 255;
      o[p + 2] = nz[i] * 255;
      o[p + 3] = 255;
      continue;
    }
    if (view === 'mask') {
      const v = mask[i] ? 255 : 0;
      o[p] = v;
      o[p + 1] = mask[i] ? 80 : 0;
      o[p + 2] = v;
      o[p + 3] = 255;
      continue;
    }

    let r = base[p] / 255;
    let g = base[p + 1] / 255;
    let b = base[p + 2] / 255;

    if (!mask[i]) {
      const pa = paint[p + 3] / 255;
      if (pa > 0) {
        // Peinture : la couleur est modulée par l'éclairage d'origine (keep = ombres préservées).
        const sh = 1 - keep + keep * shade[i];
        const pr = (paint[p] / 255) * sh;
        const pg = (paint[p + 1] / 255) * sh;
        const pb = (paint[p + 2] / 255) * sh;
        r = r * (1 - pa) + pa * hardLight(r, pr);
        g = g * (1 - pa) + pa * hardLight(g, pg);
        b = b * (1 - pa) + pa * hardLight(b, pb);
      }
      const la = light[p + 3] / 255;
      if (la > 0) {
        // Lumière : n'éclaire que les faces orientées vers le spectateur, les creux restent sombres.
        const k = la * Math.pow(Math.max(0, nz[i]), 1.5);
        r += (light[p] / 255) * k;
        g += (light[p + 1] / 255) * k;
        b += (light[p + 2] / 255) * k;
      }
    }

    o[p] = clamp(r, 0, 1) * 255;
    o[p + 1] = clamp(g, 0, 1) * 255;
    o[p + 2] = clamp(b, 0, 1) * 255;
    o[p + 3] = 255;
  }
}

/* ----------------------------- Composant ----------------------------- */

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

export default function DeepBrush() {
  const canvasRef = useRef(null);
  const fileRef = useRef(null);
  const sceneRef = useRef(null);
  const undoRef = useRef([]);
  const drawingRef = useRef(false);
  const lastRef = useRef(null);
  const strokeRef = useRef(null); // texte/motif pré-rendu pour le pinceau Motif
  const rafRef = useRef(0);

  const [ready, setReady] = useState(false);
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
  const [tolerance, setTolerance] = useState(28);
  const [undoCount, setUndoCount] = useState(0);
  const [message, setMessage] = useState('');

  // Valeurs courantes lisibles depuis les gestionnaires de pointeur et la boucle de rendu.
  const settingsRef = useRef({});
  settingsRef.current = {
    tool, view, holdOriginal, text, color, lightColor, size,
    opacity, hardness, deform, keep, tolerance,
  };

  const renderNow = useCallback(() => {
    const sc = sceneRef.current;
    const canvas = canvasRef.current;
    if (!sc || !canvas) return;
    const s = settingsRef.current;
    const v = s.holdOriginal ? 'original' : s.view;
    compose(sc, v, s.keep);
    canvas.getContext('2d').putImageData(sc.out, 0, 0);
  }, []);

  const scheduleRender = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(renderNow);
  }, [renderNow]);

  useEffect(() => {
    scheduleRender();
  }, [view, holdOriginal, keep, ready, scheduleRender]);

  /** Charge une image (élément ou canvas) dans la scène de travail. */
  const loadSource = useCallback((src) => {
    const sw = src.naturalWidth || src.width;
    const sh = src.naturalHeight || src.height;
    const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const w = Math.round(sw * scale);
    const h = Math.round(sh * scale);
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    tmp.getContext('2d').drawImage(src, 0, 0, w, h);
    const data = tmp.getContext('2d').getImageData(0, 0, w, h);

    sceneRef.current = analyze(data);
    undoRef.current = [];
    setUndoCount(0);
    const canvas = canvasRef.current;
    canvas.width = w;
    canvas.height = h;
    setReady(true);
    setMessage('');
  }, []);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) {
      setMessage('Veuillez importer une image (PNG, JPG, WebP…).');
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      loadSource(img);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setMessage('Image illisible.');
    };
    img.src = url;
  };

  const loadDemo = (kind) => {
    loadSource(makeDemo(kind, 960, 640));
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

  const pushUndo = () => {
    const sc = sceneRef.current;
    undoRef.current.push({
      paint: sc.paint.slice(),
      light: sc.light.slice(),
      mask: sc.mask.slice(),
    });
    if (undoRef.current.length > UNDO_LIMIT) undoRef.current.shift();
    setUndoCount(undoRef.current.length);
  };

  /** Prépare le tampon Motif/Texte : texte rendu dans un petit canvas, ajusté au diamètre du pinceau. */
  const prepareStamp = (s) => {
    const S = Math.max(8, Math.ceil(s.size) + 2);
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const g = c.getContext('2d');
    let font = S * 0.8;
    g.font = `bold ${font}px sans-serif`;
    const label = s.text || '★';
    const measured = g.measureText(label).width;
    if (measured > S * 0.9) {
      font = font * ((S * 0.9) / measured);
      g.font = `bold ${font}px sans-serif`;
    }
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

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px - x;
        const dy = py - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > r) continue;
        const idx = py * sc.w + px;

        if (s.tool === 'erase') {
          const a = Math.pow(1 - d / r, exp) * s.opacity;
          sc.paint[idx * 4 + 3] *= 1 - a;
          sc.light[idx * 4 + 3] *= 1 - a;
          continue;
        }
        if (sc.mask[idx]) continue; // le premier plan bloque la peinture

        const f = 1 - d / r;
        const a = Math.pow(f, exp) * s.opacity;

        if (s.tool === 'paint') {
          over(sc.paint, idx, rgb, a);
        } else if (s.tool === 'light') {
          over(sc.light, idx, lrgb, a);
        } else if (s.tool === 'warp' && stamp) {
          // Le tampon est échantillonné avec un décalage selon la normale : il suit les plis.
          const u = (dx - sc.nx[idx] * s.deform * r * 2.5) / r;
          const v = (dy - sc.ny[idx] * s.deform * r * 2.5) / r;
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

    pushUndo();
    if (tool === 'exclude') {
      const region = floodSelect(sc.base, sc.w, sc.h, ix, iy, tolerance);
      const add = !e.shiftKey;
      for (let i = 0; i < region.length; i++) {
        if (region[i]) sc.mask[i] = add ? 1 : 0;
      }
      scheduleRender();
      return;
    }

    if (tool === 'warp') prepareStamp(settingsRef.current);
    canvasRef.current.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastRef.current = { x, y };
    strokeTo(x, y);
  };

  const onPointerMove = (e) => {
    if (!drawingRef.current) return;
    const { x, y } = toScene(e);
    strokeTo(x, y);
  };

  const endStroke = () => {
    drawingRef.current = false;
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
    compose(sc, 'result', keep);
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
    <div className="flex min-h-screen flex-col bg-neutral-950 font-sans text-neutral-100">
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

        <div className="ml-auto flex gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-md border border-white/10 px-3 py-1 text-xs hover:bg-white/5"
          >
            Importer une photo
          </button>
          <button
            onClick={exportPng}
            disabled={!hasScene}
            className="rounded-md bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          >
            Exporter PNG
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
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
              Effacer le premier plan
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
              Choisissez une scène de test ou importez votre photo pour commencer.
            </div>
          )}
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            style={{ touchAction: 'none' }}
            className={`max-h-[72vh] max-w-full rounded-lg shadow-2xl ${
              hasScene ? 'cursor-crosshair' : 'hidden'
            }`}
          />
          {message && <p className="text-xs text-rose-400">{message}</p>}
          <p className="text-center text-[11px] text-neutral-500">
            {hasScene ? activeTool?.hint : 'Aucune image chargée.'}
          </p>
        </main>

        {/* Droite : réglages du pinceau */}
        <aside className="w-full space-y-4 border-t border-white/5 bg-neutral-900/40 p-4 lg:w-64 lg:border-l lg:border-t-0">
          <p className="text-[11px] uppercase tracking-wider text-neutral-500">Pinceau</p>
          <Slider label="Taille" value={size} min={4} max={160} step={1} onChange={setSize} format={(v) => `${v} px`} />
          <Slider label="Opacité" value={opacity} min={0.05} max={1} step={0.01} onChange={setOpacity} format={(v) => `${Math.round(v * 100)} %`} />
          <Slider label="Dureté" value={hardness} min={0} max={1} step={0.01} onChange={setHardness} format={(v) => `${Math.round(v * 100)} %`} />
          <Slider label="Déformation 3D" value={deform} min={0} max={1} step={0.01} onChange={setDeform} format={(v) => `${Math.round(v * 100)} %`} />
          <Slider label="Ombres préservées" value={keep} min={0} max={1} step={0.01} onChange={setKeep} format={(v) => `${Math.round(v * 100)} %`} />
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

          <div className="space-y-2">
            <span className="text-xs text-neutral-400">Lumière</span>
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

          <label className="block space-y-1">
            <span className="text-xs text-neutral-400">Texte / motif (Motif)</span>
            <input
              type="text"
              value={text}
              maxLength={12}
              onChange={(e) => setText(e.target.value)}
              className="w-full rounded-md border border-white/10 bg-neutral-900 px-2 py-1.5 text-sm outline-none focus:border-violet-500"
            />
          </label>
        </aside>
      </div>
    </div>
  );
}
