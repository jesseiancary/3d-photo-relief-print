# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Browser-only tool (no backend) that turns a photo into a layered multi-filament relief (HueForge-style) and exports a 3MF for slicing. React + TypeScript + Vite. All heavy work runs in a Web Worker.

## Planned direction

Currently browser-only, but this is expected to grow into a full multi-user app. Keep this trajectory in mind when making architectural decisions:

- **Backend + accounts** — user login, and per-user server storage for images, the filament-profile library, and the slicer-template library (today these are localStorage/JSON only).
- **Next.js** — likely to be adopted when appropriate (SSR/RSC + auth). New code should stay SSR-friendly: keep `src/core/` pure and framework-free, avoid runtime CSS-in-JS.
- **shadcn/ui** — planned for the account/library/CRUD UI, **not yet adopted**. The library screens ([app/library/](app/library/)) are currently built from the existing token-backed primitives in [src/components/](src/components/) and hold no hardcoded styling, so shadcn can be layered in later with contained rework (swap a primitive's internals; the feature call sites don't change). It layers on the existing Tailwind setup (Radix primitives + our `@theme` tokens), so **keep Tailwind and its token system** — do not revert to CSS/SCSS or swap in a full component kit. Treat `shadcn init` as a deliberate, standalone step reconciled with the token system (it rewrites global CSS / introduces its own token convention) — never bundle it into a feature change. There is intentionally **no `Select` primitive yet**: the app uses native `<select>` (styled by the base layer) in a handful of places ([PrintGeometrySection](src/features/print/PrintGeometrySection.tsx), [SlicerTemplateSection](src/features/template/SlicerTemplateSection.tsx), [FilamentStack](src/features/filaments/FilamentStack.tsx)) — adding a one-off primitive for one of them would create inconsistency, so a shared `Select` lands with shadcn and all sites migrate together.
- **Self-contained artifact goes away** — the single-file build (`build:single` / `build:artifact`) will likely be abandoned once the backend lands, so it no longer needs to constrain dependency/bundle choices.

## Commands

```bash
npm install
npm run dev             # Next.js dev server → http://localhost:3000
npm run build           # Next.js production build → .next/
npm start               # serve the production build
npm test                # vitest run (core engine, worker, hooks/components, end-to-end 3MF)
npm run test:watch      # vitest in watch mode
npm run coverage        # vitest run with a v8 coverage report → coverage/ (report-only, no gate)
npm run e2e             # Playwright end-to-end (first run: npx playwright install chromium)
npx vitest run src/core/mesh.test.ts   # a single test file
npm run typecheck       # tsc --noEmit across the app/node/test/e2e tsconfig projects
npm run lint            # oxlint
npm run format          # format everything with Prettier
npm run format:check    # verify formatting (no writes)
npx tsx scripts/cli.ts in.gray W H out.3mf [heightIn]   # headless pipeline on a raw 8-bit grey file
```

## Architecture

The pipeline is: **photo → grey → median blur → levels (black/white point, gamma) → sharpen → snap each pixel to the nearest printable tone → terraced mesh → 3MF.** The `src/core/` modules are pure and framework-free; `src/worker/` runs them off the main thread; `src/components/` + `src/features/` + `src/hooks/` + `src/lib/` + `src/App.tsx` is the React layer. Imports use a `@/` → `src/` path alias (configured in [tsconfig.app.json](tsconfig.app.json) and [vite.config.ts](vite.config.ts)).

**Core (`src/core/`)** — the whole engine, all pure functions over typed arrays:

- [pipeline.ts](src/core/pipeline.ts) — orchestrates the stages: `process()` (grey → tone indices), `buildMesh()`, `stepWedge()`. The entry point that ties the others together.
- [tones.ts](src/core/tones.ts) — the tone model. First filament is an opaque base; each later filament is a band of layers blending toward its color (full coverage ≈ TD × 0.1 mm). It simulates color at every layer height, picks heights whose tones are most evenly spaced in CIE L*, and derives swap layers. Graphic mode = one opaque tone per filament.
- [mesh.ts](src/core/mesh.ts) — builds one watertight solid from the tone grid: flat terraces, vertical walls, no T-junctions, every edge shared by exactly two triangles. `fixPinches()` removes diagonal-only contacts first.
- [threemf.ts](src/core/threemf.ts) + [template.ts](src/core/template.ts) — 3MF export (see below).
- [image.ts](src/core/image.ts) — grey conversion, median blur, levels, sharpen, quantize.
- [types.ts](src/core/types.ts) — `Settings` (`print`, `adjust`, `tones`, `filaments`) is the central config object threaded everywhere.

