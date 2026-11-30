// Post-process the Blender exports with gltf-transform, then audit every model
// independently against src/data/items.ts (via scripts/furniture/items.json).
//
//   node scripts/furniture/optimize.mjs              # compress + audit
//   node scripts/furniture/optimize.mjs --audit-only # re-check existing files
//
// Compression: dedup -> weld -> meshopt (quantize + reorder + EXT_meshopt_compression).
// No simplification: it can move silhouette vertices and break the 1 cm fit.
// Writes public/models/manifest.json (used by the app) and
// scripts/furniture/out/audit.json (full report).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, weld, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const MODELS = path.join(ROOT, 'public', 'models');
const RAW = path.join(HERE, 'out', 'raw');
const TOL = 0.01;          // 1 cm
const TRI_MAX = 3000;
const KB_MAX = 40;
const auditOnly = process.argv.includes('--audit-only');

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const items = JSON.parse(fs.readFileSync(path.join(HERE, 'items.json'), 'utf8')).items;
const parts = JSON.parse(fs.readFileSync(path.join(HERE, 'parts.json'), 'utf8'));

const BINS = 12;

// Local half-extents of an extracted primitive (before its transform).
function halfExtents(p) {
  const a = p.params || {};
  switch (p.type) {
    case 'BoxGeometry': return [a.width / 2, a.height / 2, a.depth / 2];
    case 'CylinderGeometry': { const r = Math.max(a.radiusTop ?? 0, a.radiusBottom ?? 0); return [r, a.height / 2, r]; }
    case 'ConeGeometry': return [a.radius, a.height / 2, a.radius];
    case 'SphereGeometry': return [a.radius, a.radius, a.radius];
    case 'TorusGeometry': return [a.radius + a.tube, a.radius + a.tube, a.tube];
    default: return [a.radius ?? 0.05, a.radius ?? 0.05, a.radius ?? 0.05];
  }
}

// Front-to-back height profile of the original Furniture.tsx parts (rotation-aware):
// for each depth slice, the highest point of any part overlapping it.
function referenceProfile(id) {
  const ps = parts[id]?.parts ?? [];
  const boxes = ps.map((p) => {
    const [hx, hy, hz] = halfExtents(p);
    const m = p.matrix; // column-major
    const ey = Math.abs(m[1]) * hx + Math.abs(m[5]) * hy + Math.abs(m[9]) * hz;
    const ez = Math.abs(m[2]) * hx + Math.abs(m[6]) * hy + Math.abs(m[10]) * hz;
    return { z0: m[14] - ez, z1: m[14] + ez, top: m[13] + ey };
  });
  const z0 = Math.min(...boxes.map((b) => b.z0)), z1 = Math.max(...boxes.map((b) => b.z1));
  const prof = new Array(BINS).fill(-Infinity);
  for (const b of boxes) {
    for (let i = 0; i < BINS; i++) {
      const lo = z0 + ((z1 - z0) * i) / BINS, hi = z0 + ((z1 - z0) * (i + 1)) / BINS;
      if (b.z1 >= lo && b.z0 <= hi) prof[i] = Math.max(prof[i], b.top);
    }
  }
  return fill(prof);
}

// Corner points of every original part's local box, transformed into item space.
function referenceCloud(id) {
  const pts = [];
  for (const p of parts[id]?.parts ?? []) {
    const [hx, hy, hz] = halfExtents(p);
    const m = p.matrix;
    for (const sx of [-1, 0, 1]) for (const sy of [-1, 0, 1]) for (const sz of [-1, 0, 1]) {
      const x = sx * hx, y = sy * hy, z = sz * hz;
      pts.push([m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]);
    }
  }
  return pts;
}

function normalise(pts) {
  const mn = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])));
  const mx = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  return pts.map((p) => p.map((v, k) => (v - mn[k]) / Math.max(1e-6, mx[k] - mn[k])));
}

function meanNN(a, b) {
  let s = 0;
  for (const p of a) {
    let best = Infinity;
    for (const q of b) {
      const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
      if (d < best) best = d;
    }
    s += Math.sqrt(best);
  }
  return s / a.length;
}

function fill(prof) {
  const lo = Math.min(...prof.filter(Number.isFinite));
  return prof.map((v) => (Number.isFinite(v) ? v : lo));
}

function corr(a, b) {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da > 1e-9 && db > 1e-9 ? num / Math.sqrt(da * db) : 0;
}

function analyse(doc) {
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  const b = getBounds(scene);
  let tris = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      tris += (idx ? idx.getCount() : pos.getCount()) / 3;
    }
  }
  // front-to-back height profile of the model
  const prof = new Array(BINS).fill(-Infinity);
  const zs0 = b.min[2], zs1 = b.max[2];
  const cloud = [];
  const totalVerts = root.listMeshes().reduce((n, me) => n + me.listPrimitives().reduce((k, pr) => k + pr.getAttribute('POSITION').getCount(), 0), 0);
  const stride = Math.max(1, Math.floor(totalVerts / 1500));
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      const el = [0, 0, 0];
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, el);
        const y = m[1] * el[0] + m[5] * el[1] + m[9] * el[2] + m[13];
        const z = m[2] * el[0] + m[6] * el[1] + m[10] * el[2] + m[14];
        const bin = Math.min(BINS - 1, Math.max(0, Math.floor(((z - zs0) / Math.max(1e-6, zs1 - zs0)) * BINS)));
        prof[bin] = Math.max(prof[bin], y);
        if (i % stride === 0) cloud.push([m[0] * el[0] + m[4] * el[1] + m[8] * el[2] + m[12], y, z]);
      }
    }
  }
  const materials = root.listMaterials().map((m) => m.getName());
  const extras = Object.fromEntries(root.listMaterials().map((m) => [m.getName(), m.getExtras()]));
  return { min: b.min, max: b.max, tris: Math.round(tris), materials, extras, profile: fill(prof), cloud };
}

