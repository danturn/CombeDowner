// The HD trial's bake (run by tools/hd_bake.mjs, never part of the game): makes every texture that
// asks for a photograph, collects their recipes (hd.ts BAKE), and from the raw Poly Haven photos
// lays out each finished picture and its normal map once, here, so the game only has to load them.
// Everything a photograph goes through is in this file; the recipes stay with the textures.
import * as TX from "./textures";
import { BAKE, bakedSize, lin, srgb, type PhotoOpts, type Lin } from "./hd";

const SRC = new URLSearchParams(location.search).get("src") ?? "";
type Img = HTMLImageElement;
const load = (file: string) => new Promise<Img | null>((ok) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => ok(null);
  img.src = `${SRC}${file}`;
});

/** One photo's pixels over an N square canvas, filling it or laid its own way. */
function tiled(img: Img, N: number, lay?: PhotoOpts["lay"]) {
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  if (lay) lay(g, img, N);
  else g.drawImage(img, 0, 0, N, N);
  return { c, g, d: g.getImageData(0, 0, N, N) };
}

/** How far each pixel of a height map sits below the surface round it (0 to 255), which is
 *  deepest in the joints between blocks and slabs. */
function dips(img: Img, N: number, k: number, lay?: PhotoOpts["lay"]) {
  const h = tiled(img, N, lay), M = Math.round(N / 32), r = (5 * N) / k / img.width;
  // (blurred with a border wrapped round from the far side, as the texture repeats)
  const b = document.createElement("canvas");
  b.width = b.height = N + 2 * M;
  const bg = b.getContext("2d", { willReadFrequently: true })!;
  for (const x of [-N, 0, N]) for (const y of [-N, 0, N]) bg.drawImage(h.c, M + x, M + y);
  const s = document.createElement("canvas");
  s.width = s.height = N + 2 * M;
  const sg = s.getContext("2d", { willReadFrequently: true })!;
  sg.filter = `blur(${r}px)`;
  sg.drawImage(b, 0, 0);
  const near = sg.getImageData(M, M, N, N).data, q = h.d.data, out = new Float32Array(N * N);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, near[i * 4] - q[i * 4]);
  return out;
}

/** A normal map's pixels, less the map's average tilt (which some photos have, or the whole wall
 *  would lean from the sun), its relief deepened by depth. */
function relief(q: Uint8ClampedArray, depth: number) {
  const P = q.length / 4, t = [0, 0];
  for (let i = 0; i < q.length; i += 4) { t[0] += q[i] / 127.5 - 1; t[1] += q[i + 1] / 127.5 - 1; }
  const tx = t[0] / P, ty = t[1] / P;
  for (let i = 0; i < q.length; i += 4) {
    const x = (q[i] / 127.5 - 1 - tx) * depth, y = (q[i + 1] / 127.5 - 1 - ty) * depth, z = Math.max(0.05, q[i + 2] / 127.5 - 1);
    const l = Math.hypot(x, y, z);
    q[i] = Math.round((x / l + 1) * 127.5); q[i + 1] = Math.round((y / l + 1) * 127.5); q[i + 2] = Math.round((z / l + 1) * 127.5);
  }
}

const shrink = (c: HTMLCanvasElement, S: number) => {
  if (c.width === S) return c;
  const o = document.createElement("canvas");
  o.width = o.height = S;
  const g = o.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(c, 0, 0, S, S);
  return o;
};

/** A photograph brought to the drawing's average colour in light, its joints darkened, laid out;
 *  every pixel's alpha 254, which marks it as photograph to the game's shader. */
