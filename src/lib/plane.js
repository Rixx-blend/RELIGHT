// Détection du plan d'une scène à partir de ses lignes, sans modèle ni API.
//
// Principe :
//  1. contours (Sobel), hors cadre noir de la photo ;
//  2. transformée de Hough orientée (chaque contour vote pour la droite que suggère son gradient),
//     puis affinage des droites par moindres carrés ;
//  3. deux familles de droites parallèles dans le plan du mur → deux points de fuite ;
//  4. les points de fuite donnent la normale du plan (distance focale supposée = plus grande dimension) ;
//  5. une homographie ramène le mur de face : texte, tampons et peinture sont calculés dans cet
//     espace puis reprojetés sur la photo, ce qui les fait suivre la perspective.
//
// Matrices 3x3 en tableaux plats, ligne par ligne.

const DEG = Math.PI / 180;

/* ----------------------------- Algèbre 3x3 ----------------------------- */

export function mul3(A, B) {
  const C = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
    }
  }
  return C;
}

export function transpose3(M) {
  return [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]];
}

export function mulMV(M, v) {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Applique une homographie à un point image (x, y) → (x', y'). */
export function applyH(M, x, y) {
  const w = M[6] * x + M[7] * y + M[8];
  return [(M[0] * x + M[1] * y + M[2]) / w, (M[3] * x + M[4] * y + M[5]) / w];
}

/**
 * Jacobienne locale de l'homographie (image → plan) au point (x, y).
 * Sert à transformer un décalage dans l'image en décalage sur le plan.
 */
export function jacobianAt(M, x, y) {
  const [u0, v0] = applyH(M, x, y);
  const [u1, v1] = applyH(M, x + 1, y);
  const [u2, v2] = applyH(M, x, y + 1);
  const a = u1 - u0;
  const b = u2 - u0;
  const c = v1 - v0;
  const d = v2 - v0;
  return { a, b, c, d, det: a * d - b * c };
}

/** Rotation qui amène la normale n sur l'axe optique z (formule de Rodrigues). */
function rotNtoZ(n) {
  const [nx, ny, nz] = n;
  const vx = ny;
  const vy = -nx;
  const s2 = vx * vx + vy * vy;
  if (s2 < 1e-12) return nz > 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const Kx = [0, 0, vy, 0, 0, -vx, -vy, vx, 0]; // antisymétrique de v (vz = 0)
  const K2 = mul3(Kx, Kx);
  const f = (1 - nz) / s2;
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return I.map((x, i) => x + Kx[i] + K2[i] * f);
}

/* ----------------------------- Droites ----------------------------- */

/**
 * Détection de segments par croissance de régions (principe LSD) : des contours connectés et de
 * même orientation forment une région ; seules les régions longues et droites deviennent des droites.
 * Le grain de la pierre donne des blobs courts et irréguliers, rejetés.
 */
function regionLines(ex, ey, eux, euy, ne, w, h) {
  const n = w * h;
  const has = new Uint8Array(n);
  const vis = new Uint8Array(n);
  const ang = new Float32Array(n);
  const ids = new Int32Array(ne);
  for (let k = 0; k < ne; k++) {
    const i = ey[k] * w + ex[k];
    has[i] = 1;
    ang[i] = Math.atan2(euy[k], eux[k]);
    ids[k] = i;
  }
  const COS_ANG = Math.cos(22.5 * DEG);
  const lines = [];
  for (let s = 0; s < ne; s++) {
    const seed = ids[s];
    if (vis[seed]) continue;
    const a0 = ang[seed];
    vis[seed] = 1;
    const stack = [seed];
    const reg = [];
    while (stack.length) {
      const p = stack.pop();
      reg.push(p);
      const px = p % w;
      const py = (p - px) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const x = px + dx;
          const y = py + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const q = y * w + x;
          if (!has[q] || vis[q]) continue;
          if (Math.cos(ang[q] - a0) < COS_ANG) continue;
          vis[q] = 1;
          stack.push(q);
        }
      }
    }
    const cnt = reg.length;
    if (cnt < 20) continue;

    // Axe principal des pixels de la région.
    let mx = 0;
    let my = 0;
    for (const p of reg) {
      mx += p % w;
      my += Math.floor(p / w);
    }
    mx /= cnt;
    my /= cnt;
    let a = 0;
    let b = 0;
    let c = 0;
    for (const p of reg) {
      const dx = (p % w) - mx;
      const dy = Math.floor(p / w) - my;
      a += dx * dx;
      b += dx * dy;
      c += dy * dy;
    }
    a /= cnt;
    b /= cnt;
    c /= cnt;
    const tr = (a + c) / 2;
    const disc = Math.sqrt(((a - c) / 2) ** 2 + b * b);
    const lmax = tr + disc;
    const lmin = Math.max(0, tr - disc);
    if (lmax < 1e-6) continue;
    const length = 4 * Math.sqrt(lmax); // longueur couverte, ≈ ±2 écarts-types
    if (length < 40) continue;
    if (Math.sqrt(lmin / lmax) > 0.12) continue; // région trop épaisse : pas une droite

    let tx = b;
    let ty = lmax - a;
    if (Math.hypot(tx, ty) < 1e-9) {
      tx = a >= c ? 1 : 0;
      ty = a >= c ? 0 : 1;
    }
    const tl = Math.hypot(tx, ty);
    tx /= tl;
    ty /= tl;
    let nx = -ty;
    let ny = tx;
    let sgn = 0;
    for (const p of reg) sgn += Math.cos(ang[p]) * nx + Math.sin(ang[p]) * ny;
    if (sgn < 0) {
      nx = -nx;
      ny = -ny;
    }
    lines.push({ nx, ny, d: nx * mx + ny * my, cnt, len: length });
  }

  // Dédoublonnage : même orientation et même position → une seule droite (la plus longue).
  lines.sort((p, q) => q.len - p.len);
  const out = [];
  for (const L of lines) {
    const dup = out.some(
      (l) => Math.abs(l.nx * L.nx + l.ny * L.ny) > Math.cos(4 * DEG) && Math.abs(l.d - Math.sign(l.nx * L.nx + l.ny * L.ny) * L.d) < 6,
    );
    if (!dup) out.push(L);
    if (out.length >= 60) break;
  }
  return out;
}

