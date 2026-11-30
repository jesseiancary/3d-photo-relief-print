import type { Filament, Settings } from './types'

let n = 0
export const newId = () => `f${Date.now().toString(36)}${(n++).toString(36)}`

/**
 * TD values: Bambu Black / Blue Gray / Jade White come from a published HueForge project that printed well
 * with them. Elegoo Silk Silver is a PLACEHOLDER — silk filaments read by sheen more than translucency,
 * so calibrate it with the step wedge.
 */
export const FILAMENT_PRESETS: Omit<Filament, 'id'>[] = [
  { name: 'Elegoo Black', color: '#111111', td: 0.6, layers: null },
  { name: 'Elegoo Silk Silver', color: '#A8ABB0', td: 2.0, layers: null },
  { name: 'Bambu Basic Blue Gray', color: '#5B6579', td: 3.0, layers: null },
  { name: 'Bambu Basic Jade White', color: '#FFFFFF', td: 5.0, layers: null },
]

export const defaultFilaments = (): Filament[] =>
  [FILAMENT_PRESETS[0], FILAMENT_PRESETS[1], FILAMENT_PRESETS[3]].map((f) => ({
    ...f,
    id: newId(),
  }))

export const defaultSettings = (): Settings => ({
  mode: 'relief',
  print: {
    heightIn: 8,
    baseMm: 0.56,
    layerMm: 0.08,
    firstLayerMm: 0.16,
    pitchMm: 0.1,
    cornerRadius: 0,
  },
  adjust: { blurMm: 0.3, blackPoint: 10, whitePoint: 245, gamma: 1, sharpen: 0.5 },
  tones: { mode: 'photo', count: 8 },
  crop: { x: 0, y: 0, w: 1, h: 1 },
  filaments: defaultFilaments(),
  // Lithophane defaults match the reference print: target thicknesses from 1.0 mm (thinnest, reads
  // near-white backlit) to 3.2 mm (near-black). At the default 0.08 mm layers this spans ~28 tonal
  // steps, but the printed mesh is a smooth heightmap — the slicer does the quantizing. White is the
  // usual translucent material.
  lithophane: { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2 },
})

export const MIN_FILAMENTS = 2
export const MAX_FILAMENTS = 4
export const MIN_TONES = 2
export const MAX_TONES = 10

// Lithophane thickness bounds (mm): the slider floor and a sane ceiling for backlit prints. Thinner
// than ~0.8 mm barely blocks light (bright tones wash out and the wall is fragile); thicker than ~4 mm
// is slow and too dark. These also bound the Zod contract (see library-types.ts).
export const LITHO_FLOOR_MM = 0.8
export const LITHO_CEIL_MM = 4

// Lithophane relief walls steeper than this angle (from horizontal) are spread into a ramp so the
// slicer's support advisor doesn't flag near-vertical "sharp tails" as floating regions. ~70° stays
// crisp but clearly non-vertical, and only the steepest cliffs are affected (gentler gradients are left
// as-is). The cap is on orthogonal (4-neighbour) grey steps, so a diagonal mesh face across a corner
// cliff can read a few degrees steeper (≈76° worst case) — still far below the original ~86° and fine
// for the heuristic. Tune here and re-slice in Bambu to confirm. Applied lithophane-only in
// pipeline.process.
export const LITHO_MAX_SLOPE_DEG = 70

// Fallback bed size (mm) when no printer profile is selected. A single value = a square bed; it drives
// the oversize warning and the 3MF plate centering (bed center = DEFAULT_BED_MM / 2). A selected
// PrinterProfile.bedMm overrides it. 256 matches the X1/P-series plate the default template targets.
export const DEFAULT_BED_MM = 256
