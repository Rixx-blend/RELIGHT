import { useState } from 'react';
import { PRESETS } from '../lib/presets.js';
import { MAX_LIGHTS } from '../lib/renderer.js';

const SWATCHES = ['#ffd9a0', '#ffffff', '#38bdf8', '#a855f7', '#f472b6', '#fb923c'];

const PRESET_HINT = {
  cyberpunk: 'Bleu et magenta, très contrasté',
  sunset: 'Chaud et doux, comme au crépuscule',
  studio: 'Un seul projecteur net',
  moonlight: 'Froid et bleuté, ambiance nuit',
};

const pct = (v) => `${Math.round(v * 100)} %`;
const signedPct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)} %`;
const twoDec = (v) => v.toFixed(2);

/** Curseur avec libellé clair, aide courte et valeur affichée. */
function Slider({ label, hint, value, min, max, step, onChange, format }) {
  return (
    <label className="block space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-neutral-200">{label}</span>
        <span className="tabular-nums text-xs text-neutral-400">{format ? format(value) : value}</span>
      </div>
      {hint && <span className="block text-[11px] leading-snug text-neutral-500">{hint}</span>}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full"
      />
    </label>
  );
}

/** Étape repliable : numéro, titre explicite, résumé quand elle est fermée. */
function Step({ n, title, summary, open, onToggle, children }) {
  return (
    <section className="rounded-2xl border border-white/5 bg-neutral-900/60">
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
          open ? 'bg-violet-600 text-white' : 'bg-white/10 text-neutral-300'
        }`}>
          {n}
        </span>
        <span className="flex-1">
          <span className="block text-sm font-medium text-neutral-100">{title}</span>
          {!open && summary && <span className="block text-[11px] text-neutral-500">{summary}</span>}
        </span>
        <span className="text-neutral-500">{open ? '−' : '+'}</span>
      </button>
      {open && <div className="space-y-4 border-t border-white/5 px-4 py-4">{children}</div>}
    </section>
  );
}

