import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { VoxelSculpture } from '../lib/voxelSculpture.js';

/**
 * Overlay d'animation de chargement, à placer dans un conteneur `relative`
 * de même ratio que l'image. Pilotage impératif :
 *   ref.current.start(img)   → assemblage des voxels pendant l'inférence
 *   ref.current.explode()    → explosion + révélation (Depth Map prête)
 *   ref.current.abort()      → arrêt propre en cas d'erreur
 */
const VoxelLoader = forwardRef(function VoxelLoader({ label }, ref) {
  const canvasRef = useRef(null);
  const sculptureRef = useRef(null);
  const [phase, setPhase] = useState('hidden'); // hidden | assembling | exploding

  useEffect(() => {
    sculptureRef.current = new VoxelSculpture(canvasRef.current);
    return () => sculptureRef.current?.destroy();
  }, []);

  useImperativeHandle(ref, () => ({
    start(img) {
      setPhase('assembling');
      sculptureRef.current?.start(img);
    },
    explode() {
      if (!sculptureRef.current) return;
      setPhase('exploding');
      sculptureRef.current.explode(() => setPhase('hidden'));
    },
    abort() {
      sculptureRef.current?.abort();
      setPhase('hidden');
    },
  }), []);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 h-full w-full rounded-xl transition-opacity duration-300 ${
          phase === 'hidden' ? 'opacity-0' : 'opacity-100'
        }`}
      />
      {phase === 'assembling' && (
        <p className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] tracking-wide text-cyan-200/80 animate-pulse">
          {label}
        </p>
      )}
    </>
  );
});

export default VoxelLoader;
