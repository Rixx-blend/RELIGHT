// Shaders GLSL ES 1.00 (WebGL 1) — complets, sans TODO.
// Pipeline de rendu : délighting borné -> normales hybrides (plafonnées) -> ombres 2.5D
// -> éclairage (Half-Lambert + SSS + Blinn-Phong) -> contre-jour atténué sur les bords
// -> masque d'arrière-plan -> tone mapping partiel.

export const VERT_SRC = `
attribute vec2 aPosition;
varying vec2 vUv;
void main() {
  // Quad plein écran : positions [-1,1] -> UV [0,1]
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const FRAG_SRC = `
precision highp float;

#define MAX_LIGHTS 4
#define SHADOW_STEPS 16
#define BLUR_TAPS 16

varying vec2 vUv;

// --- Textures ---
uniform sampler2D uImage;      // image originale (texture diffuse)
uniform sampler2D uDepth;      // depth map (niveaux de gris, blanc = proche)
uniform vec2  uTexel;          // 1 / taille de la texture

// --- Relief ---
uniform float uDepthScale;     // amplitude du relief en Z
uniform float uNormalStrength; // force des normales macro (Sobel sur la Depth Map)
uniform float uDetailStrength; // force des micro-détails (passe-haut sur la luminance)

// --- Rendu studio ---
uniform float uDelight;        // 0..1 : neutralisation de l'éclairage d'origine
uniform float uShadow;         // 0..1 : intensité des ombres portées
uniform float uSSS;            // 0..1 : subsurface scattering
uniform float uSpecular;       // 0..1 : intensité du spéculaire
uniform float uRoughness;      // 0..1 : rugosité (0 = brillant, 1 = mat)
uniform float uBgExposure;     // -1..0.5 : exposition de l'arrière-plan

// --- Lumières ---
uniform vec3  uAmbientColor;
uniform float uAmbientIntensity;

uniform int   uLightCount;
uniform vec3  uLightPos[MAX_LIGHTS];       // xy = position UV [0,1], z = profondeur [0,1]
uniform vec3  uLightColor[MAX_LIGHTS];
uniform float uLightIntensity[MAX_LIGHTS];
uniform float uLightRadius[MAX_LIGHTS];    // portée d'atténuation (en UV)

uniform int   uDebug;          // 0 = rendu, 1 = depth map, 2 = normal map

// --- Constantes ---
const float SPREAD = 1.5;                          // écart fin (px) : anti-escalier
const float LOW_SPREAD = 6.0;                      // écart large (px) : estimation du flou (passe-haut)
const vec3  LUMA = vec3(0.299, 0.587, 0.114);      // luminance Rec. 601
const vec3  SSS_TINT = vec3(1.0, 0.38, 0.22);      // teinte chaude (peau translucide)
const float BLUR_FRAC = 0.03;                      // rayon du flou de délighting (fraction du petit côté)
const float BG_LO = 0.30;                          // seuil bas du masque sujet
const float BG_HI = 0.50;                          // seuil haut du masque sujet
const float SHINE_MIN = 6.0;                       // exposant spéculaire (rugueux)
const float SHINE_MAX = 96.0;                      // exposant spéculaire (lisse)
const float HP_LO = 0.08;                          // détails coupés sous cette luminance
const float HP_HI = 0.35;                          // détails pleins au-dessus de cette luminance
const float SPEC_LO = 0.10;                        // pas de reflet sous ce seuil (cheveux, sourcils)
const float SPEC_HI = 0.40;                        // reflet plein au-dessus
const float MAX_SLOPE = 1.0;                       // inclinaison maximale de la normale
const float EDGE_NORMAL_FADE = 0.25;               // part de la normale macro conservée sur les bords de profondeur
const float FILL_MIN = 0.6;                        // éclairage minimal : le sujet ne s'assombrit pas sous l'original
const float EDGE_LO = 0.8;                         // gradient de profondeur à partir duquel le contre-jour s'atténue
const float EDGE_HI = 2.0;                         // gradient de profondeur à partir duquel le contre-jour est coupé
const float RIM_GAIN = 0.3;                        // intensité du contre-jour
const float SHADOW_SOFT = 0.2;                     // largeur de pénombre (fraction de uDepthScale)
const float SHADOW_CAP = 0.85;                     // occlusion maximale d'une ombre
const float DELIGHT_MIN = 0.6;                     // ratio de délighting minimal
const float DELIGHT_MAX = 1.5;                     // ratio de délighting maximal
const float DELIGHT_FLOOR = 0.25;                  // plancher de luminance pour le délighting
const float TONE_MIX = 0.6;                        // 0 = couleur d'origine, 1 = ACES pur

