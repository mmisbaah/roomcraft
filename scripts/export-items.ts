// Export the item library (src/data/items.ts, the single source of truth) to
// scripts/furniture/items.json for the Blender pipeline.
//
//   npm run export:items
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIBRARY } from '../src/data/items';

const out = join(process.cwd(), 'scripts', 'furniture', 'items.json');
mkdirSync(dirname(out), { recursive: true });

const items = LIBRARY.map((i) => ({
  id: i.id,
  name: i.name,
  category: i.type,
  kind: i.kind,
  style: i.style,
  tier: i.tier,
  mount: i.mount,
  w: i.w,
  d: i.d,
  h: i.h,
  main: i.color,
  accent: i.accent,
  colourways: i.colors,
  spec: i.spec,
}));

const categories = [...new Set(items.map((i) => i.category))];
writeFileSync(out, JSON.stringify({ count: items.length, categories, items }, null, 1));
console.log(`wrote ${items.length} items in ${categories.length} categories -> ${out}`);