/** Un point de fuite est soutenu par une droite si elle passe par lui (ou le vise, à l'infini). */
function linePasses(L, v) {
  const [vx, vy, vw] = v;
  if (Math.abs(vw) > 1e-3) {
    const px = vx / vw;
    const py = vy / vw;
    return Math.abs(L.nx * px + L.ny * py - L.d) < 2.5;
  }
  return Math.abs(L.nx * vx + L.ny * vy) < 0.02;
}

/* ----------------------------- Détection ----------------------------- */

/**
 * Détecte le plan dominant d'une image RGBA.
 * Retourne { ok: true, H, Hinv, tiltDeg, families, gridStep } ou { ok: false, reason }.
 */
/**
 * Points de fuite candidats à partir de l'orientation des gradients (pas des segments) :
 * pour chaque direction dominante, moindres carrés sur les pixels de contour dans ±12°.
 * Robuste sur les joints courts et nombreux (brique) où la détection de segments échoue.
 */
function gradientVanishing(lum, w, h) {
  const n = w * h;
  const gxA = new Float32Array(n);
  const gyA = new Float32Array(n);
  const mags = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -lum[i - w - 1] + lum[i - w + 1] - 2 * lum[i - 1] + 2 * lum[i + 1] - lum[i + w - 1] + lum[i + w + 1];
      const gy = -lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1];
      gxA[i] = gx;
      gyA[i] = gy;
      mags[i] = Math.hypot(gx, gy);
    }
  }
  const sorted = Float32Array.from(mags).sort();
  const thr = sorted[Math.floor(n * 0.97)] || 0;
  const pts = [];
  for (let i = 0; i < n; i++) {
    if (mags[i] <= thr || mags[i] === 0) continue;
    const nxv = gxA[i] / mags[i];
    const nyv = gyA[i] / mags[i];
    pts.push([i % w, Math.floor(i / w), nxv, nyv, ((Math.atan2(nyv, nxv) * 180) / Math.PI + 180) % 180]);
  }
  const hist = new Array(36).fill(0);
  for (const p of pts) hist[Math.min(35, Math.floor(p[4] / 5))]++;
  const order = hist.map((c, k) => [c, k]).sort((a, b) => b[0] - a[0]).slice(0, 3);
  const out = [];
  for (const [, k] of order) {
    const c = k * 5 + 2.5;
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0, cnt = 0;
    for (const p of pts) {
      const dd = Math.abs((((p[4] - c) + 90) % 180) - 90);
      if (dd > 12) continue;
      const d = p[0] * p[2] + p[1] * p[3];
      a11 += p[2] * p[2]; a12 += p[2] * p[3]; a22 += p[3] * p[3];
      b1 += p[2] * d; b2 += p[3] * d;
      cnt++;
    }
    const det = a11 * a22 - a12 * a12;
    if (cnt < 50 || Math.abs(det) < 1e-9) continue;
    const x = (b1 * a22 - b2 * a12) / det;
    const y = (a11 * b2 - a12 * b1) / det;
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, score: cnt, support: cnt });
  }
  return out;
}

