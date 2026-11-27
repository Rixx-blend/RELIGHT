import { lazy, Suspense, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { Relighter } from './lib/renderer.js';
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

// Modes d'affichage de la barre supérieure.
const VIEWS = [
  { id: 'render', label: 'Résultat' },
  { id: 'original', label: 'Original' },
  { id: 'depth', label: 'Profondeur' },
  { id: 'normal', label: 'Relief' },
];
const DEBUG_OF = { render: 0, depth: 1, normal: 2 };

const INITIAL_LIGHTS = [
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

const KBD = 'rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-neutral-200';
const PANEL = 'rounded-2xl border border-white/5 bg-neutral-900/60 p-4';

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
  const [downloadPct, setDownloadPct] = useState(0);     // téléchargement du modèle (0..1)
  const [revealed, setRevealed] = useState(false);       // rendu WebGL révélé (après explosion)
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [view, setView] = useState('render');
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [rightTab, setRightTab] = useState('lights');
  const [previewSources, setPreviewSources] = useState(null); // { image, depth } réduits, pour la vue 3D
  const [show3d, setShow3d] = useState(false);

  const [ambient, setAmbient] = useState({ color: '#ffffff', intensity: 0.35 });
  const [lights, setLights] = useState(INITIAL_LIGHTS);
  const [selectedId, setSelectedId] = useState('l1');
  const [depthScale, setDepthScale] = useState(0.15);
  const [normalStrength, setNormalStrength] = useState(2.5); // volumes (macro)
  const [detailStrength, setDetailStrength] = useState(0.25); // micro-détails
  // Rendu studio avancé (valeurs 0..1 ; bgExposure en -1..0.5)
  const [delight, setDelight] = useState(0.25);
  const [shadow, setShadow] = useState(0.35);
  const [sss, setSss] = useState(0.35);
  const [specular, setSpecular] = useState(0.2);
  const [bgExposure, setBgExposure] = useState(-0.2);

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
      // flushSync : le conteneur doit être affiché avant de mesurer le canvas des voxels.
      flushSync(() => setSource({ url, name: file.name, img, width: img.naturalWidth, height: img.naturalHeight }));
      loaderRef.current?.start(img);

      // Chargé à la demande : le modèle et son runtime ne pèsent plus sur le premier affichage.
      const { estimateDepth } = await import('./lib/depth.js');
      const depth = await estimateDepth(img, (p) => {
        if (p.status === 'progress' && typeof p.progress === 'number') {
          setDownloadPct(p.progress / 100);
        } else if (p.status === 'ready') {
          setDownloadPct(1);
        }
      });

      // Réduction seulement si nécessaire pour la texture GPU ; la résolution affichée = export.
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
      // Explosion des voxels et révélation du rendu, au même instant.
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

  // Raccourcis : Espace = voir l'original (maintenir), 1-4 = sélection de lumière, Ctrl+V = coller.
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

  // Déplacement des sources directement sur l'image.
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

  // Libellé discret de l'animation : pourcentage pendant le téléchargement du modèle.
  const loaderLabel = downloadPct > 0 && downloadPct < 1
    ? `Téléchargement du modèle ${Math.round(downloadPct * 100)} %`
    : 'Analyse des volumes 3D…';

  return (
    <div className="flex min-h-screen flex-col bg-[#0a0a0f] text-neutral-200">
      {/* Barre supérieure */}
      <header className="flex flex-wrap items-center gap-4 border-b border-white/5 px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-500 text-sm font-bold text-white">
            R
          </div>
          <div>
            <h1 className="text-sm font-semibold">Relight Studio</h1>
            <p className="text-[11px] text-neutral-500">Changez la lumière d’une photo</p>
          </div>
        </div>

        <nav className="mx-auto flex gap-1 rounded-xl bg-white/5 p-1">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              disabled={!hasImage}
              onClick={() => setView(v.id)}
              className={`rounded-lg px-4 py-1.5 text-xs transition disabled:opacity-40 ${
                view === v.id ? 'bg-violet-600 text-white shadow' : 'text-neutral-400 hover:text-white'
              }`}
            >
              {v.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <button
            onClick={exportHd}
            disabled={!hasImage}
            className="rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-40"
          >
            Télécharger
          </button>
        </div>
      </header>

      <main className="grid flex-1 grid-cols-1 gap-4 p-4 xl:grid-cols-[260px_1fr_340px]">
        {/* Colonne gauche : import et aide */}
        <aside className="flex flex-col gap-4">
          <label
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`block cursor-pointer rounded-2xl border border-dashed p-6 text-center transition ${
              dragOver ? 'border-violet-400 bg-violet-500/5' : 'border-white/10 bg-neutral-900/60 hover:border-white/25'
            }`}
          >
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => loadFile(e.target.files?.[0])}
            />
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-violet-500/15 text-lg text-violet-300">
              ↑
            </div>
            <p className="text-sm text-neutral-200">
              {hasImage ? 'Changer d’image' : 'Glissez-déposez votre image'}
            </p>
            <p className="mt-1 text-xs text-neutral-500">ou cliquez pour parcourir · Ctrl + V pour coller</p>
            {status.kind === 'error' && <p className="mt-3 text-xs text-red-400">{error}</p>}
          </label>

          <div className={`${PANEL} space-y-3`}>
            <h3 className="text-[11px] font-semibold uppercase tracking-widest text-neutral-500">Raccourcis</h3>
            <ul className="space-y-2 text-xs text-neutral-400">
              <li className="flex items-center justify-between">
                <span>Sélectionner une lumière</span>
                <kbd className={KBD}>1 – 4</kbd>
              </li>
              <li className="flex items-center justify-between">
                <span>Voir l'original (maintenir)</span>
                <kbd className={KBD}>Espace</kbd>
              </li>
              <li className="flex items-center justify-between">
                <span>Coller une image</span>
                <kbd className={KBD}>Ctrl + V</kbd>
              </li>
            </ul>
          </div>

          <div className={`${PANEL} text-xs leading-relaxed text-neutral-400`}>
            <p className="mb-1 font-medium text-neutral-200">Astuce</p>
            Passez sur « Relief » pour vérifier les volumes, puis revenez à « Résultat ».
          </div>
        </aside>

        {/* Zone centrale : aperçu */}
        <section className="flex min-h-[70vh] flex-col items-center justify-center gap-3">
          <div className="relative w-full max-w-4xl rounded-2xl border border-white/5 bg-neutral-900/40 p-3 shadow-2xl">
            {!source && (
              <div className="flex aspect-[4/3] flex-col items-center justify-center gap-6 px-6 text-center">
                <p className="max-w-md text-base text-neutral-200">
                  Ajoutez une photo, choisissez une ambiance, puis déplacez la lumière directement sur l’image.
                </p>
                <ol className="grid w-full max-w-xl gap-3 text-left sm:grid-cols-3">
                  {[
                    ['1', 'Importez', 'Une photo de portrait ou de personnage fonctionne le mieux.'],
                    ['2', 'Choisissez', 'Une ambiance complète en un clic : néon, coucher de soleil…'],
                    ['3', 'Déplacez', 'Glissez le point lumineux sur la photo pour changer le relief.'],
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

            {/* Couches empilées : aperçu assombri → rendu WebGL révélé → voxels (au-dessus) */}
            {/* Canvas toujours monté (le renderer WebGL en dépend), masqué sans image */}
            <div
                ref={previewRef}
                className={`relative select-none ${source ? '' : 'hidden'}`}
                style={{ aspectRatio: aspect }}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleUp}
              >
                {/* Aperçu de l'image : assombri (20 %) et flouté pendant le calcul */}
                <img
                  src={source?.url}
                  alt=""
                  draggable={false}
                  className={`absolute inset-0 h-full w-full rounded-xl object-contain transition-all duration-500 ${
                    revealed || showOriginal ? 'opacity-0' : 'opacity-100'
                  }`}
                  style={{ filter: 'brightness(0.2) blur(2px)' }}
                />

                {/* Rendu WebGL : monté en permanence, révélé à la fin de l'explosion */}
                <canvas
                  ref={canvasRef}
                  className={`absolute inset-0 h-full w-full rounded-xl transition-[filter,opacity] duration-500 ${
                    revealed && !showOriginal ? 'opacity-100' : 'opacity-0'
                  }`}
                  style={{ filter: revealed ? 'brightness(1)' : 'brightness(0.2)' }}
                />

                <VoxelLoader ref={loaderRef} label={loaderLabel} />

                {showOriginal && (
                  <img src={source?.url} alt="Original" className="absolute inset-0 h-full w-full rounded-xl object-contain" />
                )}

                {revealed && !showOriginal && lights.map((l, i) => {
                const isSel = selectedId === l.id;
                return (
                  <button
                    key={l.id}
                    onPointerDown={(e) => onHandleDown(e, l.id)}
                    aria-label={`Lumière ${i + 1}`}
                    className={`absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab rounded-full border-2 border-white/80 transition-shadow active:cursor-grabbing ${
                      isSel ? 'ring-4 ring-white/30' : ''
                    }`}
                    style={{
                      left: `${l.x * 100}%`,
                      top: `${(1 - l.y) * 100}%`,
                      background: `radial-gradient(circle, ${l.color}ff 0%, ${l.color}55 60%, transparent 72%)`,
                      boxShadow: `0 0 18px 4px ${l.color}aa`,
                    }}
                  >
                    {isSel && (
                      <span className="pointer-events-none absolute left-7 top-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-black/70 px-2 py-0.5 text-[10px] text-white">
                        Profondeur : {Math.round(l.z * 100)} %
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {hasImage && (
            <p className="text-[11px] text-neutral-500">
              Mode : {VIEWS.find((v) => v.id === view)?.label}
              {holdOriginal ? ' (maintien)' : ''} · {lights.length} projecteur{lights.length > 1 ? 's' : ''}
            </p>
          )}

          {hasImage && (
            <div className="flex w-full max-w-4xl flex-col gap-2">
              <button
                onClick={() => setShow3d((v) => !v)}
                aria-expanded={show3d}
                className="self-center rounded-lg border border-white/10 px-3 py-1.5 text-xs text-neutral-300 transition hover:bg-white/5"
              >
                {show3d ? 'Masquer la vue 3D' : 'Placer les lumières en 3D'}
              </button>
              {show3d && previewSources && (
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
              )}
              {show3d && (
                <p className="text-center text-[11px] text-neutral-500">
                  Glisser : déplacer la lumière · Maj + glisser : la monter ou la descendre · Fond : tourner la vue
                </p>
              )}
            </div>
          )}
        </section>

        {/* Colonne droite : réglages */}
        <ControlPanel
          disabled={!hasImage}
          rightTab={rightTab}
          setRightTab={setRightTab}
          ambient={ambient} setAmbient={setAmbient}
          lights={lights} setLights={setLights}
          selectedId={selectedId} setSelectedId={setSelectedId}
          depthScale={depthScale} setDepthScale={setDepthScale}
          normalStrength={normalStrength} setNormalStrength={setNormalStrength}
          detailStrength={detailStrength} setDetailStrength={setDetailStrength}
          delight={delight} setDelight={setDelight}
          shadow={shadow} setShadow={setShadow}
          sss={sss} setSss={setSss}
          specular={specular} setSpecular={setSpecular}
          bgExposure={bgExposure} setBgExposure={setBgExposure}
          applyPreset={applyPreset}
        />
      </main>
    </div>
  );
}
