import {
  LITHO_MAX_SLOPE_DEG,
  LITHO_PITCH_PER_NOZZLE,
  LITHO_VERTICAL_PITCH_FLOOR_MM,
  LITHO_VERTICAL_PITCH_FLOOR_PER_NOZZLE,
} from './defaults'
import { adjust, quantize, slopeLimit, type Gray } from './image'
import {
  cornerMask,
  fixPinches,
  heightmapMesh,
  standUpMesh,
  terraceMesh,
  translateMesh,
  type Mesh,
  type StandOrientation,
} from './mesh'
import {
  SCAFFOLD_DEPTH_MM,
  SCAFFOLD_LB,
  SCAFFOLD_MIN_HEIGHT_MM,
  SCAFFOLD_RB,
  SCAFFOLD_X_HALF,
  SCAFFOLD_Y_HALF,
  SCAFFOLD_Z_HALF,
} from './scaffoldTemplate'
import {
  lithophaneRange,
  lithophaneThickness,
  planLithophane,
  planTones,
  toneLut,
  type TonePlan,
} from './tones'
import type { Filament, LithophaneSettings, PrintSettings, Settings } from './types'

/** The synthetic single filament a lithophane prints in (the translucent material). */
export function lithophaneFilament(l: LithophaneSettings): Filament {
  return { id: 'lithophane', name: 'Lithophane', color: l.color, td: 0, layers: null }
}

/** Filaments the export should write: the lithophane's single material, or the relief stack. */
export function exportFilaments(s: Settings): Filament[] {
  return s.mode === 'lithophane' ? [lithophaneFilament(s.lithophane)] : s.filaments
}

export interface Processed {
  plan: TonePlan
  /** adjusted grey (after blur/levels/sharpen) */
  adjusted: Gray
  /** tone index per pixel, into plan.tones */
  tones: Uint8Array
  /** pixel count per tone */
  counts: number[]
}

export function process(src: Gray, s: Settings, mmPerPx: number): Processed {
  const adjusted = adjust(src, s.adjust, mmPerPx)
  if (s.mode === 'lithophane') {
    // Soften the sharpest relief walls so Bambu's support advisor doesn't flag near-vertical "sharp
    // tails" (a false positive — a heightmap on the bed can't actually float). Slope-limiting the grey
    // is equivalent to limiting the thickness (the grey→thickness map is a monotonic affine), so the cap
    // angle becomes a grey-step cap via the thickness range and the pitch (mmPerPx). Doing it here means
    // both the preview (grayRGBA(adjusted)) and the exported mesh (lithophaneThickness → heightmapMesh)
    // reflect the same surface. The discrete tone LUT/quantize/counts are relief-only, so skip them;
    // `plan` still carries the level warnings the UI shows.
    const { minZ, maxZ } = lithophaneRange(s.lithophane, s.print)
    const range = maxZ - minZ
    const maxGreyStep =
      range > 0 ? (Math.tan((LITHO_MAX_SLOPE_DEG * Math.PI) / 180) * mmPerPx * 255) / range : 0
    // The default 64-pass budget reaches the cap (within 8-bit rounding) down through the vertical
    // pitch floor (LITHO_VERTICAL_PITCH_FLOOR_MM, 0.08 mm). The finest grid this runs on is a lithophane
    // sampled at lithophanePitch(..., true) — the vertical export mesh, and now (handler.ts) the flat
    // PREVIEW too, since the preview samples at that fine pitch for both orientations. That pitch is
    // floored at 0.08 mm (see lithophanePitch), so this slope-limit path never sees a pitch below it, and
    // a coarser pitch (larger maxGreyStep) only needs fewer passes, so the budget always reaches the cap.
    return {
      plan: planLithophane(s.lithophane, s.print),
      adjusted: range > 0 ? slopeLimit(adjusted, maxGreyStep) : adjusted,
      tones: new Uint8Array(0),
      counts: [],
    }
  }
  const plan = planTones(s.filaments, s.print, s.tones)
  const tones = quantize(adjusted, toneLut(plan))
  const counts = Array.from({ length: plan.tones.length }, () => 0)
  for (const t of tones) counts[t]++
  return { plan, adjusted, tones, counts }
}

