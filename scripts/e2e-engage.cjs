// Headless checks for the engagement features, driven through the real UI on
// the dev server (which serves the cloud API from worker/api.js):
// starting plans, Shuffle + Pro look, cloud save / share / remix, partner
// comments and voting, shopping list, home progress, weekly challenge, what's
// new, walkthrough + recording, and the phone layout.
//   node scripts/e2e-engage.cjs
const { chromium, devices } = require('playwright');
const { createServer } = require('vite');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(ok ? 'PASS' : 'FAIL', name, detail);
};

// LIVE=https://… runs against a deployed site instead of the dev server (the
// challenge entry/vote is skipped there, so no test entry appears publicly).
const LIVE = process.env.LIVE;

(async () => {
  const server = LIVE ? null : await createServer({ root: ROOT, logLevel: 'error', server: { port: 5520, strictPort: false } });
  if (server) await server.listen();
  const base = LIVE || server.resolvedUrls.local[0];
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const page = async (ctxOpts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...ctxOpts });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    return { ctx, p };
  };
  const S = (p, fn, arg) => p.evaluate(fn, arg);
  const state = (p) => S(p, () => { const s = window.__rcStore.getState(); return { rooms: s.rooms.length, items: s.items.length, mode: s.mode, panel: s.panel }; });

  try {
    // 1. Starting plan
    const { ctx, p } = await page();
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: /1-bed flat/ }).click();
    await p.waitForTimeout(2500);
    let st = await state(p);
    check('starting plan: one tap gives a furnished home in 3D', st.rooms === 4 && st.items > 20 && st.mode === '3d', JSON.stringify(st));

    // 2. Shuffle
    await p.getByRole('button', { name: '🎲 Shuffle' }).first().click();
    await p.waitForTimeout(1500);
    const cards = await p.locator('.modal.shuffle .variant').count();
    const pro = await p.locator('.modal.shuffle .variant.pro').count();
    check('shuffle: three layouts side by side', cards === 3, `${cards} cards`);
    check('shuffle: free plan sees a Pro look with an unlock button', pro === 1 && (await p.getByRole('button', { name: /Unlock this look/ }).count()) === 1);
    await p.getByRole('radio', { name: /Japandi/ }).click();
    await p.waitForTimeout(1200);
    check('shuffle: picking a style reshuffles', (await p.locator('.modal.shuffle .chip.on').innerText()).includes('Japandi'));
    const before = await S(p, () => JSON.stringify(window.__rcStore.getState().items.map((i) => i.itemId + i.x)));
    await p.locator('.modal.shuffle .variant:not(.pro)').first().getByRole('button', { name: 'Keep this' }).click();
    const after = await S(p, () => JSON.stringify(window.__rcStore.getState().items.map((i) => i.itemId + i.x)));
    check('shuffle: keeping a layout applies it', before !== after && (await p.locator('.modal.shuffle').count()) === 0);

    // 3. Cloud save + links
    await p.getByRole('button', { name: /☁ Share/ }).click();
    await p.getByRole('button', { name: /Save to cloud/ }).click();
    await p.waitForTimeout(1000);
    const links = await p.locator('.copy-row input').evaluateAll((els) => els.map((e) => e.value));
    check('cloud: save gives a view link and an invite link', links.length === 2 && /\?p=[a-z0-9]+$/.test(links[0]) && /&k=/.test(links[1]), links.join(' | '));
    const [viewLink, inviteLink] = links;
    check('cloud: the address bar never shows the edit key', !(await p.url()).includes('k='), await p.url());

    // 4. Shopping list, progress, challenge, what's new
    await p.locator('.drawer .modal-x, .modal .modal-x').first().click();
    await p.getByRole('button', { name: /🛒 Shop/ }).click();
    const total = await p.locator('.budget-row b').first().innerText();
    const lines = await p.locator('.shop-list li').count();
    check('shop: every piece listed with an estimated total', lines > 10 && /^\$[\d,]+$/.test(total), `${lines} lines, ${total}`);
    check('shop: find-similar links', (await p.locator('.shop-list a[href*="google.com/search"]').count()) === lines);
    await p.locator('.budget input[type=range]').fill('500');
    check('shop: budget meter flags going over', (await p.locator('.budget .over').count()) >= 1);
    await p.locator('.drawer .modal-x, .modal .modal-x').first().click();
    await p.getByRole('button', { name: '🏠' }).click();
    const home = await p.locator('.home-meter .big').innerText();
    check('progress: whole-home and per-room progress', /^\d+%$/.test(home) && (await p.locator('.progress-room').count()) === 4, home);
    await p.locator('.drawer .modal-x, .modal .modal-x').first().click();
    await p.getByRole('button', { name: /^✨$/ }).click();
    check("what's new: entries shown", (await p.locator('.news').count()) >= 2);
    await p.locator('.drawer .modal-x, .modal .modal-x').first().click();
    check("what's new: dot clears once seen", (await p.locator('.dot-wrap .dot').count()) === 0);
    await p.getByRole('button', { name: '🏆' }).click();
    await p.waitForTimeout(500);
    if (LIVE) {
      check('challenge: this week’s brief and entries load', (await p.locator('.brief h3').count()) === 1 && !(await p.locator('.drawer .error').count()));
    } else {
    await p.getByRole('textbox', { name: /Your name/ }).fill('Sam');
    await p.getByRole('button', { name: /Enter my current plan/ }).click();
    await p.locator('.drawer .variant').first().waitFor({ timeout: 15000 }).catch(() => {});
    check('challenge: entering the current plan lists it', (await p.locator('.drawer .variant').count()) === 1);
    await p.locator('.drawer .variant').first().getByRole('button', { name: /Vote/ }).click();
    await p.locator('.drawer .variant').first().getByText(/1 vote/).waitFor({ timeout: 10000 }).catch(() => {});
    check('challenge: voting counts', (await p.locator('.drawer .variant').first().innerText()).includes('1 vote'));
    }
    await p.locator('.drawer .modal-x, .modal .modal-x').first().click();

    // 5. Partner: invite link → comment + save layout + vote; owner sees it by sync
    const partner = await page();
    await partner.p.goto(inviteLink, { waitUntil: 'networkidle' });
    await partner.p.waitForTimeout(1500);
    const pst = await state(partner.p);
    check('invite link opens the plan with edit rights', pst.items > 20 && !(await partner.p.locator('.shared-banner').count()), JSON.stringify(pst));
    await S(partner.p, () => { const s = window.__rcStore.getState(); s.setMode('furnish'); s.select(s.items.find((i) => window.__rcLib.find((f) => f.id === i.itemId).kind === 'sofa').uid); });
    await partner.p.waitForTimeout(400);
    await partner.p.getByRole('textbox', { name: 'Add a comment' }).fill('Is this sofa too big?');
    await partner.p.keyboard.press('Enter');
    await partner.p.waitForTimeout(600);
    check('partner can comment on a piece', (await partner.p.locator('.comments .comment').count()) === 1);
    await partner.p.getByRole('button', { name: '🎲 Shuffle' }).first().click();
    await partner.p.waitForTimeout(1500);
    await partner.p.locator('.modal.shuffle .variant:not(.pro)').first().getByRole('button', { name: /Save to vote/ }).click();
    await partner.p.waitForTimeout(600);
    await partner.p.locator('.drawer .modal-x, .modal .modal-x').first().click();
    await partner.p.getByRole('button', { name: /☁ Shared/ }).click();
    await partner.p.locator('.drawer .variant').first().getByRole('button', { name: /Vote/ }).click();
    await partner.p.waitForTimeout(600);
    check('partner can save a layout and vote on it', (await partner.p.locator('.drawer .variant').first().innerText()).includes('1 vote'));
    await S(p, () => window.__rcCollab.getState().poll());
    await p.waitForTimeout(400);
    const own = await S(p, () => { const c = window.__rcCollab.getState(); return { comments: c.comments.length, layouts: c.layouts.length }; });
    check('owner sees the partner’s comment and layout after sync', own.comments === 1 && own.layouts === 1, JSON.stringify(own));

    // 6. View link: read-only, remix
    const viewer = await page();
    await viewer.p.goto(viewLink, { waitUntil: 'networkidle' });
    await viewer.p.waitForTimeout(1500);
    const vst = await state(viewer.p);
    check('view link opens in 3D, view-only', vst.mode === '3d' && (await viewer.p.locator('.shared-banner').count()) === 1, JSON.stringify(vst));
    await viewer.p.getByRole('button', { name: /Remix this room/ }).first().click();
    // Wait for the copy to come back rather than a fixed pause: with three
    // browsers rendering 3D in software the round trip can take seconds.
    await viewer.p.waitForFunction(() => !!window.__rcCollab.getState().cloud?.key, null, { timeout: 15000 }).catch(() => {});
    await viewer.p.waitForTimeout(300);
    const vurl = viewer.p.url();
    check('remix makes the viewer their own editable copy', !(await viewer.p.locator('.shared-banner').count()) && !vurl.includes(viewLink.split('?p=')[1]), vurl);
    // Done with the other two browsers; software 3D in three at once is slow.
    await viewer.ctx.close();
    await partner.ctx.close();

    // 7. Walkthrough + recording
    await p.getByRole('button', { name: /🚶 Walk/ }).click();
    await p.waitForTimeout(800);
    const y0 = await S(p, () => window.__rcDebug.camera.position.toArray().map((v) => +v.toFixed(2)));
    await p.keyboard.down('KeyW');
    await p.waitForTimeout(1500);
    await p.keyboard.up('KeyW');
    await p.waitForTimeout(300);
    const y1 = await S(p, () => window.__rcDebug.camera.position.toArray().map((v) => +v.toFixed(2)));
    check('walk: camera at eye height', Math.abs(y0[1] - 1.6) < 0.01, JSON.stringify(y0));
    check('walk: W walks forward', Math.hypot(y1[0] - y0[0], y1[2] - y0[2]) > 0.3, `${JSON.stringify(y0)} -> ${JSON.stringify(y1)}`);
    for (let i = 0; i < 6; i++) { await p.keyboard.down('KeyW'); await p.waitForTimeout(1500); await p.keyboard.up('KeyW'); }
    const inside = await S(p, () => { const [x, , z] = window.__rcDebug.camera.position.toArray(); return window.__rcStore.getState().rooms.some((r) => { let c = false; const pt = { x, y: -z }; for (let i = 0, j = r.poly.length - 1; i < r.poly.length; j = i++) { const a = r.poly[i], b = r.poly[j]; if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; }); });
    check('walk: walls stop you (still inside a room after a long walk)', inside);
    const dl = p.waitForEvent('download', { timeout: 45000 }).catch(() => null);
    await p.getByRole('button', { name: /⏺ Record/ }).click();
    await p.waitForTimeout(2500);
    await p.getByRole('button', { name: /Stop \(/ }).click();
    const file = await dl;
    check('record: a clip downloads', !!file && /roomcraft-walkthrough\.(webm|mp4)$/.test(file.suggestedFilename()), file ? file.suggestedFilename() : 'no download');
    await p.getByRole('button', { name: /Stop walking/ }).click();
    await p.waitForTimeout(400);
    const back = await S(p, () => window.__rcDebug.camera.position.y);
    check('walk: stopping returns to the overview', back > 3, String(back));
    await ctx.close();

    // 8. Phone layout
    const phone = await page({ ...devices['iPhone 13'] });
    await phone.p.goto(base, { waitUntil: 'networkidle' });
    await phone.p.getByRole('button', { name: /Studio flat/ }).click();
    await phone.p.waitForTimeout(2500);
    const vp = await phone.p.locator('.viewport').boundingBox();
    const vw = phone.p.viewportSize().width;
    check('phone: the plan gets the full width', vp && vp.width >= vw - 2, `${vp && vp.width} of ${vw}`);
    check('phone: tab bar shown', await phone.p.locator('.mobile-tabs').isVisible());
    await phone.p.getByRole('button', { name: '🪑 Library' }).click();
    check('phone: Library tab shows the library full screen', (await phone.p.locator('.library').boundingBox()).width >= vw - 2);
    await phone.p.getByRole('button', { name: 'ℹ️ Details' }).click();
    check('phone: Details tab shows the details', await phone.p.locator('.detail').isVisible());
    const tb = await phone.p.locator('.topbar').boundingBox();
    check('phone: toolbar stays one row', tb.height < 80, `${tb.height}px`);
    await phone.p.screenshot({ path: path.join(ROOT, 'scripts/furniture/out/engage-phone.png') });
  } catch (e) {
    check('no crash', false, String(e).slice(0, 300));
  }
  check('no runtime errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  if (server) await server.close();
  const bad = results.filter((r) => !r.ok).length;
  console.log(bad ? `${bad} FAILED` : `ALL ${results.length} PASSED`);
  process.exit(bad ? 1 : 0);
})();
