// Estimation de profondeur 100% navigateur via Transformers.js.
// Modèle : Depth Anything Small (ONNX). WebGPU si disponible, sinon WASM.
import { pipeline, env, RawImage } from '@huggingface/transformers';

env.allowLocalModels = false;

const MODEL_ID = 'Xenova/depth-anything-small-hf';
// Résolution max envoyée au modèle : au-delà, on réduit pour l'inférence
// (la sortie est ensuite remise à la résolution d'origine).
const INFERENCE_MAX_SIDE = 1024;

let estimatorPromise = null;

async function detectDevice() {
  try {
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) return 'webgpu';
  } catch {
    /* pas de WebGPU : repli WASM */
  }
  return 'wasm';
}

/**
 * Charge le pipeline une seule fois (mis en cache par le navigateur).
 * @param {(p: object) => void} onProgress  callback de progression Transformers.js
 */
export function loadDepthModel(onProgress) {
  if (!estimatorPromise) {
    estimatorPromise = (async () => {
      const device = await detectDevice();
      return pipeline('depth-estimation', MODEL_ID, {
        device,
        dtype: device === 'webgpu' ? 'fp32' : 'q8',
        progress_callback: onProgress,
      });
    })();
    // En cas d'échec, on réinitialise pour permettre une nouvelle tentative.
    estimatorPromise.catch(() => (estimatorPromise = null));
  }
  return estimatorPromise;
}

/** Crée un canvas de dimensions strictement positives (sinon erreur explicite). */
function makeCanvas(w, h) {
  if (!(w > 0 && h > 0)) {
    throw new Error(`Dimensions invalides pour le canvas : ${w}×${h}.`);
  }
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return c;
}

/**
 * Calcule la Depth Map en niveaux de gris, à la taille exacte de l'image source.
 * Convention : valeur haute (blanc) = proche de la caméra.
 * @param {HTMLImageElement} img
 * @returns {Promise<HTMLCanvasElement>} canvas de la depth map (taille = image)
 */
export async function estimateDepth(img, onProgress) {
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  if (!(W > 0 && H > 0)) {
    throw new Error('Image sans dimensions exploitables (0×0). Essayez un autre fichier.');
  }

  const estimator = await loadDepthModel(onProgress);

  // Redimensionnement pour l'inférence uniquement.
  const scale = Math.min(1, INFERENCE_MAX_SIDE / Math.max(W, H));
  const w = Math.max(1, Math.round(W * scale));
  const h = Math.max(1, Math.round(H * scale));
  const tmp = makeCanvas(w, h);
  tmp.getContext('2d').drawImage(img, 0, 0, w, h);

  const raw = await RawImage.fromCanvas(tmp);
  const { depth } = await estimator(raw);

  // Lecture robuste de la sortie : les dimensions sont déduites des données si
  // l'objet ne les expose pas correctement (cause de l'erreur ImageData à largeur nulle).
  const channels = depth.channels || 1;
  const n = depth.data.length / channels;
  let dw = depth.width;
  let dh = depth.height;
  if (!(dw > 0 && dh > 0 && dw * dh === n)) {
    dw = w;
    dh = h;
  }
  if (dw * dh !== n) {
    throw new Error(`Sortie du modèle inattendue (${n} pixels pour ${dw}×${dh}).`);
  }

  // Normalisation min/max en niveaux de gris 8 bits.
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = depth.data[i * channels];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min || 1;

  const small = makeCanvas(dw, dh);
  const sctx = small.getContext('2d');
  const id = sctx.createImageData(dw, dh);
  for (let p = 0; p < n; p++) {
    const g = Math.round(((depth.data[p * channels] - min) / range) * 255);
    const o = p * 4;
    id.data[o] = id.data[o + 1] = id.data[o + 2] = g;
    id.data[o + 3] = 255;
  }
  sctx.putImageData(id, 0, 0);

  // Remise à la résolution d'origine par mise à l'échelle au canvas.
  const out = makeCanvas(W, H);
  const octx = out.getContext('2d');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(small, 0, 0, W, H);
  return out;
}
