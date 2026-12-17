// WebGL 2 preview of the main video track (docs/timeline.md#предпросмотр, ADR 0011).
// The same frames as the canvas compositor (compositor.ts) and the render: Ken Burns windows
// from kenBurns.ts, fades from fadeAt, and every transition computed per pixel by a shader
// that repeats xfade's formulas (transitions.ts `mixAt`) — exactly, where the canvas version
// approximates the masks with gradients. Pictures stay on the GPU between frames; videos are
// uploaded every frame. When WebGL 2 is missing, the preview falls back to compositor.ts.

import type { Clip } from "../engine/types";
import { clipsAt, fadeAt, type FrameSource } from "./compositor";
import { FIT_BG_DIM, FIT_BG_SIGMA, fitBackgroundWindow, fitBox, fitWindow, flatClip, isBlurFit } from "./fit";
import { blurSigma, COLOR_GAIN, GRAIN_SPREAD, grainFrame, isIdentity, isPointwiseIdentity, LUMA, lookOf, type Lut } from "./filters";
import { clipWindow, inversePlacement, isPlacementIdentity, normalizeTransform } from "./transform";
import { fromClipType, TRANSITION_TYPES, type TransitionType } from "./transitions";

/** A clip's LUT by its path; null while it loads or when there is none. */
export type LutOf = (path: string) => Lut | null;

/** What draws the preview: the WebGL compositor or the canvas one. */
export interface PictureCompositor {
  draw(clips: Clip[], t: number, sourceOf: (clip: Clip) => FrameSource | null, lutOf?: LutOf): void;
  dispose?(): void;
}

/** Pictures kept as textures; older ones are deleted. */
const KEEP_TEXTURES = 24;

const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

// Pixel (x, y) counts from the top-left like the canvas and xfade; fragment centres are at .5.
const PIXEL = `
vec2 pixel(vec2 out_size) { return vec2(gl_FragCoord.x - 0.5, out_size.y - gl_FragCoord.y - 0.5); }
`;

/**
 * One clip on black: the window `u_rect` of the picture, scaled to the frame, through the
 * clip's filters (filters.ts `applyPixel`, repeated here line by line), times the fade, then
 * placed (transform.ts): every output pixel is mapped back into the clip frame by
 * `u_place`/`u_placeT`, and the clip's own pixel coordinates drive the filters.
 */