async function bakePhoto(id: string, o: PhotoOpts) {
  const [img, nimg, himg] = await Promise.all([load(`${id}_col.jpg`), load(`${id}_nor.jpg`), o.joints ? load(`${id}_disp.jpg`) : null]);
  if (!img) throw new Error(`no photo ${id}`);
  // (one tile, at the size each takes in the game; the scale of the joints' search is the tile's)
  const N = bakedSize(o), k = o.lay ? o.tiles ?? 1 : 1, mean = o.mean();
  const { d } = tiled(img, N, o.lay), a = d.data, P = a.length / 4;
  const dip = himg ? dips(himg, N, k, o.lay) : null;
  const L = new Float32Array(a.length), m = [0, 0, 0];
  for (let i = 0; i < a.length; i += 4) {
    let shade = 1;
    if (dip) {
      const e = Math.min(1, Math.max(0, (dip[i >> 2] - 3) / 7));
      shade = 1 - o.joints! * e * e * (3 - 2 * e);
    }
    for (let j = 0; j < 3; j++) m[j] += L[i + j] = lin(a[i + j]) * shade;
  }
  for (let j = 0; j < 3; j++) m[j] /= P;
  const mY = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2], ch = o.chroma ?? 1, dt = o.detail ?? 1;
  // each pixel as how much lighter or darker than the photo's average it is, and the contrast
  // eased where needed so that the brightest stones of a near-white target don't burn out (which
  // takes red first and turns warm stone grey-green)
  const rel = new Float32Array(a.length), Ys: number[] = [];
  for (let i = 0; i < a.length; i += 4) {
    const y = (0.2126 * L[i] + 0.7152 * L[i + 1] + 0.0722 * L[i + 2]) / mY;
    for (let j = 0; j < 3; j++) rel[i + j] = 1 + (y + (L[i + j] / m[j] - y) * ch - 1) * dt;
    if ((i & 255) === 0) Ys.push(Math.max(rel[i], rel[i + 1], rel[i + 2]));
  }
  Ys.sort((x, y) => x - y);
  const top = Ys[Math.floor(Ys.length * (1 - (o.burn ?? 0.005)))], room = 1 / Math.max(...mean);
  const contrast = top > 1 ? Math.min(1, (room - 1) / (top - 1)) : 1;
  for (let i = 0; i < a.length; i += 4) {
    for (let j = 0; j < 3; j++) a[i + j] = Math.round(srgb(Math.min(1, Math.max(0, mean[j] * (1 + (rel[i + j] - 1) * contrast)))));
    a[i + 3] = 254;
  }
  let nor: ImageData | null = null;
  if (nimg) {
    const nd = tiled(nimg, N, o.lay);
    relief(nd.d.data, o.relief ?? 1);
    nd.g.putImageData(nd.d, 0, 0);
    const S = o.norSize ?? N;
    nor = S === N ? nd.d : shrink(nd.c, S).getContext("2d")!.getImageData(0, 0, S, S);
  }
  // (the pixels as worked out, not read back from a canvas, which would round them and lose the
  // colour under anything cut out)
  return { colour: d, normal: nor };
}

// Where each leaf lies in the photo of single leaves (fractions of it across and down), stalk down.
const LEAF_BOXES = [[0.016, 0.023, 0.145, 0.406], [0.164, 0.023, 0.336, 0.391], [0.695, 0.023, 0.816, 0.414], [0.363, 0.035, 0.48, 0.359],
  [0.52, 0.051, 0.648, 0.363], [0.219, 0.582, 0.355, 1], [0.422, 0.605, 0.562, 1], [0.02, 0.629, 0.18, 0.977]];

/** Foliage laid from a photograph of real leaves: sprays of them pointing out from each spray's
 *  middle, the ones underneath darker, each leaf's normal tipped outwards so a spray catches the sun
 *  on one side like a little dome, and gaps between the sprays for the crowns' cut-out (backed, as
 *  for a hedge: no gaps, darker leaves behind). Brought to the drawing's own average colour. */