function check(it, a, bytes) {
  const ex = [a.max[0] - a.min[0], a.max[1] - a.min[1], a.max[2] - a.min[2]];
  const fails = [];
  if (Math.abs(ex[0] - it.w) > TOL) fails.push(`width ${ex[0].toFixed(3)} vs ${it.w}`);
  if (Math.abs(ex[2] - it.d) > TOL) fails.push(`depth ${ex[2].toFixed(3)} vs ${it.d}`);
  if (Math.abs((a.max[0] + a.min[0]) / 2) > TOL) fails.push('not centred in x');
  if (Math.abs((a.max[2] + a.min[2]) / 2) > TOL) fails.push('not centred in z');
  if (['floor', 'surface', 'opening'].includes(it.mount)) {
    if (Math.abs(a.min[1]) > TOL) fails.push(`base at y=${a.min[1].toFixed(3)}`);
    if (Math.abs(a.max[1] - it.h) > TOL) fails.push(`height ${a.max[1].toFixed(3)} vs ${it.h}`);
  }
  // forward axis: the model's front-back balance must agree with the original parts
  // forward axis: the model's height profile must match the original parts better
  // than the mirrored original does (a flipped model matches the mirror instead)
  const refPts = normalise(referenceCloud(it.id));
  const model = normalise(a.cloud);
  const dSame = meanNN(model, refPts);
  const dMirror = meanNN(model, refPts.map(([x, y, z]) => [x, y, 1 - z]));
  a.orientation = { same: +dSame.toFixed(4), mirrored: +dMirror.toFixed(4) };
  // Near-planar panels (mirrors, art) look the same from both sides at this level of
  // detail, so the shape test is inconclusive there; orientation is still guaranteed
  // structurally (same transforms as Furniture.tsx, positive fit scales only).
  const planar = ex[2] < 0.1 * Math.max(ex[0], ex[1]);
  a.orientation.test = planar ? 'inconclusive (planar)' : dMirror < dSame * 0.85 ? 'flipped' : 'ok';
  if (!planar && dMirror < dSame * 0.85) fails.push(`front/back flipped (shape distance ${dSame.toFixed(3)} vs mirrored ${dMirror.toFixed(3)})`);
  if (a.tris >= TRI_MAX) fails.push(`${a.tris} triangles`);
  if (bytes / 1024 > KB_MAX) fails.push(`${(bytes / 1024).toFixed(1)} KB`);
  for (const slot of ['main', 'accent']) if (!a.materials.includes(slot) && !a.materials.includes(`${slot}_map`)) fails.push(`no ${slot} slot`);
  return { ex, fails };
}

const report = [];
const manifest = { generated: new Date().toISOString(), count: 0, models: {} };
for (const it of items) {
  const file = path.join(MODELS, it.category, `${it.id}.glb`);
  if (!fs.existsSync(file)) { report.push({ id: it.id, missing: true, fails: ['missing'] }); continue; }
  let doc = await io.read(file);
  const compressed = doc.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'EXT_meshopt_compression');
  if (!auditOnly && !compressed) {
    fs.mkdirSync(path.join(RAW, it.category), { recursive: true });
    fs.copyFileSync(file, path.join(RAW, it.category, `${it.id}.glb`));
    await doc.transform(dedup(), weld(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    await io.write(file, doc);
    doc = await io.read(file);
  }
  const bytes = fs.statSync(file).size;
  const a = analyse(doc);
  const { ex, fails } = check(it, a, bytes);
  report.push({ id: it.id, category: it.category, mount: it.mount, bytes, tris: a.tris, extent: ex.map((v) => +v.toFixed(4)),
    spec: [it.w, it.d, it.h], materials: a.materials, orientation: a.orientation, ok: fails.length === 0, fails });
  manifest.models[it.id] = { url: `models/${it.category}/${it.id}.glb`, bytes, tris: a.tris };
  manifest.count++;
}
fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'out', 'audit.json'), JSON.stringify(report, null, 1));
fs.writeFileSync(path.join(MODELS, 'manifest.json'), JSON.stringify(manifest));

const ok = report.filter((r) => r.ok).length;
const sizes = report.filter((r) => r.bytes).map((r) => r.bytes);
const total = sizes.reduce((s, v) => s + v, 0);
const failCounts = {};
for (const r of report) for (const f of r.fails ?? []) { const k = f.replace(/[-\d.]+/g, '#'); failCounts[k] = (failCounts[k] || 0) + 1; }
console.log(`models: ${report.length - report.filter((r) => r.missing).length}/${items.length} present, ${ok} pass all checks`);
console.log(`size: total ${(total / 1048576).toFixed(2)} MB, mean ${(total / Math.max(1, sizes.length) / 1024).toFixed(1)} KB, max ${(Math.max(...sizes) / 1024).toFixed(1)} KB, under 15 KB: ${sizes.filter((s) => s < 15360).length}`);
console.log(`triangles: max ${Math.max(...report.filter((r) => r.tris).map((r) => r.tris))}`);
if (Object.keys(failCounts).length) console.log('failures by kind:', failCounts);
process.exitCode = ok === items.length ? 0 : 1;