const CLIP_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
uniform sampler2D u_tex;
uniform sampler3D u_lut;
uniform vec4 u_rect;
uniform vec2 u_src;
uniform vec2 u_out;
uniform float u_alpha;
uniform bool u_filtered;
uniform float u_blur;
uniform float u_lutMix;
uniform float u_lutSize;
uniform vec3 u_lutMin;
uniform vec3 u_lutMax;
uniform vec4 u_eq;
uniform vec2 u_color;
uniform vec4 u_vignette;
uniform vec2 u_areaA;
uniform vec4 u_areaR;
uniform float u_grain;
uniform uint u_frame;
uniform bool u_placed;
uniform vec4 u_place;
uniform vec2 u_placeT;
out vec4 color;
${PIXEL}
uint hash(uint x, uint y, uint f) {
  uint h = (x * 0x8da6b343u) ^ (y * 0xd8163841u) ^ (f * 0xcb1ab31fu);
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}
vec3 sampleAt(vec2 out_px) {
  vec2 s = u_rect.xy + out_px / u_out * u_rect.zw;
  vec4 c = texture(u_tex, s / u_src);
  return c.rgb * c.a;
}
void main() {
  vec2 px = pixel(u_out);
  if (u_placed) {
    vec2 p = px + 0.5;
    vec2 q = vec2(u_place.x * p.x + u_place.y * p.y + u_placeT.x, u_place.z * p.x + u_place.w * p.y + u_placeT.y);
    if (q.x < 0.0 || q.y < 0.0 || q.x > u_out.x || q.y > u_out.y) {
      color = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    px = q - 0.5;
  }
  vec2 s = u_rect.xy + (px + 0.5) / u_out * u_rect.zw;
  vec2 uv = s / u_src;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 || u_alpha <= 0.0) {
    color = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec3 c;
  if (u_blur > 0.0) {
    // Gaussian of sigma u_blur output pixels: 7×7 taps one sigma apart.
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int j = -3; j <= 3; j++) {
      for (int i = -3; i <= 3; i++) {
        float w = exp(-0.5 * float(i * i + j * j));
        vec2 at = clamp(px + 0.5 + vec2(float(i), float(j)) * u_blur, vec2(0.5), u_out - 0.5);
        sum += w * sampleAt(at);
        total += w;
      }
    }
    c = sum / total;
  } else {
    vec4 t = texture(u_tex, uv);
    c = t.rgb * t.a;
  }
  if (u_filtered) {
    if (u_lutMix > 0.0) {
      vec3 u = clamp((c - u_lutMin) / (u_lutMax - u_lutMin), 0.0, 1.0);
      vec3 l = texture(u_lut, (u * (u_lutSize - 1.0) + 0.5) / u_lutSize).rgb;
      c += (clamp(l, 0.0, 1.0) - c) * u_lutMix;
    }
    c = clamp((c - 0.5) * u_eq.y + 0.5 + u_eq.x, 0.0, 1.0);
    float luma = dot(c, vec3(${LUMA.join(", ")}));
    c = clamp(luma + (c - luma) * u_eq.z, 0.0, 1.0);
    if (u_eq.w != 1.0) c = pow(c, vec3(1.0 / u_eq.w));
    c = clamp(c * vec3(1.0 + ${COLOR_GAIN.toFixed(4)} * u_color.x, 1.0 - ${COLOR_GAIN.toFixed(4)} * u_color.y, 1.0 - ${COLOR_GAIN.toFixed(4)} * u_color.x), 0.0, 1.0);
    if (u_vignette.x > 0.0) {
      float d = length(px - u_vignette.zw * u_out) / length(u_out / 2.0);
      c *= 1.0 - u_vignette.x * smoothstep(u_vignette.y, 1.0, d);
    }
    if (u_areaA.x > 0.0) {
      vec2 e = max(abs(px - u_areaR.xy * u_out) - u_areaR.zw * u_out / 2.0, 0.0) / u_out.y;
      c *= 1.0 - u_areaA.x * smoothstep(0.0, u_areaA.y, length(e));
    }
    if (u_grain > 0.0) {
      vec2 g = max(floor(px + 0.5), 0.0);
      float n = float(hash(uint(g.x), uint(g.y), u_frame)) / 4294967296.0;
      c = clamp(c + (n - 0.5) * ${GRAIN_SPREAD.toFixed(4)} * u_grain, 0.0, 1.0);
    }
  }
  color = vec4(c * u_alpha, 1.0);
}
`;

/**
 * The clip frame of a picture on a blurred background (fit.ts, ADR 0088): inside the box the
 * window `u_rect` of the picture; around it the cover window `u_bg`, blurred (Gaussian of sigma
 * `u_sigma` output pixels, taps from a mip level that already averages the detail away) and
 * darkened by `u_dim`.
 */
const FIT_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_src;
uniform vec2 u_out;
uniform vec4 u_rect;
uniform vec4 u_box;
uniform vec4 u_bg;
uniform float u_sigma;
uniform float u_lod;
uniform float u_dim;
out vec4 color;
vec3 bgAt(vec2 p) {
  p = clamp(p, vec2(0.5), u_out - 0.5);
  vec2 s = u_bg.xy + p / u_out * u_bg.zw;
  return textureLod(u_tex, s / u_src, u_lod).rgb;
}
void main() {
  // Rows are written top first, as an uploaded picture's are: the clip program then reads
  // this frame like any source.
  vec2 p = gl_FragCoord.xy;
  if (p.x >= u_box.x && p.y >= u_box.y && p.x <= u_box.x + u_box.z && p.y <= u_box.y + u_box.w) {
    vec2 s = u_rect.xy + (p - u_box.xy) / u_box.zw * u_rect.zw;
    color = vec4(texture(u_tex, s / u_src).rgb, 1.0);
    return;
  }
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int j = -3; j <= 3; j++) {
    for (int i = -3; i <= 3; i++) {
      float w = exp(-0.5 * float(i * i + j * j));
      sum += w * bgAt(p + vec2(float(i), float(j)) * u_sigma);
      total += w;
    }
  }
  color = vec4(sum / total * u_dim, 1.0);
}
`;