**Worker (`src/worker/`)** — [protocol.ts](src/worker/protocol.ts) is the message contract (Request/Response). [handler.ts](src/worker/handler.ts) holds the actual logic and caches the source `ImageBitmap` at multiple resolutions. [client.ts](src/worker/client.ts) `Engine` talks to it: previews are **latest-wins** (one in flight, one queued) so slider drags don't back up, and it **falls back to running the handler on the main thread** if the worker can't start (some sandboxes block workers). The same `createHandler` runs in both places.

**UI (React)** — feature-sliced, one component per directory, each with a barrel `index.ts`:

- [src/App.tsx](src/App.tsx) — the composition root. Calls the hooks, threads their results into the sections; holds only pure-UI state (`view`, `dragging`, `canvasRef`) and render-only derivations. No effects.
- [src/hooks/](src/hooks/) — all stateful/side-effecting logic: `useSettings` (persisted `Settings`), `useTemplate` (slicer template import/persist), `useReliefEngine` (owns the `Engine`, image loading, reactive preview, export/wedge), `useStatus`, `useCanvasPreview`.
- [src/features/](src/features/) — one folder per app section (`photo`, `print`, `adjust`, `tones`, `filaments`, `template`, `preview`, `plan`, `export`); presentational, driven by props.
- [src/components/](src/components/) — shared primitives (`Section`, `Slider`, `NumberField`, `Segmented`).
- [src/lib/](src/lib/) — browser helpers: `platform.ts` (localStorage, file save/pick), `sample.ts` (procedural sample image), `slug.ts`.

## 3MF export — the subtle part

Two modes, both in [threemf.ts](src/core/threemf.ts):

- **Bambu project (default)**: the mesh plus a real project the user saved from their slicer (a _slicer template_ — one of the built-in [defaultReliefTemplate.json](src/core/defaultReliefTemplate.json), [defaultLithophaneVertical.json](src/core/defaultLithophaneVertical.json), [defaultLithophaneFlat.json](src/core/defaultLithophaneFlat.json), picked by mode/orientation in `defaultTemplateFor()`, or one imported in-app). The template's `project_settings.config` is reused **verbatim** except the first N filament slots are recolored and layer heights set to ours. **Bambu Studio drops all config — color swaps included — unless the model's `Application` tag reads `BambuStudio-<version>`**, so we can't synthesise config and must reuse a real project. Also: `[Content_Types].xml` must **not** declare the JSON `project_settings.config` as `application/xml`, or the loader XML-parses JSON and silently drops config.
- **Plain geometry**: bare core-spec 3MF for other slicers, plus `swap-instructions.txt`.

**`color` vs `colour` — the keys are British, our code is American.** This codebase spells it **`color`** everywhere — identifiers, comments, UI copy, our own `Filament.color`. But Bambu Studio's `project_settings.config` keys are inherited from its PrusaSlicer/Slic3r lineage and are spelled the **British `colour`**: `filament_colour`, `filament_colour_type`, `default_filament_colour`, `extruder_colour`, `filament_multi_colour`. These are **protocol identifiers, not prose** — they must match the slicer byte-for-byte or Bambu silently ignores the unknown key and applies no colors on import (and `summarize()` reads the wrong key → reports 0 slots). So: never let a blanket `colour`→`color` rename touch these keys in the template JSONs ([defaultReliefTemplate.json](src/core/defaultReliefTemplate.json), [defaultLithophaneVertical.json](src/core/defaultLithophaneVertical.json), [defaultLithophaneFlat.json](src/core/defaultLithophaneFlat.json)), [template.ts](src/core/template.ts), the 3MF test assertions in [pipeline.test.ts](src/core/pipeline.test.ts), or the docs that name the literal key. Those template JSONs are real byte-for-byte Bambu exports (Prettier-ignored) — restore them from git rather than hand-editing if a find-replace ever hits them.

**`different_settings_to_system` — register every override or it silently reverts.** On import Bambu reloads the named preset (`print_settings_id`) and honours ONLY the keys listed in `project_settings.config`'s `different_settings_to_system` as overrides; any key **not** listed snaps back to the preset's value — even though our value sits right there in the config. So every setting a template changes from its stock preset must appear in that list: `projectConfigFor()` ([template.ts](src/core/template.ts)) adds the layer heights, and the lithophane template JSONs carry the rest (100% infill, `seam_position`, `brim_type`, `enable_prime_tower`, `sparse_infill_pattern`, the custom speeds, …). A value that equals the preset default needs **no** entry (it already matches). This is why the built-in templates are real Bambu exports with their override lists intact — a hand-edited value with no registration is a silent no-op on import.