export function simulatedRGBA(tones: Uint8Array, plan: TonePlan): Uint8ClampedArray {
  const pal = plan.tones.map((t) => t.rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255)))
  const out = new Uint8ClampedArray(tones.length * 4)
  for (let i = 0, j = 0; i < tones.length; i++, j += 4) {
    const c = pal[tones[i]]
    out[j] = c[0]
    out[j + 1] = c[1]
    out[j + 2] = c[2]
    out[j + 3] = 255
  }
  return out
}

export function grayRGBA(g: Gray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.data.length * 4)
  for (let i = 0, j = 0; i < g.data.length; i++, j += 4) {
    out[j] = out[j + 1] = out[j + 2] = g.data[i]
    out[j + 3] = 255
  }
  return out
}

/** tone indices → height indices (1..n, ordered by z) and the matching z table */
export function heightsFor(tones: Uint8Array, plan: TonePlan): { H: Uint8Array; zs: number[] } {
  const zsSorted = [...new Set(plan.tones.map((t) => t.z))].sort((a, b) => a - b)
  const map = plan.tones.map((t) => 1 + zsSorted.indexOf(t.z))
  const H = new Uint8Array(tones.length)
  for (let i = 0; i < H.length; i++) H[i] = map[tones[i]]
  return { H, zs: [0, ...zsSorted] }
}

export function buildMesh(
  tones: Uint8Array,
  cols: number,
  rows: number,
  plan: TonePlan,
  pitch: number,
  cornerPct = 0,
): { mesh: Mesh; pinches: number } {
  const { H, zs } = heightsFor(tones, plan)
  const keep = cornerMask(cols, rows, (cornerPct / 100) * Math.max(cols, rows))
  if (keep) for (let i = 0; i < H.length; i++) if (!keep[i]) H[i] = 0
  const pinches = fixPinches(H, cols, rows)
  return { mesh: terraceMesh(H, cols, rows, zs, pitch), pinches }
}

/**
 * Mesh grid pitch (mm) for a lithophane: a fraction of the nozzle, NOT the relief Model-Detail pitch.
 * A lithophane's in-plane detail is bounded by the nozzle, so meshing much finer than that only inflates
 * the triangle count (and the slicer discards it). Half-nozzle keeps all printable detail while cutting
 * the mesh ~4× vs the default 0.1 mm grid. Relief keeps using `print.pitchMm`.
 *
 * Vertical prints are the exception. Standing on edge, one whole image axis is built UP in Z, one layer
 * at a time — so along that axis the printable resolution is the layer height, not the nozzle. At the
 * nozzle-derived pitch the mesh would under-sample that axis (e.g. a 0.2 mm grid feeding 0.08 mm layers),
 * capping the standing axis below what the layers can actually print. So a vertical litho meshes at
 * `min(half-nozzle, layer height)`: fine enough that the slicer's layers — not the mesh grid — set the
 * standing-axis resolution, while never coarsening past the nozzle-bound grid the in-plane axis still
 * needs. (The flat path keeps thickness in Z, which the layers resolve continuously regardless of mesh
 * pitch, so it stays on the lean half-nozzle grid.)
 *
 * The grid is isotropic, so refining to the layer height refines BOTH axes and the triangle count grows
 * ~quadratically. A floor bounds how fine the mesh gets: the LARGER of a nozzle fraction
 * (`LITHO_VERTICAL_PITCH_FLOOR_PER_NOZZLE`) and an absolute `LITHO_VERTICAL_PITCH_FLOOR_MM`. The absolute
 * term is what stops a fine nozzle from driving the pitch arbitrarily small (a 0.2 mm nozzle's fraction
 * alone would reach 0.04 mm and quadruple the count). This caps the per-axis pitch, not the absolute
 * count — a very large panel is still heavy — but a normal print is never coarsened. (An anisotropic
 * grid, or a triangle/row budget, would bound the count outright; both are a larger change for later.)
 */