/** Transition codes of the mix shader: the index in TRANSITION_TYPES. */
export const TRANSITION_CODES: Record<TransitionType, number> = Object.fromEntries(
  TRANSITION_TYPES.map((type, i) => [type, i]),
) as Record<TransitionType, number>;

const code = (type: TransitionType) => TRANSITION_CODES[type].toFixed(0);

/** `a·A + b·B + c` per pixel (xfade's formulas, see transitions.ts mixAt); slides move A and B. */
const MIX_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform int u_type;
uniform float u_t;
uniform vec2 u_out;
out vec4 color;
${PIXEL}
vec3 at(sampler2D tex, float x, float y) {
  if (x < 0.0 || x >= u_out.x) return vec3(0.0);
  return texture(tex, vec2(x / u_out.x, y / u_out.y)).rgb;
}
void main() {
  vec2 px = pixel(u_out);
  float x = px.x;
  float y = px.y;
  float w = u_out.x;
  float h = u_out.y;
  // xfade counts progress down from 1 to 0.
  float p = 1.0 - clamp(u_t, 0.0, 1.0);
  ivec2 here = ivec2(gl_FragCoord.xy);
  if (u_type == ${code("slideleft")} || u_type == ${code("slideright")}) {
    float offA = u_type == ${code("slideleft")} ? -(1.0 - p) : 1.0 - p;
    float offB = u_type == ${code("slideleft")} ? p : -p;
    float fy = gl_FragCoord.y;
    color = vec4(at(u_a, gl_FragCoord.x - offA * w, fy) + at(u_b, gl_FragCoord.x - offB * w, fy), 1.0);
    return;
  }
  float a = 0.0;
  float b = 0.0;
  float c = 0.0;
  if (u_type == ${code("fade")}) {
    a = p;
    b = 1.0 - p;
  } else if (u_type == ${code("fadeblack")} || u_type == ${code("fadewhite")}) {
    float s1 = smoothstep(0.8, 1.0, p);
    float s2 = smoothstep(0.2, 1.0, p);
    a = s1 * p;
    b = (1.0 - s2) * (1.0 - p);
    c = u_type == ${code("fadewhite")} ? (1.0 - s1) * p + s2 * (1.0 - p) : 0.0;
  } else if (u_type == ${code("wipeleft")}) {
    b = x > w * p ? 1.0 : 0.0;
    a = 1.0 - b;
  } else if (u_type == ${code("wiperight")}) {
    a = x > w * (1.0 - p) ? 1.0 : 0.0;
    b = 1.0 - a;
  } else if (u_type == ${code("smoothleft")} || u_type == ${code("smoothright")}) {
    float u = u_type == ${code("smoothleft")} ? x / (w - 1.0) : (w - 1.0 - x) / (w - 1.0);
    b = smoothstep(0.0, 1.0, 1.0 + u - p * 2.0);
    a = 1.0 - b;
  } else if (u_type == ${code("circleopen")} || u_type == ${code("circleclose")}) {
    float z = length(vec2(w / 2.0, h / 2.0));
    float d = length(vec2(x - w / 2.0, y - h / 2.0)) / z;
    float q = (p - 0.5) * 3.0;
    a = smoothstep(0.0, 1.0, u_type == ${code("circleopen")} ? d + q : 1.0 - d + q);
    b = 1.0 - a;
  }
  vec3 A = texelFetch(u_a, here, 0).rgb;
  vec3 B = texelFetch(u_b, here, 0).rgb;
  color = vec4(clamp(a * A + b * B + vec3(c), 0.0, 1.0), 1.0);
}
`;

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

interface Layer {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

interface Texture {
  texture: WebGLTexture;
  used: number;
  /** Videos change every frame; pictures are uploaded once. */
  video: boolean;
}

const isVideo = (image: CanvasImageSource): boolean =>
  typeof HTMLVideoElement !== "undefined" && image instanceof HTMLVideoElement;

export class GlCompositor implements PictureCompositor {
  private gl: WebGL2RenderingContext;
  private clipProgram!: Program;
  private mixProgram!: Program;
  private fitProgram!: Program;
  private fitLayers: [Layer, Layer] | null = null;
  private fitSize = "";
  private layers: [Layer, Layer] | null = null;
  private layerSize = "";
  private textures = new Map<CanvasImageSource, Texture>();
  private luts = new Map<Lut, WebGLTexture>();
  private clock = 0;
  private lost = false;

  /** A compositor on the canvas, or null where WebGL 2 is not available. */
  static create(canvas: HTMLCanvasElement | OffscreenCanvas): GlCompositor | null {
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        preserveDrawingBuffer: true,
        premultipliedAlpha: false,
      }) as WebGL2RenderingContext | null;
    } catch {
      gl = null;
    }
    if (!gl) return null;
    try {
      return new GlCompositor(gl, canvas);
    } catch (error) {
      console.warn("WebGL preview is not available, using the canvas one", error);
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.gl = gl;
    this.setup();
    canvas.addEventListener("webglcontextlost", ((event: Event) => {
      event.preventDefault();
      this.lost = true;
    }) as EventListener);
    canvas.addEventListener("webglcontextrestored", () => {
      this.textures.clear();
      this.luts.clear();
      this.layers = null;
      this.layerSize = "";
      this.fitLayers = null;
      this.fitSize = "";
      this.setup();
      this.lost = false;
    });
  }

  private get w() {
    return this.gl.drawingBufferWidth;
  }
  private get h() {
    return this.gl.drawingBufferHeight;
  }

  private setup(): void {
    const gl = this.gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // One triangle covering the whole frame.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.clipProgram = this.program(CLIP_FRAGMENT, [
      ...["u_tex", "u_lut", "u_rect", "u_src", "u_out", "u_alpha", "u_filtered", "u_blur"],
      ...["u_lutMix", "u_lutSize", "u_lutMin", "u_lutMax", "u_eq", "u_color", "u_vignette", "u_areaA", "u_areaR", "u_grain", "u_frame"],
      ...["u_placed", "u_place", "u_placeT"],
    ]);
    this.mixProgram = this.program(MIX_FRAGMENT, ["u_a", "u_b", "u_type", "u_t", "u_out"]);
    this.fitProgram = this.program(FIT_FRAGMENT, ["u_tex", "u_src", "u_out", "u_rect", "u_box", "u_bg", "u_sigma", "u_lod", "u_dim"]);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.disable(gl.BLEND);
  }

  private program(fragment: string, names: string[]): Program {
    const gl = this.gl;
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`shader: ${gl.getShaderInfoLog(s) ?? "compile error"}`);
      }
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(program, 0, "a_pos");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`shader: ${gl.getProgramInfoLog(program) ?? "link error"}`);
    }
    const uniforms: Program["uniforms"] = {};
    for (const name of names) uniforms[name] = gl.getUniformLocation(program, name);
    return { program, uniforms };
  }

  private use(program: Program, target: WebGLFramebuffer | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, this.w, this.h);
    gl.useProgram(program.program);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private layer(i: 0 | 1): Layer {
    const size = `${this.w}x${this.h}`;
    if (!this.layers || this.layerSize !== size) {
      this.dropLayers(this.layers);
      this.layers = [this.makeLayer(), this.makeLayer()];
      this.layerSize = size;
    }
    return this.layers[i];
  }

  /** The frame of a picture on a blurred background, per slot (a transition needs two). */
  private fitLayer(i: 0 | 1): Layer {
    const size = `${this.w}x${this.h}`;
    if (!this.fitLayers || this.fitSize !== size) {
      this.dropLayers(this.fitLayers);
      this.fitLayers = [this.makeLayer(), this.makeLayer()];
      this.fitSize = size;
    }
    return this.fitLayers[i];
  }

  private dropLayers(layers: Layer[] | null): void {
    for (const old of layers ?? []) {
      this.gl.deleteTexture(old.texture);
      this.gl.deleteFramebuffer(old.framebuffer);
    }
  }

  private makeLayer(): Layer {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.w, this.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, framebuffer };
  }

  /** The source as a texture: pictures once (with mipmaps for strong down-scaling), videos every frame. */
  private texture(source: FrameSource): WebGLTexture {
    const gl = this.gl;
    let entry = this.textures.get(source.image);
    const video = isVideo(source.image);
    if (!entry) {
      const texture = gl.createTexture()!;
      entry = { texture, used: 0, video };
      this.textures.set(source.image, entry);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, video ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
      this.upload(source);
      if (!video) gl.generateMipmap(gl.TEXTURE_2D);
      this.evict();
    } else if (video) {
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      this.upload(source);
    }
    entry.used = ++this.clock;
    return entry.texture;
  }

  private upload(source: FrameSource): void {
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source.image as TexImageSource);
  }

  /** A LUT as a 3D texture (half floats are filterable in WebGL 2: the GPU interpolates). */
  private lutTexture(lut: Lut): WebGLTexture {
    const gl = this.gl;
    let texture = this.luts.get(lut);
    if (texture) return texture;
    for (const [old, tex] of this.luts) {
      if (this.luts.size < 4) break;
      gl.deleteTexture(tex);
      this.luts.delete(old);
    }
    texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.luts.set(lut, texture);
    return texture;
  }

  private evict(): void {
    if (this.textures.size <= KEEP_TEXTURES) return;
    const old = [...this.textures].sort((a, b) => a[1].used - b[1].used);
    for (const [image, entry] of old.slice(0, this.textures.size - KEEP_TEXTURES)) {
      this.gl.deleteTexture(entry.texture);
      this.textures.delete(image);
    }
  }

  /** Draws the frame of a picture on a blurred background into the slot's fit layer. */
  private fitPass(slot: 0 | 1, clip: Clip, t: number, source: FrameSource): WebGLTexture {
    const gl = this.gl;
    const texture = this.texture(source);
    const layer = this.fitLayer(slot);
    const { w, h } = this;
    const { uniforms } = this.fitProgram;
    this.use(this.fitProgram, layer.framebuffer);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniforms.u_tex!, 0);
    gl.uniform2f(uniforms.u_src!, source.width, source.height);
    gl.uniform2f(uniforms.u_out!, w, h);
    const win = fitWindow(clip, t, source);
    gl.uniform4f(uniforms.u_rect!, win.x, win.y, win.w, win.h);
    const box = fitBox(w, h);
    gl.uniform4f(uniforms.u_box!, box.x, box.y, box.w, box.h);
    const bg = fitBackgroundWindow(clip, source, w / h);
    gl.uniform4f(uniforms.u_bg!, bg.x, bg.y, bg.w, bg.h);
    const sigma = FIT_BG_SIGMA * h;
    gl.uniform1f(uniforms.u_sigma!, sigma);
    // Texels about half a sigma apart: the taps then see an average, not single pixels.
    gl.uniform1f(uniforms.u_lod!, Math.max(0, Math.log2(((sigma * bg.h) / h) * 0.5)));
    gl.uniform1f(uniforms.u_dim!, FIT_BG_DIM);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return layer.texture;
  }

  /** One clip at `t` on black, into `target` (a layer, or the screen). */
  private drawClip(target: WebGLFramebuffer | null, clip: Clip, t: number, source: FrameSource | null, lutOf?: LutOf, slot: 0 | 1 = 0): void {
    const gl = this.gl;
    if (!source || source.width <= 0 || source.height <= 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.viewport(0, 0, this.w, this.h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    let texture: WebGLTexture;
    if (isBlurFit(clip)) {
      texture = this.fitPass(slot, clip, t, source);
      source = { image: source.image, width: this.w, height: this.h };
      clip = flatClip(clip);
    } else {
      texture = this.texture(source);
    }
    const rect = clipWindow(clip, t, source, this.w / this.h);
    const { uniforms } = this.clipProgram;
    this.use(this.clipProgram, target);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniforms.u_tex!, 0);
    gl.uniform4f(uniforms.u_rect!, rect.x, rect.y, rect.w, rect.h);
    gl.uniform2f(uniforms.u_src!, source.width, source.height);
    gl.uniform2f(uniforms.u_out!, this.w, this.h);
    gl.uniform1f(uniforms.u_alpha!, fadeAt(clip, t));
    const look = lookOf(clip.filters);
    const identity = isIdentity(look);
    const lut = look.lut && lutOf ? lutOf(look.lut.path) : null;
    gl.uniform1i(uniforms.u_filtered!, identity || isPointwiseIdentity(look) ? 0 : 1);
    gl.uniform1f(uniforms.u_blur!, blurSigma(look, this.h));
    gl.uniform1f(uniforms.u_lutMix!, lut && look.lut ? look.lut.intensity : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, lut ? this.lutTexture(lut) : null);
    gl.uniform1i(uniforms.u_lut!, 2);
    gl.activeTexture(gl.TEXTURE0);
    if (lut) {
      gl.uniform1f(uniforms.u_lutSize!, lut.size);
      gl.uniform3f(uniforms.u_lutMin!, ...lut.domainMin);
      gl.uniform3f(uniforms.u_lutMax!, ...lut.domainMax);
    }
    gl.uniform4f(uniforms.u_eq!, look.eq.brightness, look.eq.contrast, look.eq.saturation, look.eq.gamma);
    gl.uniform2f(uniforms.u_color!, look.color.temperature, look.color.tint);
    gl.uniform4f(uniforms.u_vignette!, look.vignette.amount, look.vignette.size, look.vignette.x, look.vignette.y);
    gl.uniform2f(uniforms.u_areaA!, look.area.amount, look.area.soft);
    gl.uniform4f(uniforms.u_areaR!, look.area.x, look.area.y, look.area.w, look.area.h);
    gl.uniform1f(uniforms.u_grain!, look.grain);
    gl.uniform1ui(uniforms.u_frame!, grainFrame(t) >>> 0);
    const tr = normalizeTransform(clip.transform);
    const placed = !isPlacementIdentity(tr);
    gl.uniform1i(uniforms.u_placed!, placed ? 1 : 0);
    if (placed) {
      const m = inversePlacement(tr, this.w, this.h);
      gl.uniform4f(uniforms.u_place!, m.xx, m.xy, m.yx, m.yy);
      gl.uniform2f(uniforms.u_placeT!, m.x0, m.y0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  draw(clips: Clip[], t: number, sourceOf: (clip: Clip) => FrameSource | null, lutOf?: LutOf): void {
    if (this.lost || this.gl.isContextLost()) return;
    const gl = this.gl;
    const active = clipsAt(clips, t);
    if (!active.length) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.w, this.h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }
    const b = active[active.length - 1]!;
    const a = active.length > 1 ? active[active.length - 2]! : null;
    const type = fromClipType(b.transition_in?.type);
    const duration = b.transition_in?.duration_us ?? 0;
    if (!a || !type || duration <= 0 || t >= b.start_us + duration) {
      this.drawClip(null, b, t, sourceOf(b), lutOf);
      return;
    }
    const la = this.layer(0);
    const lb = this.layer(1);
    this.drawClip(la.framebuffer, a, t, sourceOf(a), lutOf);
    this.drawClip(lb.framebuffer, b, t, sourceOf(b), lutOf, 1);
    const { uniforms } = this.mixProgram;
    this.use(this.mixProgram, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, la.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lb.texture);
    gl.uniform1i(uniforms.u_a!, 0);
    gl.uniform1i(uniforms.u_b!, 1);
    gl.uniform1i(uniforms.u_type!, TRANSITION_CODES[type]);
    gl.uniform1f(uniforms.u_t!, (t - b.start_us) / duration);
    gl.uniform2f(uniforms.u_out!, this.w, this.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    const gl = this.gl;
    for (const entry of this.textures.values()) gl.deleteTexture(entry.texture);
    this.textures.clear();
    for (const texture of this.luts.values()) gl.deleteTexture(texture);
    this.luts.clear();
    this.dropLayers(this.layers);
    this.dropLayers(this.fitLayers);
    this.layers = null;
    this.fitLayers = null;
  }
}
