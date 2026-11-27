import { useState } from 'react';

// Panneau de droite : réglages de la lumière choisie, puis de l'ambiance et du relief.
// Tous les curseurs s'affichent en pourcentage, avec des bornes en mots.

const SWATCHES = ['#ffd9a0', '#ffffff', '#38bdf8', '#a855f7', '#f472b6', '#fb923c'];

const percentOf = (v, min, max) => Math.round(((v - min) / (max - min)) * 100);

/** Curseur en pourcentage, avec les bornes écrites (« Doux » ↔ « Net »). */
function Slider({ label, value, min, max, step, onChange, lo, hi, hint }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] text-neutral-200">{label}</span>
        <span className="tabular-nums text-xs text-neutral-400">{percentOf(value, min, max)} %</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full"
        aria-label={label}
      />
      {(lo || hi) && (
        <div className="flex justify-between text-[10px] uppercase tracking-wide text-neutral-600">
          <span>{lo}</span>
          <span>{hi}</span>
        </div>
      )}
      {hint && <p className="text-[11px] leading-snug text-neutral-500">{hint}</p>}
    </div>
  );
}

/** Bloc repliable : un titre clair et une phrase qui dit à quoi il sert. */
function Section({ title, subtitle, open, onToggle, children }) {
  return (
    <section className="rounded-2xl border border-white/5 bg-neutral-900/60">
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="flex-1">
          <span className="block text-sm font-medium text-neutral-100">{title}</span>
          <span className="block text-[11px] text-neutral-500">{subtitle}</span>
        </span>
        <span className="text-neutral-500">{open ? '−' : '+'}</span>
      </button>
      {open && <div className="space-y-4 border-t border-white/5 px-4 py-4">{children}</div>}
    </section>
  );
}

export default function ControlPanel({
  disabled,
  lights, setLights, selectedId,
  ambient, setAmbient,
  depthScale, setDepthScale,
  normalStrength, setNormalStrength,
  detailStrength, setDetailStrength,
  delight, setDelight,
  shadow, setShadow,
  sss, setSss,
  specular, setSpecular,
  bgExposure, setBgExposure,
  onDeleteLight, onReset,
}) {
  const [open, setOpen] = useState({ light: true, mood: false, relief: false });
  const toggle = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));

  const selected = lights.find((l) => l.id === selectedId) ?? null;
  const index = selected ? lights.findIndex((l) => l.id === selected.id) : -1;
  const update = (patch) =>
    setLights((ls) => ls.map((l) => (l.id === selectedId ? { ...l, ...patch } : l)));

  return (
    <aside className={`flex flex-col gap-3 ${disabled ? 'pointer-events-none opacity-40' : ''}`}>
      <Section
        title={selected ? `Lumière ${index + 1}` : 'Lumière'}
        subtitle={selected ? 'Couleur, force et forme de cette lumière' : 'Choisissez une lumière à gauche'}
        open={open.light}
        onToggle={() => toggle('light')}
      >
        {selected ? (
          <>
            <div>
              <span className="mb-2 block text-[13px] text-neutral-200">Couleur</span>
              <div className="flex flex-wrap items-center gap-2">
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    onClick={() => update({ color: c })}
                    aria-label={`Couleur ${c}`}
                    className={`h-6 w-6 rounded-full transition ${selected.color === c ? 'ring-2 ring-white ring-offset-2 ring-offset-neutral-900' : ''}`}
                    style={{ background: c }}
                  />
                ))}
                <input
                  type="color"
                  value={selected.color}
                  onChange={(e) => update({ color: e.target.value })}
                  className="h-6 w-8 cursor-pointer rounded bg-transparent"
                  aria-label="Couleur personnalisée"
                />
              </div>
            </div>

            <Slider
              label="Force"
              value={selected.intensity}
              min={0} max={3} step={0.01}
              lo="Faible" hi="Forte"
              onChange={(v) => update({ intensity: v })}
            />
            <Slider
              label="Taille de la zone"
              value={selected.radius}
              min={0.05} max={2} step={0.01}
              lo="Ciblée" hi="Large"
              hint="La zone pointillée sur la photo montre ce que touche la lumière."
              onChange={(v) => update({ radius: v })}
            />
            <Slider
              label="Angle"
              value={selected.z}
              min={0} max={1} step={0.01}
              lo="Rasante" hi="De face"
              hint="Rasante : elle creuse les volumes. De face : elle éclaire uniformément."
              onChange={(v) => update({ z: v })}
            />

            <button
              onClick={() => onDeleteLight(selected.id)}
              className="w-full rounded-lg border border-white/10 py-1.5 text-xs text-neutral-400 transition hover:border-red-400/40 hover:text-red-400"
            >
              Supprimer cette lumière
            </button>
          </>
        ) : (
          <p className="text-xs text-neutral-500">Aucune lumière sélectionnée.</p>
        )}
      </Section>

      <Section
        title="Ambiance"
        subtitle="La lumière générale et les ombres"
        open={open.mood}
        onToggle={() => toggle('mood')}
      >
        <div className="flex items-center gap-3">
          <input
            type="color"
            value={ambient.color}
            onChange={(e) => setAmbient((a) => ({ ...a, color: e.target.value }))}
            className="h-8 w-10 cursor-pointer rounded bg-transparent"
            aria-label="Couleur de la lumière de base"
          />
          <span className="text-[13px] text-neutral-200">Couleur de la lumière de base</span>
        </div>
        <Slider
          label="Lumière de base"
          value={ambient.intensity}
          min={0} max={1} step={0.01}
          lo="Sombre" hi="Éclairée"
          onChange={(v) => setAmbient((a) => ({ ...a, intensity: v }))}
        />
        <Slider label="Ombres portées" value={shadow} min={0} max={1} step={0.01} lo="Aucune" hi="Marquées" onChange={setShadow} />
        <Slider label="Reflets" value={specular} min={0} max={1} step={0.01} lo="Mats" hi="Brillants" onChange={setSpecular} />
        <Slider label="Peau lumineuse" value={sss} min={0} max={1} step={0.01} lo="Mate" hi="Douce" onChange={setSss} />
        <Slider label="Fond" value={bgExposure} min={-1} max={0.5} step={0.01} lo="Sombre" hi="Clair" onChange={setBgExposure} />
      </Section>

      <Section
        title="Relief"
        subtitle="Les volumes et les détails de la photo"
        open={open.relief}
        onToggle={() => toggle('relief')}
      >
        <Slider label="Volume" value={normalStrength} min={0.5} max={8} step={0.05} lo="Plat" hi="Marqué" onChange={setNormalStrength} />
        <Slider label="Profondeur de la scène" value={depthScale} min={0} max={0.5} step={0.005} lo="Plate" hi="Profonde" onChange={setDepthScale} />
        <Slider label="Détails fins" value={detailStrength} min={0} max={1} step={0.01} lo="Lissé" hi="Texturé" hint="Cheveux, pores, plis de tissu." onChange={setDetailStrength} />
        <Slider
          label="Effacer la lumière d'origine"
          value={delight}
          min={0} max={1} step={0.01}
          lo="Garder" hi="Effacer"
          hint="Réduit les ombres déjà présentes sur la photo."
          onChange={setDelight}
        />
      </Section>

      <button
        onClick={onReset}
        className="rounded-xl border border-white/10 py-2 text-xs text-neutral-400 transition hover:bg-white/5 hover:text-neutral-200"
      >
        Revenir aux réglages de départ
      </button>
    </aside>
  );
}