export function detectPlane(data, w, h) {
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  // Léger lissage (1-2-1) : atténue le grain fin, sans effacer les arêtes nettes.
  const sm = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      sm[i] = (lum[i - w - 1] + 2 * lum[i - w] + lum[i - w + 1] + 2 * lum[i - 1] + 4 * lum[i] + 2 * lum[i + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1]) / 16;
    }
  }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) lum[y * w + x] = sm[y * w + x];

  // Cadre : les bordures noires des photos créent de fausses lignes.
  // On cherche le rectangle utile, puis on ignore une marge autour de son contour.
  const colMean = new Float32Array(w);
  const rowMean = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = lum[y * w + x];
      colMean[x] += v / h;
      rowMean[y] += v / w;
    }
  }
  const FRAME_DARK = 22;
  let x0 = 0;
  let x1 = w - 1;
  let y0 = 0;
  let y1 = h - 1;
  while (x0 < x1 && colMean[x0] < FRAME_DARK) x0++;
  while (x1 > x0 && colMean[x1] < FRAME_DARK) x1--;
  while (y0 < y1 && rowMean[y0] < FRAME_DARK) y0++;
  while (y1 > y0 && rowMean[y1] < FRAME_DARK) y1--;
  if (x1 - x0 < w * 0.5 || y1 - y0 < h * 0.5) {
    x0 = 0;
    x1 = w - 1;
    y0 = 0;
    y1 = h - 1;
  }
  const M = 4;

  // Gradients Sobel.
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = lum[i - w - 1];
      const b = lum[i - w];
      const c = lum[i - w + 1];
      const d = lum[i - 1];
      const f = lum[i + 1];
      const g = lum[i + w - 1];
      const hh = lum[i + w];
      const k = lum[i + w + 1];
      const sx = -a + c - 2 * d + 2 * f - g + k;
      const sy = -a - 2 * b - c + g + 2 * hh + k;
      gx[i] = sx;
      gy[i] = sy;
      mag[i] = Math.hypot(sx, sy);
    }
  }

  // Seuil : contours les plus marqués (92e centile de la zone utile).
  const samples = [];
  for (let y = Math.max(1, y0); y <= Math.min(h - 2, y1); y += 2) {
    for (let x = Math.max(1, x0); x <= Math.min(w - 2, x1); x += 2) samples.push(mag[y * w + x]);
  }
  samples.sort((p, q) => p - q);
  const thr = Math.max(samples[Math.floor(samples.length * 0.85)] ?? 0, 30);

  // Contours retenus : dans la zone utile, à l'écart du cadre.
  const ex = [];
  const ey = [];
  const eux = [];
  const euy = [];
  for (let y = Math.max(2, y0 + M); y <= Math.min(h - 3, y1 - M); y++) {
    for (let x = Math.max(2, x0 + M); x <= Math.min(w - 3, x1 - M); x++) {
      const i = y * w + x;
      if (mag[i] > thr) {
        ex.push(x);
        ey.push(y);
        eux.push(gx[i] / mag[i]);
        euy.push(gy[i] / mag[i]);
      }
    }
  }
  if (ex.length < 150) return { ok: false, reason: 'Pas assez de contours pour lire la perspective.' };

  const ne = ex.length;
  const ax = Float64Array.from(ex);
  const ay = Float64Array.from(ey);
  const au = Float64Array.from(eux);
  const av = Float64Array.from(euy);

  // Droites : régions de contours alignés ; le nombre de contours sert de poids.
  const maxDim = Math.max(w, h);
  const lines = regionLines(ax, ay, au, av, ne, w, h);
  if (lines.length === 0) return { ok: false, reason: 'Aucune ligne de fuite nette dans cette image.' };

  // Points de fuite : paire de droites qui recueille le plus de soutien.
  // Plan : directions 3D des points de fuite (K⁻¹·v), puis normale = produit vectoriel.
  const cx = w / 2;
  const cy = h / 2;
  const f = maxDim;
  const K = [f, 0, cx, 0, f, cy, 0, 0, 1];
  const Ki = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];

  const cands = lines.slice(0, 40);

  // Points de fuite candidats : toute paire de droites qui recueille du soutien (≥ 2 droites).
  const vps = [];
  for (let a = 0; a < cands.length; a++) {
    for (let b = a + 1; b < cands.length; b++) {
      const A = cands[a];
      const B = cands[b];
      const v = cross3([A.nx, A.ny, -A.d], [B.nx, B.ny, -B.d]);
      const vm = Math.hypot(v[0], v[1], v[2]);
      if (vm < 1e-12) continue;
      const vn = [v[0] / vm, v[1] / vm, v[2] / vm];
      const mem = cands.filter((L) => linePasses(L, vn));
      if (mem.length < 2) continue;
      const score = mem.reduce((s, L) => s + L.cnt, 0);
      if (score < 60) continue;
      vps.push({ v: vn, dir: norm3(mulMV(Ki, vn)), mem, score });
    }
  }
  vps.sort((p, q) => q.score - p.score);
  // Une seule entrée par direction (3°).
  const uniq = [];
  for (const vp of vps) {
    if (!uniq.some((u) => Math.hypot(...cross3(u.dir, vp.dir)) < Math.sin(3 * DEG))) uniq.push(vp);
  }
  const top = uniq.slice(0, 25);

  // Hypothèses de plan, à inclinaison plausible (3° à 60°) ; on garde la plus soutenue.
  const plausible = (nn) => {
    const tilt = Math.acos(Math.min(1, Math.abs(nn[2]))) / DEG;
    return tilt >= 3 && tilt <= 60;
  };
  let best = null;
  const consider = (c) => {
    if (!best || c.score > best.score) best = c;
  };
  // (a) deux points de fuite : deux directions du mur.
  for (let i = 0; i < top.length; i++) {
    for (let j = i + 1; j < top.length; j++) {
      const A = top[i];
      const B = top[j];
      const cr = cross3(A.dir, B.dir);
      if (Math.hypot(cr[0], cr[1], cr[2]) < Math.sin(20 * DEG)) continue;
      if (!plausible(norm3(cr))) continue;
      consider({ score: A.score + B.score, dA: A.dir, dB: B.dir, famA: A.mem, famB: B.mem });
    }
  }
  // (b) un point de fuite (verticales) + une droite horizontale du mur (toit, linteau).
  for (const vp of top) {
    for (const L of cands) {
      if (vp.mem.includes(L) || L.cnt < 40) continue;
      const N = [f * L.nx, f * L.ny, cx * L.nx + cy * L.ny - L.d];
      const hdir = norm3(cross3(vp.dir, N));
      const nn = norm3(cross3(vp.dir, hdir));
      if (!plausible(nn)) continue;
      consider({ score: vp.score * 0.5 + L.cnt, dA: vp.dir, dB: hdir, famA: vp.mem, famB: [L], single: true });
    }
  }
  // Points de fuite candidats (pixels), même si aucun plan complet n'est retenu :
  // ils servent de point de départ à la poignée « Point de fuite ».
  // Support = longueur des segments qui passent près du point (et non seulement de sa famille).
  const support = (x, y) => cands.reduce((acc, L) => (Math.abs(L.nx * x + L.ny * y - L.d) < 8 ? acc + L.cnt : acc), 0);
  const gradCands = gradientVanishing(lum, w, h);
  const vpCandidates = [...gradCands, ...top
    .map((vp) => ({ x: vp.v[0] / vp.v[2], y: vp.v[1] / vp.v[2], score: vp.score }))
    .filter((c) => Number.isFinite(c.x) && Number.isFinite(c.y) && Math.abs(c.x) < 4 * w && Math.abs(c.y) < 4 * h)
    .map((c) => ({ ...c, support: support(c.x, c.y) }))];
  vpCandidates.sort((p, q) => q.support - p.support);
  vpCandidates.length = Math.min(vpCandidates.length, 3);
  if (!best) return { ok: false, vpCandidates, reason: 'Pas de plan cohérent dans cette image : placez le motif à la main.' };

  const dA = best.dA;
  const dB = best.dB;
  const famA = best.famA;
  const famB = best.famB;
  // Axe « horizontal » du mur : la direction la plus proche de l'horizontale de l'image.
  const hz = (d) => Math.abs(d[0]) / (Math.abs(d[0]) + Math.abs(d[1]) + 1e-9);
  const dH = best.single ? dB : hz(dA) >= hz(dB) ? dA : dB;

  const plane = planeFromDirs(dA, dB, dH, w, h, famA, famB);
  // Un seul point de fuite = plan peu fiable (arêtes isolées) : signalé à l'interface.
  if (plane.ok) plane.weak = !!best.single;
  return plane;
}