export function lithophanePitch(print: PrintSettings, vertical = false): number {
  const base = print.nozzleMm * LITHO_PITCH_PER_NOZZLE
  if (!vertical) return base
  const floor = Math.max(
    print.nozzleMm * LITHO_VERTICAL_PITCH_FLOOR_PER_NOZZLE,
    LITHO_VERTICAL_PITCH_FLOOR_MM,
  )
  return Math.max(floor, Math.min(base, print.layerMm))
}

/**
 * Lithophane mesh: a SMOOTH heightmap (continuous sloped top) from the adjusted grey, instead of the
 * terraced relief mesh. Thickness varies continuously per pixel and the slicer quantizes to layers.
 * `pinches` is always 0 (a continuous top has no diagonal-only pinches); returned for a uniform shape
 * with buildMesh. The footprint is (cols-1)×(rows-1) cells — see the handler's sizeMm for lithophane.
 */
export function buildLithophaneMesh(
  adjusted: Gray,
  cols: number,
  rows: number,
  s: Settings,
  pitch: number,
): { mesh: Mesh; pinches: number } {
  const Z = lithophaneThickness(adjusted, s.lithophane, s.print)
  return {
    mesh: heightmapMesh(Z, cols, rows, pitch, lithophaneKeepMask(cols, rows, s, pitch)),
    pinches: 0,
  }
}

/**
 * The litho surface keep-mask. Border on: clip the litho to the inset rounded region so it abuts the
 * frame instead of overlapping it, using the SAME corner-radius basis as buildBorderMesh — the
 * (cols-1)×(rows-1) cell footprint — so the litho's inset edge and the frame's inner wall describe one
 * curve. Border off: the standard rounded footprint on the point grid (the established basis). Shared
 * by the flat and vertical mesh paths so the border composes with both.
 */
export function lithophaneKeepMask(
  cols: number,
  rows: number,
  s: Settings,
  pitch: number,
): Uint8Array | null {
  const r = borderRingCells(cols, rows, pitch, s)
  return r > 0
    ? insetRoundedMask(cols, rows, (s.print.cornerRadius / 100) * Math.max(cols - 1, rows - 1), r)
    : cornerMask(cols, rows, (s.print.cornerRadius / 100) * Math.max(cols, rows))
}

/**
 * Keep mask for the region inset by `r` cells from a rounded-rect footprint of size w×h whose outer
 * corner radius is `radiusCells`: a concentric rounded rectangle (radius radiusCells − r, offset by r
 * on every side), as a full w×h mask. Used for the lithophane surface (point grid, size cols×rows) and,
 * as the hole, by the frame (cell grid, (cols-1)×(rows-1)); callers pass the SAME radiusCells so the two
 * describe one curve. Along straight edges they tile exactly; along the arcs they can differ by ≤1 cell
 * (point-vs-cell discretization), leaving at most isolated sub-nozzle pinholes a perimeter bridges — no
 * continuous seam. cornerMask clamps its radius to min(iw,ih)/2, so the inset region is never empty
 * (worst case an inscribed ellipse). At radius 0 cornerMask is null → a plain rectangle (original).
 */
export function insetRoundedMask(w: number, h: number, radiusCells: number, r: number): Uint8Array {
  const iw = w - 2 * r,
    ih = h - 2 * r
  const mask = new Uint8Array(w * h)
  if (iw <= 0 || ih <= 0) return mask
  const inner = cornerMask(iw, ih, Math.max(0, radiusCells - r))
  for (let y = 0; y < ih; y++)
    for (let x = 0; x < iw; x++) if (!inner || inner[y * iw + x]) mask[(y + r) * w + (x + r)] = 1
  return mask
}

/**
 * Ring width in grid cells for the lithophane frame, or 0 when no (valid) frame applies: the border is
 * off (width 0), or the footprint is too small to hold the border-width ring plus a non-empty interior. Derived
 * from `pitch` (mm per cell) so it tracks the same mesh resolution as the lithophane surface. The guard
 * is on the rectangular interior; the rounded interior stays non-empty regardless of corner radius
 * because cornerMask clamps its radius to min(iw,ih)/2 (see insetRoundedMask), so the frame is always a
 * true ring and the litho surface is never clipped away — even past the UI's 0–10% radius range.
 */
