/**
 * A "slicer template" is a real Bambu Studio / OrcaSlicer project the user saved once, whose
 * settings we reuse for every export. This is the only reliable way to make a 3MF that the slicer
 * accepts: the loader ignores config unless the model's Application tag names the slicer (e.g.
 * "BambuStudio-02.08.02.61"), and the project config must be the slicer's own complete, versioned
 * schema. We can't synthesise that, so we carry a template and change only the filament-dependent
 * bits (colors) plus the layer height at export time.
 */
import { strFromU8, unzipSync } from 'fflate'

import defaultLithophaneFlat from './defaultLithophaneFlat.json'
import defaultLithophaneVertical from './defaultLithophaneVertical.json'
import defaultReliefTemplate from './defaultReliefTemplate.json'
import type { Filament, PrintSettings, Settings } from './types'

export interface SlicerTemplate {
  /** the 3D/3dmodel.model Application tag, e.g. "BambuStudio-02.08.02.61" — reused verbatim */
  application: string
  /** the parsed project_settings.config */
  config: Record<string, unknown>
  /** true only for the three shipped DEFAULT_*_TEMPLATE below. A user-imported template
   *  (`parseTemplate`) never sets it. Must be a value on the object — NOT a reference-identity check —
   *  because the template is structured-cloned across the Web Worker boundary (postMessage), which
   *  breaks identity but preserves this flag. `projectConfigFor` reads it to decide whether to bundle
   *  the quality preset's per-height settings (built-in) or just force our layer heights (custom). */
  builtin?: boolean
}

/** The selectable quality levels for the layer-height dropdown: each layer height paired with the
 *  Bambu process preset the built-in templates name as `print_settings_id`. All four were verified
 *  against real `@BBL P2S` exports, each with a 0.2 mm first layer.
 *
 *  The preset names are written out in full — NOT derived by substituting into one format string —
 *  so a different family can be dropped in per height later (e.g. a `"0.12mm Standard @BBL P2S"`)
 *  without reworking a template literal. */
export const QUALITY_LEVELS = [
  { layerMm: 0.08, printSettingsId: '0.08mm High Quality @BBL P2S' },
  { layerMm: 0.12, printSettingsId: '0.12mm High Quality @BBL P2S' },
  { layerMm: 0.16, printSettingsId: '0.16mm High Quality @BBL P2S' },
  { layerMm: 0.2, printSettingsId: '0.20mm High Quality @BBL P2S' },
] as const

/** The per-height process settings that actually differ between the four `X.XXmm High Quality @BBL
 *  P2S` presets — extracted from real exports. Everything else in those presets is identical across
 *  heights, so only this delta needs to travel with the file. `projectConfigFor` writes these into a
 *  built-in export's config and registers them in `different_settings_to_system`, so the 3MF slices
 *  with these exact values regardless of which preset is installed (the import can customize or lack
 *  the named preset and our tunings still apply). Keys a template already registers deliberately
 *  (the lithophane slow speeds, the flat top-shell choices) are skipped so they aren't clobbered.
 *  Array values are the P2S nozzle-variant triples (length 3, matching every template's schema).
 *
 *  Settings that can't affect a relief or lithophane print are excluded even though they vary across
 *  the presets: the three `support_*` keys (every built-in template has `enable_support: "0"`, and
 *  these prints have no overhangs needing support — the vertical lithophane uses its own scaffold
 *  meshes, not slicer supports) and `ironing_flow` (every template has `ironing_type: "no ironing"`),
 *  so they would be inert registered no-ops. */
