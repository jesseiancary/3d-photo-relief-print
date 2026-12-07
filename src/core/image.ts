/** Pure image operations on 8-bit grey buffers (row-major, width w, height h). */
import type { AdjustSettings } from './types'

export interface Gray {
  w: number
  h: number
  data: Uint8Array
}

export function rgbaToGray(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const data = new Uint8Array(w * h)
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    // Rec.709 luma on sRGB values; transparent pixels read as white
    const a = rgba[j + 3] / 255
    const y = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2]
    data[i] = Math.round(y * a + 255 * (1 - a))
  }
  return { w, h, data }
}

/**
 * Median filter with a (2r+1)² square window, Huang's sliding-histogram algorithm (O(r) per pixel).
 * Edges are clamped.
 */
export function median(src: Gray, r: number): Gray {
  const { w, h, data } = src
  if (r < 1) return { w, h, data: data.slice() }
  const out = new Uint8Array(w * h)
  const hist = new Int32Array(256)
  const half = ((2 * r + 1) * (2 * r + 1)) >> 1
  const cx = (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x)
  const rowOff = new Int32Array(2 * r + 1)
  for (let y = 0; y < h; y++) {
    for (let k = -r; k <= r; k++) rowOff[k + r] = (y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k) * w
    hist.fill(0)
    for (const o of rowOff) for (let dx = -r; dx <= r; dx++) hist[data[o + cx(dx)]]++
    let med = 0,
      lt = 0
    while (lt + hist[med] <= half) {
      lt += hist[med]
      med++
    }
    out[y * w] = med
    for (let x = 1; x < w; x++) {
      const xo = cx(x - r - 1),
        xi = cx(x + r)
      for (const o of rowOff) {
        const v = data[o + xo]
        hist[v]--
        if (v < med) lt--
        const u = data[o + xi]
        hist[u]++
        if (u < med) lt++
      }
      if (lt > half) {
        do {
          med--
          lt -= hist[med]
        } while (lt > half)
      } else {
        while (lt + hist[med] <= half) {
          lt += hist[med]
          med++
        }
      }
      out[y * w + x] = med
    }
  }
  return { w, h, data: out }
}

/** separable box blur via running sums, edges clamped; returns floats */
function boxBlur(src: Gray, r: number): Float32Array {
  const { w, h, data } = src
  const tmp = new Float32Array(w * h),
    out = new Float32Array(w * h)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const o = y * w
    let s = 0
    for (let k = -r; k <= r; k++) s += data[o + Math.min(w - 1, Math.max(0, k))]
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / n
      s += data[o + Math.min(w - 1, x + r + 1)] - data[o + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

/**
 * Clamp the maximum slope of a heightmap-like grey grid: no two 4-connected neighbours may differ by
 * more than `maxStep` grey levels. Steep cliffs are spread into centred ramps; anywhere already under
 * the cap is left unchanged (selective). Jacobi iteration — a POCS projection onto the convex
 * max-gradient set, so it converges — on a Float32 scratch, rounded back to 8-bit at the end. Each pass
 * clamps every pixel into the band its neighbours allow (`[max(nbr−maxStep), min(nbr+maxStep)]`), or the
 * midpoint when that band is empty (a pixel between a high and low neighbour = a cliff). Borders are
 * constrained only by their in-bounds neighbours. `maxStep <= 0` or `>= 255` is a no-op (copy).
 * Used for lithophanes to soften near-vertical relief walls (see pipeline.process); never for relief.
 *
 * Jacobi propagates the ramp ~1 pixel per pass and its residual decays slowly in the ramp width, so a
 * wide cliff (small `maxStep` on a fine grid) needs many passes to fully reach the cap. The default 64
 * reaches the cap (within 8-bit rounding) down to ~0.08 mm pitch — the default vertical-lithophane grid;
 * only well below that (e.g. a 0.04 mm grid, a ~20-cell ramp) does a hard cliff stay short of the cap. It
 * then just softens less — a soft fail, never a divergence.
 */
export function slopeLimit(src: Gray, maxStep: number, maxPasses = 64): Gray {
  const { w, h, data } = src
  if (!(maxStep > 0) || maxStep >= 255) return { w, h, data: data.slice() }
  let cur = Float32Array.from(data)
  let nxt = new Float32Array(w * h)
  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = 0
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        // The band is [maxNbr − maxStep, minNbr + maxStep]; track neighbour min/max inline (no per-pixel
        // closure — this is the hot path, w·h·passes iterations).
        let lo = -Infinity,
          hi = Infinity
        let v: number
        if (x > 0) {
          v = cur[i - 1]
          if (v - maxStep > lo) lo = v - maxStep
          if (v + maxStep < hi) hi = v + maxStep
        }
        if (x < w - 1) {
          v = cur[i + 1]
          if (v - maxStep > lo) lo = v - maxStep
          if (v + maxStep < hi) hi = v + maxStep
        }
        if (y > 0) {
          v = cur[i - w]
          if (v - maxStep > lo) lo = v - maxStep
          if (v + maxStep < hi) hi = v + maxStep
        }
        if (y < h - 1) {
          v = cur[i + w]
          if (v - maxStep > lo) lo = v - maxStep
          if (v + maxStep < hi) hi = v + maxStep
        }
        let t = cur[i]
        if (lo > hi) t = (lo + hi) / 2
        else if (t < lo) t = lo
        else if (t > hi) t = hi
        nxt[i] = t
        const d = Math.abs(t - cur[i])
        if (d > moved) moved = d
      }
    }
    const tmp = cur
    cur = nxt
    nxt = tmp
    if (moved <= 1e-3) break
  }
  const out = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) {
    const v = Math.round(cur[i])
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v
  }
  return { w, h, data: out }
}