export function borderRingCells(cols: number, rows: number, pitch: number, s: Settings): number {
  if (!s.lithophane.border) return 0
  const r = Math.max(1, Math.round(s.lithophane.border / pitch))
  // The litho footprint is (cols-1)×(rows-1) cells; the interior is cells [r, cols-2-r] × [r, rows-2-r].
  // It must be non-empty (r ≤ cols-2-r), i.e. cols-1 ≥ 2r+1 and rows-1 ≥ 2r+1.
  if (cols - 1 < 2 * r + 1 || rows - 1 < 2 * r + 1) return 0
  return r
}

/**
 * The perimeter frame as its own solid: a flat-top ring of width s.lithophane.border mm and height
 * maxMm. When the print has a corner radius, the ring is a rounded-rectangle band — its outer corners
 * follow the radius, and its inner corners follow radius − ring (concentric arcs) so the width stays
 * uniform around the curve rather than getting cropped. When the ring is wider than the radius the inner
 * radius clamps to 0, so the inner corners go square and the band widens at the corners (still watertight,
 * positive-volume — just not uniform there); radius 0 → a plain rectangular frame. Returns null when no frame applies (see
 * borderRingCells). Built with terraceMesh — which, unlike heightmapMesh's convex-only cap, makes
 * watertight solids over footprints with a hole (and the grid-based bottom cap handles the rounded,
 * non-convex outline). Uses (cols-1)×(rows-1) cells and the same `pitch` and corner-radius basis as the
 * litho clip, so the frame's outer box matches the footprint and its inner edge is the curve the litho
 * is clipped to — abutting exactly on straight edges (see insetRoundedMask for the ≤1-cell arc detail).
 * zs=[0, maxMm].
 */
export function buildBorderMesh(
  cols: number,
  rows: number,
  s: Settings,
  pitch: number,
): Mesh | null {
  const r = borderRingCells(cols, rows, pitch, s)
  if (r === 0) return null
  const cc = cols - 1,
    rr = rows - 1
  const radiusCells = (s.print.cornerRadius / 100) * Math.max(cc, rr)
  // Frame = inside the rounded footprint, minus the inset rounded hole the litho fills → a uniform-width
  // rounded band. cornerMask is null at radius 0 (plain rectangle); the hole is always a real mask.
  const outer = cornerMask(cc, rr, radiusCells)
  const hole = insetRoundedMask(cc, rr, radiusCells, r)
  const H = new Uint8Array(cc * rr)
  for (let i = 0; i < H.length; i++) if ((!outer || outer[i]) && !hole[i]) H[i] = 1
  // A stepped rounded corner can leave a diagonal-only pinch, same as the relief path — clear it.
  fixPinches(H, cc, rr)
  return terraceMesh(H, cc, rr, [0, s.lithophane.maxMm], pitch)
}

/** The vertical-print assembly: a stood-up panel, an optional border, and two scaffold struts. */
export interface VerticalAssembly {
  /**
   * the stood-up lithophane surface. When a border applies, this is clipped/inset so it is CENTERED in
   * the border — it floats at z ≈ the border width (s.lithophane.border). The export MERGES it with
   * `border` into one object so the combined object reaches the bed and the slicer won't auto-drop the
   * floating surface.
   */
  panel: Mesh
  /** the optional border frame, stood up with the panel (reaches the bed; null when border is off) */
  border: Mesh | null
  /** the two scaffold struts, [left corner, right corner] */
  scaffolds: Mesh[]
  /** the assembly's bed footprint [scaffold depth + deepest relief present, width] for centering */
  sizeMm: [number, number]
}

