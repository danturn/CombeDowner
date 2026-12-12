// Trees and garden shrubs. Each crown is a cluster of bumpy lumps covered in cut-out leaves, with
// a darker second layer inside so you can see into the foliage but not straight through it. The
// trunks fork into a few limbs. Crowns sway in the wind. Past a short distance each plant swaps to a
// coarser crown made of the same lumps, further off to a flat picture that always turns to face you,
// Duke Nukem style, drawn at load from the close crown itself as seen from the side you're on, so a
// plant keeps its shape and colour all the way out (?trees=flat in the address draws every plant
// like that, close up too). Each change is stippled across over a few metres rather than swapped,
// and far off the pictures stipple away before the fog. A flat picture would throw the wrong
// shadow, so each one far off has a stand-in for its shadow, out as far as the shadows reach
// (shadows.ts): a plain blob of a crown and its trunk, in a layer only the sun's shadows see, so
// trees cast shadows as far off as you've asked for them. How many are conifers and the tints of
// their leaves belong to the map's ecoregion (region.ts). Nothing here goes over the network:
// everyone grows the same plants from the map.
import * as THREE from "three";
import type { Region } from "./region";
import { TREE_TO } from "./view";
import { SHADOW_ONLY, shadowReach } from "./shadows";
import { show } from "./cull";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import * as TX from "./textures";
import { pictureRenderer } from "./itempic";
import { hdPart, hdTimed, meanOf, photoReady } from "./hd";

/** ?trees=flat: every tree and shrub a flat picture, however close, to try the Duke Nukem look. */
const FLAT_ALL = typeof location !== "undefined" && new URLSearchParams(location.search).get("trees") === "flat";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function hash(n: number) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

interface Crown { cy: number; rad: number; bottom: number; top: number }

/**
 * One lump of foliage: an icosphere with a bumpy surface, centred at c with radii rad. Normals
 * lean out from the middle of the whole crown so it lights as one soft mass, and vertex colours
 * darken it underneath and deep inside.
 */
function lump(detail: number, c: number[], rad: number[], crown: Crown, shade: number, seed: number, uvScale: number, mass = 1.2, bumpy = 0.2) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.attributes.position as THREE.BufferAttribute, uv = g.attributes.uv as THREE.BufferAttribute;
  const nor = new Float32Array(pos.count * 3), col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    // the bump depends only on the unit-sphere point, so shared corners stay joined
    const bump = 1 + bumpy * Math.sin(x * 4.1 + seed) * Math.sin(y * 3.7 + seed * 1.3) * Math.sin(z * 4.3 + seed * 0.7);
    const px = c[0] + x * rad[0] * bump, py = c[1] + y * rad[1] * bump, pz = c[2] + z * rad[2] * bump;
    pos.setXYZ(i, px, py, pz);
    const ox = px / crown.rad, oy = (py - crown.cy) / crown.rad, oz = pz / crown.rad;
    const ol = Math.hypot(ox, oy, oz) || 1;
    const nx = x + ox / ol * mass, ny = y + oy / ol * mass + 0.25, nz = z + oz / ol * mass, nl = Math.hypot(nx, ny, nz) || 1;
    nor.set([nx / nl, ny / nl, nz / nl], i * 3);
    const up = Math.min(1, Math.max(0, (py - crown.bottom) / (crown.top - crown.bottom)));
    const ao = shade * (0.55 + 0.4 * up + 0.2 * Math.min(1, ol));
    col.set([ao, ao, ao], i * 3);
    uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale * 0.6);
  }
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/**
 * A broadleaf crown for a unit-sized tree (scaled by the tree's size), around its trunk top.
 * lod 0 is close up and 1 middle distance: the same lumps in the same places, so the tree keeps its
 * shape as it changes, only coarser and without the inner layer. lod 2 is a blob for the shadows of
 * trees too far off to draw in 3D.
 */
function broadleafCrown(lod: number, seed: number) {
  const r = rng(seed);
  const crown: Crown = { cy: 4.9, rad: 2.8, bottom: 2.3, top: 7.7 };
  const parts: { c: number[]; rad: number[] }[] = [{ c: [0, 5.1, 0], rad: [1.8, 1.6, 1.8] }, { c: [0.2, 6.4, -0.1], rad: [1.3, 1.1, 1.3] }];
  const n = 6;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + r() * 0.6, d = 1.3 + r() * 0.4, h = 3.9 + r() * 1.9, s = 1.05 + r() * 0.4;
    parts.push({ c: [Math.cos(a) * d, h, Math.sin(a) * d], rad: [s, s * 0.85, s] });
  }
  // a plain icosahedron sits inside its sphere, so the coarse lumps are pushed out to the same size
  const use = lod === 0 ? parts
    : lod === 1 ? parts.map((p) => ({ c: p.c, rad: p.rad.map((v) => v * COARSE) }))
    : [{ c: [0, 5.0, 0], rad: [2.7, 2.5, 2.7] }, { c: [0.2, 6.3, -0.1], rad: [1.8, 1.5, 1.8] }];
  const geos = use.map((p, k) => lump(lod ? 0 : 1, p.c, p.rad, crown, 1, seed + k * 7.3, 5));
  // the inner layer: smaller and darker, so the gaps show more leaves rather than sky
  if (lod === 0) parts.forEach((p, k) => geos.push(lump(0, p.c, p.rad.map((v) => v * 0.72), crown, 0.6, seed + k * 3.1 + 50, 4)));
  return mergeGeometries(geos)!;
}
const COARSE = 1.08;

/** A conifer: tiers of drooping, open cones getting smaller up the tree. lod 1 has the same tiers
 *  with fewer sides and no inner layer; lod 2 is the shadows' stand-in. */
function coniferCrown(lod: number) {
  const geos: THREE.BufferGeometry[] = [];
  const tiers = [6, 6, 3][lod], near = lod === 0;
  for (let k = 0; k < tiers; k++) {
    const f = k / tiers, rad = 2.3 * (1 - f * 0.85), h = (lod < 2 ? 2.4 : 4) * (1 - f * 0.3), y = 1.5 + f * 7.2;
    for (const inner of near ? [false, true] : [false]) {
      const g = new THREE.ConeGeometry(rad * (inner ? 0.6 : 1), h, [10, 8, 6][lod], 1, true).translate(0, y + h / 2, 0).toNonIndexed();
      const pos = g.attributes.position as THREE.BufferAttribute, uv = g.attributes.uv as THREE.BufferAttribute;
      const nor = new Float32Array(pos.count * 3), col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i), l = Math.hypot(x, z) || 1, top = pos.getY(i) > y + h / 2;
        // the rim droops a little, in and out, so tiers don't look machined
        if (!top) pos.setY(i, pos.getY(i) - 0.25 * Math.abs(Math.sin(Math.atan2(z, x) * 5 + k)));
        const nl = Math.hypot(x / l, 0.9, z / l);
        nor.set([x / l / nl, 0.9 / nl, z / l / nl], i * 3);
        const ao = (inner ? 0.55 : 1) * (top ? 1 : 0.62) * (0.8 + 0.25 * f);
        col.set([ao, ao, ao], i * 3);
        uv.setXY(i, uv.getX(i) * 7, uv.getY(i) * 2);
      }
      g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      geos.push(g);
    }
  }
  return mergeGeometries(geos)!;
}

