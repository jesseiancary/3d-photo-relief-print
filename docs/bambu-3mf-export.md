# Bambu Studio / OrcaSlicer 3MF export

Notes on why the 3MF exporter (`src/core/threemf.ts`, `src/core/template.ts`) is built the way it
is. Most of this was learned the hard way against Bambu Studio 02.08; the rules are enforced by the
slicer's loader, not by the 3MF spec, so they aren't obvious from the file format alone.

## The core problem: config is silently dropped

A 3MF can carry a whole slicer project under `Metadata/` — `project_settings.config` (printer/print/
filament settings), `slice_info.config`, and `custom_gcode_per_layer.xml` (the **filament swaps** that
make a layered relief print in color). Bambu Studio will **ignore all of it** unless one condition is
met:

> The model's `<metadata name="Application">` tag in `3D/3dmodel.model` must start with
> **`BambuStudio-<version>`** (e.g. `BambuStudio-02.08.02.61`).

The loader (`_handle_end_metadata` in `bbs_3mf.cpp`) reads the version from after that prefix. Any other
value — including our old `Photo Relief` — leaves the version unset and sets `dont_load_config = true`,
which skips **everything** under `Metadata/`.

Symptom by version:

- **~02.08.02:** popup _"The 3mf file has invalid config, load geometry data only."_
- **02.08.03+:** loads quietly as geometry only (no popup), swaps just missing.

Consequence: the MVP's embedded swaps never reached the slicer at all. `swap-instructions.txt` was the
only thing that worked, because a human read it.

## Why we reuse a template instead of synthesising config

Bambu's `project_settings.config` must be the slicer's **complete, versioned schema** — hundreds of
keys, matched to the installed version. A lean/hand-written config (even one that's valid JSON and
names the right presets) is not enough; the loader still rejects it. We tried:

- A minimal preset-referencing config → rejected.
- A config cloned from a real project but with the filament arrays resized → risky: the current P2S
  schema (v02.08) stores per-filament arrays **doubled/tripled by nozzle variant** (lengths like 4, 8,
  12, 16 for 4 filaments), and the layouts differ per key, so resizing the filament count by hand
  produces length mismatches that get the config rejected.

So the app doesn't generate config. It reuses a **slicer template**: a real project the user saved once
from their slicer (`File → Save Project`). At export we change only what depends on the photo:

- recolor the first N filament slots to the stack (`filament_colour`),
- select the layer-height quality preset and bundle its per-height settings: for the built-in P2S
  templates, the layer-height dropdown sets `print_settings_id` to the matching `X.XXmm High Quality
@BBL P2S` preset, writes `layer_height` / `initial_layer_print_height` (the mesh is built to that
  height + a fixed 0.2 mm first layer, so swap heights land on layer boundaries), and copies in that
  preset's per-height tunings — the `QUALITY_DELTA` table in `template.ts` (shell layers, wall/infill/
  overhang speeds, color-penetration layers, …, the 14 keys that actually differ between the four
  quality presets and can affect the print), extracted from real exports. Keys gated off in every
  built-in template (`support_*` under `enable_support: 0`, `ironing_flow` under `ironing_type: no
ironing`) are excluded as inert. All bundled keys are registered in `different_settings_to_system`
  so the file slices with the exact values even if the installed preset differs or is missing; keys a
  template already registers deliberately (lithophane slow speeds, flat top-shell choices) are
  skipped so the bundle can't clobber them. For a **custom imported** template — whose preset we
  can't know — we only force `layer_height` / `initial_layer_print_height` (no delta), as below, to
  keep the swaps aligned.
- copy the template's `Application` tag onto the model.

Everything else — machine G-code, bed shape, temperatures, the whole schema — comes straight from a
project the slicer itself wrote, so it's correct by construction. Slots beyond the stack are left as the
template had them (unused by the print). See `projectConfigFor()` in `src/core/template.ts`.

There are three built-in templates, selected by mode/orientation in `defaultTemplateFor()`
(`src/core/template.ts`): `src/core/defaultReliefTemplate.json` (relief; Bambu Lab P2S 0.4 nozzle,
0.08 mm, 100% infill, 1 wall), `src/core/defaultLithophaneVertical.json` (standing lithophane;
authored on the `0.20mm Standard @BBL P2S` preset with 15 registered overrides — 100% solid infill,
back seam, no brim, zig-zag infill, slow lithophane speeds; prime tower follows the preset), and
`src/core/defaultLithophaneFlat.json` (flat lithophane; a genuine solid-infill export — 100% infill +
8 top shells over a slow top surface, all registered). All three are real Bambu P2S projects. **Any
key that deviates from the named preset must be listed in `different_settings_to_system` or Bambu
reverts it to the preset value on import.** Note the layer-height dropdown repoints the `builtin`
templates (including these two lithophane ones, authored on Standard) onto the `X.XXmm High Quality
@BBL P2S` family at export via `print_settings_id`, and bundles that preset's per-height tunings
(`QUALITY_DELTA`) as registered overrides (see `QUALITY_LEVELS` / `projectConfigFor`): the templates'
own registered overrides are absolute values and survive the repoint, and the per-height delta is
written+registered too, so the only keys that follow the High Quality preset are those identical
across all four heights — which is the intended quality-family switch. Delta keys a lithophane
template already pins (its slow speeds, flat's top shells) are skipped, so those are preserved. Users
import their own for a different printer via the Slicer template panel; `parseTemplate()` extracts the
config + Application tag from any saved project 3MF (no `builtin` flag → layer heights forced, no
delta bundled).

## Other gotchas

- **Overridden config keys must be listed in `different_settings_to_system`, or the slicer
  reverts them.** `project_settings.config` is a full snapshot, but on import Bambu reloads the
  named presets (`print_settings_id`, etc.) and only keeps as user overrides the keys named in
  `different_settings_to_system`. Any key that isn't listed snaps back to the preset's value —
  so writing a key into the config isn't enough on its own; it must also be added to that array's
  **process slot (index 0)**. The array is `[process, filament×N, printer]`. For a **custom**
  template `projectConfigFor()` registers our two layer-height keys there; for the **built-in**
  templates it registers the layer heights **plus** the selected quality preset's per-height delta
  (`QUALITY_DELTA`), and names that preset via `print_settings_id` — so the bundled values stick on
  import. (Filament colors are exempt — Bambu applies `filament_colour` as a project/extruder
  assignment that survives without an override entry.)
- **`[Content_Types].xml` must not declare `project_settings.config` as `application/xml`.** It's JSON.
  If declared as XML, the loader XML-parses JSON, fails, and drops all config — same "geometry only"
  outcome. Bambu's own files don't declare the `.config` parts in Content_Types at all; the loader reads
  them by name. We only declare `rels`, `model`, and `txt`.
- **Application version should be ≤ the installed slicer**, or the user gets a "newer version" dialog.
  Reusing the template's own tag handles this automatically.
- Printer identity is flexible on load — a P1S project opens fine on a P2S. The "invalid config" error
  was never about the printer; it was always the Application tag / config completeness.

## Two export modes

- **Bambu project** (`write3mf` with a `template`): the mesh as a referenced object plus the template's
  config (recolored), `model_settings.config`, `slice_info.config`, and `custom_gcode_per_layer.xml`.
  Opens in Bambu Studio / OrcaSlicer ready to slice with the swaps loaded.
- **Plain geometry** (`write3mf` with `template: null`): a bare core-spec 3MF plus
  `swap-instructions.txt`, for any other slicer (PrusaSlicer, Cura, …).