/**
 * Plan à partir de deux directions 3D du mur (dA, dB) et de l'axe horizontal dH.
 * Retourne l'homographie qui ramène le mur de face, ou un échec.
 */
export function planeFromDirs(dA, dB, dH, w, h, famA = [], famB = [], fOpt = 0) {
  const cx = w / 2;
  const cy = h / 2;
  const f = fOpt > 0 ? fOpt : Math.max(w, h);
  const K = [f, 0, cx, 0, f, cy, 0, 0, 1];
  const Ki = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];
  const cr = cross3(dA, dB);
  if (Math.hypot(cr[0], cr[1], cr[2]) < Math.sin(20 * DEG)) {
    return { ok: false, reason: 'Les deux directions sont presque parallèles : perspective trop faible.' };
  }
  let nrm = norm3(cr);
  if (nrm[2] < 0) nrm = nrm.map((x) => -x);
  const tiltDeg = Math.acos(Math.min(1, nrm[2])) / DEG;
  if (tiltDeg > 80) return { ok: false, reason: 'Mur trop oblique pour être redressé.' };

  // Rotation : normale → axe optique, puis direction horizontale → axe x.
  const R = rotNtoZ(nrm);
  const rh = mulMV(R, dH);
  const phi = -Math.atan2(rh[1], rh[0]);
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const R2 = mul3([cp, -sp, 0, sp, cp, 0, 0, 0, 1], R);

  const H = mul3(mul3(K, R2), Ki);
  const Hinv = mul3(mul3(K, transpose3(R2)), Ki);
  const plane = { ok: true, H, Hinv, tiltDeg, families: { a: famA, b: famB } };
  const pc = planeCorners(plane, { w, h }, 1, 0.4);
  plane.gridStep = pc ? pc.step : 1;
  return plane;
}