async function bakeLeaves(backed: boolean, mean: Lin) {
  const [img, mask] = await Promise.all([load("island_tree_01_leaves_col.jpg"), load("island_tree_01_leaves_alpha.jpg")]);
  if (!img || !mask) throw new Error("no leaf photo");
  const N = 1024, LEN = 64, SHADES = [0.45, 0.7, 1], TILTS = 8;
  // each leaf cut out once at a working size, in three shades, and as a silhouette in the colour
  // of each way it can be tipped (a normal map's colours)
  const leaves = LEAF_BOXES.map(([x0, y0, x1, y1]) => {
    const sw = (x1 - x0) * img.width, sh = (y1 - y0) * img.height, w = Math.max(4, Math.round(LEN * sw / sh));
    const c = document.createElement("canvas");
    c.width = w; c.height = LEN;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(mask, x0 * mask.width, y0 * mask.height, (x1 - x0) * mask.width, (y1 - y0) * mask.height, 0, 0, w, LEN);
    const a = g.getImageData(0, 0, w, LEN).data;
    g.drawImage(img, x0 * img.width, y0 * img.height, sw, sh, 0, 0, w, LEN);
    const base = g.getImageData(0, 0, w, LEN);
    const make = (paint: (d: Uint8ClampedArray, i: number) => void) => {
      const v = document.createElement("canvas");
      v.width = w; v.height = LEN;
      const vg = v.getContext("2d")!, im = new ImageData(new Uint8ClampedArray(base.data), w, LEN), d = im.data;
      for (let i = 0; i < d.length; i += 4) { paint(d, i); d[i + 3] = a[i] > 140 ? 255 : 0; }
      vg.putImageData(im, 0, 0);
      return v;
    };
    const shades = SHADES.map((f) => make((d, i) => { for (let k = 0; k < 3; k++) d[i + k] *= f; }));
    const tilts: HTMLCanvasElement[] = [];
    for (let k = 0; k <= TILTS * 2; k++) {
      const ang = (k % TILTS) / TILTS * Math.PI * 2, m = k === TILTS * 2 ? 0 : k < TILTS ? 0.35 : 0.7;
      const x = Math.cos(ang) * m, y = Math.sin(ang) * m, z = Math.sqrt(1 - m * m);
      tilts.push(make((d, i) => { d[i] = (x + 1) * 127.5; d[i + 1] = (y + 1) * 127.5; d[i + 2] = (z + 1) * 127.5; }));
    }
    return { shades, tilts };
  });
  const mk = () => {
    const c = document.createElement("canvas");
    c.width = c.height = N;
    return [c, c.getContext("2d", { willReadFrequently: true })!] as const;
  };
  const [, cg] = mk(), [, ng] = mk();
  ng.fillStyle = "rgb(128,128,255)"; ng.fillRect(0, 0, N, N);
  let seed = 7;
  const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  // (drawn again across the edge it overlaps, as the texture repeats)
  const stamp = (leaf: (typeof leaves)[number], shade: number, x: number, y: number, ang: number, len: number, tx: number, ty: number) => {
    const s = leaf.shades[shade], w = s.width * len / LEN;
    const m = Math.min(1, Math.hypot(tx, ty)), tilt = m < 0.18 ? TILTS * 2 : (Math.round((Math.atan2(-ty, tx) / (Math.PI * 2)) * TILTS) % TILTS + TILTS) % TILTS + (m > 0.55 ? TILTS : 0);
    for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) {
      if (x + ox < -len || x + ox > N + len || y + oy < -len || y + oy > N + len) continue;
      for (const [g, pic] of [[cg, s], [ng, leaf.tilts[tilt]]] as const) {
        g.setTransform(Math.cos(ang), Math.sin(ang), -Math.sin(ang), Math.cos(ang), x + ox, y + oy);
        g.drawImage(pic, -w / 2, -len, w, len);
      }
    }
  };
  const pick = () => leaves[Math.floor(r() * leaves.length)];
  if (backed) {
    cg.fillStyle = "rgb(20,30,12)"; cg.fillRect(0, 0, N, N);
    for (let k = 0; k < 2600; k++) stamp(pick(), 0, r() * N, r() * N, r() * Math.PI * 2, 30 + r() * 20, 0, 0);
  }
  const sprays = backed ? 150 : 115;
  for (let k = 0; k < sprays; k++) {
    const x = r() * N, y = r() * N, R = 34 + r() * 40, count = 16 + Math.floor(r() * 14);
    // the sprays' underside first, darker, then outer leaves to inner, the inner on top
    for (let j = 0; j < 6; j++) stamp(pick(), 0, x + (r() - 0.5) * R, y + (r() - 0.5) * R, r() * Math.PI * 2, 32 + r() * 16, 0, 0);
    const at = Array.from({ length: count }, () => { const a = r() * Math.PI * 2, d = Math.sqrt(r()) * R; return [a, d]; }).sort((p, q) => q[1] - p[1]);
    for (const [a, d] of at) {
      const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d, f = d / R;
      stamp(pick(), f > 0.75 ? 1 : 2, px, py, a + Math.PI / 2 + (r() - 0.5) * 1.2, 30 + r() * 22, Math.cos(a) * f, Math.sin(a) * f);
    }
  }
  cg.setTransform(1, 0, 0, 1, 0, 0); ng.setTransform(1, 0, 0, 1, 0, 0);
  const im = cg.getImageData(0, 0, N, N), d = im.data, m = [0, 0, 0];
  let cnt = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 127) { for (let k = 0; k < 3; k++) m[k] += lin(d[i + k]); cnt++; }
  for (let k = 0; k < 3; k++) m[k] /= cnt || 1;
  const mY = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2], ch = 0.45;
  for (let i = 0; i < d.length; i += 4) {
    // (gaps black: the mipmaps darken each spray's edge into them, which is what gives a crown its
    // depth from across the street; the average colour there instead left it flat)
    if (d[i + 3] <= 127) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; continue; }
    const L = [lin(d[i]), lin(d[i + 1]), lin(d[i + 2])], y = (0.2126 * L[0] + 0.7152 * L[1] + 0.0722 * L[2]) / mY;
    for (let k = 0; k < 3; k++) d[i + k] = Math.round(srgb(Math.min(1, mean[k] * Math.max(0, y + (L[k] / m[k] - y) * ch))));
    d[i + 3] = 254;
  }
  return { colour: im, normal: ng.getImageData(0, 0, N, N) };
}

