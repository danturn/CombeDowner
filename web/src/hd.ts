import * as THREE from "three";

// A trial of a sharper, less retro look (?hd=1): textures as they're drawn rather than shrunk onto
// a small palette, full resolution with no colour grade, soft shade in corners and a glow round
// bright things. For comparing pictures only; nothing here goes over the network.
export const HD = new URLSearchParams(location.search).get("hd") === "1";
/** Which parts of the trial are on (?hdparts= any of tex,photo,grain,relief,glass,ao,bloom,shape,hedge;
 *  shape is the trees' shapes, hedge the hedges'; if not given, all but ao, which costs half the
 *  frame rate for shade that barely shows). */
const parts = new URLSearchParams(location.search).get("hdparts")?.split(",");
export const hdPart = (p: string) => HD && (parts ? parts.includes(p) : p !== "ao");

// Glass is marked in a drawing by its alpha, well under the photo's 254 so that a pane blurred into
// its frame in the smaller mipmaps still reads as about as much glass as it covers.
const GLASS_A = 240;
/** Marks a pane of glass just drawn on g (in g's own units), so the shader below gives it reflections. */
export function markGlass(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  if (!hdPart("glass")) return;
  const m = g.getTransform(), x0 = Math.round(m.a * x + m.e), y0 = Math.round(m.d * y + m.f);
  const x1 = Math.round(m.a * (x + w) + m.e), y1 = Math.round(m.d * (y + h) + m.f);
  if (x1 <= x0 || y1 <= y0) return;
  const img = g.getImageData(x0, y0, x1 - x0, y1 - y0), d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] === 255) d[i] = GLASS_A;
  g.putImageData(img, x0, y0);
}

// Glass shows the sky behind you, reflected: bluer overhead with a few clouds, the fog's pale colour
// at the horizon (so it follows the time of day and goes dark at night), the houses opposite and
// the street below, more of it the more glancing the look (Fresnel), and a glint where the sun
// lines up. Old sash panes sit each a touch askew (HD_PANE_ROWS, from the walls), so a row of them
// doesn't reflect as one mirror.
const GLASS = `if ( hdGlass > 0.0 ) {
		vec3 hdV = normalize( vViewPosition ), hdN = normal;
		#if defined( HD_PANE_ROWS ) && defined( USE_MAP )
		vec3 hdPane = vec3( floor( vec2( vMapUv.x * 2.0, vMapUv.y * HD_PANE_ROWS - 6.0 * HD_PANE_ROWS / 256.0 ) ), 0.0 );
		hdN = normalize( hdN + 0.07 * ( vec3( hdHash( hdPane + 0.37 ), hdHash( hdPane + 11.1 ), hdHash( hdPane + 23.7 ) ) - 0.5 ) );
		#endif
		vec3 hdR = reflect( -hdV, hdN ), hdW = ( vec4( hdR, 0.0 ) * viewMatrix ).xyz;
		#ifdef USE_FOG
		vec3 hdHorizon = fogColor;
		#else
		vec3 hdHorizon = vec3( 0.6, 0.66, 0.72 );
		#endif
		// the houses across the street, as a skyline of rooftops round the reflected horizon, stone
		// coloured and broken into bays, and the street darker still below them
		vec2 hdAz = normalize( hdW.xz + 1e-4 );
		float hdRoof = 0.08 + 0.3 * hdNoise( vec3( hdAz * 4.0, 0.5 ) );
		vec3 hdHouse = hdHorizon * vec3( 0.62, 0.55, 0.45 ) * ( 0.6 + 0.7 * hdNoise( vec3( hdAz * 40.0, hdW.y * 14.0 ) ) );
		vec3 hdSky = mix( hdHorizon, hdHorizon * vec3( 0.36, 0.56, 1.05 ), sqrt( clamp( hdW.y, 0.0, 1.0 ) ) );
		hdSky = mix( hdSky, hdHorizon * 1.3, 0.6 * smoothstep( 0.45, 0.8, hdNoise( vec3( hdW.xz / ( abs( hdW.y ) + 0.15 ) * 2.5, 0.0 ) ) ) );
		hdSky = mix( hdSky, hdHouse, smoothstep( hdRoof + 0.01, hdRoof - 0.01, hdW.y ) );
		hdSky = mix( hdSky, hdHorizon * 0.12, smoothstep( -0.05, -0.25, hdW.y ) );
		float hdF = HD_F0 + ( 1.0 - HD_F0 ) * pow( 1.0 - clamp( dot( hdN, hdV ), 0.0, 1.0 ), 4.0 );
		#if NUM_DIR_LIGHTS > 0
		{
			// (lit as much as the light the pane took: none in shadow)
			vec3 hdL = directionalLights[ 0 ].direction;
			vec3 hdWant = BRDF_Lambert( diffuseColor.rgb ) * directionalLights[ 0 ].color * max( dot( normal, hdL ), 0.0 );
			float hdLit = clamp( dot( reflectedLight.directDiffuse, vec3( 1.0 ) ) / max( dot( hdWant, vec3( 1.0 ) ), 1e-5 ), 0.0, 1.0 );
			hdSky += directionalLights[ 0 ].color * HD_GLINT * pow( max( dot( hdR, hdL ), 0.0 ), 900.0 ) * hdLit;
		}
		#endif
		outgoingLight = mix( outgoingLight, outgoingLight * ( 1.0 - hdF ) + hdSky * hdF, hdGlass );
	}
	`.replace(/HD_F0/g, "0.07").replace(/HD_GLINT/g, "40.0");


