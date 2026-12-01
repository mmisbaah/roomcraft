# RoomCraft AI — draw a floorplan, AI fills it with furniture

A DIY-interior-design app for homeowners: sketch your room, hit **AI Fill**, and watch it
populate with best-fit furniture — then explore the result in **2D and 3D**, swap items
from a 660-piece library (33 categories × 20, five mount types: floor / wall / ceiling /
surface / opening), and export **PNG** floorplans or **GLB** 3D models. Every piece has a
Blender-built 3D model, rendered library thumbnails for all three colourways, and a
top-down plan symbol.

**Live:** https://roomcraft.mellowpilot.com

```
Free plan   →  3 items per category   (99 total = 3 × 33)
Pro  $4.99  →  8 items per category   (264 total) + textured floor & wall finishes
Max  $9.99  → 20 items per category   (660 total, full library + all 3 colourways)
```

---

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts:

```bash
npm run typecheck  # tsc --noEmit
npm run build      # production build to dist/
npm run preview    # serve the production build
```

**Try it instantly:** launch → *Load the demo room* on the welcome card → the AI furnishes
an L-shaped living room → switch to the **🧊 3D** tab → drag pieces around → export a GLB.

---

## Coming back to it

The features built to make RoomCraft worth returning to:

| Feature | What it does |
|---|---|
| **Starting plans** | Studio, 1-bed, 2-bed and open-plan homes on the welcome screen. One tap furnishes the whole home and opens it in 3D (`src/data/starters.ts`). |
| **🎲 Shuffle** | Three different layouts for the active room, side by side, in one of eight styles (Scandinavian, Japandi, Industrial, Boho, Modern, Classic, Luxe, Mixed). Keep one, or shuffle again. On the free plan the third card is a **Pro look** built from the full catalogue, with **Unlock this look** instead of Keep. |
| **☁ Share** | Saves the plan to the cloud. A **view link** opens it in 3D for anyone, with **Remix this room** to make their own copy. An **invite link** lets a partner edit, which is also how you carry on from another device. Cloud plans save themselves a few seconds after each change and check for a partner's edits every 20 s. |
| **Plan together** | Comments pinned to any piece (in the item panel), and layouts saved from Shuffle that both of you vote on. |
| **🚶 Walk + ⏺ Record** | An eye-level walkthrough: drag to look, WASD/arrows or the view mover to walk. Walls stop you; doors let you through. Record saves the 3D view as a video clip (WebM, or MP4 where that's what the browser records). |
| **🛒 Get this look** | Every piece with its size, an **estimated** price, a "find similar" shopping link and a budget meter. Downloads as CSV. Prices are estimates for budgeting (`src/lib/pricing.ts`); swap `SHOP_SEARCH_URL` for an affiliate or retailer link. |
| **🏠 Home progress** | How furnished each room is (its key pieces, decor and floor coverage) and what it still needs, with Fill / Shuffle shortcuts. |
| **🏆 Weekly challenge** | One brief per week for everyone (`src/data/challenges.ts`). Start it, enter your plan, vote on other entries (one vote each per week). |
| **✨ What's new** | Release notes, with a dot on the button until you've read the latest (`src/data/whatsnew.ts`). |
| **Phones** | One pane at a time (Library, Plan/3D, Details) from a bottom tab bar, so the plan gets the full width. The toolbar scrolls sideways instead of stacking. |

**Cloud API.** `worker/api.js` runs in the Cloudflare Worker in production and inside the Vite
dev server during `npm run dev` (backed by an in-memory store, so dev projects disappear on
restart). There are no accounts: a project's edit key, stored hashed, is what allows changes,
and the view link never contains it. Data is stored in Workers KV. On the free tier that's
1,000 writes a day across all users, and every cloud save, comment, vote and challenge
entry is one write. Move to the paid Workers plan before promoting the sharing features.

Tests: `npm run test:cloud` covers the API (19 checks). `npm run test:engage` drives every
feature above through the real UI in a headless browser (32 checks).

## How it works

| Step | What happens |
|---|---|
| **1. Draw** | Click corners of your room on the canvas; click the first point (or press `Enter`) to close. Walls, floor and a 0.5 m placement grid are generated from the polygon. |
| **2. Openings** | One edge auto-becomes a window (longest) and one a door (shortest). Toggle **Edit openings** and click any wall to cycle wall → window → door. |
| **2b. Build walls** | Toggle **🧱 Build walls** and click anywhere on the ground to lay free partitions — room dividers, closets, new rooms. A chain **aligns to the wall it is drawn from**: the first point snaps onto that wall (or a corner), every segment then follows its line — parallel, square or 45° — with 0.25 m length steps, and lands exactly on any wall the aligned ray meets (clean T-junctions). Chains started on bare ground use the classic global 45° grid instead. The rubber-band preview shows exactly where each click will land. Click the first point to close a loop; `Esc` or right-click ends the chain; click a built wall (away from its ends) to remove it. Partitions block furniture and AI Fill, render in 3D, and are saved with the project. The ground itself fills the whole viewport in both 2D and 3D — there is no empty void around your plan. |
| **3. AI Fill** | Pick a room type (living / bedroom / office). A rule-based placement engine scores every free cell — wall affinity, centre affinity, door clearance — and places the best-fit unlocked items, then a refinement pass applies the relational design rules (see below). Living rooms get their seating group composed as one arrangement first (see *Living-room composer*). Built partitions are excluded. |
| **4. Fine-tune** | Click an item to select it: drag to move (grid-snapped, overlap-checked), `R` to rotate (wall pieces hop to the next wall), `Del` to remove, right-click for a Rotate / Duplicate / Delete menu, or replace it from the library. |
| **5. 3D** | The same room rendered with three.js: extruded walls with glazed windows and door openings, Blender-built furniture models with real surface textures and soft baked shadows, a studio environment light, optional floor/wall finishes (Pro), and an orbit camera. Drag items directly on the floor. |
| **6. Export** | 🖼 PNG (2D floorplan or 3D screenshot) · ⬇ GLB (floor + walls + furniture, opens in Sketchfab/Blender). |

### Item library

All 660 items (33 categories × 20, three colourways each = 1,980 combinations) live in
`src/data/items.ts` as compact spec rows: footprint, colours, style label and a variant spec.
That file is the single source of truth. It drives the 2D footprint, the placement rules,
the procedural geometry in `src/three/Furniture.tsx`, and the Blender asset pipeline
described below. No external or third-party art is used: every model, texture, thumbnail
and symbol is generated from these specs.

Tiers are assigned by row index: rows 0-2 = free, 3-7 = pro, 8-19 = max.

### Blender asset pipeline

`scripts/furniture/` builds every piece in Blender (as the `bpy` Python module):

```bash
pip install bpy pillow numpy        # Blender 4.2+ as a Python module
npm run textures                    # shared surface textures, room finishes, studio environment
npm run build:models                # export items -> extract layouts -> build -> sprites -> compress + audit
npm run verify:models               # re-audit the GLBs without rebuilding
npm run test:assets                 # headless app checks (models, fallbacks, symbols, finishes, FPS)
npm run marketing                   # Cycles hero/store renders + desktop icon
```

| Step | Script | Output |
| --- | --- | --- |
| Export the library | `scripts/export-items.ts` (`npm run export:items`) | `scripts/furniture/items.json` |
| Extract part layouts | `scripts/furniture/extract.cjs` renders every item through `Furniture.tsx` in Chromium and records each part's shape, transform and colour | `scripts/furniture/parts.json` |
| Build models | `scripts/furniture/build.py` (`--category`, `--id`, `--phase 0/1/4`, `--shard i/n`, `--verify-only`) | `public/models/{category}/{id}.glb` |
| Shared textures | `scripts/furniture/textures.py` | `public/textures/*.webp`, `public/env/studio.webp` |
| Sprite sheets | `scripts/furniture/finalize.py` | `public/thumbs/{category}.webp`, `public/symbols/{category}.webp` (+ JSON) |
| Compress + audit | `scripts/furniture/optimize.mjs` (gltf-transform: dedup, weld, Meshopt) | `public/models/manifest.json` |

How a model is made:

- **Layout from the app itself.** Each part's position, size and colour come from the same
  per-kind logic the app has always used, so anchors and orientation match exactly.
  Upholstered seating (sofas, loveseats, sectionals, daybeds, chaises, armchairs, recliners,
  accent chairs) has its own fully parametric Blender builder: seats, arms (straight or
  rolled), back height and recline, chaise, tufted buttons, piped cushions, and leg styles
  (taper, turned, block, sled, plinth).
- **Refined geometry.** Boxes get rounded or bevelled edges (soft goods much rounder),
  cylinders and spheres get proper resolution, foliage blobs become clusters of curved
  leaves (or single broad leaves for monstera-type plants), snake-plant blades are pointed,
  curtains get wave folds, duvets get soft rumples, rugs get fringes.
- **Exact fit.** Every model is scaled to its spec box: width = `w`, depth = `d` (centred);
  floor, surface and door items span `y = 0..h`. Wall and ceiling items keep their vertical
  size and anchor. The audit fails any model off by more than 1 cm.
- **Two tintable slots.** Material `main` takes the chosen colourway at runtime and `accent`
  the item's accent colour; darker shades of either, plus baked ambient occlusion, live in
  the vertex colours. One GLB therefore serves all three colourways (660 files, not 1,980).
  Glass uses transmission, lamp shades and bulbs are emissive.
- **Shared textures.** Each slot names a texture in its material extras (`rc_tex`: linen,
  bouclé, velvet, leather, oak, walnut, marble, brushed metal, rattan, ceramic, painted,
  knit). The app loads those 12 greyscale detail maps + normal maps once and multiplies them
  by the tint.
- **Renders.** The same Blender scene renders a 3/4 studio thumbnail per colourway
  (240×160, shadow-catcher floor) and an orthographic top-down plan symbol mapped exactly
  onto the `w × d` footprint.

In the app, `src/three/models.tsx` loads a model with drei's `useGLTF` (Meshopt) inside
`Suspense`, tints it, applies the shared textures and adds a soft contact shadow; while it
loads, or if it fails or is blocked, the original procedural geometry renders instead.
Hovering a library card preloads its model. Thumbnails (`SpriteThumb.tsx`) fall back to the
vector `ItemThumb.tsx`, and plan symbols (🖼 Plan symbols, also used in PNG export) fall back
to the vector shapes. Add `?models=0` to the URL to see the procedural furniture.

### Living-room composer

A seating group is one design decision, so `src/logic/livingplan.ts` lays it out as one
instead of letting each piece find its own spot:

- **The sofa backs onto a wall.** Every candidate wall and position is scored as a whole
  layout: solid wall over window, never the door wall, the group centred along a long
  room rather than parked at one end, and a clear walkway in front.
- **The coffee table sits about 40 cm in front of it**, centred. Side tables go at the arms,
  chairs face in at the table ends (or across from the sofa when there's room), a loveseat
  floats opposite, and an ottoman takes whichever place at the table is left.
- **The rug** runs under the sofa's front legs and the whole coffee table. One rug per group.
- **The pendant** hangs over the coffee table. The whole ceiling-light lattice slides
  with it, so the light count and the 3 m spacing don't change.
- **Loose pieces spread out.** A floor lamp stands beside a seat or lights a corner (never
  mid-floor). Plants take corners or window walls, and storage goes to whichever wall is
  emptiest. Rooms over 25 m² get an extra plant per 15 m², and living rooms over 60 m² get
  a second seating group across a walkway.

On every tier, a locked kind is swapped only for a same-role stand-in (a pouf for an
ottoman, a blind for a curtain) or left out. Before, the free plan's living room got a
dresser for a TV unit, a dining chair for a loveseat and a hallway runner stacked on its
rug. The coverage top-up for big rooms only draws on furniture that belongs in that type
of room (`ROOM_EXTRA_KINDS`).

`npm run test:living` fills seven room shapes on all three tiers, several times over, and
fails on any of those problems: about 10,000 checks per run.

### Bedroom and kitchen composers

`src/logic/roomplan.ts` does the same for bedrooms (including guest and kids' rooms) and
kitchens:

- **Bedroom:** the headboard goes against a solid wall, never a window or the door wall,
  with room to walk round the foot and get in on one side. A nightstand goes either side
  (they repeat as a pair, even on the free plan), cushions line the headboard, the rug
  lies under the lower two-thirds of the bed, a bench sits at the foot when there's a
  walkway beyond it, and art hangs over the headboard. Chairs take a corner; dressers,
  wardrobes and desks take the emptiest walls.
- **Kitchen:** the units form one joined-up run with their backs to the walls, turning a
  corner when one wall isn't enough. Tall units (fridge, pantry) never stand in front of
  a window, and the fridge, sink and cooker always get in before any filler cabinet. An
  island only goes in with 90 cm of walkway all round, and the pendant hangs over it. The
  runner lies in front of the sink. The hood, wall cabinets and under-cabinet lights hang
  over the units they serve, on solid wall only.

The free kitchen now gets **fridge, sink base and range**: the base cabinet run and the
island moved to Pro, so it's still 3 free kitchen items. Ids stay positional; the swap is
a per-item `t:` tier override in `src/data/items.ts`.

Some fixes apply everywhere:
- Wall furniture stands with its **back** to the wall. A cabinet run can no longer touch
  the wall with its short end and stick out like a peninsula.
- Only counter-height units count as worktops: nothing ends up on top of the fridge, the
  hob or the sink.
- Cushions go only on beds.

`npm run test:roomlayout` checks six bedroom and five kitchen shapes on every tier
(about 7,000 checks per run).

### 📐 149 design rules

AI Fill follows a built-in interior-design knowledge base — **149 rules** in 9 groups
(general, living, bedroom, kitchen, bathroom, dining, office, entryway, finishing),
transcribed in `src/logic/rules.ts` and browsable in-app via the **📐 Rules** button.
Rules marked **✓ AI** are enforced automatically by the layout engine:

- **Door & entry clearance** — a 36 in (0.91 m) zone in front of every door is blocked in
  the placement grid (swing + entry path), so neither AI Fill nor manual drops can block it.
- **Floating seating** — in rooms ≥ 16 m², seating is scored to sit 5–50 cm off the walls
  instead of being pushed flush against them.
- **Window clearance** — beds and tall pieces (≥ 1.2 m) are kept away from window walls.
- **Orientation** — sofa and bed backs are turned to the nearest wall (headboard on a solid
  wall, never a window); chairs face the sofa (or the desk) and stay within the 3 m
  conversation range.
- **Coffee table** — placed 35–45 cm in front of the sofa, centred on its axis, and its
  length is chosen as 1/2–2/3 of the sofa's.
- **Nightstands** — flank the bed head with a 5–15 cm gap, one per side.
- **Artwork** — hangs on the wall behind the sofa at gallery height (centre 1.45 m).
- **Rugs** — centred under the seating group (front legs on it) or beside the bed.
- **Lighting** — presets layer ambient + task + accent lights (pendant over the table at
  dining height, task lamp on the desk, wall sconces for the accent layer).

The remaining rules (kitchen work triangle, bathroom code clearances, dining clearances,
entryway console depths, …) are domain guidance for room types the planner doesn't model
yet — they ship in the knowledge base and the modal so the rule set is complete.

---

## Project structure

```
roomcraft/
├── api/create-checkout.js     # Vercel serverless: Stripe Checkout session
├── src/
│   ├── main.tsx / App.tsx     # layout: TopBar, Library, viewport, DetailPanel, StatusBar
│   ├── store.ts               # zustand store — all state & actions
│   ├── types.ts               # domain types, tier helpers, labels
│   ├── data/items.ts          # 660-item library (20 per category, 33 categories): single source of truth
│   ├── logic/
│   │   ├── geometry.ts        # point-in-polygon, segments, centroid, area
│   │   ├── grid.ts            # 0.5 m placement grid from the polygon
│   │   ├── livingplan.ts      # living-room composer: seating group, lamp, corners
│   │   ├── roomplan.ts        # bedroom and kitchen composers
│   │   └── placement.ts       # best-fit scoring + AI Fill presets
│   ├── components/
│   │   ├── Canvas2D.tsx       # draw / place / pan / zoom canvas
│   │   ├── Library.tsx        # left sidebar with tier gating, model preload on hover
│   │   ├── SpriteThumb.tsx    # Blender-rendered thumbnails (vector ItemThumb fallback)
│   │   ├── DetailPanel.tsx    # selection details, colours, shortcuts
│   │   ├── TopBar.tsx         # modes, AI fill, export, plan badge
│   │   ├── UpgradeModal.tsx   # 3-plan pricing
│   │   └── Welcome.tsx        # onboarding
│   ├── three/
│   │   ├── Scene3D.tsx        # floor, walls, lights, studio environment, finishes, orbit camera
│   │   ├── Furniture.tsx      # procedural mesh builders (fallback + layout source for Blender)
│   │   └── models.tsx         # GLB loading, tinting, shared textures, contact shadows
│   └── lib/
│       ├── checkout.ts        # Stripe / demo checkout flow
│       ├── exporters.ts       # PNG + GLB download
│       ├── planSymbols.ts     # top-down plan symbol sheets for the 2D view
│       └── visualPrefs.ts     # plan-symbol + finish preferences (persisted)
├── scripts/furniture/         # Blender asset pipeline (see "Blender asset pipeline")
├── public/                    # models/, thumbs/, symbols/, textures/, env/ (generated)
└── vite.config.ts
```

---

## Monetisation (Stripe)

The app ships in **demo mode**: clicking *Choose Pro/Max* unlocks the tier instantly
(no payment) so you can test the full funnel. To bill for real:

1. Create two recurring Prices in Stripe (Pro $4.99/mo, Max $9.99/mo).
2. Copy `.env.example` → `.env` and fill in:

   ```
   VITE_STRIPE_PUBLISHABLE_KEY=pk_live_...
   VITE_STRIPE_PRICE_PRO=price_...
   VITE_STRIPE_PRICE_MAX=price_...
   ```

3. Deploy to **Vercel** with `STRIPE_SECRET_KEY` set — `api/create-checkout.js` creates the
   Checkout session and redirects the browser. Success URL returns to `/?tier=pro&status=success`.

> Production note: after Stripe redirects back you can verify the session in a serverless
> function and flip the account tier server-side (the current build trusts the client tier
> for demo purposes).

---

## Deploy

**Vercel** (recommended — serves the SPA and the `/api` function together):

```bash
npm i -g vercel
vercel          # framework: Vite, build: npm run build, output: dist
```

Any static host works for the frontend (`dist/`); point `/api/create-checkout` at a small
serverless function if you use Netlify/Cloudflare instead.

**Cloudflare (what runs roomcraft.mellowpilot.com).** The build is about 21 MB in ~830 files,
too big for one Worker script, and one KV key per file would eat the free tier's
1,000 writes a day. `scripts/deploy-cloudflare.mjs` concatenates `dist/` into 37 packs
(one per model category, plus thumbnails, symbols, textures and the app shell), uploads
them to the `roomcraft-site` KV namespace, and deploys a `roomcraft` Worker holding a
small path → (pack, offset, length) index. Each deploy writes 37 keys under a new build
id, switches the Worker over, then deletes the previous build's keys, so a visitor never
sees a half-uploaded site.

```bash
npm run build
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... npm run deploy:cloudflare
```

The token needs Workers Scripts, Workers KV and Workers Routes edit rights plus DNS read
on the zone. HTML is `no-cache`; Vite's hashed `/assets/*` are immutable; models, sprite
sheets and textures cache for a day. This deploy is static only: there's no `/api`
function behind it, so checkout runs in the built-in demo mode until the Paddle env vars
and an API host are set up.

---

## Roadmap (from the product plan)

- [x] Floorplan drawing + wall/window/door openings
- [x] Rule-based AI placement (wall / centre / door scoring)
- [x] 660-item tiered library (3 / 8 / 20 per category × 33)
- [x] Blender-built GLB models, rendered thumbnails (all colourways) and plan symbols for every item
- [x] Mount-aware items: floor / wall / ceiling / surface placement
- [x] Right-click context menu + selection toolbar (rotate / duplicate / delete)
- [x] 2D canvas with drag, rotate, snap, overlap validation
- [x] Ground fills the viewport (2D) + fog-blended horizon (3D) — no empty void
- [x] Free wall-drawing tool: grid/vertex snap, 45° assist, loop close, click to delete
- [x] 3D mode (Blender models with procedural fallback, orbit, drag-on-floor)
- [x] Textured floor & wall finishes (Pro), studio environment lighting
- [x] 3-tier pricing + Stripe checkout hook
- [x] PNG & GLB export, save/load projects
- [ ] Style filters (Scandinavian / Industrial / …) in AI Fill
- [ ] AI *render* preview (Replicate SDXL inpaint) — “see it photoreal”
- [ ] Affiliate product links per item (Wayfair / Amazon)
- [ ] AR view (WebXR) for room-scale preview
- [ ] Accounts + server-side entitlements (Supabase)

---

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Enter` | Close the room while drawing |
| `R` | Rotate the selected item 90° (wall items: next wall) |
| `Del` / `Backspace` | Remove the selected item |
| Right-click item | Context menu: Rotate / Duplicate / Delete |
| `Esc` | End wall chain / exit wall tool / cancel drawing / deselect / close modal |
| Mouse wheel | Zoom (2D) |
| Drag empty space | Pan (2D) |
| Right-drag / drag empty (3D) | Orbit the camera |
