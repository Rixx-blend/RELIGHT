// Détection automatique du point de fuite horizontal d'un mur, sans point placé à la main.
//  1. segments de joints : régions connexes d'orientation de gradient cohérente, ajustées par ACP ;
//  2. RANSAC : le point de fuite soutenu par le plus de longueur de segments ;
//  3. plan : verticales supposées verticales (appareil droit), focale donnée (EXIF) ou max(w, h).
// Fonctions pures, testables sous Node.

import { planeFromDirs } from './plane.js';

const DEG = Math.PI / 180;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrapPi = (a) => {
  let x = a % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  if (x < -Math.PI) x += 2 * Math.PI;
  return x;
};

function luminance(data, w, h) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  const sm = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      sm[i] = (lum[i - w - 1] + 2 * lum[i - w] + lum[i - w + 1] + 2 * lum[i - 1] + 4 * lum[i]
        + 2 * lum[i + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1]) / 16;
    }
  }
  return sm;
}

function gradients(lum, w, h) {
  const mag = new Float32Array(w * h);
  const ang = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (lum[i - w + 1] + 2 * lum[i + 1] + lum[i + w + 1]) - (lum[i - w - 1] + 2 * lum[i - 1] + lum[i + w - 1]);
      const gy = (lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1]) - (lum[i - w - 1] + 2 * lum[i - w] + lum[i - w + 1]);
      mag[i] = Math.hypot(gx, gy);
      ang[i] = Math.atan2(gy, gx);
    }
  }
  return { mag, ang };
}