/**
 * Place a scaffold template (in its native frame — x∈[-X_HALF,X_HALF] with the weld face at +X_HALF,
 * contact edge at ±Y_HALF, z∈[-Z_HALF,Z_HALF]) into the standing assembly:
 *  - X: shift so the +X_HALF weld face lands at Xs = SCAFFOLD_DEPTH_MM (the panel back plane) and the
 *    foot reaches Xs=0 behind it.
 *  - Y: shift by `dy` so the contact edge sits at the target back corner.
 *  - Z: a corner-preserving height remap — the foot (z<0) stays at its native size on the bed, the top
 *    cap (z>0) moves to the lithophane height; the strut (which has no mid-height vertices) stretches.
 *    At heightMm == 2·Z_HALF this is the identity (reproduces the sample exactly).
 * The remap is monotonic in z (top always ends up above the foot for any sane height), so winding and
 * the manifold edge-pairing are preserved; triangles are copied unchanged.
 */
export function placeScaffold(template: Mesh, dy: number, heightMm: number): Mesh {
  const src = template.positions
  const out = new Float32Array(src.length)
  const topShift = heightMm - SCAFFOLD_Z_HALF // z>0: z + heightMm - Z_HALF  (top → heightMm)
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i] + SCAFFOLD_X_HALF // weld face (+X_HALF) → Xs = SCAFFOLD_DEPTH_MM; foot → 0
    out[i + 1] = src[i + 1] + dy
    const z = src[i + 2]
    out[i + 2] = z < 0 ? z + SCAFFOLD_Z_HALF : z + topShift
  }
  return { positions: out, triangles: template.triangles.slice() }
}

/**
 * Build the standing lithophane assembly for vertical printing: the panel stood on its LONGER edge
 * (relief depth flat on the bed-X, image's longer dimension on bed-Y, shorter rising in +Z), the
 * optional decorative border (stood up with the panel so it stays registered), and the two exact Bambu
 * scaffold struts (scaffoldTemplate.ts) welded to the two back corner edges — positioned by the
 * lithophane width and scaled to its standing height. The struts reach SCAFFOLD_DEPTH_MM behind the
 * panel; the panel is seated that far forward so the strut weld faces meet its flat back.
 *
 * Every object is authored in ONE shared world frame with its min corner at the origin, so the 3MF
 * writer's single centering translation places the whole assembly — no per-object transforms. Each
 * returned mesh is an independent watertight solid; the slicer unions the abutting faces at print
 * (exactly as the sample file and the existing border object do).
 */