/** Vecteur propre de plus petite valeur propre d'une matrice 3x3 symétrique (Jacobi). */
function smallestEigvec(M) {
  const a = M.slice();
  const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let it = 0; it < 60; it++) {
    let p = 0;
    let q = 1;
    let max = Math.abs(a[1]);
    if (Math.abs(a[2]) > max) {
      p = 0;
      q = 2;
      max = Math.abs(a[2]);
    }
    if (Math.abs(a[5]) > max) {
      p = 1;
      q = 2;
      max = Math.abs(a[5]);
    }
    if (max < 1e-12) break;
    const app = a[p * 3 + p];
    const aqq = a[q * 3 + q];
    const apq = a[p * 3 + q];
    const th = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(th);
    const s = Math.sin(th);
    for (let k = 0; k < 3; k++) {
      const akp = a[k * 3 + p];
      const akq = a[k * 3 + q];
      a[k * 3 + p] = c * akp - s * akq;
      a[k * 3 + q] = s * akp + c * akq;
    }
    for (let k = 0; k < 3; k++) {
      const apk = a[p * 3 + k];
      const aqk = a[q * 3 + k];
      a[p * 3 + k] = c * apk - s * aqk;
      a[q * 3 + k] = s * apk + c * aqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = V[k * 3 + p];
      const vkq = V[k * 3 + q];
      V[k * 3 + p] = c * vkp - s * vkq;
      V[k * 3 + q] = s * vkp + c * vkq;
    }
  }
  const ev = [a[0], a[4], a[8]];
  const idx = ev[0] <= ev[1] && ev[0] <= ev[2] ? 0 : ev[1] <= ev[2] ? 1 : 2;
  return [V[idx], V[3 + idx], V[6 + idx]];
}