/** blur → levels → sharpen, sized for a grid where one pixel is `mmPerPx` millimetres */
export function adjust(src: Gray, a: AdjustSettings, mmPerPx: number): Gray {
  let g = median(src, Math.round(a.blurMm / mmPerPx))
  const bp = Math.min(a.blackPoint, a.whitePoint - 1),
    wp = Math.max(a.whitePoint, bp + 1)
  const inv = 1 / Math.max(0.05, a.gamma)
  const lut = new Uint8Array(256)
  for (let v = 0; v < 256; v++)
    lut[v] = Math.round(255 * Math.min(1, Math.max(0, (v - bp) / (wp - bp))) ** inv)
  const lv = new Uint8Array(g.data.length)
  for (let i = 0; i < lv.length; i++) lv[i] = lut[g.data[i]]
  g = { w: g.w, h: g.h, data: lv }
  if (a.sharpen > 0) {
    const b = boxBlur(g, Math.max(1, Math.round(0.3 / mmPerPx)))
    const d = new Uint8Array(lv.length)
    for (let i = 0; i < d.length; i++) {
      const v = lv[i] + a.sharpen * (lv[i] - b[i])
      d[i] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v)
    }
    g = { w: g.w, h: g.h, data: d }
  }
  return g
}

/** 256-bin histogram of grey values (used to drive auto-levels). */
export function histogram(g: Gray): number[] {
  const hist = Array.from({ length: 256 }, () => 0)
  for (const v of g.data) hist[v]++
  return hist
}

/**
 * Zero the alpha of RGBA pixels that a corner-rounding mask dropped (mutates in place).
 * A null mask (no rounding) is a no-op. `keep[i]` corresponds to pixel `i`.
 */
export function applyCornerAlpha(rgba: Uint8ClampedArray, keep: Uint8Array | null): void {
  if (!keep) return
  for (let i = 0; i < keep.length; i++) if (!keep[i]) rgba[i * 4 + 3] = 0
}

/** grey → tone index via a 256-entry lookup table */
export function quantize(g: Gray, lut: Uint8Array): Uint8Array {
  const out = new Uint8Array(g.data.length)
  for (let i = 0; i < out.length; i++) out[i] = lut[g.data[i]]
  return out
}

export interface GridSize {
  cols: number
  rows: number
  widthMm: number
  heightMm: number
  mmPerPx: number
}

export function gridFor(
  imgW: number,
  imgH: number,
  heightMm: number,
  pitchMm: number,
  maxRows = Infinity,
  /**
   * How the samples fill the requested height. A terraced relief mesh is cell-based: `rows` cells span
   * the height, so the pitch is heightMm/rows. A lithophane heightmap samples grid VERTICES: `rows`
   * samples span only `rows-1` cells, so to make its printed footprint exactly `heightMm` tall the pitch
   * must be heightMm/(rows-1) (same on the width axis). Pass `true` for lithophanes. The returned
   * widthMm/heightMm are the true mesh footprint in both cases.
   */
  vertexSpan = false,
): GridSize {
  const rows = Math.max(8, Math.min(maxRows, Math.round(heightMm / pitchMm)))
  const cols = Math.max(8, Math.round((rows * imgW) / imgH))
  const mmPerPx = heightMm / (vertexSpan ? rows - 1 : rows)
  const widthMm = (vertexSpan ? cols - 1 : cols) * mmPerPx
  return { cols, rows, widthMm, heightMm, mmPerPx }
}
