// The final look: the world and the weapon render into a multisampled buffer at a low
// resolution (about 540 lines), then one pass tone maps it and puts it through a retro grade:
// punchier colour and contrast, squeezed onto a limited palette with an ordered dither, like a 90s
// shooter's 256 colours but without the mud. That pass draws the screen's canvas at the same low
// resolution, and the browser blows it up by a whole number of screen pixels without smoothing, so
// every pixel is a crisp, even square and no pass is ever drawn at the screen's full size. The HUD
// is HTML on top, so it stays sharp.
// Resolution in Settings (settings.ts) picks how many lines that is (fewer for a faster frame on a
// big or dense screen, more for a sharper one), and Retro look turns the grade off; both are
// remembered on this computer for every page.
// The drone's Outlines and Blueprint views (looks.ts) add a pass of their own: the world is drawn a
// second time as which way each surface faces and how far off it is, and a line is put wherever
// either jumps, where the surface turns a corner or one thing stands in front of another (dark on
// Outlines' white clay, bright on Blueprint's dark).
// Depth of field (Settings, off unless you turn it on): for the drone and the cinematic camera
// (drone.ts, cinema.ts), what's nearer or further than the point in focus is blurred, as through a
// real lens: more the wider the aperture and the longer the lens, so a long shot across the valley
// blurs its background more than a wide one close up. It reads how far off each pixel is from the
// depth the world was drawn with (kept beside the picture once it's first wanted), so nothing is
// drawn twice; a sharp thing in front is never smeared by the blur behind it.
// Nothing here goes over the network; the frame's draw calls are handed to telemetry.ts to count.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import * as Telemetry from "./telemetry";
import { HD, hdPart } from "./hd";