/** A garden shrub, about a metre tall before scaling, at the same levels as a broadleaf crown. */
function shrubGeo(lod: number) {
  const crown: Crown = { cy: 0.45, rad: 0.7, bottom: 0, top: 1 };
  const parts = [{ c: [0, 0.45, 0], rad: [0.62, 0.48, 0.62] }, { c: [0.3, 0.35, 0.15], rad: [0.42, 0.36, 0.42] }, { c: [-0.25, 0.38, -0.2], rad: [0.45, 0.38, 0.45] }, { c: [0.05, 0.62, -0.05], rad: [0.38, 0.32, 0.38] }];
  const use = lod === 0 ? parts : lod === 1 ? parts.map((p) => ({ c: p.c, rad: p.rad.map((v) => v * COARSE) }))
    : [{ c: [0, 0.45, 0], rad: [0.68, 0.52, 0.68] }];
  const geos = use.map((p, k) => lump(lod ? 0 : 1, p.c, p.rad, crown, 1, 11 + k * 5.7, 2.5));
  if (lod === 0) geos.push(lump(0, [0, 0.42, 0], [0.48, 0.38, 0.48], crown, 0.55, 99, 2.5));
  return mergeGeometries(geos)!;
}

/** A tapered cylinder from a to b (open-ended), with bark UVs and plain shading colours. */
function limb(a: number[], b: number[], r0: number, r1: number, sides: number) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true).translate(0, len / 2, 0);
  const dir = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
  g.translate(a[0], a[1], a[2]);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * len / 1.5);
  const out = g.toNonIndexed();
  g.dispose();
  return out;
}

/** How high the trunk's limbs reach on a tree of size 1. */
const TRUNK_TOP = 5.65;
function trunkGeo() {
  const parts = [limb([0, -0.3, 0], [0, 3.2, 0], 0.27, 0.19, 7), limb([0, 3.2, 0], [0.1, 5.6, 0.05], 0.19, 0.08, 6)];
  for (let k = 0; k < 4; k++) {
    const a = k * 1.7 + 0.4, h = 2.6 + k * 0.45;
    parts.push(limb([0, h, 0], [Math.cos(a) * 1.7, h + 1.7, Math.sin(a) * 1.7], 0.11, 0.035, 5));
  }
  return mergeGeometries(parts)!;
}

// ---- (HD) more lifelike shapes ----------------------------------------------------------------
// Boughs leave the trunk at these turns (radians, in the tree's own frame), and each crown keeps a
// gap open over the first, so you see sky and a bough through it rather than a solid ball.
const BOUGHS = [0.5, 2.6, 4.4];
/** The three broadleaf shapes, for a tree of size 1: where the crown's middle is, how wide and tall
 *  it is, how many lumps make it and how far it's pushed off to one side. The leader trunk tops
 *  out at TRUNK_TOP, inside every one of them. */
const SHAPES = [
  { cy: 5.05, rx: 2.75, ry: 2.15, n: 17, off: 0.15 },   // broad and spreading: oak, sycamore
  { cy: 5.55, rx: 1.9, ry: 2.6, n: 15, off: 0.1 },      // tall and narrow: lime, hornbeam
  { cy: 4.75, rx: 2.35, ry: 1.9, n: 14, off: 0.35 },    // a smaller garden tree, lopsided: cherry, rowan
];
/** The lumps of an HD crown: outer ones round the outline, of varied size, sagging into a ragged
 *  underside, with a gap over the first bough; and a dark core, kept back from the gap. */
function shapedParts(shape: number, seed: number) {
  const S = SHAPES[shape], r = rng(seed);
  const ox = S.off * (r() - 0.5) * 2, oz = S.off * (r() - 0.5) * 2;
  // (low on the crown, so the bough crosses it and goes on up into leaves rather than ending in it)
  const gapA = BOUGHS[0] + (r() - 0.5) * 0.3, gapY = -0.5 + r() * 0.2;
  const outer: { c: number[]; rad: number[] }[] = [], core: { c: number[]; rad: number[] }[] = [];
  const base = 0.42 * Math.min(S.rx, S.ry * 1.15);
  for (let i = 0, made = 0; made < S.n && i < S.n * 3; i++) {
    // spread evenly over the crown's surface (a golden-angle spiral), then jostled
    const t = (i + 0.5) / (S.n * 1.25), y = 1 - 2 * t, a = i * 2.39996 + r() * 0.5;
    if (y < -0.8) continue;   // (no lumps right under the middle: the underside stays open)
    const ring = Math.sqrt(1 - y * y), dx = Math.cos(a) * ring, dz = Math.sin(a) * ring;
    const gap = Math.hypot(Math.cos(a) - Math.cos(gapA), Math.sin(a) - Math.sin(gapA)) * ring + Math.abs(y - gapY) * 1.6;
    if (gap < 0.42) continue;
    const size = base * (0.65 + r() * 0.55) * (y > 0.5 ? 0.85 : 1), push = 0.72 + r() * 0.12;
    // round the bottom of the outline lumps hang lower, some more than others
    const sag = y < 0.1 ? (0.2 + r() * 0.4) * (1 - Math.max(0, y) * 4) : 0;
    outer.push({ c: [ox * (y + 1) / 2 + dx * S.rx * push, S.cy + y * S.ry * push - sag, oz * (y + 1) / 2 + dz * S.rx * push], rad: [size, size * (0.75 + r() * 0.2), size * (0.9 + r() * 0.2)] });
    made++;
  }
  // the core fills the middle (seen through the leaves' gaps as shade), but not behind the gap
  for (let k = 0; k < 3; k++) {
    const a = gapA + Math.PI + (k - 1) * 1.4, d = S.rx * 0.22;
    core.push({ c: [ox * 0.5 + Math.cos(a) * d, S.cy + (k - 1) * 0.35 * S.ry, oz * 0.5 + Math.sin(a) * d], rad: [S.rx * 0.55, S.ry * 0.5, S.rx * 0.55] });
  }
  return { outer, core, crown: { cy: S.cy, rad: Math.max(S.rx, S.ry), bottom: S.cy - S.ry - 0.4, top: S.cy + S.ry } as Crown };
}

/** (HD) How much a crown's lumps are lit as one mass rather than each as a ball. */
const MASS = 2.2;
/** An HD broadleaf crown. Close up: every lump, finely made, and the core; middle distance: only the
 *  bigger lumps, coarse and swollen to cover for the rest, so the outline holds as it changes; lod 2:
 *  the shadows' blob, sized to the shape. */
function shapedCrown(lod: number, shape: number) {
  const seed = 101 + shape * 37, { outer, core, crown } = shapedParts(shape, seed);
  if (lod === 2) {
    const S = SHAPES[shape];
    return mergeGeometries([lump(0, [0, S.cy, 0], [S.rx * 1.05, S.ry * 1.05, S.rx * 1.05], crown, 1, seed, 5)])!;
  }
  if (lod === 1) {
    const big = outer.map((p, k) => [p.rad[0], k]).sort((a, b) => b[0] - a[0]).slice(0, 9).map(([, k]) => outer[k]);
    const geos = big.map((p, k) => lump(0, p.c, p.rad.map((v) => v * COARSE * 1.12), crown, 1, seed + k * 7.3, 5, MASS, 0.28));
    geos.push(...core.map((p, k) => lump(0, p.c, p.rad.map((v) => v * 1.15), crown, 0.8, seed + k * 3.1 + 50, 4)));
    return mergeGeometries(geos)!;
  }
  const geos = outer.map((p, k) => lump(1, p.c, p.rad, crown, 1, seed + k * 7.3, 5, MASS, 0.28));
  geos.push(...core.map((p, k) => lump(0, p.c, p.rad, crown, 0.6, seed + k * 3.1 + 50, 4, MASS)));
  return mergeGeometries(geos)!;
}

/** An HD conifer: tiers whose rims droop and fray unevenly, each a little off true and of its own
 *  size, rather than a stack of machined cones. lod 1 is the same tiers with fewer sides. */