float depthAt(vec2 uv) {
  return texture2D(uDepth, clamp(uv, vec2(0.0), vec2(1.0))).r;
}

float lumaAt(vec2 uv) {
  return dot(texture2D(uImage, clamp(uv, vec2(0.0), vec2(1.0))).rgb, LUMA);
}

// Dérivées partielles (Sobel, normalisées /4) de la profondeur, avec écart SPREAD.
vec2 sobelDepth(vec2 uv) {
  vec2 o = uTexel * SPREAD;
  float tl = depthAt(uv + vec2(-o.x,  o.y));
  float tc = depthAt(uv + vec2( 0.0,  o.y));
  float tr = depthAt(uv + vec2( o.x,  o.y));
  float ml = depthAt(uv + vec2(-o.x,  0.0));
  float mr = depthAt(uv + vec2( o.x,  0.0));
  float bl = depthAt(uv + vec2(-o.x, -o.y));
  float bc = depthAt(uv + vec2( 0.0, -o.y));
  float br = depthAt(uv + vec2( o.x, -o.y));
  float dx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
  float dy = (tl + 2.0 * tc + tr) - (bl + 2.0 * bc + br);
  return vec2(dx, dy) * 0.25;
}

// Dérivées partielles (Sobel, normalisées /4) de la luminance, à l'écart donné.
vec2 sobelLuma(vec2 uv, float spread) {
  vec2 o = uTexel * spread;
  float tl = lumaAt(uv + vec2(-o.x,  o.y));
  float tc = lumaAt(uv + vec2( 0.0,  o.y));
  float tr = lumaAt(uv + vec2( o.x,  o.y));
  float ml = lumaAt(uv + vec2(-o.x,  0.0));
  float mr = lumaAt(uv + vec2( o.x,  0.0));
  float bl = lumaAt(uv + vec2(-o.x, -o.y));
  float bc = lumaAt(uv + vec2( 0.0, -o.y));
  float br = lumaAt(uv + vec2( o.x, -o.y));
  float dx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
  float dy = (tl + 2.0 * tc + tr) - (bl + 2.0 * bc + br);
  return vec2(dx, dy) * 0.25;
}

// Passe-haut de la luminance : gradient(luma) - gradient(luma flouté).
// Par linéarité, c'est le gradient de (luma - luma_flou) : seules les fines textures restent.
vec2 highPassSlope(vec2 uv) {
  return sobelLuma(uv, SPREAD) - sobelLuma(uv, LOW_SPREAD);
}

// Normale hybride : relief global (Depth Map) + micro-détails (passe-haut, masqués dans les noirs).
// L'inclinaison est plafonnée pour éviter les normales horizontales sur les bords de profondeur.
vec3 computeNormal(vec2 uv, float lumaC) {
  vec2 rawSlope = sobelDepth(uv);
  // Sur les bords de profondeur, la normale macro est réduite : plus de liserés sombres/clairs.
  float edge = length(rawSlope * uNormalStrength);
  float macroFade = 1.0 - (1.0 - EDGE_NORMAL_FADE) * smoothstep(EDGE_LO, EDGE_HI, edge);
  vec2 macro = rawSlope * uNormalStrength * macroFade;
  float detailMask = smoothstep(HP_LO, HP_HI, lumaC);
  vec2 micro = highPassSlope(uv) * uDetailStrength * detailMask;
  vec2 slope = macro + micro;
  float m = length(slope);
  slope *= min(1.0, MAX_SLOPE / max(m, 1e-5));
  return normalize(vec3(-slope.x, -slope.y, 1.0));
}

// Flou multi-taps (spirale à angle d'or) de l'image originale.
vec3 blurredImage(vec2 uv) {
  float radius = BLUR_FRAC / max(uTexel.x, uTexel.y);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < BLUR_TAPS; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / float(BLUR_TAPS));
    float a = fi * 2.39996323;
    vec2 off = vec2(cos(a), sin(a)) * (r * radius) * uTexel;
    acc += texture2D(uImage, clamp(uv + off, vec2(0.0), vec2(1.0))).rgb;
  }
  return acc / float(BLUR_TAPS);
}

// De-lighting borné : le ratio ne fait plus exploser les zones sombres.
vec3 delight(vec3 color, vec2 uv) {
  if (uDelight <= 0.0) return color;
  vec3 localMean = blurredImage(uv);
  float Lb = dot(localMean, LUMA);
  float ratio = clamp(0.5 / max(Lb, DELIGHT_FLOOR), DELIGHT_MIN, DELIGHT_MAX);
  vec3 flatAlbedo = clamp(color * ratio, 0.0, 1.0);
  return mix(color, flatAlbedo, uDelight);
}