**Test convention that follows from it: non-default only.** The `project_settings.config` assertions in [pipeline.test.ts](src/core/pipeline.test.ts) must verify **every** setting a template overrides from its stock preset — i.e. every key whose value differs from the preset default, including ones inherited from a genuine base export, not just the lithophane-specific choices — asserting both the value **and** its `different_settings_to_system` registration, and must **never** assert a value that only equals the preset default. Asserting a default tests the slicer's defaults, not our code, and stays green even when the override has silently snapped back; a value without its registration check is the same false green. When a setting is reverted to the default, drop its assertions entirely (don't assert the default value, and don't assert it is absent from the override list). Drive it from a single `{key: value}` map per template so the set stays complete and obviously default-free.

Read [docs/bambu-3mf-export.md](docs/bambu-3mf-export.md) before touching 3MF output — it documents the slicer's config-loading rules that constrain what this code can do.

## Automated review

After completing a batch of changes to `src/core/mesh.ts`, `src/core/tones.ts`, `src/core/pipeline.ts`, or the 3MF export path ([threemf.ts](src/core/threemf.ts) / [template.ts](src/core/template.ts)), and **before reporting the work done**, proactively launch the `pipeline-reviewer` agent (`.claude/agents/pipeline-reviewer.md`) and fold its findings into the change. Trigger it once the change is coherent — at task completion, not after every edit — since these areas fail silently (non-manifold mesh, dropped Bambu config, uneven CIE L\* tones). No need to wait for an explicit request.

Likewise, after a batch of changes to the design system — [src/index.css](src/index.css), [src/lib/cn.ts](src/lib/cn.ts), the UI primitives in [src/components/](src/components/), or the feature components in [src/features/](src/features/) — and **before reporting the work done**, launch the `design-system-reviewer` agent (`.claude/agents/design-system-reviewer.md`) and fold its findings in. These areas fail silently too (an unregistered `cn()` token dropping a size/override, a `color-mix` token compiling opaque under `@theme inline`, unlayered CSS outranking utilities). It runs the `tailwind-tokens-validate` skill for the mechanical checks.

Likewise, after a batch of changes to tests or test infra — `src/**/*.test.*`, the shared fixtures in [src/test/](src/test/), [vitest.config.ts](vitest.config.ts), or the [e2e/](e2e/) specs — and **before reporting the work done**, launch the `test-reviewer` agent (`.claude/agents/test-reviewer.md`) and fold its findings in. Tests fail silently too (a stray `.only` skipping the rest of a file, a DOM spec missing its `// @vitest-environment jsdom` pragma, an assertion-less test, a re-defined LCG, or a cast that hides contract drift). It runs the `vitest-health` skill for the mechanical checks; the conventions it reviews against are in [.claude/rules/testing.md](.claude/rules/testing.md).