function shapedConifer(lod: number) {
  if (lod === 2) return coniferCrown(2);
  const r = rng(29), geos: THREE.BufferGeometry[] = [];
  const tiers = 7, sides = lod === 0 ? 12 : 7;
  for (let k = 0; k < tiers; k++) {
    const f = k / tiers, R = 2.3 * (1 - f * 0.82) * (0.88 + r() * 0.24), h = 2.3 * (1 - f * 0.35) * (0.85 + r() * 0.3);
    const y = 1.9 + f * 6.9 + (r() - 0.5) * 0.25, tx = (r() - 0.5) * 0.2, tz = (r() - 0.5) * 0.2, ph = r() * 6.28, ph2 = r() * 6.28;
    for (const inner of lod === 0 && k < tiers - 1 ? [false, true] : [false]) {
      const n = inner ? 7 : sides, rr = inner ? 0.6 : 1;
      const pos: number[] = [], nor: number[] = [], col: number[] = [], uv: number[] = [];
      const ring = (j: number, s: number) => {
        const a = (j / n) * Math.PI * 2, wob = 1 + 0.16 * Math.sin(a * 3 + ph) + 0.09 * Math.sin(a * 7 + ph2);
        const rad = R * rr * s * (s > 0.9 ? wob : 1 + (wob - 1) * 0.4);
        // the outer part bends down under its own weight: the rim hangs below where a cone would end
        const droop = s > 0.9 ? 0.3 + 0.35 * R / 2.3 + 0.2 * Math.sin(a * 5 + ph2) : 0;
        const py = s === 0 ? y + h : s < 0.9 ? y + h * 0.4 : y - droop;
        const x = Math.cos(a) * rad + tx * (1 - s), z = Math.sin(a) * rad + tz * (1 - s);
        return { p: [x, py, z], a, s };
      };
      const vert = (v: { p: number[]; a: number; s: number }, u: number) => {
        pos.push(...v.p);
        const l = Math.hypot(v.p[0], v.p[2]) || 1, ny = v.s === 0 ? 1.6 : 0.9, nl = Math.hypot(v.p[0] / l, ny, v.p[2] / l);
        nor.push(v.p[0] / l / nl, ny / nl, v.p[2] / l / nl);
        const ao = (inner ? 0.55 : 1) * (v.s === 0 ? 1 : v.s < 0.9 ? 0.85 : 0.6) * (0.8 + 0.25 * f);
        col.push(ao, ao, ao);
        uv.push(u * 7, (1 - v.s) * 2);
      };
      const levels = lod === 0 && !inner ? [0, 0.55, 1] : [0, 1];
      for (let j = 0; j < n; j++) {
        for (let L = 0; L < levels.length - 1; L++) {
          const a0 = ring(j, levels[L]), a1 = ring(j + 1, levels[L]), b0 = ring(j, levels[L + 1]), b1 = ring(j + 1, levels[L + 1]);
          if (levels[L] === 0) { vert(a0, (j + 0.5) / n); vert(b1, (j + 1) / n); vert(b0, j / n); continue; }
          vert(a0, j / n); vert(b1, (j + 1) / n); vert(b0, j / n);
          vert(a0, j / n); vert(a1, (j + 1) / n); vert(b1, (j + 1) / n);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geos.push(g);
    }
  }
  return mergeGeometries(geos)!;
}

/** An HD trunk: flared at the roots, a little bent, forking into the three boughs of BOUGHS that
 *  climb into the crown, with smaller limbs off them. near: more sides and the smaller limbs; the
 *  middle distance has the same boughs, plainer. */
function shapedTrunk(near: boolean) {
  const s = near ? 1 : 0, sides = [5, 8][s + 0] as number, thin = [4, 6][s] as number;
  const parts = [
    limb([0, -0.3, 0], [0, 0.45, 0], near ? 0.44 : 0.36, 0.27, sides),
    limb([0, 0.45, 0], [0.07, 1.8, 0.03], 0.27, 0.235, sides),
    limb([0.07, 1.8, 0.03], [0.02, 2.9, -0.04], 0.235, 0.2, sides),
    limb([0.02, 2.9, -0.04], [0.12, TRUNK_TOP, 0.06], 0.17, 0.07, thin),
  ];
  BOUGHS.forEach((a, k) => {
    const h = 2.55 + k * 0.3, mid = [Math.cos(a) * 0.95, h + 1.35, Math.sin(a) * 0.95], end = [Math.cos(a + 0.2) * 1.3, h + 2.4, Math.sin(a + 0.2) * 1.3];
    parts.push(limb([0.02, h, -0.03], mid, 0.15, 0.1, thin), limb(mid, end, 0.1, 0.035, near ? 5 : 4));
    if (near) parts.push(limb(mid, [Math.cos(a - 0.5) * 1.35, h + 1.9, Math.sin(a - 0.5) * 1.35], 0.06, 0.025, 4));
  });
  return mergeGeometries(parts)!;
}

export interface Vegetation {
  update(px: number, pz: number, dt: number): void;
  /** Seconds of wind, shared by every swaying material. */
  time: { value: number };
  /** The materials and models, to share with more plants (the wider map's, outskirts.ts). */
  kit: VegetationKit;
  /** Take these plants away again (the kit stays). */
  dispose(): void;
}

/** The leaf and bark materials and the tree and shrub models, built once and shared. */
export interface VegetationKit {
  time: { value: number };
  look: Region["trees"];
  /** leaf[tree or shrub][lod], each blending into the next level by its own share of a dither */
  leaf: THREE.Material[][]; bark: THREE.Material; flat: THREE.Material[];
  /** (HD) the close trunks' bark, blending into the middle ones' (bark) as the crowns do */
  barkNear: THREE.Material | null;
  /** Where the player is and where each kind changes level (view.ts), for the blends. */
  eye: THREE.Vector2; to: THREE.Vector3[];
  geo: { trunk: THREE.BufferGeometry; trunkNear: THREE.BufferGeometry | null; broad: THREE.BufferGeometry[][]; cone: THREE.BufferGeometry[]; shrub: THREE.BufferGeometry[] };
}
/**
 * A patch of trees or shrubs: crown meshes by detail level and kind, the trunks that go with the
 * near crowns, and the flat pictures for those further off. Each plant goes in the level for its
 * own distance: the crowns up to to[0] and to[1] metres, then the pictures up to to[2].
 */
interface Chunk {
  x: number; z: number; r: number; range: number; meshes: THREE.InstancedMesh[][]; to: number[];
  trunk: THREE.InstancedMesh | null; tmat: Float32Array | null;   // trunks, and where each plant's goes
  trunkNear: THREE.InstancedMesh | null;   // (HD) the close trunks, the others being the middle distance's
  shade: THREE.InstancedMesh[]; shadeTrunk: THREE.InstancedMesh | null;   // the far ones' shadows: cheaper crowns and trunks only the sun sees
  flat: THREE.InstancedMesh; cell: THREE.InstancedBufferAttribute; cells: number[];   // the pictures, which one each, and each kind's
  holder: THREE.Group;   // all of its meshes, hidden at once when it's out of range (quicker than hiding each)
  ix: Float32Array; iz: Float32Array; kind: Int8Array; mat: Float32Array; col: Float32Array;
  sx: number; sz: number; allFar: boolean;   // where the plants were last dealt out from
}

const LODS = [0, 1, 2];   // the 3D crowns, then the far ones' shadow stand-ins; past them, the flat pictures
const DRAWN = [0, 1];
const SHRUB_TO = [30, 65, 180];
/** Where the blends into the middle crowns and into the pictures end, metres: short of the levels'
 *  own reach by the slack, so no plant is drawn in a costlier level further out than it used to be.
 *  ?trees=flat: nowhere, it's pictures throughout. */
const levels = (to: number[]): [number, number] => FLAT_ALL ? [0.001, 0.002]
  : [zoomed(to[0], to) - SLACK, zoomed(to[1], to) - SLACK];
/** A level's reach, stretched by the zoom so a tree is drawn as well as it looks big, up to most of
 *  the trees' whole reach (the last of it stays pictures, for the fade at the far edge). */
const zoomed = (t: number, to: number[]) => Math.max(t, Math.min(t * lens, to[2] * 0.8 - (to[1] - t)));
/** How much the view is magnified (a scope or binoculars: game.ts). Zoomed in, a far tree is as big
 *  on the screen as a near one, so it's drawn as a near one would be. Only the narrow view is drawn,
 *  so that costs far less than it would all round. */
let lens = 1;
/** Which way the zoomed view looks (x, z) and the cosine of its widest half-angle, with some spare. */
const lensDir = [0, -1], lensCos = [-1];
export function setTreeLens(zoom: number, dirX: number, dirZ: number, halfWide: number) {
  lens = Math.max(1, zoom);
  const l = Math.hypot(dirX, dirZ) || 1;
  lensDir[0] = dirX / l; lensDir[1] = dirZ / l;
  lensCos[0] = Math.cos(Math.min(Math.PI, halfWide * 1.5 + 0.05));
}
/** Each change of level is blended over this share of its distance, and the far edge fades out over it. */
const BAND = 0.25;
/** Plants are dealt into both levels this far either side of a blend, so the blend is never cut short
 *  between one dealing out and the next (every 3 m moved, or 6 m at a car's speed). */
const SLACK = 6;
/** Nearer in, a crown's leaves are seen speck by speck, and the dark specks make it look darker
 *  than its picture, which is smooth; further off they blur together and the two match. So nearer
 *  than DIM_TO a picture is darkened, by up to NEAR_DIM, to look like the crown it stands in for. */
const NEAR_DIM = 0.85, DIM_FROM = 40, DIM_TO = 140;
/** The flat pictures are drawn from this many sides of each plant, and the nearest two blended. */
const SIDES = 8;
/** (HD) Trees get more lifelike shapes: three shapes of broadleaf rather than two, each tree leaning
 *  a little its own way, crowns of more and smaller lumps, boughs, drooping conifer tiers. */
const SHAPED = hdPart("shape");
const BROAD = SHAPED ? 3 : 2, CONE = BROAD, SHRUB_CELL = BROAD + 1;
const KINDS = BROAD + 2;   // the broadleaf trees, a conifer, a shrub

// Which share of a 4 x 4 dither each part of a plant keeps, at its distance: the parts' shares add up
// to the whole, so a plant crossing from one level to the next stipples across without a gap or a
// doubled pixel, and the flat pictures stipple away at the far edge instead of vanishing at once.
const FADE_HEAD = `uniform vec2 uEye; uniform vec3 uTo; varying vec2 vKeep;
  vec2 keepFor(vec3 at, float part) {
    float d = distance(at.xz, uEye);
    float w0 = 1.0 - smoothstep(uTo.x * ${1 - BAND}, uTo.x, d), w2 = smoothstep(uTo.y * ${1 - BAND}, uTo.y, d);
    float out_ = 1.0 - smoothstep(uTo.z * ${1 - BAND}, uTo.z, d);
    return part < 0.5 ? vec2(0.0, w0) : part < 1.5 ? vec2(w0, 1.0 - w2) : part < 2.5 ? vec2(1.0 - w2, 1.0 - w2 + w2 * out_) : vec2(0.0, 1.0 - w2);
  }
`;
const FADE_FRAG = `varying vec2 vKeep;
  float ditherAt(vec2 p) {
    ivec2 i = ivec2(mod(p, 4.0));
    const float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
    return (m[i.x + i.y * 4] + 0.5) / 16.0;
  }
`;
const FADE_TEST = `{ float dz = ditherAt(gl_FragCoord.xy); if (dz < vKeep.x || dz >= vKeep.y) discard; }`;
/** Parts of a plant, for keepFor: the close crown, the middle one, the flat picture, the trunk. */
const PART = { near: 0, mid: 1, flat: 2, trunk: 3 };

function vegetationKit(look: Region["trees"]): VegetationKit {
  const time = { value: 0 };
  const eye = new THREE.Vector2(), to = [new THREE.Vector3(), new THREE.Vector3()];
  const fading = (shader: THREE.WebGLProgramParametersWithUniforms, kind: number, part: number) => {
    shader.uniforms.uEye = { value: eye };
    shader.uniforms.uTo = { value: to[kind] };
    shader.uniforms.uPart = { value: part };
    shader.vertexShader = FADE_HEAD + "uniform float uPart;\n" + shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vKeep = keepFor((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, uPart);
      #else
        vKeep = vec2(0.0, 2.0);
      #endif`);
    shader.fragmentShader = FADE_FRAG + shader.fragmentShader;
  };
  const foliage = TX.foliage();
  // (half the leaves' average colour, as light: the least a leaf at a crown's outline is lit)
  const leafMean = hdPart("grain") ? `vec3(${meanOf(foliage.image as HTMLCanvasElement).map((v) => (v * 0.5).toFixed(4)).join(", ")})` : "";
  const leafMat = (kind: number, part: number) => {
    const m = new THREE.MeshLambertMaterial({ map: foliage, alphaTest: 0.5, side: THREE.DoubleSide, vertexColors: true });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      fading(shader, kind, part);
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 iPos = instanceMatrix[3].xyz;
        #else
          vec3 iPos = vec3(0.0);
        #endif
        float ph = uTime * 1.1 + iPos.x * 0.21 + iPos.z * 0.17;
        float sway = position.y * 0.014;
        transformed.x += sway * (sin(ph) + 0.4 * sin(ph * 2.3 + 1.0));
        transformed.z += sway * (0.6 * cos(ph * 0.8) + 0.3 * sin(ph * 3.1));
        // leaf flutter: depends only on the vertex position, so lumps don't split apart
        transformed += 0.025 * vec3(sin(uTime * 5.0 + position.x * 7.0 + position.z * 3.0), 0.0, cos(uTime * 4.3 + position.y * 6.0));`);
      // Far off, mipmapped alpha fades and cut-out crowns would thin to nothing: ease the cut-off
      // with distance. Insides seen through the gaps are in shadow.
      shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `${FADE_TEST}
        float aCut = mix(alphaTest, 0.12, smoothstep(18.0, 80.0, length(vViewPosition)));
        if (diffuseColor.a < aCut) discard;${hdPart("grain") ? `
        // (HD) the crown's lumps fray at their outline into leaves and gaps, so the blob's
        // polygon edge doesn't show; near only, as further off it would only shimmer, and less as
        // it goes. What shows through is the crown's inside, in its own shadow: from the middle
        // distance on it's lifted towards sunlit leaf, so a frayed edge reads as leaves against the
        // sky rather than a dark ragged halo. (Close up the dark inside gives the crown its depth.)
        float hdBack = 0.0;
        {
          vec3 fn = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          float rim = 1.0 - abs(dot(fn, normalize(vViewPosition))), d = length(vViewPosition);
          float fray = smoothstep(${SHAPED ? "0.35" : "0.45"}, 0.9, rim) * (1.0 - smoothstep(15.0, 40.0, d)) * mix(${SHAPED ? "0.85" : "0.7"}, 0.45, smoothstep(${SHAPED ? "5.0" : "8.0"}, 30.0, d));
          if (hdNoise(vHdWorld * 6.0) * 0.7 + hdNoise(vHdWorld * 1.7) * 0.3 < fray) discard;
          if (!gl_FrontFacing) hdBack = smoothstep(6.0, 20.0, d) * (1.0 - smoothstep(50.0, 70.0, d));
          // (and the undersides of a conifer's tiers, seen edge on at its outline)
          hdBack = max(hdBack, smoothstep(0.55, 0.9, rim) * (1.0 - smoothstep(40.0, 55.0, d)));
        }
        if (!gl_FrontFacing) diffuseColor.rgb *= mix(0.55, 0.9, hdBack);
        // (the darkest leaves underneath too, which would show black there)
        diffuseColor.rgb = mix(diffuseColor.rgb, max(diffuseColor.rgb, vColor * ${leafMean}), hdBack);` : `
        if (!gl_FrontFacing) diffuseColor.rgb *= 0.55;`}`);
      // (and close to, the undersides of a conifer's tiers, which otherwise go near black in their
      // own shadow, take at least some light round them: a dim green, darker the further in)
      if (hdPart("grain")) shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
        `outgoingLight = mix(outgoingLight, max(outgoingLight, diffuseColor.rgb * 0.75), hdBack);
        if (!gl_FrontFacing) outgoingLight = max(outgoingLight, vColor * ${leafMean} * 0.7 * (1.0 - smoothstep(25.0, 40.0, length(vViewPosition))));
        #include <opaque_fragment>`);
    };
    m.customProgramCacheKey = () => "treeLeaves";
    return m;
  };
  const leaf = [[leafMat(0, PART.near), leafMat(0, PART.mid)], [leafMat(1, PART.near), leafMat(1, PART.mid)]];
  const barkTex = TX.bark();
  const barkMat = (part: number) => {
    const m = new THREE.MeshLambertMaterial({ color: hdPart("photo") ? "#a89a8a" : "#8a7560", map: barkTex });
    m.onBeforeCompile = (shader) => {
      fading(shader, 0, part);
      shader.fragmentShader = shader.fragmentShader.replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        ${FADE_TEST}`);
    };
    m.customProgramCacheKey = () => "treeBark";
    return m;
  };
  // (with close trunks of their own, the plain ones only fill the middle distance)
  const bark = barkMat(SHAPED ? PART.mid : PART.trunk), barkNear = SHAPED ? barkMat(PART.near) : null;
  const geo = {
    trunk: SHAPED ? shapedTrunk(false) : trunkGeo(),
    trunkNear: SHAPED ? shapedTrunk(true) : null,
    broad: LODS.map((l) => SHAPED ? SHAPES.map((_, k) => shapedCrown(l, k)) : [broadleafCrown(l, 3), broadleafCrown(l, 17)]),
    cone: LODS.map((l) => SHAPED ? shapedConifer(l) : coniferCrown(l)),
    shrub: LODS.map((l) => shrubGeo(l)),
  };
  // The flat pictures: each quad stands upright on its plant's foot and turns round to face the
  // camera, sized by the plant's own scale (textures.ts SPRITE_FRAMES), its top swaying as the
  // crowns do. It shows the plant's own close crown as seen from the side you're on (SIDES
  // pictures round it, the nearest two blended), so its shape and colour carry on from the 3D one.
  // Each pixel is lit by the way the crown's surface faced there (a second sheet of the same
  // pictures), so the sunlit tops and shaded sides match the 3D crown's and it doesn't darken.
  const { map: sprites, normals: spriteNormals } = plantPictures(geo, leaf[0][0], bark);
  // (the photographs come in after the pictures are first drawn: drawn again from them then)
  // (a plant at a time, a task each, so as not to hold the page up)
  if (hdPart("photo")) Promise.all([photoReady(foliage), photoReady(barkTex)]).then(() => {
    const steps = plantPicturesBySteps(geo, leaf[0][0], bark);
    const step = hdTimed("tree pictures", () => {
      const s = steps.next();
      if (!s.done) { setTimeout(step); return; }
      sprites.dispose(); sprites.image = s.value.map.image; sprites.needsUpdate = true;
      spriteNormals.dispose(); spriteNormals.image = s.value.normals.image; spriteNormals.needsUpdate = true;
    });
    step();
  });
  const [tw, th, tb] = TX.SPRITE_FRAMES.tree, [sw, sh, sb] = TX.SPRITE_FRAMES.shrub;
  const f = (v: number) => v.toFixed(3);
  const flatMat = (kind: number) => {
    const m = new THREE.MeshLambertMaterial({ map: sprites, alphaTest: 0.5 });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.uniforms.uFacing = { value: spriteNormals };
      fading(shader, kind, PART.flat);
      shader.vertexShader = `uniform float uTime;
        attribute float aCell;
        varying vec2 vUvA, vUvB; varying float vSideMix;
        varying vec3 vBbRight, vBbToCam;
        vec3 bbWorld, bbToCam;
        void bbSetup() {
          vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz), sz = length(instanceMatrix[2].xyz);
          vec3 ax = instanceMatrix[0].xyz / sx, az = instanceMatrix[2].xyz / sz;
          vec3 frame = aCell < ${BROAD}.5 ? vec3(${f(tw)}, ${f(th)}, ${f(tb)}) : vec3(${f(sw)}, ${f(sh)}, ${f(sb)});
          vec3 t = cameraPosition - c; t.y = 0.0;
          bbToCam = length(t) > 0.001 ? normalize(t) : vec3(0.0, 0.0, 1.0);
          vec3 right = cross(vec3(0.0, 1.0, 0.0), bbToCam);
          vBbRight = right; vBbToCam = bbToCam;
          // the plant is wider one way than the other: as wide as it is across your view
          float wide = length(vec2(sx * dot(right, ax), sz * dot(right, az)));
          float ph = uTime * 1.1 + c.x * 0.21 + c.z * 0.17, sway = position.y * position.y * 0.1 * sy;
          bbWorld = c + right * (position.x * frame.x * wide) + vec3(0.0, (position.y * frame.y + frame.z) * sy, 0.0)
            + vec3(sin(ph) + 0.4 * sin(ph * 2.3 + 1.0), 0.0, 0.6 * cos(ph * 0.8)) * sway;
          // which side of the plant you're on, in the plant's own turn
          float side = fract(atan(dot(bbToCam, ax), dot(bbToCam, az)) / 6.2831853) * ${SIDES}.0;
          float s0 = floor(side), s1 = mod(s0 + 1.0, ${SIDES}.0);
          vSideMix = side - s0;
          float row = (${KINDS - 1}.0 - aCell + uv.y) / ${KINDS}.0;
          vUvA = vec2((s0 + uv.x) / ${SIDES}.0, row);
          vUvB = vec2((s1 + uv.x) / ${SIDES}.0, row);
        }
        ` + shader.vertexShader
        .replace("void main() {", "void main() {\n  bbSetup();")
        .replace("#include <defaultnormal_vertex>", `#include <defaultnormal_vertex>
          transformedNormal = normalize(mat3(viewMatrix) * normalize(bbToCam + vec3(0.0, 0.9, 0.0)));`)
        .replace("#include <project_vertex>", `vec4 mvPosition = viewMatrix * vec4(bbWorld, 1.0);
          gl_Position = projectionMatrix * mvPosition;`)
        .replace("#include <worldpos_vertex>", `#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
            vec4 worldPosition = vec4(bbWorld, 1.0);
          #endif`);
      // the two sides' pictures mixed, outline and all, so turning round a plant morphs it
      shader.fragmentShader = "uniform sampler2D uFacing; varying vec2 vUvA, vUvB; varying float vSideMix; varying vec3 vBbRight, vBbToCam;\n" + shader.fragmentShader
        .replace("#include <map_fragment>", `diffuseColor *= mix(texture2D(map, vUvA), texture2D(map, vUvB), vSideMix);
          diffuseColor.rgb *= mix(${NEAR_DIM}, 1.0, smoothstep(${f(DIM_FROM)}, ${f(DIM_TO)}, length(vViewPosition)));`)
        .replace("#include <lights_lambert_fragment>", `{
            vec3 fn = mix(texture2D(uFacing, vUvA).xyz, texture2D(uFacing, vUvB).xyz, vSideMix) * 2.0 - 1.0;
            normal = normalize(mat3(viewMatrix) * (vBbRight * fn.x + vec3(0.0, fn.y, 0.0) + vBbToCam * fn.z));
          }
          #include <lights_lambert_fragment>`)
        // (as the crowns: far off, mipmapped alpha fades, so ease the cut-off with distance)
        .replace("#include <alphatest_fragment>", `${FADE_TEST}
          if (diffuseColor.a < mix(alphaTest, 0.15, smoothstep(40.0, 300.0, length(vViewPosition)))) discard;`);
    };
    m.customProgramCacheKey = () => "treeSprites";
    return m;
  };
  return { time, look, leaf, bark, barkNear, flat: [flatMat(0), flatMat(1)], eye, to, geo };
}

/**
 * The flat pictures, drawn once from the close crowns themselves: each kind of plant (row) from
 * SIDES sides round it (columns), unlit, so the flat material lights it as the crowns are lit. Drawn
 * from far off, as the crowns' leaves look then, and coarsened to the game's retro look. normals is
 * a second sheet laid out the same, of which way the crown's surface faces at each pixel (across,
 * up, towards you), for the flat material to light it by.
 */
function plantPictures(geo: VegetationKit["geo"], leaf: THREE.Material, bark: THREE.Material) {
  const steps = plantPicturesBySteps(geo, leaf, bark);
  for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/** The same, a plant at a time, handing the renderer back between (each next() draws one). */
function* plantPicturesBySteps(geo: VegetationKit["geo"], leaf: THREE.Material, bark: THREE.Material): Generator<void, { map: THREE.CanvasTexture; normals: THREE.DataTexture }> {
  const CW = 96, CH = 144, UP = 2, w = CW * UP, h = CH * UP;
  const [canvas, g] = TX.canvas(SIDES * CW, KINDS * CH);
  const img = g.createImageData(CW, CH);
  // Shrunk by averaging the light itself, not the stored values: averaging those darkens a speckled
  // crown by a sixth, and the far trees came out darker than the near ones.
  const toLight = new Float32Array(256).map((_, v) => Math.pow(v / 255, 2.2));
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, Math.PI));
  const own = pictureRenderer() ? null : new THREE.WebGLRenderer({ alpha: true });
  const r = pictureRenderer() ?? own!;
  const target = new THREE.WebGLRenderTarget(w, h), facing = new THREE.WebGLRenderTarget(w, h);
  target.texture.colorSpace = THREE.SRGBColorSpace;
  const facingMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  // (bare background faces you, so blurring at the edges doesn't tip the outline's lighting)
  const nw = SIDES * CW, nh = KINDS * CH, nsheet = new Uint8Array(nw * nh * 4).fill(255);
  for (let i = 0; i < nsheet.length; i += 4) nsheet[i] = nsheet[i + 1] = 128;
  let prevTarget: THREE.WebGLRenderTarget | null = null, prevAlpha = 1, prevScissorTest = false;
  const prevColour = new THREE.Color(), prevViewport = new THREE.Vector4(), prevScissor = new THREE.Vector4();
  const keep = () => {
    prevTarget = r.getRenderTarget(); r.getClearColor(prevColour); prevAlpha = r.getClearAlpha();
    r.getViewport(prevViewport); r.getScissor(prevScissor); prevScissorTest = r.getScissorTest();
    r.setRenderTarget(target);
    r.setScissorTest(false);
    r.setViewport(0, 0, w, h);
    r.setClearColor(0x000000, 0);
  };
  const giveBack = () => {
    r.setRenderTarget(prevTarget);
    r.setClearColor(prevColour, prevAlpha);
    r.setViewport(prevViewport);
    r.setScissor(prevScissor);
    r.setScissorTest(prevScissorTest);
  };
  const px = new Uint8Array(w * h * 4), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400);
  const plants: [THREE.BufferGeometry, number][] = [...geo.broad[0].map((g): [THREE.BufferGeometry, number] => [g, 1]), [geo.cone[0], 0.7], [geo.shrub[0], 0]];
  try {
    keep();
    for (let k = 0; k < plants.length; k++) {
      if (k) { giveBack(); yield; keep(); }
      const [crown, trunk] = plants[k];
      const [fw, fh, fb] = k < KINDS - 1 ? TX.SPRITE_FRAMES.tree : TX.SPRITE_FRAMES.shrub;
      scene.add(new THREE.Mesh(crown, leaf));
      if (trunk) { const t = new THREE.Mesh(geo.trunkNear ?? geo.trunk, bark); t.scale.y = trunk; scene.add(t); }
      Object.assign(cam, { left: -fw / 2, right: fw / 2, top: fh / 2, bottom: -fh / 2 });
      cam.updateProjectionMatrix();
      for (let side = 0; side < SIDES; side++) {
        const a = (side / SIDES) * Math.PI * 2;
        // far enough off that the leaves are drawn as thick as the far crowns'
        cam.position.set(Math.sin(a) * 150, fb + fh / 2, Math.cos(a) * 150);
        cam.lookAt(0, fb + fh / 2, 0);
        r.clear();
        r.render(scene, cam);
        r.readRenderTargetPixels(target, 0, 0, w, h, px);
        for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
          let r0 = 0, g0 = 0, b0 = 0, a0 = 0;
          for (let dy = 0; dy < UP; dy++) for (let dx = 0; dx < UP; dx++) {
            // (the GPU's rows run bottom up)
            const i = ((h - 1 - (y * UP + dy)) * w + x * UP + dx) * 4, a = px[i + 3] / 255;
            r0 += toLight[px[i]] * a; g0 += toLight[px[i + 1]] * a; b0 += toLight[px[i + 2]] * a; a0 += a;
          }
          const o = (y * CW + x) * 4, back = (v: number) => a0 ? Math.round(255 * Math.min(1, Math.pow(v / a0, 1 / 2.2))) : 0;
          img.data[o] = back(r0); img.data[o + 1] = back(g0); img.data[o + 2] = back(b0); img.data[o + 3] = Math.round(255 * a0 / (UP * UP));
        }
        g.putImageData(img, side * CW, k * CH);
        scene.overrideMaterial = facingMat;
        r.setRenderTarget(facing);
        r.clear();
        r.render(scene, cam);
        r.readRenderTargetPixels(facing, 0, 0, w, h, px);
        scene.overrideMaterial = null;
        r.setRenderTarget(target);
        // shrunk to the colour picture's size; rows bottom up, as the texture wants them
        for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
          const sum = [0, 0, 0];
          let n = 0;
          for (let dy = 0; dy < UP; dy++) for (let dx = 0; dx < UP; dx++) {
            const i = ((y * UP + dy) * w + x * UP + dx) * 4;
            if (px[i + 3] < 128) continue;
            sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2]; n++;
          }
          if (!n) continue;
          const o = (((KINDS - 1 - k) * CH + y) * nw + side * CW + x) * 4;
          for (let c = 0; c < 3; c++) nsheet[o + c] = Math.round(sum[c] / n);
        }
      }
      for (const m of scene.children.filter((o) => o instanceof THREE.Mesh)) scene.remove(m);
    }
  } finally {
    giveBack();
    target.dispose();
    facing.dispose();
    facingMat.dispose();
    if (own) { own.dispose(); own.forceContextLoss(); }
  }
  const t = TX.pixelTex(canvas, SIDES * CW, KINDS * CH, 18, 53, true);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;   // (so one picture doesn't bleed into the next)
  const normals = new THREE.DataTexture(nsheet, nw, nh);
  normals.generateMipmaps = true;
  normals.minFilter = THREE.LinearMipmapLinearFilter;
  normals.magFilter = THREE.NearestFilter;
  normals.needsUpdate = true;
  return { map: t, normals };
}

