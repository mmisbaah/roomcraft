// Headless checks for the Blender assets in the running app.
//   node scripts/furniture/e2e.cjs <outDir> [mode...]
// modes: smoke | compare | fallback | bench | symbols | finishes   (default: all)
const { chromium, devices } = require('playwright');
const { createServer } = require('vite');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out', 'e2e'));
const MODES = process.argv.slice(3).length ? process.argv.slice(3) : ['smoke', 'compare', 'fallback', 'bench', 'symbols', 'finishes'];
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail); };

async function open(browser, base, { query = '', block = false, ctxOpts = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...ctxOpts });
  const page = await ctx.newPage();
  const log = { errors: [], warnings: [] };
  page.on('pageerror', (e) => log.errors.push(String(e)));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !(block && /Failed to load resource|ERR_FAILED|net::/.test(t))) log.errors.push(t);
    if (m.type() === 'warning') log.warnings.push(t);
  });
  if (block) await page.route(/\/(models|thumbs)\//, (r) => r.abort());
  await page.goto(base + query, { waitUntil: 'networkidle' });
  return { ctx, page, log };
}

let SNAPSHOT = null; // the first furnished room, replayed so comparisons show identical rooms

// Furnish the demo plan to `target` pieces using the app's own actions.
async function furnish(page, target = 35) {
  if (SNAPSHOT) {
    return page.evaluate(async (snap) => {
      const { useStore } = await import('/src/store.ts');
      const st = useStore.getState();
      st.setWelcomeOpen(false);
      st.setTier('max');
      st.loadDemo();
      useStore.setState({ items: snap });
      return useStore.getState().items.length;
    }, SNAPSHOT);
  }
  const n = await page.evaluate(async (target) => {
    const { useStore } = await import('/src/store.ts');
    const st = useStore.getState();
    st.setWelcomeOpen(false);
    st.setTier('max');
    st.loadDemo();
    useStore.getState().aiFill();
    const { LIBRARY } = await import('/src/data/items.ts');
    // top up with floor pieces from the big families until the room is dense
    // floor pieces first, then wall/ceiling/tabletop pieces, which never compete for floor space
    const pool = [
      ...LIBRARY.filter((i) => i.mount === 'floor' && ['seating', 'tables', 'storage', 'floorplants', 'floorlamp', 'dining'].includes(i.type)),
      ...LIBRARY.filter((i) => ['wall', 'ceiling', 'surface'].includes(i.mount) && ['walldecor', 'walllight', 'ceilight', 'tabletop', 'tableplants'].includes(i.type)),
    ];
    let k = 0;
    while (useStore.getState().items.length < target && k < pool.length * 3) {
      useStore.getState().addItem(pool[(k * 7) % pool.length].id);
      k++;
    }
    return useStore.getState().items.length;
  }, target);
  SNAPSHOT = await page.evaluate(async () => (await import('/src/store.ts')).useStore.getState().items);
  return n;
}

async function to3D(page, zoom = 0) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store.ts');
    useStore.getState().select(null);
    useStore.getState().setMode('3d');
  });
  await page.waitForTimeout(500);
  if (zoom) {
    const box = await page.locator('.scene3d canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.55);
    for (let i = 0; i < zoom; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(40); }
    await page.waitForTimeout(400);
  }
}

async function fps(page, ms = 3000) {
  return page.evaluate((ms) => new Promise((res) => {
    let n = 0;
    const t0 = performance.now();
    (function f() { n++; performance.now() - t0 < ms ? requestAnimationFrame(f) : res(Math.round(n / ((performance.now() - t0) / 1000))); })();
  }), ms);
}

