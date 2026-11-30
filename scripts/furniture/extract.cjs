// Extract the part layout of every library item from the running app code.
//   npm run extract:parts      (starts Vite, loads extract/index.html in Chromium)
// Writes scripts/furniture/parts.json, which build.py reads.
const { chromium } = require('playwright');
const { createServer } = require('vite');
const fs = require('fs');
const path = require('path');

(async () => {
  const root = path.resolve(__dirname, '..', '..');
  const server = await createServer({ root, logLevel: 'error', server: { port: 5199, strictPort: false } });
  await server.listen();
  const url = server.resolvedUrls.local[0] + 'scripts/furniture/extract/index.html';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => !!window.__parts, null, { timeout: 120000 });
  const parts = await page.evaluate(() => window.__parts);
  await browser.close();
  await server.close();
  const items = JSON.parse(fs.readFileSync(path.join(__dirname, 'items.json'), 'utf8')).items;
  const missing = items.filter((i) => !parts[i.id] || !parts[i.id].parts.length).map((i) => i.id);
  fs.writeFileSync(path.join(__dirname, 'parts.json'), JSON.stringify(parts));
  const n = Object.values(parts).reduce((a, p) => a + p.parts.length, 0);
  console.log(`extracted ${Object.keys(parts).length} items, ${n} parts; empty: ${missing.length ? missing.join(',') : 'none'}; errors: ${errors.length}`);
  if (errors.length) console.log(errors.slice(0, 5).join('\n'));
})();