export const QUALITY_DELTA: Record<string, Record<string, string | string[]>> = {
  '0.08': {
    bottom_color_penetration_layers: '7',
    bottom_shell_layers: '7',
    gap_infill_speed: ['210', '210', '210'],
    inner_wall_speed: ['120', '120', '120'],
    internal_solid_infill_speed: ['150', '150', '150'],
    overhang_1_4_speed: ['0', '60', '60'],
    overhang_2_4_speed: ['60', '30', '30'],
    overhang_3_4_speed: ['40', '10', '10'],
    overhang_4_4_speed: ['20', '10', '10'],
    smooth_coefficient: '1',
    sparse_infill_speed: ['150', '150', '150'],
    top_color_penetration_layers: '9',
    top_shell_layers: '9',
    top_shell_thickness: '0.8',
  },
  '0.12': {
    bottom_color_penetration_layers: '5',
    bottom_shell_layers: '5',
    gap_infill_speed: ['230', '230', '230'],
    inner_wall_speed: ['150', '150', '150'],
    internal_solid_infill_speed: ['180', '180', '180'],
    overhang_1_4_speed: ['0', '60', '60'],
    overhang_2_4_speed: ['60', '30', '30'],
    overhang_3_4_speed: ['40', '10', '10'],
    overhang_4_4_speed: ['20', '10', '10'],
    smooth_coefficient: '1',
    sparse_infill_speed: ['180', '180', '180'],
    top_color_penetration_layers: '5',
    top_shell_layers: '5',
    top_shell_thickness: '0.6',
  },
  '0.16': {
    bottom_color_penetration_layers: '4',
    bottom_shell_layers: '4',
    gap_infill_speed: ['250', '250', '250'],
    inner_wall_speed: ['150', '150', '150'],
    internal_solid_infill_speed: ['200', '200', '200'],
    overhang_1_4_speed: ['60', '60', '60'],
    overhang_2_4_speed: ['30', '30', '30'],
    overhang_3_4_speed: ['10', '10', '10'],
    overhang_4_4_speed: ['10', '10', '10'],
    smooth_coefficient: '4',
    sparse_infill_speed: ['200', '200', '200'],
    top_color_penetration_layers: '6',
    top_shell_layers: '6',
    top_shell_thickness: '1',
  },
  '0.2': {
    bottom_color_penetration_layers: '3',
    bottom_shell_layers: '3',
    gap_infill_speed: ['250', '250', '250'],
    inner_wall_speed: ['150', '150', '150'],
    internal_solid_infill_speed: ['200', '200', '200'],
    overhang_1_4_speed: ['60', '60', '60'],
    overhang_2_4_speed: ['30', '30', '30'],
    overhang_3_4_speed: ['10', '10', '10'],
    overhang_4_4_speed: ['10', '10', '10'],
    smooth_coefficient: '4',
    sparse_infill_speed: ['200', '200', '200'],
    top_color_penetration_layers: '5',
    top_shell_layers: '5',
    top_shell_thickness: '1',
  },
}

/** Selectable layer heights (mm) for the quality dropdown, derived from `QUALITY_LEVELS`. */
export const QUALITY_LAYER_HEIGHTS = QUALITY_LEVELS.map((q) => q.layerMm)

/** Every quality preset uses a 0.2 mm first layer (verified against real exports), so the first
 *  layer is a fixed constant rather than a user setting — the terraced mesh and swap Z-heights are
 *  built to it so they land on the slicer's layer boundaries. */
export const QUALITY_FIRST_LAYER_MM = 0.2

/** The `print_settings_id` a given layer height inherits from, looked up in `QUALITY_LEVELS`. The
 *  input is snapped first (via `snapQualityLayer`) so an off-grid value still resolves to a real
 *  preset rather than a non-existent one. */
export function printSettingsIdFor(layerMm: number): string {
  const snapped = snapQualityLayer(layerMm)
  const level = QUALITY_LEVELS.find((q) => q.layerMm === snapped)
  return (level ?? QUALITY_LEVELS[0]).printSettingsId
}

/** Snap a layer height to the nearest selectable quality value. A persisted (old free-input) or
 *  printer-profile `layerMm` outside the dropdown set would otherwise name a non-existent preset
 *  (`printSettingsIdFor(0.1)` → "0.10mm High Quality @BBL P2S") and, with the layer height no longer
 *  written, slice at a height the mesh wasn't built for. Used when loading settings and selecting a
 *  printer so only the four real quality heights ever reach export. */