// Ombre portée 2.5D : pénombre plus large et occlusion plafonnée pour éviter le fantôme.
float shadowFactor(vec3 P, vec3 Lpos) {
  if (uShadow <= 0.0) return 1.0;
  float soft = max(uDepthScale * SHADOW_SOFT, 1e-4);
  float occ = 0.0;
  for (int s = 0; s < SHADOW_STEPS; s++) {
    float t = (float(s) + 1.0) / float(SHADOW_STEPS);
    vec3 S = mix(P, Lpos, t);
    float terrain = depthAt(S.xy) * uDepthScale;
    float blocked = clamp((terrain - S.z - soft) / soft, 0.0, 1.0);
    occ = max(occ, blocked * smoothstep(0.02, 0.2, t));
  }
  return 1.0 - uShadow * min(occ, SHADOW_CAP);
}

// Tone mapping ACES Filmic (approximation de Narkowicz).
vec3 acesFilmic(vec3 x) {
  const float A = 2.51;
  const float B = 0.03;
  const float C = 2.43;
  const float D = 0.59;
  const float E = 0.14;
  return clamp((x * (A * x + B)) / (x * (C * x + D) + E), 0.0, 1.0);
}

void main() {
  vec4 base = texture2D(uImage, vUv);
  float lumaC = dot(base.rgb, LUMA);
  float d = depthAt(vUv);
  vec3 n = computeNormal(vUv, lumaC);

  // Modes de debug
  if (uDebug == 1) { gl_FragColor = vec4(vec3(d), 1.0); return; }
  if (uDebug == 2) { gl_FragColor = vec4(n * 0.5 + 0.5, 1.0); return; }

  // 1) De-lighting
  vec3 albedo = delight(base.rgb, vUv);

  // 2) Géométrie
  vec3 P = vec3(vUv, d * uDepthScale);
  vec3 V = vec3(0.0, 0.0, 1.0);

  // Contre-jour : atténué sur les bords de profondeur (sinon liserés et franges colorées)
  float edgeMag = length(sobelDepth(vUv) * uNormalStrength);
  float edgeFade = 1.0 - smoothstep(EDGE_LO, EDGE_HI, edgeMag);
  float rim = pow(1.0 - max(dot(n, V), 0.0), 3.0) * edgeFade;

  float shininess = mix(SHINE_MAX, SHINE_MIN, uRoughness);
  float specMask = smoothstep(SPEC_LO, SPEC_HI, lumaC);

  vec3 diffuse = uAmbientColor * uAmbientIntensity;
  vec3 sss = vec3(0.0);
  vec3 spec = vec3(0.0);
  vec3 halo = vec3(0.0);

  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uLightCount) break;

    vec3 Lpos = vec3(uLightPos[i].xy, uLightPos[i].z * uDepthScale);
    vec3 toLight = Lpos - P;
    float dist = length(toLight);
    vec3 L = toLight / max(dist, 1e-5);

    float radius = max(uLightRadius[i], 1e-3);
    float att = clamp(1.0 - dist / radius, 0.0, 1.0);
    att *= att;
    vec3 lc = uLightColor[i] * uLightIntensity[i] * att;

    float ndotl = dot(n, L);
    float shadow = shadowFactor(P, Lpos);

    float hl = pow(ndotl * 0.5 + 0.5, 2.0);
    diffuse += lc * hl * shadow;

    float terminator = smoothstep(-0.25, 0.1, ndotl) * (1.0 - smoothstep(0.1, 0.6, ndotl));
    sss += lc * SSS_TINT * terminator * shadow;

    vec3 H = normalize(L + V);
    float s = pow(max(dot(n, H), 0.0), shininess) * step(0.0, ndotl);
    spec += lc * s * shadow;

    float behind = clamp((d - uLightPos[i].z) * 2.0, 0.0, 1.0);
    halo += uLightColor[i] * uLightIntensity[i] * att * rim * behind;
  }

  // 3) Composition
  vec3 color = albedo * max(diffuse, vec3(FILL_MIN));
  color += albedo * sss * (uSSS * 0.8);
  color += spec * specMask * (uSpecular * 0.9);
  color += halo * RIM_GAIN;

  // 4) Masque sujet / arrière-plan
  float subject = smoothstep(BG_LO, BG_HI, d);
  color *= 1.0 + uBgExposure * (1.0 - subject);

  // 5) Tone mapping partiel : garde la saturation des couleurs d'origine
  vec3 hdr = max(color, vec3(0.0));
  vec3 mapped = mix(clamp(hdr, 0.0, 1.0), acesFilmic(hdr), TONE_MIX);

  gl_FragColor = vec4(mapped, base.a);
}
`;