// Photographs only (drawn textures keep their clean lines: signs, glass and paintwork are drawn into
// them): a slow drift in tone, so a repeated photo doesn't read as tiles ("grain"), and the photo's
// own relief from its normal map, so the sun picks out joints, stones and clumps ("relief"). Both
// fade out with distance, where they would only shimmer. The bake gives a photograph's pixels an
// alpha a shade under opaque, which is how the shader tells it from a drawing on the same material.
const NOR = new WeakMap<THREE.Texture, THREE.Texture>();
if (hdPart("relief")) {
  // a photo's normal map follows its colour onto every material that uses it, without each place
  // that makes one having to know (set before the material is first drawn, so it's compiled in)
  type M = THREE.MeshLambertMaterial & { hdNor?: THREE.Texture | null };
  Object.defineProperty(THREE.MeshLambertMaterial.prototype, "normalMap", {
    get(this: M) { return this.hdNor ?? (this.map && NOR.get(this.map)) ?? null; },
    set(this: M, v: THREE.Texture | null) { this.hdNor = v; },
    configurable: true,
  });
}
// A texture laid over the world (laid() below), box-projected: a face that's more level than not
// takes it from above; any other takes it on its side, its rows level, square on to the nearest of
// sixteen ways round (no more than 2% stretched, whatever way the face is turned), found per pixel
// from how the surface runs. (The ways round are fixed, as a projection worked out from the face's
// exact facing, far out from the middle of the map, drifts from pixel to pixel with rounding.)
const LAID_GLSL = `#ifdef HD_LAID
	vec2 hdUv;
	{
		vec3 hdF = normalize( ( vec4( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ), 0.0 ) * viewMatrix ).xyz );
		if ( abs( hdF.y ) > 0.7 ) hdUv = vHdWorld.xz;
		else {
			float hdA = round( atan( hdF.z, hdF.x ) * ( 8.0 / PI ) ) * ( PI / 8.0 );
			hdUv = vec2( dot( vHdWorld.xz, vec2( -sin( hdA ), cos( hdA ) ) ), vHdWorld.y );
		}
		hdUv /= HD_LAID;
	}
	#define vMapUv hdUv
	#define vNormalMapUv hdUv
	#endif
	`;