export function snapQualityLayer(layerMm: number): number {
  return QUALITY_LAYER_HEIGHTS.reduce((best, mm) =>
    Math.abs(mm - layerMm) < Math.abs(best - layerMm) ? mm : best,
  )
}

export interface TemplateSummary {
  application: string
  printer: string
  version: string
  filamentSlots: number
}

/** Built-in template for RELIEF exports (and the generic baseline a custom import replaces). */
export const DEFAULT_RELIEF_TEMPLATE: SlicerTemplate = {
  ...(defaultReliefTemplate as SlicerTemplate),
  builtin: true,
}

/** Built-in template for VERTICAL lithophane exports: the MakerWorld-reference Bambu P2S project on the
 *  stock `0.20mm Standard @BBL P2S` preset, carrying 15 deliberate overrides — 100% solid infill
 *  (`sparse`/`skin`/`skeleton_infill_density`), `seam_position: back`, `brim_type: no_brim`, zig-zag
 *  (Rectilinear) infill pattern, and slow lithophane speeds (outer/inner wall + top surface 45,
 *  internal-solid/sparse infill 45, gap infill 80, initial layer 15, travel 80). `enable_prime_tower` is
 *  no longer overridden — it follows the preset (inert for a single-material print: no tool changes → no
 *  tower). Each deviates from the preset, so all 15 are listed in `different_settings_to_system` and Bambu keeps
 *  them on import instead of snapping them to the preset defaults; `projectConfigFor` additionally
 *  registers the layer heights (see it — unregistered keys revert). Single translucent material; only
 *  slot 0 is recolored. */
export const DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE: SlicerTemplate = {
  ...(defaultLithophaneVertical as SlicerTemplate),
  builtin: true,
}

/** Built-in template for FLAT lithophane exports: a genuine solid-infill Bambu P2S project optimized for
 *  a panel lying on the bed — 100% infill (light passes straight down through the layer stack, so sparse
 *  infill would cast grid shadows and wash out the dark regions) over a slow 30 mm/s top surface, with
 *  the image-bearing top face bumped to 8 top-shell layers. All of these deviate from the stock preset
 *  and are listed in `different_settings_to_system`, so Bambu keeps them on import rather than reverting
 *  to the stock 15% grid. Single translucent material; only slot 0 is recolored. */
export const DEFAULT_LITHOPHANE_FLAT_TEMPLATE: SlicerTemplate = {
  ...(defaultLithophaneFlat as SlicerTemplate),
  builtin: true,
}

/** The built-in template for the given mode/orientation, before any custom import: relief → the relief
 *  template; lithophane → the vertical or flat template per `lithophane.vertical`. App.tsx uses this
 *  when the user has NOT imported a custom template (a custom import wins in every mode). */
export function defaultTemplateFor(s: Settings): SlicerTemplate {
  if (s.mode === 'lithophane')
    return s.lithophane.vertical
      ? DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE
      : DEFAULT_LITHOPHANE_FLAT_TEMPLATE
  return DEFAULT_RELIEF_TEMPLATE
}

export function summarize(t: SlicerTemplate): TemplateSummary {
  const c = t.config
  return {
    application: t.application,
    printer: String(c.printer_settings_id ?? 'Unknown printer'),
    version: String(c.version ?? '?'),
    filamentSlots: Array.isArray(c.filament_colour) ? c.filament_colour.length : 0,
  }
}

/** Extract a template from an imported .3mf project the user saved from their slicer. */
export function parseTemplate(bytes: Uint8Array): SlicerTemplate {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new Error("That file isn't a valid 3MF.")
  }
  const cfgRaw = files['Metadata/project_settings.config']
  if (!cfgRaw)
    throw new Error(
      'No project settings in that 3MF. Save it as a project from Bambu Studio / OrcaSlicer (File → Save Project), not as an STL/geometry export.',
    )
  const model = files['3D/3dmodel.model']
  const application = model
    ? (strFromU8(model).match(/name="Application">([^<]+)</)?.[1] ?? '')
    : ''
  if (!application.includes('-'))
    throw new Error(
      `That project's Application tag is "${application || 'missing'}". It must name a version, like "BambuStudio-02.08.02.61", or the slicer ignores the settings.`,
    )
  let config: Record<string, unknown>
  try {
    config = JSON.parse(strFromU8(cfgRaw))
  } catch {
    throw new Error('The project settings in that 3MF are not valid JSON.')
  }
  return { application, config }
}