// tone mapping (ACES, as every page sets the renderer) and the screen's sRGB, then the grade
const RetroShader = {
  uniforms: { tDiffuse: { value: null }, size: { value: new THREE.Vector2(1, 1) }, grade: { value: 1 }, toneMappingExposure: { value: 1 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 size; uniform float grade; varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    // 4x4 ordered (Bayer) dither threshold, 0 to 1
    float bayer2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
    float bayer4(vec2 a){ return bayer2(0.5 * a) * 0.25 + bayer2(a); }
    void main(){
      vec2 px = floor(gl_FragCoord.xy);
      vec3 c = texture2D(tDiffuse, (px + 0.5) / size).rgb;
      c = sRGBTransferOETF(vec4(ACESFilmicToneMapping(c), 1.0)).rgb;
      if (grade < 0.5) { gl_FragColor = vec4(c, 1.0); return; }
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = clamp(mix(vec3(l), c, 1.2), 0.0, 1.0);          // more saturated
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.28);           // a little more contrast
      c *= vec3(1.02, 1.0, 0.97);                          // warm, sunny
      if (grade > 1.5) { gl_FragColor = vec4(c, 1.0); return; }   // (the HD trial: the game's colours, without the coarse levels)
      float levels = 26.0;
      c = floor(c * levels + bayer4(px)) / levels;
      gl_FragColor = vec4(c, 1.0);
    }`,
};

// the drone's outlines (looks.ts): darkens the world where the surface turns sharply (the way it faces
// jumps) or one thing stands in front of another (the depth doesn't run on evenly, as it does across
// any flat surface on screen, however it's tilted)
const EdgeShader = {
  uniforms: { tDiffuse: { value: null }, tNormal: { value: null }, tDepth: { value: null }, size: { value: new THREE.Vector2(1, 1) },
    ink: { value: new THREE.Color(0, 0, 0) }, strength: { value: 0.85 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform sampler2D tNormal; uniform sampler2D tDepth; uniform vec2 size; uniform vec3 ink; uniform float strength; varying vec2 vUv;
    vec3 nAt(vec2 uv){ return texture2D(tNormal, uv).xyz * 2.0 - 1.0; }
    float dAt(vec2 uv){ return texture2D(tDepth, uv).x; }
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 px = 1.0 / size, ax = vec2(px.x, 0.0), ay = vec2(0.0, px.y);
      float d = dAt(vUv);
      float bend = abs(dAt(vUv - ax) + dAt(vUv + ax) - 2.0 * d);
      bend = max(bend, abs(dAt(vUv - ay) + dAt(vUv + ay) - 2.0 * d));
      // (the stored depth runs as one over the distance: relative to that, a step is as big near as far)
      float edge = smoothstep(0.015, 0.05, bend / max(1.0 - d, 1e-7));
      vec3 n = nAt(vUv);
      float turn = max(max(1.0 - dot(n, nAt(vUv + ax)), 1.0 - dot(n, nAt(vUv - ax))), max(1.0 - dot(n, nAt(vUv + ay)), 1.0 - dot(n, nAt(vUv - ay))));
      edge = max(edge, smoothstep(0.12, 0.3, turn));
      gl_FragColor = vec4(mix(c.rgb, ink, strength * edge), c.a);
    }`,
};

// depth of field: each pixel is the average of those round it whose own blur reaches it, out to
// its blur's size (a disc of 32 taps in a sunflower spiral). A pixel behind this one only counts as
// far as this one's own blur reaches, so the background never bleeds over something sharp in front;
// one in front counts as far as its blur reaches, so a blurred foreground spreads over what's behind.
const DofShader = {
  uniforms: { tDiffuse: { value: null }, tDepth: { value: null }, size: { value: new THREE.Vector2(1, 1) },
    focus: { value: 10 }, aperture: { value: 0.05 }, flen: { value: 500 }, near: { value: 0.1 }, far: { value: 1000 }, maxR: { value: 8 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform sampler2D tDepth; uniform vec2 size; uniform float focus, aperture, flen, near, far, maxR; varying vec2 vUv;
    #include <packing>
    float distAt(vec2 uv){ return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }
    // the blur's radius in pixels, for something this far off (a thin lens: aperture in metres, focal length in pixels)
    float blurAt(float d){ return min(maxR, 0.5 * aperture * flen * abs(d - focus) / (max(d, 0.01) * focus)); }
    void main(){
      float d0 = distAt(vUv), b0 = blurAt(d0);
      vec3 sum = texture2D(tDiffuse, vUv).rgb; float n = 1.0;
      for (int i = 0; i < 32; i++) {
        float r = sqrt((float(i) + 0.5) / 32.0) * maxR, a = float(i) * 2.39996;
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r / size;
        float d = distAt(uv), b = blurAt(d);
        float reach = d > d0 ? min(b, b0) : b;
        float w = clamp(reach - r + 1.0, 0.0, 1.0);
        sum += texture2D(tDiffuse, uv).rgb * w; n += w;
      }
      gl_FragColor = vec4(sum / n, 1.0);
    }`,
};

/** Depth of field to draw: how far off the focus is (metres) and how wide the aperture (metres: a
 *  real lens's is a few centimetres; wider blurs more). */
export interface Focus { focus: number; aperture: number }

const DOF_KEY = "cd-dof";
/** Depth of field for the drone and the cinematic camera: Settings, off unless chosen on this computer. */
export let depthOfField = (() => { try { return localStorage.getItem(DOF_KEY) === "1"; } catch { return false; } })();
export function setDepthOfField(on: boolean) {
  depthOfField = on;
  try { localStorage.setItem(DOF_KEY, on ? "1" : "0"); } catch { /* private window: just this visit */ }
}

/** The depth of field pass: reads the picture and its depth as the world was drawn into it. */
class DofPass extends Pass {
  readonly material = new THREE.ShaderMaterial(DofShader);
  private quad = new FullScreenQuad(this.material);
  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    this.material.uniforms.tDiffuse.value = read.texture;
    this.material.uniforms.tDepth.value = read.depthTexture;
    renderer.setRenderTarget(this.renderToScreen ? null : write);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }
}

/** Whether anything in this scene would be drawn: something visible to draw, all its parents visible too. */
function drawsAnything(o: THREE.Object3D): boolean {
  if (!o.visible) return false;
  if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite) return true;
  for (const c of o.children) if (drawsAnything(c)) return true;
  return false;
}

/** The resolutions Settings offers: about this many lines tall, 0 for the screen's own. */
export const RES_STEPS = [{ lines: 270, name: "Lowest" }, { lines: 360, name: "Low" }, { lines: 540, name: "Normal" },
  { lines: 720, name: "High" }, { lines: 0, name: "Full" }];
const RES_KEY = "cd-res", FX_KEY = "cd-fx";
/** Normal, unless another was chosen on this computer. */
export const RES_DEFAULT = 2;
const storedRes = () => {
  try { const i = RES_STEPS.findIndex((r) => String(r.lines) === localStorage.getItem(RES_KEY)); return i >= 0 ? i : RES_DEFAULT; } catch { return RES_DEFAULT; }
};
let resStep = storedRes();

export class Post {
  private composer: EffectComposer;
  private worldPass: RenderPass;
  private weaponPass: RenderPass;
  // the gun in your hands has a camera of its own that follows the main one, with a near edge close
  // enough for the gun however far the main camera's near edge is pushed out to see a long way (view.ts)
  private weaponCam = new THREE.PerspectiveCamera(72, 1, 0.02, 50);
  private retro: ShaderPass;
  // the drone's outlines: the world's facing and depth, and the pass that draws lines from them
  private edges: ShaderPass;
  private faced: THREE.WebGLRenderTarget | null = null;
  private facing = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  // depth of field, and whether the picture's buffers keep their depth for it yet
  private dof = new DofPass();
  private deep = false;
  /** Screen pixels per CSS pixel the page asked the renderer for; the renderer itself is held at 1. */
  private ratio: number;
  private ao: GTAOPass | null = null;
  private bloom: UnrealBloomPass | null = null;

  /** retro: the colour grade; lowRes: draw at the chosen resolution (normally about 540 lines) rather than full.
   *  plain: an 8-bit buffer with no multisampling, for graphics chips that can't be trusted with more (safegfx.ts). */
  constructor(private renderer: THREE.WebGLRenderer, private camera: THREE.PerspectiveCamera, retro: boolean, private lowRes: boolean,
    plain = false, samples = 4) {
    resStep = storedRes();
    if (HD) { retro = false; this.lowRes = false; }
    this.ratio = renderer.getPixelRatio();   // the crash guard (safegfx.ts) may have turned it down since this module loaded
    const target = new THREE.WebGLRenderTarget(1, 1, plain ? { type: THREE.UnsignedByteType, samples: 0 } : { type: THREE.HalfFloatType, samples });
    this.composer = new EffectComposer(renderer, target);
    this.worldPass = new RenderPass(new THREE.Scene(), camera);
    this.weaponPass = new RenderPass(new THREE.Scene(), this.weaponCam);
    this.weaponPass.clear = false;
    this.weaponPass.clearDepth = true;
    this.retro = new ShaderPass(RetroShader);
    // (three would add its own tone mapping to this pass, as it draws to the screen; it does it itself)
    (this.retro.material as THREE.ShaderMaterial).toneMapped = false;
    let fx = retro;
    try { fx &&= localStorage.getItem(FX_KEY) !== "0"; } catch { /* storage may be blocked */ }
    this.retro.uniforms.grade.value = HD ? 2 : fx ? 1 : 0;
    this.edges = new ShaderPass(EdgeShader);
    this.edges.enabled = false;
    this.dof.enabled = false;
    if (hdPart("ao")) {
      this.ao = new GTAOPass(new THREE.Scene(), camera, 1, 1);
      this.ao.updateGtaoMaterial({ radius: 1.2, distanceExponent: 1.5, thickness: 2, scale: 1.1, samples: 16 });
    }
    if (hdPart("bloom")) this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.25, 0.6, 1.4);
    for (const p of [this.worldPass, this.ao, this.dof, this.edges, this.weaponPass, this.bloom, this.retro]) if (p) this.composer.addPass(p);
    renderer.domElement.style.imageRendering = HD ? "auto" : "pixelated";
  }

  setSize() {
    const r = this.renderer;
    if (r.getPixelRatio() !== 1) { this.ratio = r.getPixelRatio(); r.setPixelRatio(1); }
    const bx = Math.floor(innerWidth * this.ratio), by = Math.floor(innerHeight * this.ratio);
    // a whole number of screen pixels per game pixel, as near the chosen number of lines as that allows
    const lines = this.lowRes ? RES_STEPS[resStep].lines : 0;
    const f = lines ? Math.max(1, Math.round(by / lines)) : 1;
    const w = Math.ceil(bx / f), h = Math.ceil(by / f);
    r.setSize(w, h, false);
    // (the canvas reaches a part of a game pixel past the window's edge rather than squash the last one)
    r.domElement.style.width = `${w * f / this.ratio}px`;
    r.domElement.style.height = `${h * f / this.ratio}px`;
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    this.retro.uniforms.size.value.set(w, h);
    this.edges.uniforms.size.value.set(w, h);
    this.dof.material.uniforms.size.value.set(w, h);
    this.faced?.setSize(w, h);
  }

  /** edges: the drone's Outlines or Blueprint view (looks.ts): the lines' colour, and how far they cover what's under them.
   *  focus: depth of field to draw (only if it's on in Settings). */
  render(world: THREE.Scene, weapon: THREE.Scene | null, edges: { ink: THREE.Color; strength: number } | null = null, focus: Focus | null = null) {
    this.worldPass.scene = world;
    if (this.ao) this.ao.scene = world;
    // with nothing in your hands (in a car, on a menu) the pass would only clear the depth and draw nothing
    this.weaponPass.enabled = !!weapon && drawsAnything(weapon);
    if (weapon) {
      this.weaponPass.scene = weapon;
      const c = this.camera, w = this.weaponCam;
      c.updateMatrixWorld();
      w.position.copy(c.position); w.quaternion.copy(c.quaternion);
      if (w.fov !== c.fov || w.aspect !== c.aspect || w.zoom !== c.zoom) { w.fov = c.fov; w.aspect = c.aspect; w.zoom = c.zoom; w.updateProjectionMatrix(); }
    }
    // every pass is a render of its own, which would otherwise start the count again
    const info = this.renderer.info;
    info.autoReset = false;
    info.reset();
    this.retro.uniforms.toneMappingExposure.value = this.renderer.toneMappingExposure;
    this.focus(depthOfField ? focus : null);
    this.edges.enabled = !!edges;
    if (edges) {
      this.edges.uniforms.ink.value.copy(edges.ink);
      this.edges.uniforms.strength.value = edges.strength;
      this.drawFacing(world);
    }
    this.composer.render();
    Telemetry.drawn(this.renderer);
  }

  /** Set up this frame's depth of field, or none. */
  private focus(f: Focus | null) {
    this.dof.enabled = !!f;
    if (!f) return;
    if (!this.deep) {
      // the first time it's wanted: the picture's two buffers keep their depth from now on
      this.deep = true;
      for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) {
        t.depthTexture = new THREE.DepthTexture(t.width, t.height);
        t.dispose();
      }
    }
    const u = this.dof.material.uniforms, c = this.camera, h = (u.size.value as THREE.Vector2).y;
    u.focus.value = Math.max(0.3, f.focus);
    u.aperture.value = f.aperture;
    u.flen.value = h / 2 / Math.tan((c.fov * Math.PI) / 360);
    u.near.value = c.near; u.far.value = c.far;
    u.maxR.value = Math.max(3, Math.round(h / 60));
  }

  /** The world drawn as which way each surface faces, and how far off it is, for the outlines. */
  private drawFacing(world: THREE.Scene) {
    const r = this.renderer, size = this.edges.uniforms.size.value as THREE.Vector2;
    if (!this.faced) {
      this.faced = new THREE.WebGLRenderTarget(size.x, size.y, { depthTexture: new THREE.DepthTexture(size.x, size.y), samples: 0 });
      this.edges.uniforms.tNormal.value = this.faced.texture;
      this.edges.uniforms.tDepth.value = this.faced.depthTexture;
    }
    const keep = world.overrideMaterial, was = r.getRenderTarget();
    world.overrideMaterial = this.facing;
    r.setRenderTarget(this.faced);
    r.clear();
    r.render(world, this.camera);
    r.setRenderTarget(was);
    world.overrideMaterial = keep;
  }

  /** What the world is drawn into (a buffer, not the screen). */
  get worldTarget() { return this.composer.renderTarget1; }

  /** Which of RES_STEPS it's drawing at. */
  get resolution() { return resStep; }

  /** Draw at RES_STEPS[i] from now on; keep: on every later visit too (the automatic settings don't). */
  setResolution(i: number, keep = true) {
    resStep = i;
    if (keep) try { localStorage.setItem(RES_KEY, String(RES_STEPS[i].lines)); } catch { /* private window: just this page, then */ }
    this.setSize();
  }

  /** Whether the retro colour grade is on. */
  get retroLook() { const g = this.retro.uniforms.grade.value; return g > 0.5 && g < 1.5; }

  setRetroLook(on: boolean) {
    this.retro.uniforms.grade.value = on ? 1 : 0;
    try { localStorage.setItem(FX_KEY, on ? "1" : "0"); } catch { /* private window */ }
  }
}

/** A button that steps through the resolutions, lowest to full and round again (the mines and the deli use it). */
export function resolutionButton(b: HTMLElement, post: Post) {
  const label = () => (b.textContent = `Resolution: ${RES_STEPS[resStep].name}`);
  label();
  b.addEventListener("click", () => { post.setResolution((resStep + 1) % RES_STEPS.length); label(); });
}