/** Point de fuite commun à plusieurs segments tracés à la main (moindres carrés). */
function vanishingFromSegments(segs) {
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const s of segs) {
    const l = cross3([s.x1, s.y1, 1], [s.x2, s.y2, 1]);
    const ln = Math.hypot(l[0], l[1]);
    if (ln < 1e-9) continue;
    const u = [l[0] / ln, l[1] / ln, l[2] / ln];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r * 3 + c] += u[r] * u[c];
  }
  return smallestEigvec(M);
}

/**
 * Plan à partir d'un point de fuite (vp, en pixels de l'image) : c'est la direction
 * horizontale du mur. Hypothèse : appareil à l'horizontale, verticales restées verticales.
 */
export function planeFromVanishing(vp, w, h, fOpt = 0) {
  const f = fOpt > 0 ? fOpt : Math.max(w, h);
  const Ki = [1 / f, 0, -(w / 2) / f, 0, 1 / f, -(h / 2) / f, 0, 0, 1];
  const dH = norm3(mulMV(Ki, [vp.x, vp.y, 1]));
  const dV = [0, 1, 0];
  return planeFromDirs(dH, dV, dH, w, h, [], [], fOpt);
}

/**
 * Plan à partir de deux points de fuite placés à la main : vH (joints horizontaux) et
 * vV (joints verticaux, souvent très loin de l'image). Aucune hypothèse sur l'inclinaison.
 */
export function planeFromTwoVanishing(vH, vV, w, h, fOpt = 0) {
  const f = fOpt > 0 ? fOpt : Math.max(w, h);
  const Ki = [1 / f, 0, -(w / 2) / f, 0, 1 / f, -(h / 2) / f, 0, 0, 1];
  const dH = norm3(mulMV(Ki, [vH.x, vH.y, 1]));
  const dV = norm3(mulMV(Ki, [vV.x, vV.y, 1]));
  return planeFromDirs(dH, dV, dH, w, h, [], [], fOpt);
}

/**
 * Plan tracé à la main : segments horizontaux (hSegs) et verticaux (vSegs) du mur.
 * Chaque famille doit avoir au moins 2 segments, non parallèles entre elles.
 */