/**
 * project_settings.config for an export: the template's config with the first N filament slots
 * recolored to the stack. For the built-in templates we select the matching quality preset
 * (`print_settings_id` from the dropdown's layer height) and bundle that preset's per-height
 * settings (`QUALITY_DELTA`) plus the layer heights as registered overrides, so the slice matches
 * the mesh even if the installed preset differs. For a custom imported template we only force our
 * layer heights. Slots beyond the stack are left as the template had them (unused by the print).
 */
export function projectConfigFor(
  t: SlicerTemplate,
  filaments: Filament[],
  p: PrintSettings,
): { text: string; warning?: string } {
  const c: Record<string, unknown> = { ...t.config }
  const slots = Array.isArray(c.filament_colour) ? (c.filament_colour as string[]).length : 0
  const color = Array.isArray(c.filament_colour) ? [...(c.filament_colour as string[])] : []
  filaments.forEach((f, i) => {
    if (i < color.length) color[i] = f.color.toUpperCase()
  })
  c.filament_colour = color
  // Bambu reloads the named process preset on import and only honours keys listed in
  // different_settings_to_system as overrides; keys absent from it snap back to the preset's
  // value. The process slot is index 0.
  const diffs = Array.isArray(c.different_settings_to_system)
    ? [...(c.different_settings_to_system as string[])]
    : ['']
  const process = new Set((diffs[0] ?? '').split(';').filter(Boolean))
  if (t.builtin) {
    // Built-in P2S templates: the dropdown's layer height picks the matching quality preset
    // (print_settings_id) AND we bundle that preset's per-height settings as registered overrides,
    // so the export slices with the exact tunings even if the installed preset differs or is
    // missing. The mesh is built to this layer height + the fixed 0.2 mm first layer
    // (QUALITY_FIRST_LAYER_MM), and both are written+registered so the swap Z-heights land on layer
    // boundaries. Keys this template already registers deliberately (lithophane slow speeds, flat
    // top-shell choices) are left untouched — skip them so the bundle can't clobber them.
    const snapped = snapQualityLayer(p.layerMm)
    c.print_settings_id = printSettingsIdFor(p.layerMm)
    c.layer_height = String(snapped)
    c.initial_layer_print_height = String(QUALITY_FIRST_LAYER_MM)
    process.add('layer_height')
    process.add('initial_layer_print_height')
    for (const [k, v] of Object.entries(QUALITY_DELTA[String(snapped)] ?? {})) {
      if (process.has(k)) continue // template pins this key on purpose — keep its value
      c[k] = v
      process.add(k)
    }
  } else {
    // Custom imported template: we don't know its preset's layer heights, so keep forcing ours and
    // registering them, as before, to keep the swap heights aligned to the mesh. Since the "First
    // Layer" control is gone, firstLayerMm is the pinned 0.2 (QUALITY_FIRST_LAYER_MM) — the mesh is
    // built to it and we register it, so the export is self-consistent; a custom preset's own first
    // layer is intentionally overridden to 0.2 (its layer height still comes from p.layerMm).
    c.layer_height = String(p.layerMm)
    c.initial_layer_print_height = String(p.firstLayerMm)
    process.add('layer_height')
    process.add('initial_layer_print_height')
  }
  diffs[0] = [...process].join(';')
  c.different_settings_to_system = diffs
  const warning =
    filaments.length > slots
      ? `The stack has ${filaments.length} filaments but the template has ${slots} slots. Save a template with at least ${filaments.length} filaments and import it, or the extra colors won't be set.`
      : undefined
  return { text: JSON.stringify(c), warning }
}
