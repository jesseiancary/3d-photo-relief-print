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
}

export interface TemplateSummary {
  application: string
  printer: string
  version: string
  filamentSlots: number
}

/** Built-in template for RELIEF exports (and the generic baseline a custom import replaces). */
export const DEFAULT_RELIEF_TEMPLATE = defaultReliefTemplate as SlicerTemplate

/** Built-in template for VERTICAL lithophane exports: the MakerWorld-reference Bambu P2S project on the
 *  stock `0.20mm Standard @BBL P2S` preset, carrying 16 deliberate overrides — 100% solid infill
 *  (`sparse`/`skin`/`skeleton_infill_density`), `seam_position: back`, `brim_type: no_brim`,
 *  `enable_prime_tower: 0`, zig-zag (Rectilinear) infill pattern, and slow lithophane speeds (outer/inner
 *  wall + top surface 45, internal-solid/sparse infill 45, gap infill 80, initial layer 15, travel 80).
 *  Each deviates from the preset, so all 16 are listed in `different_settings_to_system` and Bambu keeps
 *  them on import instead of snapping them to the preset defaults; `projectConfigFor` additionally
 *  registers the layer heights (see it — unregistered keys revert). Single translucent material; only
 *  slot 0 is recolored. */
export const DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE = defaultLithophaneVertical as SlicerTemplate

/** Built-in template for FLAT lithophane exports: a genuine solid-infill Bambu P2S project optimized for
 *  a panel lying on the bed — 100% infill (light passes straight down through the layer stack, so sparse
 *  infill would cast grid shadows and wash out the dark regions) over a slow 30 mm/s top surface, with
 *  the image-bearing top face bumped to 8 top-shell layers. All of these deviate from the stock preset
 *  and are listed in `different_settings_to_system`, so Bambu keeps them on import rather than reverting
 *  to the stock 15% grid. Single translucent material; only slot 0 is recolored. */
export const DEFAULT_LITHOPHANE_FLAT_TEMPLATE = defaultLithophaneFlat as SlicerTemplate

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
 * recolored to the stack and the layer height forced to ours (so the swap heights land on layer
 * boundaries). Slots beyond the stack are left as the template had them (unused by the print).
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
  c.layer_height = String(p.layerMm)
  c.initial_layer_print_height = String(p.firstLayerMm)
  // Bambu reloads the named process preset on import and only honours keys listed in
  // different_settings_to_system as overrides; keys absent from it snap back to the preset's
  // value. Register our layer heights (the process slot is index 0) or they'd be ignored.
  const diffs = Array.isArray(c.different_settings_to_system)
    ? [...(c.different_settings_to_system as string[])]
    : ['']
  const process = new Set((diffs[0] ?? '').split(';').filter(Boolean))
  process.add('layer_height')
  process.add('initial_layer_print_height')
  diffs[0] = [...process].join(';')
  c.different_settings_to_system = diffs
  const warning =
    filaments.length > slots
      ? `The stack has ${filaments.length} filaments but the template has ${slots} slots. Save a template with at least ${filaments.length} filaments and import it, or the extra colors won't be set.`
      : undefined
  return { text: JSON.stringify(c), warning }
}
