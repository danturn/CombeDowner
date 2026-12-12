// Bakes the HD trial's photo textures (?hd=1), so the game loads finished pictures instead of
// working them out from raw photographs while you wait. Run it by hand after changing a recipe
// (the PhotoOpts given to photo() in web/src/textures.ts, or anything in web/src/hdbake.ts or the
// drawings a recipe takes its colour from), or after adding a photograph to tools/hd-src/:
//
//   node tools/quiet.mjs -- node tools/hd_bake.mjs            (from the repository's root)
//
// It serves web/ with Vite, opens web/src/hdbake.ts in a muted headless Chrome, so the pictures
// come from the game's own textures and the one copy of the processing, and takes each finished
// picture's pixels as worked out. Then it writes them to web/public/hd/ as WebP: <id>.webp, the
// colour, whose alpha (254 for photograph, 0 where leaves are cut out) is kept losslessly, and
// <id>_n.webp, its normal map. Every file is read back, by sharp and by Chrome, to check the
// alpha came through exactly. Files there it didn't make are removed.
//
// Options: --q 82 (colour quality), --nq 88 (normal map quality). A new texture with a photograph
// needs adding to makeAll() in hdbake.ts, or the game will find no picture for it.
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { MUTED_ARGS, silence, silenceContext, silenceNote } from "./quiet-guard.mjs";

const ROOT = new URL("../", import.meta.url).pathname, WEB = ROOT + "web/", SRC = ROOT + "tools/hd-src/", OUT = WEB + "public/hd/";
const req = createRequire(WEB + "package.json");
const { chromium } = req("playwright");
const sharp = req("sharp");
const { createServer } = await import(pathToFileURL(req.resolve("vite")).href);

const argv = process.argv.slice(2), opt = { q: "82", nq: "88" };
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) opt[argv[i].slice(2)] = argv[++i];

// (no config file: the game's would pack every map first, and the bake needs none of it)
const vite = await createServer({ configFile: false, root: WEB, logLevel: "error", server: { host: "127.0.0.1", port: 5190, strictPort: false, fs: { allow: [ROOT] } } });
await vite.listen();
const base = vite.resolvedUrls.local[0];

const browser = await chromium.launch({ headless: true, channel: "chrome", args: [...MUTED_ARGS, "--use-angle=metal", "--enable-gpu"] });
const context = await browser.newContext();
await silenceContext(context);
const page = await context.newPage();
await silence(page);
page.on("pageerror", (e) => console.error("page:", e.message));
page.on("console", (m) => { if (m.type() === "error") console.error("page:", m.text()); });
await page.route(`${base}__hdbake*`, (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><script type="module" src="/src/hdbake.ts"></script>` }));
await page.goto(`${base}__hdbake?hd=1&hdbake=1&src=${encodeURIComponent(`/@fs${SRC}`)}`);
await page.waitForFunction(() => window.__hdBake, null, { timeout: 60000 });
const list = await page.evaluate(() => window.__hdBake);

fs.mkdirSync(OUT, { recursive: true });
const made = new Set(), report = [];
const raw = async (i, size) => ({ data: Buffer.from(await page.evaluate((k) => window.__hdPixels(k), i), "base64"), size });
for (const p of list) {
  const col = await raw(p.colour, p.size), cut = new Set();
  for (let i = 3; i < col.data.length; i += 4) cut.add(col.data[i]);
  // (exact: keep the colour under what's cut out, which the leaves' mipmaps blend into their edges)
  const colFile = `${p.id}.webp`;
  await sharp(col.data, { raw: { width: col.size, height: col.size, channels: 4 } })
    .webp({ quality: +opt.q, alphaQuality: 100, smartSubsample: true, exact: true, effort: 6 }).toFile(OUT + colFile);
  made.add(colFile);
  const back = await sharp(OUT + colFile).ensureAlpha().raw().toBuffer();
  let alphaOk = back.length === col.data.length, err = 0;
  for (let i = 0; i < back.length && alphaOk; i += 4) {
    if (back[i + 3] !== col.data[i + 3]) alphaOk = false;
    for (let k = 0; k < 3; k++) err += Math.abs(back[i + k] - col.data[i + k]);
  }
  const row = { file: colFile, size: col.size, kB: Math.round(fs.statSync(OUT + colFile).size / 1024), alpha: [...cut].sort((a, b) => a - b).join("/"), alphaExact: alphaOk, meanErr: +(err / (back.length * 0.75)).toFixed(2) };
  report.push(row);
  if (p.normal >= 0) {
    const nor = await raw(p.normal, p.norSize), norFile = `${p.norId}_n.webp`;
    await sharp(nor.data, { raw: { width: nor.size, height: nor.size, channels: 4 } }).removeAlpha()
      .webp({ quality: +opt.nq, smartSubsample: true, effort: 6 }).toFile(OUT + norFile);
    made.add(norFile);
    // (how far the normals read back are turned from those baked, on average, in degrees)
    const nb = await sharp(OUT + norFile).removeAlpha().raw().toBuffer();
    let turn = 0;
    const v = (d, i) => { const x = d[i] / 127.5 - 1, y = d[i + 1] / 127.5 - 1, z = d[i + 2] / 127.5 - 1, l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
    for (let i = 0, j = 0; i < nor.data.length; i += 4, j += 3) { const a = v(nor.data, i), b = v(nb, j); turn += Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])); }
    report.push({ file: norFile, size: nor.size, kB: Math.round(fs.statSync(OUT + norFile).size / 1024), meanErr: +(turn / (nor.data.length / 4) * 180 / Math.PI).toFixed(2) });
  }
}
for (const f of fs.readdirSync(OUT)) if (!made.has(f)) fs.rmSync(OUT + f);

// what Chrome itself decodes, as the game does: the alpha values each colour file holds
const seen = await page.evaluate(async (files) => {
  const out = {};
  for (const f of files) {
    const b = await (await fetch(`/hd/${f}`)).blob();
    const img = await createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data, a = new Set();
    for (let i = 3; i < d.length; i += 4) a.add(d[i]);
    out[f] = [...a].sort((x, y) => x - y).join("/");
  }
  return out;
}, report.filter((r) => r.alpha).map((r) => r.file));
for (const r of report) if (r.alpha) { r.chrome = seen[r.file]; if (r.chrome !== r.alpha) r.alphaExact = false; }

console.table(report);
const total = fs.readdirSync(OUT).reduce((s, f) => s + fs.statSync(OUT + f).size, 0);
console.log(`${made.size} files, ${(total / 1048576).toFixed(2)} MB in ${path.relative(ROOT, OUT)}`);
console.log(await silenceNote(page));
const bad = report.filter((r) => r.alpha && !r.alphaExact);
await browser.close();
await vite.close();
if (bad.length) { console.error("alpha not kept exactly in:", bad.map((r) => r.file).join(", ")); process.exit(1); }
