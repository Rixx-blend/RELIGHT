import { lazy, Suspense, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { Relighter, MAX_LIGHTS } from './lib/renderer.js';
import { PRESETS } from './lib/presets.js';
import ControlPanel from './components/ControlPanel.jsx';
import VoxelLoader from './components/VoxelLoader.jsx';
// Vue 3D chargée seulement quand on l'ouvre (Three.js est lourd).
const LightScene3D = lazy(() => import('./components/LightScene3D.jsx'));

// Taille maximale de texture côté sécurité (même si la carte graphique annonce plus).
const SAFE_MAX_SIDE = 4096;
// Résolution de l'aperçu à l'écran : le rendu temps réel reste fluide, l'export garde la pleine taille.
const PREVIEW_MAX_SIDE = 1600;
// Rugosité fixe de la peau/tissu (non exposée dans l'UI).
const ROUGHNESS = 0.45;

const VIEWS = [
  { id: 'render', label: 'Résultat' },
  { id: 'original', label: 'Avant' },
  { id: 'normal', label: 'Relief' },
  { id: 'depth', label: 'Profondeur' },
];
const DEBUG_OF = { render: 0, depth: 1, normal: 2 };

const PRESET_HINT = {
  cyberpunk: 'Bleu et magenta, très contrasté',
  sunset: 'Chaud et doux, comme au crépuscule',
  studio: 'Une seule lumière nette',
  moonlight: 'Froid et bleuté, ambiance nuit',
};

const DEFAULTS = {
  ambient: { color: '#ffffff', intensity: 0.35 },
  depthScale: 0.15,
  normalStrength: 2.5,
  detailStrength: 0.25,
  delight: 0.25,
  shadow: 0.35,
  sss: 0.35,
  specular: 0.2,
  bgExposure: -0.2,
};

const makeInitialLights = () => [
  { id: 'l1', x: 0.25, y: 0.7, z: 0.8, color: '#ffd9a0', intensity: 1.2, radius: 0.9 },
];

const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** Réduit un canvas pour respecter la taille max de texture, sans perdre le ratio. */
function fitCanvas(src, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(src.width, src.height));
  if (scale === 1) return src;
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * scale);
  c.height = Math.round(src.height * scale);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function imageToCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  return c;
}

/** Paramètres de rendu WebGL, à partir de l'état de l'interface. */
const renderParams = (s) => ({
  ambient: { color: hexToRgb(s.ambient.color), intensity: s.ambient.intensity },
  lights: s.lights.map((l) => ({ ...l, color: hexToRgb(l.color) })),
  depthScale: s.depthScale,
  normalStrength: s.normalStrength,
  detailStrength: s.detailStrength,
  delight: s.delight,
  shadow: s.shadow,
  sss: s.sss,
  specular: s.specular,
  roughness: ROUGHNESS,
  bgExposure: s.bgExposure,
  debug: s.debug,
});

/** Carte d'étape à gauche : un numéro, un titre, un contenu. */
function Card({ n, title, action, children }) {
  return (
    <section className="rounded-2xl border border-white/5 bg-neutral-900/60 p-4">
      <header className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-600 text-[11px] font-semibold text-white">
          {n}
        </span>
        <h2 className="text-sm font-medium text-neutral-100">{title}</h2>
        {action && <div className="ml-auto">{action}</div>}
      </header>
      {children}
    </section>
  );
}