/** Every texture with a photograph, made once so each hands its recipe over. */
function makeAll() {
  for (const k of ["stone", "brick", "stock", "render"] as const) TX.wall(k, false);
  TX.roofPhoto("clay"); TX.roofPhoto("slate");
  TX.asphalt(); TX.paving(); TX.lawn(); TX.gravel(); TX.bark(); TX.boards(); TX.rubble();
  TX.leaves(); TX.foliage(); TX.landmarkStone();
}

// The bake's script waits for this, then takes each picture's pixels in turn (__hdPixels).
const b64 = (d: ImageData) => {
  let s = "";
  for (let i = 0; i < d.data.length; i += 0x8000) s += String.fromCharCode(...d.data.subarray(i, i + 0x8000));
  return btoa(s);
};
const w = window as unknown as { __hdBake: Promise<{ id: string; size: number; colour: number; normal: number; norSize: number; norId: string }[]>; __hdPixels: (i: number) => string };
const pics: ImageData[] = [];
const keep = (d: ImageData | null) => (d ? pics.push(d) - 1 : -1);
w.__hdPixels = (i) => b64(pics[i]);
w.__hdBake = (async () => {
  if (!BAKE) throw new Error("open with ?hd=1&hdbake=1");
  makeAll();
  const seen = new Map<string, string>(), out = [];
  for (const r of BAKE) {
    // (one file per picture and one normal map per photograph: two textures asking for either
    // differently would fight over it)
    const file = "photo" in r ? r.photo.file ?? r.id : r.id, o = "photo" in r ? r.photo : null;
    const key = JSON.stringify("photo" in r ? { ...r.photo, mean: r.photo.mean(), lay: !!r.photo.lay, over: undefined } : r.leaves);
    const norKey = o ? JSON.stringify([bakedSize(o), o.norSize, o.relief, !!o.lay]) : file;
    if (seen.has(file)) { if (seen.get(file) !== key) throw new Error(`${file} asked for two ways`); continue; }
    if (o && seen.has(`${r.id}_n`) && seen.get(`${r.id}_n`) !== norKey) throw new Error(`${r.id}'s relief asked for two ways`);
    const norDone = seen.has(`${r.id}_n`);
    seen.set(file, key); seen.set(`${r.id}_n`, norKey);
    const p = "photo" in r ? await bakePhoto(r.id, r.photo) : await bakeLeaves(r.leaves.backed, r.leaves.mean);
    out.push({ id: file, size: p.colour.width, colour: keep(p.colour), normal: norDone ? -1 : keep(p.normal), norSize: p.normal?.width ?? 0, norId: r.id });
  }
  return out;
})();