export function planeFromGuides(hSegs, vSegs, w, h) {
  if (hSegs.length < 2 || vSegs.length < 2) return { ok: false, reason: 'Deux lignes minimum par famille.' };
  const vH = vanishingFromSegments(hSegs);
  const vV = vanishingFromSegments(vSegs);
  const f = Math.max(w, h);
  const Ki = [1 / f, 0, -(w / 2) / f, 0, 1 / f, -(h / 2) / f, 0, 0, 1];
  const dH = norm3(mulMV(Ki, vH));
  const dV = norm3(mulMV(Ki, vV));
  // Droites (nx, ny, d) des segments, pour l'affichage.
  const toLine = (s) => {
    const tx = s.x2 - s.x1;
    const ty = s.y2 - s.y1;
    const tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl;
    const ny = tx / tl;
    return { nx, ny, d: nx * s.x1 + ny * s.y1, cnt: 1 };
  };
  return planeFromDirs(dH, dV, dH, w, h, hSegs.map(toLine), vSegs.map(toLine));
}

/* ----------------------------- Usage du plan ----------------------------- */

const convexQuad = (c) => {
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    const d = c[(i + 2) % 4];
    const z = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
    if (z > 0) pos++;
    else if (z < 0) neg++;
  }
  return pos === 0 || neg === 0;
};

/**
 * Coins image d'un rectangle centré sur le plan, de largeur ≈ widthFrac de l'image,
 * au ratio aspect (hauteur / largeur). Retourne { corners, step } ou null.
 */
export function planeCorners(plane, sc, aspect, widthFrac = 0.4) {
  const { H, Hinv } = plane;
  const [cu, cv] = applyH(H, sc.w / 2, sc.h / 2);
  if (!isFinite(cu) || !isFinite(cv)) return null;
  const build = (hw) =>
    [
      [cu - hw, cv - hw * aspect],
      [cu + hw, cv - hw * aspect],
      [cu + hw, cv + hw * aspect],
      [cu - hw, cv + hw * aspect],
    ].map(([u, v]) => applyH(Hinv, u, v));

  let hw = 1;
  for (let it = 0; it < 5; it++) {
    const c = build(hw);
    const width = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]);
    if (!isFinite(width) || width < 1e-9) return null;
    hw *= (widthFrac * sc.w) / width;
  }
  const raw = build(hw);
  if (!raw.every(([x, y]) => isFinite(x) && isFinite(y))) return null;
  if (raw.some(([x, y]) => Math.abs(x) > 6 * sc.w || Math.abs(y) > 6 * sc.h)) return null;
  if (!convexQuad(raw)) return null;
  // Ordre image : haut-gauche, haut-droite, bas-droite, bas-gauche. Ainsi le texte reste droit,
  // quelle que soit l'orientation du plan (sinon il apparaît à l'envers ou en miroir).
  const tl = raw.reduce((m, p) => (p[0] + p[1] < m[0] + m[1] ? p : m));
  const br = raw.reduce((m, p) => (p[0] + p[1] > m[0] + m[1] ? p : m));
  const rest = raw.filter((p) => p !== tl && p !== br);
  const tr = rest[0][0] - rest[0][1] > rest[1][0] - rest[1][1] ? rest[0] : rest[1];
  const bl = tr === rest[0] ? rest[1] : rest[0];
  return { corners: [tl, tr, br, bl], step: 2 * hw };
}

/** Lignes de la grille du plan, en coordonnées image (polylignes), pour l'affichage. */
export function planeGridLines(plane, sc, N = 10) {
  const { H, Hinv, gridStep: step } = plane;
  const [cu, cv] = applyH(H, sc.w / 2, sc.h / 2);
  const T = 24;
  const out = [];
  const push = (pts) => {
    const img = pts.map(([u, v]) => applyH(Hinv, u, v));
    if (img.every(([x, y]) => isFinite(x) && isFinite(y) && Math.abs(x) < 6 * sc.w && Math.abs(y) < 6 * sc.h)) {
      out.push(img);
    }
  };
  for (let k = -N; k <= N; k++) {
    const vs = [];
    const us = [];
    for (let t = 0; t <= T; t++) {
      const s = -N + (2 * N * t) / T;
      vs.push([cu + k * step, cv + s * step]);
      us.push([cu + s * step, cv + k * step]);
    }
    push(vs);
    push(us);
  }
  return out;
}