export default function App() {
  const canvasRef = useRef(null);
  const previewRef = useRef(null);
  const relighterRef = useRef(null);
  const rafRef = useRef(0);
  const dragIdRef = useRef(null);
  const loaderRef = useRef(null);
  const fullSourcesRef = useRef(null); // { image, depth } à pleine résolution, pour l'export

  const [source, setSource] = useState(null); // { url, name, img, width, height }
  const [status, setStatus] = useState({ kind: 'idle' }); // idle | loading | ready | error
  const [downloadPct, setDownloadPct] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [view, setView] = useState('render');
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [previewSources, setPreviewSources] = useState(null); // { image, depth } réduits, pour la vue 3D
  const [show3d, setShow3d] = useState(false);

  const [ambient, setAmbient] = useState(DEFAULTS.ambient);
  const [lights, setLights] = useState(makeInitialLights);
  const [selectedId, setSelectedId] = useState('l1');
  const [depthScale, setDepthScale] = useState(DEFAULTS.depthScale);
  const [normalStrength, setNormalStrength] = useState(DEFAULTS.normalStrength);
  const [detailStrength, setDetailStrength] = useState(DEFAULTS.detailStrength);
  const [delight, setDelight] = useState(DEFAULTS.delight);
  const [shadow, setShadow] = useState(DEFAULTS.shadow);
  const [sss, setSss] = useState(DEFAULTS.sss);
  const [specular, setSpecular] = useState(DEFAULTS.specular);
  const [bgExposure, setBgExposure] = useState(DEFAULTS.bgExposure);

  const hasImage = status.kind === 'ready';
  const showOriginal = view === 'original' || holdOriginal;
  const debug = DEBUG_OF[view] ?? 0;

  // Création du renderer WebGL une seule fois.
  useEffect(() => {
    try {
      relighterRef.current = new Relighter(canvasRef.current);
    } catch (e) {
      setError(e.message);
      setStatus({ kind: 'error' });
    }
    return () => relighterRef.current?.dispose();
  }, []);

  // Libère l'URL objet à chaque changement d'image.
  useEffect(() => () => source && URL.revokeObjectURL(source.url), [source]);

  // Rendu piloté par l'état (une frame par changement).
  const drawFrame = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      relighterRef.current?.render(renderParams({
        ambient, lights, depthScale, normalStrength, detailStrength,
        delight, shadow, sss, specular, bgExposure, debug,
      }));
    });
  }, [ambient, lights, depthScale, normalStrength, detailStrength,
      delight, shadow, sss, specular, bgExposure, debug]);

  useEffect(() => {
    if (hasImage && !showOriginal) drawFrame();
  }, [hasImage, showOriginal, drawFrame]);

  /** Pipeline complet : image → depth map → sources WebGL. */
  const loadFile = useCallback(async (file) => {
    if (!file || !file.type.startsWith('image/')) {
      setError('Veuillez importer un fichier image (PNG, JPG, WebP…).');
      setStatus({ kind: 'error' });
      return;
    }
    setError('');
    setRevealed(false);
    setDownloadPct(0);
    setStatus({ kind: 'loading' });

    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => rej(new Error('Image illisible.'));
        el.src = url;
      });

      // Aperçu assombri immédiat + animation de voxels pendant le calcul de la Depth Map.
      flushSync(() => setSource({ url, name: file.name, img, width: img.naturalWidth, height: img.naturalHeight }));
      loaderRef.current?.start(img);

      // Chargé à la demande : le modèle et son runtime ne pèsent pas sur le premier affichage.
      const { estimateDepth } = await import('./lib/depth.js');
      const depth = await estimateDepth(img, (p) => {
        if (p.status === 'progress' && typeof p.progress === 'number') {
          setDownloadPct(p.progress / 100);
        } else if (p.status === 'ready') {
          setDownloadPct(1);
        }
      });

      const gl = relighterRef.current.gl;
      const maxSide = Math.min(SAFE_MAX_SIDE, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      const imageCanvas = fitCanvas(imageToCanvas(img), maxSide);
      const depthCanvas = fitCanvas(depth, maxSide);

      // Export à pleine taille, et aperçu réduit pour que le rendu reste fluide pendant les réglages.
      fullSourcesRef.current = { image: imageCanvas, depth: depthCanvas };
      const previewImage = fitCanvas(imageCanvas, PREVIEW_MAX_SIDE);
      const previewDepth = fitCanvas(depthCanvas, PREVIEW_MAX_SIDE);
      relighterRef.current.setSources(previewImage, previewDepth);
      setPreviewSources({ image: previewImage, depth: previewDepth });
      setStatus({ kind: 'ready' });
      setRevealed(true);
      loaderRef.current?.explode();
    } catch (e) {
      console.error(e);
      loaderRef.current?.abort();
      URL.revokeObjectURL(url);
      setSource(null);
      setError(e.message || 'Une erreur est survenue pendant le traitement.');
      setStatus({ kind: 'error' });
    }
  }, []);

  // Raccourcis : Espace = voir l'original (maintenir), 1-4 = choisir une lumière, Ctrl+V = coller.
  useEffect(() => {
    const isTyping = () => {
      const el = document.activeElement;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
    };
    const onKeyDown = (e) => {
      if (isTyping()) return;
      if (e.code === 'Space' && hasImage) {
        e.preventDefault();
        if (!e.repeat) setHoldOriginal(true);
        return;
      }
      const n = Number(e.key);
      if (hasImage && Number.isInteger(n) && n >= 1 && n <= lights.length) {
        setSelectedId(lights[n - 1].id);
      }
    };
    const onKeyUp = (e) => {
      if (e.code === 'Space') setHoldOriginal(false);
    };
    const onPaste = (e) => {
      const f = e.clipboardData?.files?.[0];
      if (f) loadFile(f);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('paste', onPaste);
    };
  }, [hasImage, lights, loadFile]);

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    loadFile(e.dataTransfer.files?.[0]);
  };

  // Déplacement des lumières directement sur l'image.
  const toUv = (clientX, clientY) => {
    const r = previewRef.current.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, 1 - (clientY - r.top) / r.height)),
    };
  };

  const onHandleDown = (e, id) => {
    e.stopPropagation();
    dragIdRef.current = id;
    setSelectedId(id);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onHandleMove = (e) => {
    const id = dragIdRef.current;
    if (!id) return;
    const { x, y } = toUv(e.clientX, e.clientY);
    setLights((ls) => ls.map((l) => (l.id === id ? { ...l, x, y } : l)));
  };

  const onHandleUp = () => {
    dragIdRef.current = null;
  };

  const applyPreset = (p) => {
    setAmbient(p.ambient);
    setLights(p.lights.map((l, i) => ({ ...l, id: `${p.id}-${i}-${Date.now()}` })));
    setSelectedId(null);
  };

  const addLight = () => {
    if (lights.length >= MAX_LIGHTS) return;
    const id = crypto.randomUUID();
    setLights((ls) => [...ls, { id, x: 0.5, y: 0.5, z: 0.8, color: '#ffffff', intensity: 1, radius: 0.8 }]);
    setSelectedId(id);
  };

  const removeLight = (id) => {
    setLights((ls) => ls.filter((l) => l.id !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  };

  const resetAll = () => {
    setAmbient({ ...DEFAULTS.ambient });
    setLights(makeInitialLights());
    setSelectedId('l1');
    setDepthScale(DEFAULTS.depthScale);
    setNormalStrength(DEFAULTS.normalStrength);
    setDetailStrength(DEFAULTS.detailStrength);
    setDelight(DEFAULTS.delight);
    setShadow(DEFAULTS.shadow);
    setSss(DEFAULTS.sss);
    setSpecular(DEFAULTS.specular);
    setBgExposure(DEFAULTS.bgExposure);
  };

  const exportHd = async () => {
    const full = fullSourcesRef.current;
    if (!hasImage || !full) return;
    // Rendu hors écran à la taille d'origine, sans toucher à l'aperçu affiché.
    const canvas = document.createElement('canvas');
    const r = new Relighter(canvas);
    try {
      r.setSources(full.image, full.depth);
      r.render(renderParams({
        ambient, lights, depthScale, normalStrength, detailStrength,
        delight, shadow, sss, specular, bgExposure, debug,
      }));
      const blob = await r.toBlob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const base = source?.name?.replace(/\.[^.]+$/, '') ?? 'image';
      a.download = `${base}-relight.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } finally {
      r.dispose();
    }
  };

  const aspect = useMemo(() => (source ? `${source.width} / ${source.height}` : '4 / 3'), [source]);

  const loaderLabel = downloadPct > 0 && downloadPct < 1
    ? `Téléchargement du modèle ${Math.round(downloadPct * 100)} %`
    : 'Analyse des volumes 3D…';

  const selectedLight = lights.find((l) => l.id === selectedId);

  return (
    <div className="flex min-h-screen flex-col bg-[#0a0a0f] text-neutral-200">
      <header className="flex items-center justify-between gap-4 border-b border-white/5 px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-sm font-bold text-white">
            R
          </div>
          <div>
            <h1 className="text-sm font-semibold">Relight Studio</h1>
            <p className="text-[11px] text-neutral-500">Changez la lumière d’une photo</p>
          </div>
        </div>
        <button
          onClick={exportHd}
          disabled={!hasImage}
          className="rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-40"
        >
          Télécharger le PNG
        </button>
      </header>

      <main className="grid flex-1 gap-4 p-4 xl:grid-cols-[280px_minmax(0,1fr)_300px]">
        {/* Gauche : les étapes, dans l'ordre */}
        <aside className="flex flex-col gap-3">
          <Card n="1" title="Photo">
            <label
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              className={`block cursor-pointer rounded-xl border border-dashed p-3 transition ${
                dragOver ? 'border-violet-400 bg-violet-500/5' : 'border-white/10 hover:border-white/25'
              }`}
            >
              <input type="file" accept="image/*" className="hidden" onChange={(e) => loadFile(e.target.files?.[0])} />
              {source ? (
                <div className="flex items-center gap-3">
                  <img src={source.url} alt="" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
                  <div className="min-w-0">
                    <p className="truncate text-sm text-neutral-100">{source.name}</p>
                    <p className="text-[11px] text-neutral-500">Cliquer pour en choisir une autre</p>
                  </div>
                </div>
              ) : (
                <div className="py-3 text-center">
                  <p className="text-sm text-neutral-200">Glissez une photo ici</p>
                  <p className="mt-1 text-[11px] text-neutral-500">ou cliquez · Ctrl + V pour coller</p>
                </div>
              )}
              {status.kind === 'error' && <p className="mt-2 text-xs text-red-400">{error}</p>}
            </label>
          </Card>

          <Card n="2" title="Ambiance">
            <div className="grid grid-cols-2 gap-2">
              {PRESETS.map((p) => {
                const colors = [p.ambient.color, ...p.lights.map((l) => l.color)];
                return (
                  <button
                    key={p.id}
                    onClick={() => applyPreset(p)}
                    disabled={!hasImage}
                    className="overflow-hidden rounded-xl border border-white/5 text-left transition hover:border-violet-400/50 disabled:opacity-40"
                  >
                    <span className="block h-10 w-full" style={{ background: `linear-gradient(120deg, ${colors.join(', ')})` }} />
                    <span className="block px-2.5 py-2">
                      <span className="block text-xs font-medium text-neutral-100">{p.label}</span>
                      <span className="block text-[10px] leading-snug text-neutral-500">{PRESET_HINT[p.id]}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-neutral-500">Une ambiance remplace les lumières actuelles.</p>
          </Card>

          <Card
            n="3"
            title="Lumières"
            action={
              hasImage && (
                <button
                  onClick={addLight}
                  disabled={lights.length >= MAX_LIGHTS}
                  className="rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] text-white transition hover:bg-violet-500 disabled:bg-neutral-800 disabled:text-neutral-600"
                >
                  + Ajouter
                </button>
              )
            }
          >
            {hasImage ? (
              <ul className="space-y-1.5">
                {lights.map((l, i) => {
                  const sel = l.id === selectedId;
                  return (
                    <li
                      key={l.id}
                      className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 transition ${
                        sel ? 'border-violet-400/50 bg-violet-500/10' : 'border-white/5 hover:bg-white/5'
                      }`}
                    >
                      <button onClick={() => setSelectedId(l.id)} className="flex flex-1 items-center gap-2.5 text-left">
                        <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ background: l.color, boxShadow: `0 0 10px ${l.color}` }} />
                        <span className="text-xs text-neutral-100">Lumière {i + 1}</span>
                        <span className="ml-auto text-[11px] text-neutral-500">{Math.round((l.intensity / 3) * 100)} %</span>
                      </button>
                      <button
                        onClick={() => removeLight(l.id)}
                        aria-label={`Supprimer la lumière ${i + 1}`}
                        className="px-1 text-xs text-neutral-600 hover:text-red-400"
                      >
                        ✕
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-neutral-500">Les lumières apparaissent une fois la photo importée.</p>
            )}
            {hasImage && (
              <p className="mt-3 text-[11px] leading-snug text-neutral-500">
                Cliquez une lumière pour la régler, puis glissez-la sur la photo. Touches 1 à 4 pour passer de l'une à l'autre.
              </p>
            )}
          </Card>
        </aside>

        {/* Centre : la photo, avec ses lumières dessus */}
        <section className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav className="flex gap-1 rounded-xl bg-white/5 p-1">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  disabled={!hasImage}
                  onClick={() => setView(v.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs transition disabled:opacity-40 ${
                    view === v.id ? 'bg-violet-600 text-white shadow' : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </nav>
            <button
              onClick={() => setShow3d((v) => !v)}
              disabled={!hasImage}
              aria-expanded={show3d}
              className={`rounded-lg border px-3.5 py-1.5 text-xs transition disabled:opacity-40 ${
                show3d ? 'border-violet-400/50 bg-violet-500/10 text-violet-200' : 'border-white/10 text-neutral-300 hover:bg-white/5'
              }`}
            >
              {show3d ? 'Fermer la vue 3D' : 'Vue 3D des lumières'}
            </button>
          </div>

          <div className="relative w-full overflow-hidden rounded-2xl border border-white/5 bg-neutral-900/40 p-3 shadow-2xl">
            {!source && (
              <div className="flex aspect-[4/3] flex-col items-center justify-center gap-6 px-6 text-center">
                <p className="max-w-md text-base text-neutral-200">
                  Ajoutez une photo, choisissez une ambiance, puis placez les lumières directement sur l’image.
                </p>
                <ol className="grid w-full max-w-xl gap-3 text-left sm:grid-cols-3">
                  {[
                    ['1', 'Importez', 'Un portrait ou un personnage fonctionne le mieux.'],
                    ['2', 'Choisissez', 'Une ambiance complète en un clic.'],
                    ['3', 'Placez', 'Glissez chaque lumière là où elle doit tomber.'],
                  ].map(([n, title, text]) => (
                    <li key={n} className="rounded-xl border border-white/5 bg-white/[0.03] p-3">
                      <span className="mb-2 flex h-6 w-6 items-center justify-center rounded-full bg-violet-600 text-xs font-semibold text-white">{n}</span>
                      <span className="block text-sm font-medium text-neutral-100">{title}</span>
                      <span className="block text-[11px] leading-snug text-neutral-500">{text}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {/* Aperçu : assombri pendant le calcul, puis rendu WebGL révélé, avec les lumières par-dessus */}
            <div
              ref={previewRef}
              className={`relative mx-auto select-none ${source ? '' : 'hidden'}`}
              style={{ aspectRatio: aspect }}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
              onPointerCancel={onHandleUp}
            >
              <img
                src={source?.url}
                alt=""
                draggable={false}
                className={`absolute inset-0 h-full w-full rounded-xl object-contain transition-all duration-500 ${
                  revealed || showOriginal ? 'opacity-0' : 'opacity-100'
                }`}
                style={{ filter: 'brightness(0.2) blur(2px)' }}
              />

              <canvas
                ref={canvasRef}
                className={`absolute inset-0 h-full w-full rounded-xl transition-[filter,opacity] duration-500 ${
                  revealed && !showOriginal ? 'opacity-100' : 'opacity-0'
                }`}
                style={{ filter: revealed ? 'brightness(1)' : 'brightness(0.2)' }}
              />

              <VoxelLoader ref={loaderRef} label={loaderLabel} />

              {showOriginal && (
                <img src={source?.url} alt="Avant" className="absolute inset-0 h-full w-full rounded-xl object-contain" />
              )}

              {revealed && !showOriginal && (
                <div className="pointer-events-none absolute inset-0">
                  {lights.map((l, i) => {
                    const sel = l.id === selectedId;
                    const x = `${l.x * 100}%`;
                    const y = `${(1 - l.y) * 100}%`;
                    return (
                      <div key={l.id}>
                        {/* Zone touchée par la lumière */}
                        <span
                          className="absolute rounded-full border border-dashed"
                          style={{
                            left: x,
                            top: y,
                            width: `${l.radius * 40}%`,
                            aspectRatio: '1',
                            transform: 'translate(-50%, -50%)',
                            borderColor: sel ? `${l.color}cc` : `${l.color}55`,
                            background: `radial-gradient(circle, ${l.color}1f, transparent 70%)`,
                          }}
                        />
                        <button
                          onPointerDown={(e) => onHandleDown(e, l.id)}
                          aria-label={`Lumière ${i + 1}`}
                          className="pointer-events-auto absolute flex h-7 w-7 touch-none cursor-grab items-center justify-center rounded-full border-2 border-white/90 text-[11px] font-semibold text-black/70 active:cursor-grabbing"
                          style={{
                            left: x,
                            top: y,
                            transform: 'translate(-50%, -50%)',
                            background: l.color,
                            boxShadow: `0 0 ${sel ? 22 : 12}px 2px ${l.color}`,
                            outline: sel ? '3px solid rgba(255,255,255,0.35)' : 'none',
                          }}
                        >
                          {i + 1}
                        </button>
                        {sel && (
                          <span
                            className="pointer-events-none absolute whitespace-nowrap rounded-md bg-black/75 px-2 py-1 text-[10px] text-white"
                            style={{ left: x, top: `calc(${y} - 28px)`, transform: 'translateX(-50%)' }}
                          >
                            Force {Math.round((l.intensity / 3) * 100)} % · Angle {Math.round(l.z * 100)} %
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <p className="text-center text-[11px] text-neutral-500">
            {!hasImage && 'Importez une photo pour commencer.'}
            {hasImage && showOriginal && 'Photo d’origine. Relâchez Espace pour revenir au résultat.'}
            {hasImage && !showOriginal && (selectedLight
              ? `Glissez la lumière ${lights.findIndex((l) => l.id === selectedId) + 1} sur la photo. Espace maintenu : voir l’original.`
              : 'Cliquez une lumière pour la régler. Espace maintenu : voir l’original.')}
          </p>

          {show3d && previewSources && source && (
            <div className="space-y-2">
              <div className="h-[380px] w-full overflow-hidden rounded-2xl border border-white/5 bg-neutral-900/40">
                <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-neutral-500">Chargement de la vue 3D…</div>}>
                  <LightScene3D
                    image={previewSources.image}
                    depth={previewSources.depth}
                    aspect={source.width / source.height}
                    depthScale={depthScale}
                    lights={lights}
                    setLights={setLights}
                    selectedId={selectedId}
                    setSelectedId={setSelectedId}
                  />
                </Suspense>
              </div>
              <p className="text-center text-[11px] text-neutral-500">
                Glisser : déplacer la lumière · Maj + glisser : la monter ou la descendre · Fond : tourner la vue
              </p>
            </div>
          )}
        </section>

        {/* Droite : réglages de la lumière choisie, puis ambiance et relief */}
        <ControlPanel
          disabled={!hasImage}
          lights={lights} setLights={setLights}
          selectedId={selectedId}
          ambient={ambient} setAmbient={setAmbient}
          depthScale={depthScale} setDepthScale={setDepthScale}
          normalStrength={normalStrength} setNormalStrength={setNormalStrength}
          detailStrength={detailStrength} setDetailStrength={setDetailStrength}
          delight={delight} setDelight={setDelight}
          shadow={shadow} setShadow={setShadow}
          sss={sss} setSss={setSss}
          specular={specular} setSpecular={setSpecular}
          bgExposure={bgExposure} setBgExposure={setBgExposure}
          onDeleteLight={removeLight}
          onReset={resetAll}
        />
      </main>
    </div>
  );
}