async function modelStats(page) {
  return page.evaluate(() => {
    const scene = window.__rcDebug?.scene;
    let glb = 0, meshes = 0, tris = 0;
    scene?.traverse((o) => {
      if (o.isMesh) {
        meshes++;
        const g = o.geometry;
        tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
        if (o.material?.userData?.rc_slot) glb++;
      }
    });
    const res = performance.getEntriesByType('resource');
    const bytes = (re) => res.filter((r) => re.test(r.name)).reduce((s, r) => s + (r.transferSize || r.encodedBodySize || 0), 0);
    return {
      glbMeshes: glb, meshes, tris: Math.round(tris),
      models: res.filter((r) => /\/models\/.+\.glb/.test(r.name)).length,
      modelKB: Math.round(bytes(/\/models\//) / 1024), textureKB: Math.round(bytes(/\/(textures|env)\//) / 1024),
      thumbKB: Math.round(bytes(/\/thumbs\//) / 1024),
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    };
  });
}

async function waitModels(page, ms = 20000) {
  const t0 = Date.now();
  let last = -1, stable = 0;
  while (Date.now() - t0 < ms) {
    const s = await modelStats(page);
    if (s.glbMeshes === last && s.glbMeshes > 0) { if (++stable >= 3) break; } else stable = 0;
    last = s.glbMeshes;
    await page.waitForTimeout(500);
  }
}

(async () => {
  const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 5188, strictPort: false } });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const browser = await chromium.launch({ args: ['--enable-precise-memory-info', '--use-gl=angle', '--use-angle=swiftshader'] });

  if (MODES.includes('smoke') || MODES.includes('compare')) {
    // One page, one room, one camera: only the furniture source changes between shots.
    const { ctx, page, log } = await open(browser, base);
    const n = await furnish(page, 35);
    await to3D(page);
    await page.evaluate(async () => {
      // look into the room holding the most pieces, from above one corner
      const { useStore } = await import('/src/store.ts');
      const st = useStore.getState();
      const room = [...st.rooms].sort((a, b) => st.items.filter((i) => i.roomId === b.id).length - st.items.filter((i) => i.roomId === a.id).length)[0];
      const xs = room.poly.map((p) => p.x), ys = room.poly.map((p) => p.y);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const { camera, controls } = window.__rcDebug;
      const c = controls();
      c.target.set(cx, 0.4, -cy);
      camera.position.set(cx + 2.6, 4.6, -cy + 3.4);
      c.update();
    });
    await waitModels(page);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(OUT, 'room-models.png') });
    const s = await modelStats(page);
    console.log('models', 'items', n, JSON.stringify(s));
    check('35-item room renders Blender models', n >= 35 && s.models > 0 && s.glbMeshes > 0, `${n} items, ${s.models} GLBs loaded, ${s.glbMeshes} model meshes`);
    await page.evaluate(async () => (await import('/src/lib/visualPrefs.ts')).useVisualPrefs.getState().setModelsOn(false));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'room-primitives.png') });
    const p0 = await modelStats(page);
    console.log('primitives', 'items', n, JSON.stringify(p0));
    check('runtime switch back to procedural furniture', p0.glbMeshes === 0 && p0.meshes > 0, `${p0.meshes} meshes`);
    await page.evaluate(async () => (await import('/src/lib/visualPrefs.ts')).useVisualPrefs.getState().setModelsOn(true));
    check('no runtime errors (models + switch)', log.errors.length === 0, JSON.stringify(log.errors.slice(0, 3)));
    // library sprites
    await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setMode('furnish'); });
    await page.waitForTimeout(400);
    if (!(await page.locator('.item-grid').count())) await page.locator('.lib-section-head').first().click();
    await page.waitForSelector('.item-grid');
    await page.waitForTimeout(1500);
    const sprites = await page.locator('.item-grid .sprite-thumb').count();
    check('library cards show rendered sprite thumbnails', sprites > 0, `${sprites} sprite cards`);
    await page.screenshot({ path: path.join(OUT, 'library.png') });
    await ctx.close();
  }

  if (MODES.includes('fallback')) {
    const { ctx, page, log } = await open(browser, base, { block: true });
    const n = await furnish(page, 35);
    await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setMode('furnish'); });
    if (!(await page.locator('.item-grid').count())) await page.locator('.lib-section-head').first().click();
    await page.waitForSelector('.item-grid');
    await page.waitForTimeout(800);
    const svg = await page.locator('.item-grid .swatch svg').count();
    const sprites = await page.locator('.item-grid .sprite-thumb').count();
    await to3D(page);
    await page.waitForTimeout(2500);
    const s = await modelStats(page);
    await page.screenshot({ path: path.join(OUT, 'room-blocked.png') });
    check('blocked /models: procedural furniture renders', s.meshes > 100 && s.glbMeshes === 0, `${s.meshes} meshes, ${s.glbMeshes} from GLB`);
    check('blocked /thumbs: vector ItemThumb fallback', svg > 0 && sprites === 0, `${svg} SVG thumbs, ${sprites} sprites`);
    check('no runtime errors with assets blocked', log.errors.length === 0, JSON.stringify(log.errors.slice(0, 3)));
    await ctx.close();
  }

  if (MODES.includes('bench')) {
    for (const [label, ctxOpts, query] of [['desktop 1440x900', {}, ''], ['desktop 1440x900 primitives', {}, '?models=0'],
      ['mobile (iPhone 13)', devices['iPhone 13'], ''], ['mobile (iPhone 13) primitives', devices['iPhone 13'], '?models=0']]) {
      const { ctx, page, log } = await open(browser, base, { ctxOpts, query });
      const n = await furnish(page, 35);
      await to3D(page);
      if (!query) await waitModels(page); else await page.waitForTimeout(2500);
      const f = await fps(page, 4000);
      const s = await modelStats(page);
      console.log('bench', label, JSON.stringify({ items: n, fps: f, ...s }));
      results.push({ name: `bench ${label}`, ok: true, detail: JSON.stringify({ items: n, fps: f, ...s }) });
      await page.screenshot({ path: path.join(OUT, `bench-${label.split(' ')[0]}.png`) });
      await ctx.close();
    }
  }

  if (MODES.includes('symbols')) {
    const { ctx, page, log } = await open(browser, base);
    await furnish(page, 35);
    await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setMode('furnish'); useStore.getState().select(null); });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'plan-vector.png') });
    await page.click('text=Plan symbols');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, 'plan-symbols.png') });
    const loaded = await page.evaluate(() => performance.getEntriesByType('resource').filter((r) => /\/symbols\/.+\.webp/.test(r.name)).length);
    check('plan symbols load and draw', loaded > 0 && log.errors.length === 0, `${loaded} symbol sheets`);
    await ctx.close();
  }

  if (MODES.includes('finishes')) {
    const { ctx, page, log } = await open(browser, base);
    await furnish(page, 35);
    await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setTier('free'); });
    await to3D(page);
    await page.selectOption('.finishes-panel label:nth-child(1) select', 'oak');
    await page.waitForTimeout(300);
    const gated = await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); return useStore.getState().upgradeOpen; });
    const floorFree = await page.evaluate(async () => (await import('/src/lib/visualPrefs.ts')).useVisualPrefs.getState().floor);
    check('finishes are Pro-gated on the free plan', gated && floorFree === 'plain', `upgrade modal ${gated}, floor stays ${floorFree}`);
    await page.evaluate(async () => { const { useStore } = await import('/src/store.ts'); useStore.getState().setUpgradeOpen(false); useStore.getState().setTier('pro'); });
    await page.selectOption('.finishes-panel label:nth-child(1) select', 'oak');
    await page.selectOption('.finishes-panel label:nth-child(2) select', 'plaster');
    await waitModels(page);
    await page.waitForTimeout(1500);
    const prefs = await page.evaluate(async () => { const p = (await import('/src/lib/visualPrefs.ts')).useVisualPrefs.getState(); return [p.floor, p.wall]; });
    await page.screenshot({ path: path.join(OUT, 'room-finishes.png') });
    check('Pro plan applies floor/wall finishes', prefs.join() === 'oak,plaster' && log.errors.length === 0, prefs.join());
    await ctx.close();
  }

  await browser.close();
  await server.close();
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exitCode = failed.length ? 1 : 0;
})();