/** Segments de joints : régions connexes d'orientation de gradient cohérente, ajustées par ACP. */
export function extractSegments(data, w, h, opts = {}) {
  const lum = luminance(data, w, h);
  const { mag, ang } = gradients(lum, w, h);
  const vals = [];
  for (let i = 0; i < mag.length; i++) if (mag[i] > 4) vals.push(mag[i]);
  if (vals.length < 50) return [];
  vals.sort((a, b) => a - b);
  const thr = Math.max(12, vals[Math.floor(vals.length * (opts.pct ?? 0.85))]);
  const tol = (opts.angTol ?? 22.5) * DEG;
  const minLen = opts.minLen ?? Math.max(18, 0.035 * Math.max(w, h));

  const visited = new Uint8Array(w * h);
  const segs = [];
  const stack = [];
  for (let s0 = 0; s0 < w * h; s0++) {
    if (visited[s0] || mag[s0] < thr) continue;
    const seedAng = ang[s0];
    const pts = [];
    stack.length = 0;
    stack.push(s0);
    visited[s0] = 1;
    while (stack.length) {
      const i = stack.pop();
      pts.push(i);
      const y = (i / w) | 0;
      const x = i - y * w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (visited[j] || mag[j] < thr) continue;
          if (Math.abs(wrapPi(ang[j] - seedAng)) > tol) continue;
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    if (pts.length < 6) continue;
    let mx = 0; let my = 0;
    for (const i of pts) { mx += i % w; my += (i / w) | 0; }
    mx /= pts.length; my /= pts.length;
    let sxx = 0; let syy = 0; let sxy = 0;
    for (const i of pts) {
      const px = (i % w) - mx;
      const py = ((i / w) | 0) - my;
      sxx += px * px; syy += py * py; sxy += px * py;
    }
    const tr = sxx + syy;
    const det = sxx * syy - sxy * sxy;
    const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc;
    const l2 = Math.max(1e-9, tr / 2 - disc);
    if (Math.sqrt(l2 / l1) > 0.22) continue;
    let dxA = sxy; let dyA = l1 - sxx;
    if (Math.abs(dxA) + Math.abs(dyA) < 1e-9) { dxA = 1; dyA = 0; }
    const dl = Math.hypot(dxA, dyA);
    dxA /= dl; dyA /= dl;
    let tmin = Infinity; let tmax = -Infinity;
    for (const i of pts) {
      const t = ((i % w) - mx) * dxA + (((i / w) | 0) - my) * dyA;
      if (t < tmin) tmin = t;
      if (t > tmax) tmax = t;
    }
    const L = tmax - tmin;
    if (L < minLen) continue;
    segs.push({ cx: mx, cy: my, dx: dxA, dy: dyA, len: L });
  }
  return segs;
}

/** Point de fuite au sens des moindres carrés, pour les segments listés. */
function refineVp(segs, idxs) {
  let a11 = 0; let a12 = 0; let a22 = 0; let b1 = 0; let b2 = 0;
  for (const k of idxs) {
    const s = segs[k];
    const nx = -s.dy; const ny = s.dx;
    const c = nx * s.cx + ny * s.cy;
    const wgt = s.len;
    a11 += wgt * nx * nx; a12 += wgt * nx * ny; a22 += wgt * ny * ny;
    b1 += wgt * nx * c; b2 += wgt * ny * c;
  }
  const det = a11 * a22 - a12 * a12;
  if (Math.abs(det) < 1e-9) return null;
  return [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
}

function supporters(segs, p, sinTol, pool) {
  const out = [];
  for (const k of pool) {
    const s = segs[k];
    const vx = p[0] - s.cx; const vy = p[1] - s.cy;
    const vl = Math.hypot(vx, vy);
    if (vl < 1e-6) continue;
    if (Math.abs(s.dx * vy - s.dy * vx) / vl < sinTol) out.push(k);
  }
  return out;
}

/** RANSAC : point de fuite soutenu par le plus de longueur de segments. */
export function findVanishing(segs, pool, w, h, rng, iters, sinTol, pairSin) {
  if (pool.length < 2) return null;
  const limit = 25 * Math.max(w, h);
  let best = null;
  for (let it = 0; it < iters; it++) {
    const a = pool[(rng() * pool.length) | 0];
    const b = pool[(rng() * pool.length) | 0];
    if (a === b) continue;
    const sa = segs[a]; const sb = segs[b];
    if (Math.abs(sa.dx * sb.dy - sa.dy * sb.dx) < pairSin) continue;
    const na = [-sa.dy, sa.dx, 0]; na[2] = -(na[0] * sa.cx + na[1] * sa.cy);
    const nb = [-sb.dy, sb.dx, 0]; nb[2] = -(nb[0] * sb.cx + nb[1] * sb.cy);
    const zx = na[1] * nb[2] - na[2] * nb[1];
    const zy = na[2] * nb[0] - na[0] * nb[2];
    const zz = na[0] * nb[1] - na[1] * nb[0];
    if (Math.abs(zz) < 1e-9) continue;
    const p = [zx / zz, zy / zz];
    if (!isFinite(p[0]) || !isFinite(p[1]) || Math.abs(p[0]) > limit || Math.abs(p[1]) > limit) continue;
    const sup = supporters(segs, p, sinTol, pool);
    let score = 0;
    for (const k of sup) score += segs[k].len;
    if (!best || score > best.score) best = { p, score, sup };
  }
  if (!best) return null;
  let p = best.p; let sup = best.sup;
  for (let r = 0; r < 3; r++) {
    const q = refineVp(segs, sup);
    if (!q || !isFinite(q[0]) || !isFinite(q[1])) break;
    p = q;
    sup = supporters(segs, p, sinTol, pool);
  }
  let score = 0;
  for (const k of sup) score += segs[k].len;
  return { p, sup, score };
}

/**
 * Plan automatique à partir du point de fuite horizontal.
 * opts.focal : focale en pixels (ex. issue de l'EXIF) ; sinon max(w, h).
 * Retourne { ok, plane, vH, f, reason }.
 */
export function detectPlaneAuto(data, w, h, opts = {}) {
  const rng = mulberry32(opts.seed ?? 12345);
  const segs = extractSegments(data, w, h, opts);
  if (segs.length < 6) return { ok: false, reason: 'Pas assez de joints nets dans cette photo.' };
  const sinTol = Math.sin((opts.supTolDeg ?? 1.5) * DEG);
  const pairSin = Math.sin((opts.pairDeg ?? 1.5) * DEG);
  const all = segs.map((_, k) => k);
  const f1 = findVanishing(segs, all, w, h, rng, opts.iters ?? 4000, sinTol, pairSin);
  if (!f1 || f1.sup.length < 4) return { ok: false, reason: 'Aucune famille de joints assez nette.' };
  const cx = w / 2; const cy = h / 2;
  const vH = f1.p;
  // Fiabilité : trop peu de joints, ou point de fuite si lointain qu'il ne définit plus rien.
  const far = Math.hypot(vH[0] - cx, vH[1] - cy) / Math.max(w, h);
  if (segs.length < 50 || far > 6) {
    return { ok: false, unreliable: true, vH, nSeg: segs.length, nSup: f1.sup.length,
      reason: 'Détection peu fiable (peu de joints nets, ou mur quasi de face). Placez le point de fuite à la main, ou laissez le mur à plat.' };
  }
  const f = opts.focal > 0 ? opts.focal : Math.max(w, h);
  const Ki = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];
  const v = [Ki[0] * vH[0] + Ki[1] * vH[1] + Ki[2], Ki[3] * vH[0] + Ki[4] * vH[1] + Ki[5], Ki[6] * vH[0] + Ki[7] * vH[1] + Ki[8]];
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  const dH = [v[0] / l, v[1] / l, v[2] / l];
  // verticales supposées verticales : direction verticale de la caméra
  const plane = planeFromDirs(dH, [0, 1, 0], dH, w, h, [], [], f);
  if (!plane.ok) return { ok: false, reason: plane.reason, vH, f };
  return { ok: true, plane, vH, f, nSeg: segs.length, nSup: f1.sup.length };
}

/* ------------------------------ Focale (EXIF) ------------------------------ */

/**
 * Lit la focale équivalente 35 mm (tag EXIF 0xA405) d'un JPEG, si elle existe.
 * Retourne un nombre (mm) ou null. Ne lève jamais d'erreur.
 */
export function readFocal35(buf) {
  try {
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 < v.byteLength) {
      if (v.getUint8(off) !== 0xff) return null;
      const marker = v.getUint8(off + 1);
      if (marker === 0xda) break; // début des données d'image
      const len = v.getUint16(off + 2);
      const isExif = marker === 0xe1 && off + 10 <= v.byteLength
        && String.fromCharCode(v.getUint8(off + 4), v.getUint8(off + 5), v.getUint8(off + 6), v.getUint8(off + 7)) === 'Exif';
      if (isExif) return parseExifTiff(v, off + 10);
      off += 2 + len;
    }
  } catch (e) {
    return null;
  }
  return null;
}

function parseExifTiff(v, base) {
  const le = v.getUint16(base) === 0x4949;
  const u16 = (o) => v.getUint16(o, le);
  const u32 = (o) => v.getUint32(o, le);
  const findTag = (ifd, tag) => {
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === tag) return e;
    }
    return null;
  };
  const ifd0 = base + u32(base + 4);
  // tag 0xA405 : dans l'IFD Exif (pointeur 0x8769) ou directement dans l'IFD0
  let e = findTag(ifd0, 0xa405);
  if (e === null) {
    const ptr = findTag(ifd0, 0x8769);
    if (ptr === null) return null;
    e = findTag(base + u32(ptr + 8), 0xa405);
  }
  if (e === null) return null;
  const f = u16(e + 8);
  return f > 0 ? f : null;
}

/** Focale en pixels pour une image de largeur w et hauteur h, à partir de la focale 35 mm. */
export function focalPx(f35, w, h) {
  return f35 / 43.27 * Math.hypot(w, h);
}
