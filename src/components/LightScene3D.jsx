import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Vue 3D des lumières : la photo est un relief (depth map), les lumières sont des sphères
// placées dans le même espace que le shader (x, y sur l'image ; z = hauteur devant le sujet).
// Glisser : déplacer sur l'image. Maj + glisser : monter/descendre la lumière. Fond : tourner la vue.

const MAX_SEGMENTS = 220;

function disposeChildren(group) {
  group.traverse((o) => {
    o.geometry?.dispose();
    o.material?.dispose();
  });
  group.clear();
}

export default function LightScene3D({
  image, depth, aspect, depthScale, lights, setLights, selectedId, setSelectedId,
}) {
  const mountRef = useRef(null);
  const ctxRef = useRef({});
  // Toujours la dernière valeur, pour les gestionnaires d'événements.
  const propsRef = useRef({});
  propsRef.current = { lights, setLights, setSelectedId, aspect, depthScale };

  // Scène, caméra, contrôles et interactions : créés une seule fois.
  useEffect(() => {
    const mount = mountRef.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 1.0);
    key.position.set(0.5, 1, 1.5);
    scene.add(key);

    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 20);
    camera.position.set(0, -0.9, 2.6);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0.25);
    controls.update();

    const lightGroup = new THREE.Group();
    scene.add(lightGroup);

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hit = new THREE.Vector3();
    const draw = () => renderer.render(scene, camera);
    controls.addEventListener('change', draw);

    const resize = () => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    const setRay = (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
    };

    let drag = null; // { id, mode: 'xy' | 'z', startY, startZ }

    const onDown = (e) => {
      setRay(e);
      const hits = raycaster.intersectObjects(lightGroup.children, false);
      const id = hits.find((h) => h.object.userData.id)?.object.userData.id;
      if (!id) return;
      const light = propsRef.current.lights.find((l) => l.id === id);
      if (!light) return;
      controls.enabled = false;
      propsRef.current.setSelectedId?.(id);
      drag = { id, mode: e.shiftKey ? 'z' : 'xy', startY: e.clientY, startZ: light.z };
      renderer.domElement.setPointerCapture(e.pointerId);
    };

    const onMove = (e) => {
      if (!drag) return;
      const { aspect: a, setLights: set } = propsRef.current;
      if (drag.mode === 'z') {
        const z = Math.min(1, Math.max(0, drag.startZ - (e.clientY - drag.startY) * 0.003));
        set((ls) => ls.map((l) => (l.id === drag.id ? { ...l, z } : l)));
        return;
      }
      setRay(e);
      const light = propsRef.current.lights.find((l) => l.id === drag.id);
      if (!light) return;
      // Intersection du rayon avec le plan parallèle à l'image, à la hauteur de la lumière.
      const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -light.z);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      const x = Math.min(1, Math.max(0, hit.x / a + 0.5));
      const y = Math.min(1, Math.max(0, hit.y + 0.5));
      set((ls) => ls.map((l) => (l.id === drag.id ? { ...l, x, y } : l)));
    };

    const onUp = () => {
      drag = null;
      controls.enabled = true;
    };

    const el = renderer.domElement;
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);

    ctxRef.current = { renderer, scene, camera, controls, lightGroup, draw, mesh: null, textures: [] };

    return () => {
      ro.disconnect();
      controls.removeEventListener('change', draw);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      controls.dispose();
      disposeChildren(lightGroup);
      const c = ctxRef.current;
      if (c.mesh) { c.mesh.geometry.dispose(); c.mesh.material.dispose(); }
      c.textures?.forEach((t) => t.dispose());
      renderer.dispose();
      el.remove();
      ctxRef.current = {};
    };
  }, []);

  // Relief : la photo, déformée par la depth map.
  useEffect(() => {
    const c = ctxRef.current;
    if (!c.scene || !image || !depth) return;

    if (c.mesh) {
      c.scene.remove(c.mesh);
      c.mesh.geometry.dispose();
      c.mesh.material.dispose();
    }
    c.textures.forEach((t) => t.dispose());

    const colorTex = new THREE.CanvasTexture(image);
    const depthTex = new THREE.CanvasTexture(depth);
    colorTex.colorSpace = THREE.SRGBColorSpace;
    c.textures = [colorTex, depthTex];

    const segW = MAX_SEGMENTS;
    const segH = Math.max(2, Math.round(MAX_SEGMENTS / aspect));
    const geom = new THREE.PlaneGeometry(aspect, 1, segW, segH);
    const mat = new THREE.MeshStandardMaterial({
      map: colorTex,
      displacementMap: depthTex,
      displacementScale: propsRef.current.depthScale ?? 0.15,
      roughness: 0.8,
      metalness: 0,
    });
    c.mesh = new THREE.Mesh(geom, mat);
    c.scene.add(c.mesh);
    c.draw();
  }, [image, depth, aspect]);

  // Lumières et relief : suivent les réglages, sans recréer la scène.
  useEffect(() => {
    const c = ctxRef.current;
    if (!c.lightGroup) return;
    if (c.mesh) c.mesh.material.displacementScale = depthScale;

    disposeChildren(c.lightGroup);
    lights.forEach((l) => {
      const X = (l.x - 0.5) * aspect;
      const Y = l.y - 0.5;
      const Z = l.z;
      const color = new THREE.Color(l.color);
      const selected = l.id === selectedId;

      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(selected ? 0.04 : 0.03, 24, 16),
        new THREE.MeshBasicMaterial({ color }),
      );
      sphere.position.set(X, Y, Z);
      sphere.userData.id = l.id;
      c.lightGroup.add(sphere);

      // Rayon de la lumière vers le sujet, pour voir la direction d'éclairage.
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(X, Y, Z),
        new THREE.Vector3(0, 0, 0),
      ]);
      c.lightGroup.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 })));
    });
    c.draw();
  }, [lights, selectedId, depthScale, aspect]);

  return <div ref={mountRef} className="h-full w-full" />;
}
