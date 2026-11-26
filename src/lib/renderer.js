// Renderer WebGL 1 : upload des textures, compilation des shaders, rendu d'une frame.
import { VERT_SRC, FRAG_SRC } from './shaders.js';

export const MAX_LIGHTS = 4;

function compile(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('Erreur de compilation shader : ' + log);
  }
  return shader;
}

function createProgram(gl) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.bindAttribLocation(program, 0, 'aPosition');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Erreur de link : ' + gl.getProgramInfoLog(program));
  }
  return program;
}

function createTexture(gl, source) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  // NPOT-safe : pas de mipmaps, clamp to edge
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export class Relighter {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
    if (!this.gl) throw new Error('WebGL non disponible dans ce navigateur.');
    const gl = this.gl;

    this.program = createProgram(gl);
    gl.useProgram(this.program);

    // Quad plein écran
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.u = {};
    for (const name of [
      'uImage', 'uDepth', 'uTexel', 'uDepthScale', 'uNormalStrength', 'uDetailStrength',
      'uDelight', 'uShadow', 'uSSS', 'uSpecular', 'uRoughness', 'uBgExposure',
      'uAmbientColor', 'uAmbientIntensity', 'uLightCount', 'uDebug',
      'uLightPos', 'uLightColor', 'uLightIntensity', 'uLightRadius',
    ]) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }

    this.imageTex = null;
    this.depthTex = null;
    this.size = { w: 1, h: 1 };
  }

  /** Charge l'image et sa depth map (mêmes dimensions). */
  setSources(imageCanvas, depthCanvas) {
    const gl = this.gl;
    const w = imageCanvas.width;
    const h = imageCanvas.height;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (w > max || h > max) {
      throw new Error(`Image trop grande pour la carte graphique (max ${max}px).`);
    }
    this.size = { w, h };
    this.canvas.width = w;
    this.canvas.height = h;
    gl.viewport(0, 0, w, h);

    if (this.imageTex) gl.deleteTexture(this.imageTex);
    if (this.depthTex) gl.deleteTexture(this.depthTex);
    this.imageTex = createTexture(gl, imageCanvas);
    this.depthTex = createTexture(gl, depthCanvas);
  }

  /**
   * Dessine une frame.
   * @param {object} p paramètres :
   *   { ambient:{color:[r,g,b] 0..1, intensity}, lights:[{x,y,z,color,intensity,radius}],
   *     depthScale, normalStrength, detailStrength,
   *     delight, shadow, sss, specular, roughness, bgExposure (0..1, bgExposure -1..0.5),
   *     debug: 0|1|2 }
   */
  render(p) {
    const gl = this.gl;
    if (!this.imageTex || !this.depthTex) return;
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(this.u.uImage, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.uniform1i(this.u.uDepth, 1);

    gl.uniform2f(this.u.uTexel, 1 / this.size.w, 1 / this.size.h);
    gl.uniform1f(this.u.uDepthScale, p.depthScale);
    gl.uniform1f(this.u.uNormalStrength, p.normalStrength);
    gl.uniform1f(this.u.uDetailStrength, p.detailStrength);
    gl.uniform1f(this.u.uDelight, p.delight);
    gl.uniform1f(this.u.uShadow, p.shadow);
    gl.uniform1f(this.u.uSSS, p.sss);
    gl.uniform1f(this.u.uSpecular, p.specular);
    gl.uniform1f(this.u.uRoughness, p.roughness);
    gl.uniform1f(this.u.uBgExposure, p.bgExposure);
    gl.uniform3fv(this.u.uAmbientColor, p.ambient.color);
    gl.uniform1f(this.u.uAmbientIntensity, p.ambient.intensity);
    gl.uniform1i(this.u.uDebug, p.debug);

    const lights = p.lights.slice(0, MAX_LIGHTS);
    const pos = new Float32Array(MAX_LIGHTS * 3);
    const col = new Float32Array(MAX_LIGHTS * 3);
    const inten = new Float32Array(MAX_LIGHTS);
    const rad = new Float32Array(MAX_LIGHTS);
    lights.forEach((l, i) => {
      pos.set([l.x, l.y, l.z], i * 3);
      col.set(l.color, i * 3);
      inten[i] = l.intensity;
      rad[i] = l.radius;
    });
    gl.uniform1i(this.u.uLightCount, lights.length);
    gl.uniform3fv(this.u.uLightPos, pos);
    gl.uniform3fv(this.u.uLightColor, col);
    gl.uniform1fv(this.u.uLightIntensity, inten);
    gl.uniform1fv(this.u.uLightRadius, rad);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Export HD : la taille du canvas = taille d'origine de l'image. */
  toBlob() {
    return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
  }

  dispose() {
    const gl = this.gl;
    if (this.imageTex) gl.deleteTexture(this.imageTex);
    if (this.depthTex) gl.deleteTexture(this.depthTex);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
  }
}