/** (HD) Which broadleaf shape a tree at (x, y) of size s takes: small trees are mostly garden trees. */
function shapeFor(x: number, y: number, s: number) {
  const h = hash(Math.round(x * 3.7 - y * 5.3) + 911);
  return s < 0.75 ? (h < 0.55 ? 2 : h < 0.8 ? 0 : 1) : (h < 0.45 ? 0 : h < 0.82 ? 1 : 2);
}
/** (HD) Lean a tree's matrix a few degrees its own way, sheared from the foot so the base stays put. */
const shear = new THREE.Matrix4(), foot = new THREE.Vector3();
function lean(m: THREE.Matrix4, x: number, y: number) {
  const kx = (hash(Math.round(x * 17 + y * 3) + 5) - 0.5) * 0.12, kz = (hash(Math.round(x * 2 - y * 19) + 77) - 0.5) * 0.12;
  foot.setFromMatrixPosition(m);
  m.setPosition(0, 0, 0);
  m.premultiply(shear.set(1, kx, 0, 0, 0, 1, 0, 0, 0, kz, 1, 0, 0, 0, 0, 1));
  m.setPosition(foot);
}

/**
 * Builds the trees (x, y, ground, size[, 1 in a wood | 0, lift]) and shrubs (x, y, ground, height)
 * into the scene (or any group in it). A lifted tree's crown is raised on a taller trunk, that many
 * times as tall (tools/clearance.py, clear of a street under it). Z0 turns ground heights into scene
 * heights. look: the map's trees (region.ts). Given a kit from another Vegetation, it shares its
 * materials, models and look, and that one keeps the wind's time. woodTop(x, y): how high the middle
 * of the woods' canopy is over the ground there (world.ts), 0 where there's none.
 */