Likewise, after a batch of changes to the server/API/data/auth layer — `src/server/**` (data access, auth, mappers, models, blob), `app/api/**`, the Zod contract [src/lib/library-types.ts](src/lib/library-types.ts), or the client data layer [src/lib/store.ts](src/lib/store.ts) — and **before reporting the work done**, launch the `server-reviewer` agent (`.claude/agents/server-reviewer.md`) and fold its findings in. This layer fails silently and severely (a `data.ts` query missing its `userId` filter leaks another user's documents, an `app/api` route missing `requireUserId()` serves data unauthenticated, a hand-rolled validator drifting from the Zod contract, or a `colour`→`color` rename dropping Bambu config). It runs the `server-contract-validate` skill for the mechanical checks.

## Testing

Vitest config is in [vitest.config.ts](vitest.config.ts) (kept out of the Vite build config). Three layers:

- **Unit (Node, the default):** pure `src/core/` logic plus extracted helpers — the bulk of coverage. Tests sit next to their module as `*.test.ts`. Shared fixtures (seeded RNG, median/volume oracles, preset filament builders) live in [src/test/helpers.ts](src/test/helpers.ts) — reuse them, don't re-define a local LCG.
- **Hook/component (jsdom):** opt a spec into the DOM per-file with a `// @vitest-environment jsdom` pragma (keeps the fast Node default everywhere else). Uses `@testing-library/react`; `src/test/setup.ts` wires jest-dom + cleanup.
- **End-to-end (Playwright):** specs in [e2e/](e2e/) run against `npm run dev`; excluded from Vitest. They cover what jsdom can't — canvas painting, the real Web Worker round-trip, and the file download → 3MF (validated against the Bambu loader rules).

Testability seams exist so logic can be unit-tested without the browser — prefer them over polyfilling: `createHandler(post, { toGray })` injects the rasterizer, `new Engine({ workerFactory, decode })` injects the worker/decoder, and `main(argv, io)` in [scripts/cli.ts](scripts/cli.ts) injects file I/O. When adding logic to a worker/React/DOM-bound file, extract the pure part (as was done for `computeAutoLevels`, `histogram`, `applyCornerAlpha`, `mergeSettings`, `profiles.ts`, the `saveFile` decision helpers) rather than writing a browser-only test. Coverage (`npm run coverage`, v8) is **report-only** — no CI gate yet.

## Styling

Tailwind v4, CSS-first ([src/index.css](src/index.css) — no `tailwind.config.js`). The design system is **tokens → reusable components → utilities**, so systemic decisions change in one place:

- **Tokens are the single source of truth.** Colors, fonts, font sizes, radius, shadows, and the layout breakpoints are exposed to Tailwind in the `@theme inline` block of [src/index.css](src/index.css) (`--color-*`, `--font-*`, `--text-*`, `--radius-*`, `--shadow-*`, `--breakpoint-*`). Color tokens map onto the raw themeable `:root` vars (`--color-primary: var(--accent-fill)`, etc.), which carry the light/dark values — so `bg-primary` / `text-foreground` switch with the theme automatically. Radius is `rounded-sm`/`-control`/`-card` and shadows are `shadow-card`/`-ring`/`-swatch`/`-stage`. Change a brand color, a size, or a radius here (or in the raw var) and it updates everywhere. `@custom-variant dark` targets `[data-theme='dark']`.
- **Type is a set of _roles_, not a size scale.** Each `--text-*` token bundles size **plus** weight/line-height/letter-spacing (via the v4 `--text-<name>--font-weight` / `--line-height` / `--letter-spacing` keys), so a role is used **alone** — compose only orthogonal bits (`uppercase`, color, `font-display`) on top, never a `font-*` weight to "fix" it. The roles: `text-title` (22/700, brand), `text-heading` (12/600/uppercase-tracking, section labels — used as `text-heading uppercase text-muted`), `text-body` (14/400, default/table/control text), `text-label` (14/400, field labels, table `th`, links), `text-caption` (12/400, hints/units/notes/figures). `text-label` is intentionally a **semantic alias** of `text-body` — identical size/weight, but used on labelled UI so the intent reads in the markup; don't "fix" it by adding a `font-*` weight. (`font-*` can still override a role's weight for genuine emphasis, e.g. a bold `<summary>` — but that's emphasis, not role-building.)
- **Consume tokens via utilities, don't scatter raw values.** Prefer a token utility (`bg-primary`, `rounded-control`, `shadow-card`, `text-caption`, `text-muted`) over a hardcoded color/size/radius/shadow — no arbitrary `text-[13px]` / `rounded-[5px]` / `shadow-[…]` / `bg-[color-mix(…)]`. Only make a value a token if it's a _systemic_ design decision — don't tokenise one-off layout numbers; those are just utilities (`flex items-center gap-4 p-6`). Derived brand/surface tints are tokens too: `bg-primary-wash` (faint accent), `bg-primary-soft` (translucent accent fill), `bg-surface-overlay` (semi-transparent surface).
- **`color-mix()` tokens must NOT go in `@theme inline`.** The `inline` color parser extracts only the base color and silently drops the mix (e.g. `bg-primary-wash` compiled to a fully-opaque `var(--accent-fill)`). Put any token whose value is a `color-mix(…)` (or other composed color) in the plain `@theme {…}` block in [src/index.css](src/index.css) instead — it emits as a real custom property the utility references (with an `@supports` fallback), and still themes via the nested `var()`. After adding one, grep the built CSS to confirm the `color-mix` survived.
- **Reusable primitives** ([src/components/](src/components/)) encapsulate a component's look in token utilities so features don't re-decide it: `Button` (variant map), `Card`, `Panel`, `Section`, `Slider`, `NumberField`, `Segmented`, `DropZone`, `ResettableLabel`, and `Hint` (the muted note paragraph — the one place the small-copy line-height lives). Variants are a `variant → classes` map merged with [cn()](src/lib/cn.ts) (clsx + tailwind-merge), which also lets callers override via `className`. No `cva`/`tailwind-variants` yet (revisit when shadcn/ui lands, per Planned direction).
- **`cn()` must know every custom token that shares a prefix with a default scale.** tailwind-merge only recognises the default scale values, so it mis-merges our custom ones: `text-caption`/`text-label`/… are read as text-_colors_ (a role + color collide → size dropped), and `rounded-control`/`rounded-card` are unrecognised (they never collide → a radius override silently fails). Shadows are the same trap: the default shadow scale is t-shirt sizes only, so `shadow-card`/`-ring`/`-swatch`/`-stage` never collide and a `className` shadow override keeps _both_ shadows. [cn.ts](src/lib/cn.ts) fixes all three with `extendTailwindMerge` (custom type roles in the `font-size` group, custom radii in `rounded`, custom shadows in the `shadow` theme scale). Font-family and color tokens merge correctly with no entry (the color scale is `isAny`). **When you add a new `--text-<role>`, `--radius-<name>`, or `--shadow-<name>`, add it to the matching list in cn.ts**, or it'll silently drop/fail inside any `cn()` (Button variants, Card, Hint, …).
- **Features** ([src/features/](src/features/)) compose primitives and use layout utilities in JSX directly; they hold no semantic CSS classes.
- **What stays in [src/index.css](src/index.css):** only the token layer plus base styling utilities can't express — `body`, `:focus-visible`, `input`/`select` defaults, `prefers-reduced-motion`, and the color-picker `::-webkit-*` pseudo-elements. No per-component semantic classes.
- **Hand-written CSS must be layered.** Put element/base rules in `@layer base {…}`, reusable classes (e.g. `.swatch-input`) in `@layer components {…}`, and custom utilities via `@utility` (e.g. `@utility num`). This is required, not cosmetic: unlayered CSS outranks Tailwind's `@layer utilities`, so an unlayered `input {…}` rule silently beats `pr-9.5`/`h-7`/`bg-*` on that element. Keeping base in `@layer base` lets utilities win (while still beating preflight).

## Notes

- Anonymous users keep filament profiles + settings in localStorage (JSON import/export); signed-in users also get a server-backed library and saved projects with a 3MF export history (Phases 3–5).
- PrusaSlicer color changes aren't written — use Plain 3MF + swap-instructions.txt.
- TypeScript is split into project references ([tsconfig.app.json](tsconfig.app.json), [tsconfig.node.json](tsconfig.node.json)); `npm run typecheck` runs `tsc --noEmit` across the app/node/test/e2e projects, separately from `npm run build` (`next build`, which also runs its own TypeScript pass).
- Formatting is **Prettier** ([.prettierrc.json](.prettierrc.json): no semicolons, single quotes, 100 cols); linting is **oxlint**. They're complementary — oxlint doesn't enable formatting rules, so there's no bridge config. Run `npm run format` before committing. The template JSONs ([defaultReliefTemplate.json](src/core/defaultReliefTemplate.json), [defaultLithophaneVertical.json](src/core/defaultLithophaneVertical.json), [defaultLithophaneFlat.json](src/core/defaultLithophaneFlat.json)) are kept byte-for-byte and are Prettier-ignored ([.prettierignore](.prettierignore)).
- **Deferred blob-storage hardening** (Phase 4, [app/api/blob/](app/api/blob/)) — future work, not done:
  - Blob deletes ([app/api/blob/route.ts](app/api/blob/route.ts)) are auth-gated but **not ownership-checked** — any signed-in user could delete any blob URL. Low risk today (URLs are unguessable random UUIDs, surfaced only to the owner, and `del` is idempotent); tighten later by verifying the URL is referenced by one of the caller's own docs.
  - **No per-user storage quota** on uploads (only a 50 MB/file cap in [app/api/blob/upload/route.ts](app/api/blob/upload/route.ts)); enforce per-user quotas before this is a real multi-user service.
- **Deferred MongoDB Atlas network hardening** — the Atlas cluster's IP allowlist is currently `0.0.0.0/0` (allow from anywhere). This was needed because Vercel serverless functions egress from dynamic IPs, so a login (Auth.js MongoDB adapter → `getUserByAccount`) failed with `MongooseServerSelectionError` and surfaced as a `Configuration` 500 on `/api/auth/callback/google`. Security currently rests on the connection-string credentials + TLS. Tighten later by giving Vercel a static egress (static IP / NAT gateway) or Atlas PrivateLink and allowlisting only those ranges instead of the whole internet.