if (hdPart("grain") || hdPart("relief") || hdPart("glass")) {
  const C = THREE.ShaderChunk, L = THREE.ShaderLib.lambert, grain = hdPart("grain"), glass = hdPart("glass");
  C.common += `
varying vec3 vHdWorld;
float hdHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float hdNoise( vec3 x ) { vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( hdHash( i ), hdHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( hdHash( i + vec3( 0, 1, 0 ) ), hdHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( hdHash( i + vec3( 0, 0, 1 ) ), hdHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( hdHash( i + vec3( 0, 1, 1 ) ), hdHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }
// A lawn is never one green: sunnier yellow-green and deeper blue-green patches some metres across,
// and lighter and darker stretches across tens, which also hides the photo's repeat. The ground and
// the blades standing on it share it, so the two match.
vec3 hdLawn( vec3 w ) {
	float a = smoothstep( 0.2, 0.8, hdNoise( w * 0.13 ) * 0.65 + hdNoise( w * 0.41 + 3.0 ) * 0.35 ), b = hdNoise( w * 0.025 + 7.0 );
	return mix( vec3( 0.8, 0.98, 0.9 ), vec3( 1.12, 1.1, 0.8 ), a ) * ( 0.8 + 0.4 * b );
}
`;
  C.project_vertex = C.project_vertex.replace("mvPosition = modelViewMatrix * mvPosition;", "vHdWorld = ( modelMatrix * mvPosition ).xyz;\n\tmvPosition = modelViewMatrix * mvPosition;");
  L.fragmentShader = L.fragmentShader
    .replace("#include <map_fragment>", `${LAID_GLSL}#include <map_fragment>
	float hdFade = 0.0, hdGlass = 0.0;
	#ifdef USE_MAP
	// (sampled again: some materials draw their map their own way, without three.js's own variable;
	// those that mix in other pictures say what they drew as HD_TEX)
	#ifdef HD_TEX
	vec4 hdTex = HD_TEX;
	#else
	vec4 hdTex = texture2D( map, vMapUv );
	#endif
	float hdPhoto = smoothstep( 0.99, 0.994, hdTex.a ) * ( 1.0 - smoothstep( 0.997, 0.9995, hdTex.a ) );
	if ( hdPhoto > 0.0 ) diffuseColor.a /= hdTex.a;
	${glass ? `#ifndef USE_ALPHATEST
	hdGlass = clamp( ( 0.993 - hdTex.a ) / ( 0.993 - ${(GLASS_A / 255).toFixed(4)} ), 0.0, 1.0 ) * smoothstep( 0.9, 0.93, hdTex.a );
	if ( hdGlass > 0.0 ) diffuseColor.a /= hdTex.a;
	#endif` : ""}
	hdFade = hdPhoto * ( 1.0 - smoothstep( 40.0, 120.0, length( vViewPosition ) ) );
	${grain ? "diffuseColor.rgb *= mix( 1.0, 0.94 + 0.12 * hdNoise( vHdWorld * 0.35 ), hdPhoto );" : ""}
	#endif`)
    .replace("#include <normal_fragment_maps>", `#if defined( USE_NORMALMAP_TANGENTSPACE ) && defined( USE_MAP )
	{
		#ifdef HD_NOR
		vec3 mapN = HD_NOR;
		#else
		vec3 mapN = texture2D( normalMap, vMapUv ).xyz * 2.0 - 1.0;
		#endif
		mapN.xy *= normalScale * hdFade;
		normal = normalize( tbn * mapN );
	}
	#else
	#include <normal_fragment_maps>
	#endif`)
    .replace("#include <opaque_fragment>", (glass ? GLASS : "") + "#include <opaque_fragment>");
}

export const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export const srgb = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export type Lin = [number, number, number];
/** A drawing's average colour as light (linear), which is what it looks like from a distance;
 *  only of what isn't cut out, if cut. */
export function meanOf(c: HTMLCanvasElement, cut = false): Lin {
  const a = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, m = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (!cut || a[i + 3] > 127) { for (let k = 0; k < 3; k++) m[k] += lin(a[i + k]); n++; }
  return m.map((v) => v / (n || 1)) as Lin;
}

export type PhotoOpts = {
  /** the average colour to bring it to, as light (meanOf), for the game tints these textures per
   *  building and per kind of street (asked for only when baking) */
  mean: () => Lin;
  /** photos across the texture's one repeat, to set the size of the blocks or slabs in the game */
  tiles?: number;
  /** how much of the photo's own colour variation to keep (1 all, 0 only its light and dark) */
  chroma?: number;
  /** how much to deepen the photo's light and dark (1 as it is) */
  detail?: number;
  /** the share of the lightest pixels allowed to burn out, rather than easing the contrast for them
   *  (more for grey, which doesn't turn a different colour as it does) */
  burn?: number;
  /** the texture's size in the game, all its tiles together */
  size?: number;
  /** the normal map's size, one tile of it, if smaller than the colour's */
  norSize?: number;
  /** how deep the normal map's relief reads in the sun (1 as the photo's) */
  relief?: number;
  /** how much darker the joints are drawn than the photo has them, so they survive being seen from
   *  across the street: found from its height map, where it dips below the stone round about */
  joints?: number;
  /** lays the photo (and its normal and height maps alike) over the N square canvas its own way,
   *  instead of tiling it */
  lay?: (g: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, N: number) => void;
  /** draws back on top whatever the drawing had on it (a window), at s times the drawing's 256 */
  over?: (g: CanvasRenderingContext2D, s: number) => void;
  /** the finished picture's name, for a photograph baked two ways (its normal map is shared) */
  file?: string;
};

/** What a texture asks the bake for (tools/hd_bake.mjs, which runs hdbake.ts on these). */
export type Recipe = { id: string; photo: PhotoOpts } | { id: string; leaves: { backed: boolean; mean: Lin } };
/** On the bake's page, the recipes, handed over instead of loading the finished pictures. */
export const BAKE: Recipe[] | null = HD && new URLSearchParams(location.search).get("hdbake") === "1" ? [] : null;

/** One baked picture's size across: a photo's tile (the game tiles it again, so the file holds one),
 *  or the whole texture if it's laid out its own way. */
export const bakedSize = (o: PhotoOpts) => (o.lay ? o.size ?? 1024 : Math.round((o.size ?? 1024) / (o.tiles ?? 1)));

// Each finished picture is decoded off the main thread; the same file is only fetched once.
// (Flipped as it's decoded for one used as it is: three.js can't flip a decoded picture itself.)
const bitmaps = new Map<string, Promise<ImageBitmap | null>>();
function bitmap(file: string, flip: boolean) {
  const k = `${file}|${flip}`;
  let p = bitmaps.get(k);
  if (!p) bitmaps.set(k, p = fetch(`${import.meta.env.BASE_URL}hd/${file}`)
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${file}: ${r.status}`))))
    .then((b) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: flip ? "flipY" : "from-image" }))
    .catch((e) => { console.warn("HD picture missing:", e.message ?? e); return null; }));
  return p;
}

// How long putting the finished pictures in holds up the page, each block of it (they run on the
// main thread as each arrives, uploads included): read by the trial's timing script.
const prep = { total: 0, longest: 0, longestWhat: "", blocks: 0, over20: [] as string[] };
if (HD) (window as unknown as { __hdPrep: typeof prep }).__hdPrep = prep;
export const hdTimed = <A extends unknown[]>(what: string, f: (...a: A) => void) => (...a: A) => {
  const t0 = performance.now();
  f(...a);
  const dt = performance.now() - t0;
  prep.total += dt; prep.blocks++;
  if (dt > prep.longest) { prep.longest = dt; prep.longestWhat = what; }
  if (dt > 20) prep.over20.push(`${what} ${Math.round(dt)}`);
};

const nextTask = () => new Promise<void>((ok) => setTimeout(ok));
const renderer = () => (window as unknown as { __renderer?: THREE.WebGLRenderer }).__renderer;

/** A decoded picture as the texture's picture: as it is, or tiled n x n over an N canvas with
 *  anything drawn over it. */
function laidOut(img: ImageBitmap, N: number, n: number, over?: PhotoOpts["over"]): { image: TexImageSource; flipY: boolean } {
  if (n === 1 && !over) return { image: img, flipY: false };
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d")!;
  // (on whole pixels: a tile's edge part-covered would leave a seam not quite opaque, which the
  // shader would take for glass)
  const at = (i: number) => Math.round((i * N) / n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) g.drawImage(img, at(i), at(j), at(i + 1) - at(i), at(j + 1) - at(j));
  if (over) { g.save(); over(g, N / 256); g.restore(); }
  return { image: c, flipY: true };
}

/** Puts a decoded picture into t, laid out in one task and uploaded in the next (each a block of
 *  its own, and uploaded then rather than in the middle of some later frame). */
async function swapIn(what: string, t: THREE.Texture, img: ImageBitmap, N: number, n: number, over?: PhotoOpts["over"]) {
  let pic: ReturnType<typeof laidOut> | undefined;
  hdTimed(what, () => { pic = laidOut(img, N, n, over); })();
  await nextTask();
  hdTimed(`${what} upload`, () => {
    t.dispose();
    t.image = pic!.image;
    t.flipY = pic!.flipY;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    renderer()?.initTexture(t);
  })();
}

/** Gives t the picture another texture already has (three.js uploads a picture once, however many
 *  textures share it, unless the picture itself is marked changed). */
function share(t: THREE.Texture, from: THREE.Texture) {
  hdTimed("shared", () => {
    t.dispose();
    t.source = from.source;
    t.flipY = from.flipY;
    t.magFilter = from.magFilter;
    t.version++;
    renderer()?.initTexture(t);
  })();
}

const flatNormals = () => {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(128,128,255)"; g.fillRect(0, 0, 1, 1);
  const nt = new THREE.CanvasTexture(c);
  nt.wrapS = nt.wrapT = THREE.RepeatWrapping;
  nt.anisotropy = 8;
  return nt;
};

const normals = new Map<string, THREE.Texture>();
/** A baked normal map, flat until it arrives, shared by every texture of that photo. */
function normalMap(file: string, n: number) {
  let nt = normals.get(file);
  if (nt) return nt;
  const t = flatNormals();
  normals.set(file, t);
  bitmap(file, n === 1).then((img) => img && swapIn(file, t, img, img.width * n, n));
  return t;
}

const READY = new WeakMap<THREE.Texture, Promise<unknown>>();
/** When a texture photo() or leafMass() is swapping has its photograph in (at once for one it isn't). */
export const photoReady = (t: THREE.Texture) => READY.get(t) ?? Promise.resolve();
/** The normal map photo() or leafMass() gives a texture, for a material that samples it itself. */
export const normalOf = (t: THREE.Texture) => NOR.get(t) ?? null;

/** A copy of t sharing its picture, relief and readiness (three.js uploads the picture once). */
function twin<T extends THREE.Texture>(t: T): T {
  const d = t.clone() as T;
  const n = NOR.get(t), r = READY.get(t);
  if (n) NOR.set(d, n);
  // (a copy only notices its picture changed if told so itself; told without marking the picture
  // itself changed, which would upload it again)
  if (r) READY.set(d, r.then(() => { d.source = t.source; d.flipY = t.flipY; d.magFilter = t.magFilter; d.version++; }));
  return d;
}

/** The same picture laid k times smaller. */
export function denser<T extends THREE.Texture>(t: T, k: number): T {
  const d = twin(t);
  d.repeat.multiplyScalar(k);
  return d;
}

const LAID = new WeakMap<THREE.Texture, number>();
if (hdPart("photo")) {
  // (a define, so it's compiled into each material whose texture is laid, whoever made it)
  type M = THREE.MeshLambertMaterial & { hdDefines?: Record<string, unknown> };
  Object.defineProperty(THREE.MeshLambertMaterial.prototype, "defines", {
    get(this: M) { const l = this.map && LAID.get(this.map); return l ? { ...this.hdDefines, HD_LAID: l.toFixed(3) } : this.hdDefines; },
    set(this: M, v: Record<string, unknown> | undefined) { this.hdDefines = v; },
    configurable: true,
  });
}
/** The same picture laid out over the world rather than by the model's own texture coordinates
 *  (the HD trial only): each face takes it square on, so many metres to a repeat, its rows level,
 *  however the face is turned or tapered. For hand-made models whose coordinates stretch it. */
export function laid<T extends THREE.Texture>(t: T, metres: number): T {
  if (!hdPart("photo")) return t;
  const d = twin(t);
  LAID.set(d, metres);
  return d;
}

const firsts = new Map<string, { t: THREE.Texture; ready: Promise<unknown> }>();
/** Swap a drawn texture for its baked photograph once that's in (the trial's "photo" part), and
 *  with the "relief" part, give it the photograph's normal map at the same tiling. id names the
 *  photograph: hd/<id>.webp (or o.file) and hd/<id>_n.webp, baked from o by tools/hd_bake.mjs. */
export function photo(t: THREE.CanvasTexture, id: string, o: PhotoOpts) {
  if (!hdPart("photo")) return t;
  if (BAKE) { BAKE.push({ id, photo: o }); return t; }
  const N = o.size ?? 1024, n = o.lay ? 1 : o.tiles ?? 1;
  if (hdPart("relief")) NOR.set(t, normalMap(`${id}_n.webp`, n));
  // (a photograph's draw-over is the same wherever it's asked for: wall()'s window for that wall)
  const file = o.file ?? id, key = `${file}|${N}|${n}${o.over ? "|over" : ""}`, first = firsts.get(key);
  if (first) READY.set(t, first.ready.then(() => share(t, first.t)));
  else {
    const ready = bitmap(`${file}.webp`, n === 1 && !o.over).then((img) => img && swapIn(file, t, img, N, n, o.over));
    firsts.set(key, { t, ready });
    READY.set(t, ready);
  }
  return t;
}

/** Swap a drawn foliage texture for one laid from a photograph of real leaves (hdbake.ts says how),
 *  brought to the drawing's own average colour so the game's tints still apply. backed: no gaps,
 *  as for a hedge. */
export function leafMass(t: THREE.CanvasTexture, backed: boolean) {
  if (!hdPart("photo")) return t;
  const id = backed ? "leaves_backed" : "leaves";
  if (BAKE) { BAKE.push({ id, leaves: { backed, mean: meanOf(t.image as HTMLCanvasElement, true) } }); return t; }
  if (hdPart("relief")) NOR.set(t, normalMap(`${id}_n.webp`, 1));
  READY.set(t, bitmap(`${id}.webp`, true).then((img) => img && swapIn(id, t, img, img.width, 1)));
  return t;
}