function AmbianceStep({ ambient, setAmbient, applyPreset }) {
  return (
    <>
      <p className="text-xs text-neutral-400">Choisissez une ambiance complète en un clic, puis affinez-la ensuite.</p>
      <div className="grid grid-cols-2 gap-2">
        {PRESETS.map((p) => {
          const colors = [p.ambient.color, ...p.lights.map((l) => l.color)];
          return (
            <button
              key={p.id}
              onClick={() => applyPreset(p)}
              className="group overflow-hidden rounded-xl border border-white/5 text-left transition hover:border-violet-400/50"
            >
              <span
                className="block h-14 w-full"
                style={{ background: `linear-gradient(120deg, ${colors.join(', ')})` }}
              />
              <span className="block px-2.5 py-2">
                <span className="block text-xs font-medium text-neutral-100">{p.label}</span>
                <span className="block text-[10px] leading-snug text-neutral-500">{PRESET_HINT[p.id]}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="border-t border-white/5 pt-4">
        <div className="flex items-center gap-3">
          <input
            type="color"
            value={ambient.color}
            onChange={(e) => setAmbient((a) => ({ ...a, color: e.target.value }))}
            className="h-8 w-10 cursor-pointer rounded bg-transparent"
            aria-label="Couleur de la lumière d'ambiance"
          />
          <div className="flex-1">
            <Slider
              label="Lumière douce partout"
              hint="Éclairage général qui remplit toute la photo."
              value={ambient.intensity}
              min={0}
              max={1}
              step={0.01}
              format={pct}
              onChange={(v) => setAmbient((a) => ({ ...a, intensity: v }))}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function LightsStep({ lights, setLights, selectedId, setSelectedId }) {
  const selected = lights.find((l) => l.id === selectedId) ?? lights[0];
  const selectedIndex = selected ? lights.findIndex((l) => l.id === selected.id) : -1;

  const updateLight = (id, patch) =>
    setLights((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));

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

  return (
    <>
      <p className="text-xs text-neutral-400">
        Glissez le point lumineux directement sur la photo. Vous pouvez en utiliser jusqu'à {MAX_LIGHTS}.
      </p>

      <div className="flex flex-wrap gap-2">
        {lights.map((l, i) => (
          <div
            key={l.id}
            className={`flex items-center overflow-hidden rounded-lg border ${
              selected?.id === l.id ? 'border-violet-400/60 bg-white/10' : 'border-white/10 hover:bg-white/5'
            }`}
          >
            <button onClick={() => setSelectedId(l.id)} className="flex items-center gap-2 px-3 py-1.5 text-xs">
              <span className="h-3 w-3 rounded-full" style={{ background: l.color, boxShadow: `0 0 8px ${l.color}` }} />
              Lumière {i + 1}
            </button>
            <button
              onClick={() => removeLight(l.id)}
              aria-label={`Supprimer la lumière ${i + 1}`}
              title="Supprimer cette lumière"
              className="border-l border-white/10 px-2 py-1.5 text-xs text-neutral-500 hover:text-red-400"
            >
              ✕
            </button>
          </div>
        ))}
        <button
          onClick={addLight}
          disabled={lights.length >= MAX_LIGHTS}
          className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs text-white transition hover:bg-violet-500 disabled:bg-neutral-800 disabled:text-neutral-600"
        >
          + Ajouter une lumière
        </button>
      </div>

      {selected && (
        <div className="space-y-4 border-t border-white/5 pt-4">
          <p className="text-xs font-medium text-neutral-300">Réglages de la lumière {selectedIndex + 1}</p>

          <div>
            <span className="mb-2 block text-sm text-neutral-200">Couleur</span>
            <div className="flex flex-wrap items-center gap-2">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  onClick={() => updateLight(selected.id, { color: c })}
                  aria-label={`Couleur ${c}`}
                  className={`h-6 w-6 rounded-full transition ${selected.color === c ? 'ring-2 ring-white ring-offset-2 ring-offset-neutral-900' : ''}`}
                  style={{ background: c }}
                />
              ))}
              <input
                type="color"
                value={selected.color}
                onChange={(e) => updateLight(selected.id, { color: e.target.value })}
                className="h-6 w-8 cursor-pointer rounded bg-transparent"
                aria-label="Couleur personnalisée"
              />
            </div>
          </div>

          <Slider label="Puissance" hint="Plus haut = lumière plus forte." value={selected.intensity}
            min={0} max={3} step={0.01} format={twoDec}
            onChange={(v) => updateLight(selected.id, { intensity: v })} />
          <Slider label="Zone éclairée" hint="Étendue de la lumière autour du point." value={selected.radius}
            min={0.05} max={2} step={0.01} format={twoDec}
            onChange={(v) => updateLight(selected.id, { radius: v })} />
          <Slider label="Profondeur de la lumière" hint="Place la lumière devant ou derrière le sujet." value={selected.z}
            min={0} max={1} step={0.01} format={pct}
            onChange={(v) => updateLight(selected.id, { z: v })} />
        </div>
      )}
    </>
  );
}

function FinishStep({
  depthScale, setDepthScale, normalStrength, setNormalStrength,
  detailStrength, setDetailStrength, delight, setDelight, shadow, setShadow,
  sss, setSss, specular, setSpecular, bgExposure, setBgExposure,
}) {
  return (
    <>
      <div className="space-y-4">
        <p className="text-xs font-medium text-neutral-300">Relief</p>
        <Slider label="Volume du relief" hint="Accentue les formes du visage et du corps."
          value={normalStrength} min={0.5} max={8} step={0.05} format={twoDec} onChange={setNormalStrength} />
        <Slider label="Détails fins" hint="Accentue la texture : cheveux, plis de tissu."
          value={detailStrength} min={0} max={1} step={0.01} format={twoDec} onChange={setDetailStrength} />
        <Slider label="Profondeur" hint="Écart entre le premier plan et l'arrière-plan."
          value={depthScale} min={0} max={0.5} step={0.005} format={(v) => v.toFixed(3)} onChange={setDepthScale} />
      </div>

      <div className="space-y-4 border-t border-white/5 pt-4">
        <p className="text-xs font-medium text-neutral-300">Rendu</p>
        <Slider label="Atténuer la lumière d'origine" hint="Efface les ombres déjà présentes sur la photo."
          value={delight} min={0} max={1} step={0.01} format={pct} onChange={setDelight} />
        <Slider label="Ombre portée" hint="Ombre projetée sur le fond par le sujet."
          value={shadow} min={0} max={1} step={0.01} format={pct} onChange={setShadow} />
        <Slider label="Douceur de la peau" hint="Adoucit les zones éclairées de côté."
          value={sss} min={0} max={1} step={0.01} format={pct} onChange={setSss} />
        <Slider label="Reflets" hint="Brillance sur la peau et les surfaces lisses."
          value={specular} min={0} max={1} step={0.01} format={pct} onChange={setSpecular} />
        <Slider label="Luminosité du fond" hint="Assombrir ou éclaircir l'arrière-plan."
          value={bgExposure} min={-1} max={0.5} step={0.01} format={signedPct} onChange={setBgExposure} />
      </div>
    </>
  );
}

export default function ControlPanel(props) {
  const { disabled } = props;
  const [open, setOpen] = useState('ambiance');
  const toggle = (id) => setOpen((cur) => (cur === id ? null : id));

  return (
    <aside className={`flex flex-col gap-3 ${disabled ? 'pointer-events-none opacity-50' : ''}`}>
      <Step n="1" title="Ambiance" summary="Choisir une ambiance"
        open={open === 'ambiance'} onToggle={() => toggle('ambiance')}>
        <AmbianceStep {...props} />
      </Step>

      <Step n="2" title="Lumières" summary={`${props.lights.length} lumière(s) placée(s)`}
        open={open === 'lights'} onToggle={() => toggle('lights')}>
        <LightsStep {...props} />
      </Step>

      <Step n="3" title="Retouches" summary="Relief et rendu"
        open={open === 'finish'} onToggle={() => toggle('finish')}>
        <FinishStep {...props} />
      </Step>
    </aside>
  );
}