export function buildVegetation(scene: THREE.Object3D, trees: number[][], shrubs: number[][], Z0: number, look: Region["trees"], shared?: VegetationKit,
  woodTop?: (x: number, y: number) => number): Vegetation {
  const kit = shared ?? vegetationKit(look), { time, leaf, bark, barkNear, flat: flatMats, geo } = kit;
  const made: THREE.InstancedMesh[] = [], ownGeos: THREE.BufferGeometry[] = [];
  // tints over the leaf texture
  const tint = (c: number[]) => new THREE.Color(c[0], c[1], c[2]);
  const LEAF = kit.look.leaf.map(tint), CONIFER = tint(kit.look.conifer_leaf), SHRUB = kit.look.shrub.map(tint), CONIFERS = kit.look.conifer;

  const chunks: Chunk[] = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const SIZE = 200;   // metres a side of each patch (fewer, bigger patches are quicker to draw)
  const group = <T,>(list: T[], key: (t: T) => number[]) => {
    const m = new Map<string, T[]>();
    for (const t of list) { const [x, y] = key(t); const k = `${Math.floor(x / SIZE)},${Math.floor(y / SIZE)}`; (m.get(k) ?? m.set(k, []).get(k)!).push(t); }
    return m.values();
  };
  const instanced = (g: THREE.BufferGeometry, mat: THREE.Material, n: number) => {
    const m = new THREE.InstancedMesh(g, mat, Math.max(1, n));
    m.count = 0;
    m.setColorAt(0, new THREE.Color(1, 1, 1));
    m.castShadow = m.receiveShadow = true;
    made.push(m);
    return m;
  };
  /** Chunk of n plants, laid out by place(i) which sets m4 and returns [kind, colour]; meshes[lod][kind];
   *  cells: each kind's flat picture; trunk and tmat: the trunks, if they're trees, and where each goes. */
  const chunk = (n: number, meshes: THREE.InstancedMesh[][], shadeGeo: THREE.BufferGeometry[], cells: number[], to: number[], place: (i: number) => [number, THREE.Color],
    trunk: THREE.InstancedMesh | null = null, tmat: Float32Array | null = null, trunkNear: THREE.InstancedMesh | null = null) => {
    // the pictures: one quad, drawn once for each plant far enough off, with which picture it is
    const fg = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n)), 1);
    fg.setAttribute("aCell", cell);
    ownGeos.push(fg);
    const flat = instanced(fg, flatMats[cells[0] === SHRUB_CELL ? 1 : 0], n);
    flat.castShadow = false;
    // the far ones' shadows: plain blobs (and trunks), only in the sun's shadows
    const shadowOnly = (g: THREE.BufferGeometry, m: THREE.Material) => {
      const s = instanced(g, m, n);
      s.receiveShadow = false;
      s.layers.set(SHADOW_ONLY);
      return s;
    };
    const shade = shadeGeo.map((g, k) => shadowOnly(g, meshes[1][k].material as THREE.Material)), shadeTrunk = trunk ? shadowOnly(trunk.geometry, bark) : null;
    const all = [...(trunk ? [trunk] : []), ...(trunkNear ? [trunkNear] : []), ...meshes.flat(), flat, ...shade, ...(shadeTrunk ? [shadeTrunk] : [])];
    const holder = new THREE.Group();
    for (const m of all) holder.add(m);
    scene.add(holder);
    const ch: Chunk = { x: 0, z: 0, r: 0, meshes, to, trunk, tmat, trunkNear, shade, shadeTrunk, flat, cell, cells, holder, range: to[to.length - 1], ix: new Float32Array(n), iz: new Float32Array(n), kind: new Int8Array(n),
      mat: new Float32Array(n * 16), col: new Float32Array(n * 3), sx: Infinity, sz: Infinity, allFar: false };
    const box = new THREE.Box3();
    for (let i = 0; i < n; i++) {
      const [k, c] = place(i);
      ch.kind[i] = k;
      m4.toArray(ch.mat, i * 16);
      c.toArray(ch.col, i * 3);
      ch.ix[i] = m4.elements[12]; ch.iz[i] = m4.elements[14];
      box.expandByPoint(ps.set(m4.elements[12], m4.elements[13], m4.elements[14]));
    }
    // the bounds of every plant in the chunk, padded for the biggest crowns, serve every mesh
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    sphere.radius += 25;
    for (const m of all) m.boundingSphere = sphere.clone();
    ch.x = sphere.center.x; ch.z = sphere.center.z; ch.r = sphere.radius - 25;
    chunks.push(ch);
  };
  const copy = (m: THREE.InstancedMesh, n: number, mat: Float32Array, i: number, col?: Float32Array) => {
    (m.instanceMatrix.array as Float32Array).set(mat.subarray(i * 16, i * 16 + 16), n * 16);
    if (col) (m.instanceColor!.array as Float32Array).set(col.subarray(i * 3, i * 3 + 3), n * 3);
  };
  /** Deal each plant in a chunk into the mesh for its distance from the player: a 3D crown and its
   *  trunk near by, a flat picture further off. Near a change of level it goes in both, and the
   *  shaders blend between them (FADE_HEAD). (Trees in a wood are trunks only, near by: further
   *  off the wood's canopy stands for them.) */
  const sort = (ch: Chunk, px: number, pz: number) => {
    for (const lod of ch.meshes) for (const m of lod) m.count = 0;
    ch.flat.count = 0;
    if (ch.trunk) ch.trunk.count = 0;
    if (ch.trunkNear) ch.trunkNear.count = 0;
    for (const m of ch.shade) m.count = 0;
    if (ch.shadeTrunk) ch.shadeTrunk.count = 0;
    const shadows = FLAT_ALL ? 0 : shadowReach();
    const [z0, z1] = levels(ch.to), keep = lens;
    lens = 1;
    const [p0, p1] = levels(ch.to);
    lens = keep;
    const cell = ch.cell.array as Float32Array;
    for (let i = 0; i < ch.kind.length; i++) {
      const k = ch.kind[i];
      const dx = ch.ix[i] - px, dz = ch.iz[i] - pz, d = Math.hypot(dx, dz);
      // zoomed in, only the plants in view are drawn as well as they look big; the rest, out of
      // sight, are dealt as usual, and the shaders (set for the zoom) leave them out altogether
      const inView = lens === 1 || (dx * lensDir[0] + dz * lensDir[1]) >= lensCos[0] * d;
      const t0 = inView ? z0 : p0, t1 = inView ? z1 : p1;
      const near = d < t0 + SLACK, mid = d >= t0 * (1 - BAND) - SLACK && d < t1 + SLACK, far = d >= t1 * (1 - BAND) - SLACK;
      if (k >= 0) {
        if (near) { const m = ch.meshes[0][k]; copy(m, m.count++, ch.mat, i, ch.col); }
        if (mid) { const m = ch.meshes[1][k]; copy(m, m.count++, ch.mat, i, ch.col); }
        if (far) {
          const n = ch.flat.count++;
          copy(ch.flat, n, ch.mat, i, ch.col);
          cell[n] = ch.cells[k];
        }
      }
      if (ch.trunkNear) {
        if (near) copy(ch.trunkNear, ch.trunkNear.count++, ch.tmat!, i);
        if (mid) copy(ch.trunk!, ch.trunk!.count++, ch.tmat!, i);
      } else if (ch.trunk && d < t1 + SLACK) copy(ch.trunk, ch.trunk.count++, ch.tmat!, i);
      // past the crowns, within the shadows' reach, a stand-in for its shadow
      if (far && !mid && d < shadows) {
        const s = k >= 0 ? ch.shade[k] : undefined;
        if (s) copy(s, s.count++, ch.mat, i);
        if (ch.shadeTrunk) copy(ch.shadeTrunk, ch.shadeTrunk.count++, ch.tmat!, i);
      }
    }
    for (const m of [...ch.meshes.flat(), ch.flat, ...(ch.trunk ? [ch.trunk] : []), ...(ch.trunkNear ? [ch.trunkNear] : []), ...ch.shade, ...(ch.shadeTrunk ? [ch.shadeTrunk] : [])]) {
      show(m, m.count > 0);
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    ch.cell.needsUpdate = true;
    ch.sx = px; ch.sz = pz;
  };

  let seq = 0;
  for (const list of group(trees, (t) => t)) {
    // trees inside woods are trunks only, the wood canopy drawn as one surface over them; where it's
    // been opened (over a tunnel's mouth, a cutting's banks, the canal) a tree has its own crown
    const canopy = list.map((t) => (t[4] === 1 ? woodTop?.(t[0], t[1]) ?? Infinity : 0));
    const kind = list.map((t, i) => (canopy[i] > 0 ? -1 : hash(seq++ * 31) < CONIFERS ? CONE : SHAPED ? shapeFor(t[0], t[1], t[3]) : hash(seq * 7 + 3) < 0.5 ? 0 : 1));
    const count = (k: number) => kind.filter((v) => v === k).length;
    const trunks = instanced(geo.trunk, bark, list.length), tmat = new Float32Array(list.length * 16);
    const nearTrunks = geo.trunkNear ? instanced(geo.trunkNear, barkNear!, list.length) : null;
    const meshes = DRAWN.map((l) => [...geo.broad[l], geo.cone[l]].map((g, k) => instanced(g, leaf[0][l], count(k))));
    list.forEach(([x, y, z, s, , lift = 1], i) => {
      const r = hash(Math.round(x * 13 + y * 7));
      q.setFromAxisAngle(up, r * 6.28);
      // conifers have short, hidden trunks; wood trunks reach up into the canopy, their limbs
      // ending inside it however low it is there, not up through its top
      let tall = s * (kind[i] === CONE ? 0.7 : 1) * lift, wide = s;
      if (kind[i] === -1 && canopy[i] < Infinity) { tall = Math.min(tall, canopy[i] / TRUNK_TOP); wide = Math.min(s, tall * 2); }
      // (a conifer's boughs are kept in close under its tiers)
      if (SHAPED && kind[i] === CONE) wide *= 0.55;
      m4.compose(ps.set(x, z - Z0 - 0.1, -y), q, sc.set(wide, tall, wide));
      if (SHAPED && kind[i] >= 0) lean(m4, x, y);
      m4.toArray(tmat, i * 16);
    });
    chunk(list.length, meshes, [...geo.broad[2], geo.cone[2]], [...geo.broad[2].keys(), CONE], TREE_TO, (i) => {
      const [x, y, z, s, , lift = 1] = list[i], k = kind[i];
      const r = hash(Math.round(x * 13 + y * 7)), r2 = hash(Math.round(x * 5 - y * 11));
      q.setFromAxisAngle(up, r * 6.28);
      m4.compose(ps.set(x, z - Z0 - 0.1, -y), q, sc.set(s * (0.88 + r2 * 0.24), s * lift * (0.9 + r * 0.2), s * (1.1 - r2 * 0.22)));
      if (SHAPED && k >= 0) lean(m4, x, y);
      return [k, k === CONE ? CONIFER : LEAF[Math.floor(r2 * LEAF.length)]];
    }, trunks, tmat, nearTrunks);
  }

  for (const list of group(shrubs, (s) => s)) {
    const meshes = DRAWN.map((l) => [instanced(geo.shrub[l], leaf[1][l], list.length)]);
    chunk(list.length, meshes, [geo.shrub[2]], [SHRUB_CELL], SHRUB_TO, (k) => {
      const [x, y, z, h] = list[k];
      const r = hash(Math.round(x * 13 + y * 7));
      q.setFromAxisAngle(up, r * 6.28);
      m4.compose(ps.set(x, z - Z0 - 0.05, -y), q, sc.set(h * (0.9 + r * 0.35), h * 0.95, h * (1.05 - r * 0.25)));
      return [0, SHRUB[Math.floor(hash(k + Math.round(x)) * SHRUB.length)]];
    });
  }

  let wait = 0, dealtLens = lens;
  const dealtDir = [lensDir[0], lensDir[1]];
  return {
    time, kit,
    dispose() {
      for (const m of made) { show(m, true); m.removeFromParent(); m.dispose(); }
      for (const ch of chunks) { show(ch.holder, true); ch.holder.removeFromParent(); }
      for (const g of ownGeos) g.dispose();
      chunks.length = 0;
    },
    update(px, pz, dt) {
      if (!shared) time.value += dt;
      kit.eye.set(px, pz);
      kit.to[0].set(...levels(TREE_TO), TREE_TO[2]);
      kit.to[1].set(...levels(SHRUB_TO), SHRUB_TO[2]);
      // zooming in or out deals every chunk afresh, straight away
      // (and so does turning while zoomed, as which plants are in view changes)
      const lensMoved = Math.abs(lens - dealtLens) > 0.05 * dealtLens
        || (lens > 1 && dealtDir[0] * lensDir[0] + dealtDir[1] * lensDir[1] < Math.cos(0.3 * Math.acos(lensCos[0])));
      wait -= dt;
      if (wait > 0 && !lensMoved) return;
      wait = 0.2;
      if (lensMoved) { dealtLens = lens; dealtDir[0] = lensDir[0]; dealtDir[1] = lensDir[1]; for (const ch of chunks) ch.sx = Infinity; }
      for (const ch of chunks) {
        const d = Math.hypot(ch.x - px, ch.z - pz) - ch.r;
        const inRange = d < ch.to[ch.to.length - 1];   // (the trees' reach can change: view.ts)
        show(ch.holder, inRange);
        if (!inRange) { ch.sx = Infinity; continue; }
        // a chunk wholly in the far band only needs dealing out once; nearer ones as the player moves
        if (d > levels(ch.to)[1] + 3 * SLACK) {
          if (!ch.allFar || ch.sx === Infinity) sort(ch, px, pz);
          ch.allFar = true;
        } else if (ch.allFar || Math.hypot(px - ch.sx, pz - ch.sz) > 3) {
          ch.allFar = false;
          sort(ch, px, pz);
        }
      }
    },
  };
}