export function buildVerticalAssembly(
  adjusted: Gray,
  cols: number,
  rows: number,
  s: Settings,
  pitch: number,
): VerticalAssembly {
  const W = (cols - 1) * pitch // image width (flat X extent)
  const Hh = (rows - 1) * pitch // image height (flat Y extent)
  const orientation: StandOrientation = W >= Hh ? 'landscape' : 'portrait'
  const Wb = Math.max(W, Hh) // on-bed width after standing (the longer edge)
  const Hb = Math.min(W, Hh) // standing height = the shorter edge (the scaffolds match this)
  const depth = SCAFFOLD_DEPTH_MM // how far the scaffolds reach behind the panel

  // Panel + border: stand up and seat `depth` forward so the panel back plane is at Xs=depth, flush with
  // the scaffold weld faces; both sit on the bed (Zs from 0). When a border applies, the litho surface is
  // clipped/inset, so after standing it floats at z ≈ the border width — centered in the border. The
  // border shares the transform and reaches the bed; the export merges the two so the object doesn't float.
  const seat = (m: Mesh) => translateMesh(standUpMesh(m, orientation, W), depth, 0, 0)
  const Z = lithophaneThickness(adjusted, s.lithophane, s.print)
  const panel = seat(heightmapMesh(Z, cols, rows, pitch, lithophaneKeepMask(cols, rows, s, pitch)))
  const flatBorder = buildBorderMesh(cols, rows, s, pitch)
  const border = flatBorder ? seat(flatBorder) : null

  // Depth (bed-X) reserved for centering: the deepest relief actually present, not the full maxMm slab.
  // A border frame is a flat maxMm-tall slab, so it reaches maxMm; without one, the panel's own thickest
  // point (max of Z, always ≤ maxMm) is the real extent. Reserving maxMm for a thinner panel would
  // off-center the plate in X by half the unused depth.
  let maxThickness = 0
  for (let i = 0; i < Z.length; i++) if (Z[i] > maxThickness) maxThickness = Z[i]
  const D = border ? s.lithophane.maxMm : maxThickness

  // Two scaffolds, welded to the two back corner edges (by width) and scaled to the panel height. LB's
  // contact edge (native y=-Y_HALF) lands at the left corner (Ys=0); RB's (native y=+Y_HALF) at the
  // right corner (Ys=Wb). Height is clamped to SCAFFOLD_MIN_HEIGHT_MM so the strut can't fold on a
  // sub-~20 mm panel (see the constant).
  const scaffoldH = Math.max(Hb, SCAFFOLD_MIN_HEIGHT_MM)
  const scaffolds = [
    placeScaffold(SCAFFOLD_LB, SCAFFOLD_Y_HALF, scaffoldH),
    placeScaffold(SCAFFOLD_RB, Wb - SCAFFOLD_Y_HALF, scaffoldH),
  ]

  // The scaffolds are a fixed 2·SCAFFOLD_Y_HALF deep along the width; on a panel narrower than that, the
  // right scaffold would cross Ys=0. Re-origin everything in Y and report the true footprint so the
  // writer still centers the assembly on the bed. For a normal-width panel (Wb ≥ 2·Y_HALF) yMin=0 and
  // this is a no-op.
  const yMin = Math.min(0, Wb - 2 * SCAFFOLD_Y_HALF)
  const yMax = Math.max(Wb, 2 * SCAFFOLD_Y_HALF)
  const shift = (m: Mesh) => (yMin < 0 ? translateMesh(m, 0, -yMin, 0) : m)
  return {
    panel: shift(panel),
    border: border ? shift(border) : null,
    scaffolds: scaffolds.map(shift),
    sizeMm: [depth + D, yMax - yMin],
  }
}

/**
 * Calibration strip: one row per filament band (bottom filament excluded), one 8 mm patch per layer of that band,
 * left → right = 1, 2, 3 … layers of that filament over everything below it. Background is the base.
 */
export function stepWedge(s: Settings): { mesh: Mesh; plan: TonePlan; sizeMm: [number, number] } {
  const plan0 = planTones(s.filaments, s.print, { mode: 'photo', count: 999 })
  const plan: TonePlan = {
    ...plan0,
    tones: [...plan0.candidates].sort((a, b) => a.z - b.z),
    maxZ: Math.max(...plan0.candidates.map((c) => c.z)),
    swaps: plan0.bands.slice(1).map((b) => ({
      layer: b.firstLayer,
      z: plan0.candidates.find((c) => c.layer === b.firstLayer)!.z,
      filament: b.filament,
    })),
    warnings: [],
  }
  const pitch = 0.25,
    patch = 32,
    gap = 8,
    margin = 12 // cells
  const bands = plan.bands.slice(1)
  const maxN = Math.max(...bands.map((b) => b.lastLayer - b.firstLayer + 1))
  const cols = margin * 2 + maxN * patch + (maxN - 1) * gap
  const rows = margin * 2 + bands.length * patch + (bands.length - 1) * gap
  const zs = [0, ...plan.tones.map((t) => t.z)]
  const hOf = (layer: number) => 1 + plan.tones.findIndex((t) => t.layer === layer)
  const baseH = hOf(plan.bands[0].lastLayer)
  const H = new Uint8Array(cols * rows).fill(baseH)
  bands.forEach((b, r) => {
    for (let j = 0; j <= b.lastLayer - b.firstLayer; j++) {
      const h = hOf(b.firstLayer + j)
      const y0 = margin + r * (patch + gap),
        x0 = margin + j * (patch + gap)
      for (let y = y0; y < y0 + patch; y++) H.fill(h, y * cols + x0, y * cols + x0 + patch)
    }
  })
  return { mesh: terraceMesh(H, cols, rows, zs, pitch), plan, sizeMm: [cols * pitch, rows * pitch] }
}
