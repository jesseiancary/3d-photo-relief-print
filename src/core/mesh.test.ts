import { describe, expect, it } from 'vitest'

import { expectedVolume, heightmapVolume, lcg, randGrid, zsFor } from '@/test/helpers'

import { checkManifold, cornerMask, fixPinches, heightmapMesh, terraceMesh } from './mesh'

/** A cols×rows Float32 thickness grid of pseudo-random values in [lo, hi]. */
function randZ(cols: number, rows: number, lo: number, hi: number, seed: number): Float32Array {
  const next = lcg(seed)
  const Z = new Float32Array(cols * rows)
  for (let i = 0; i < Z.length; i++) Z[i] = lo + (((next() >> 8) & 255) / 255) * (hi - lo)
  return Z
}

describe('terrace mesh', () => {
  it('flat plate is a closed box', () => {
    const H = new Uint8Array(12).fill(1)
    const m = terraceMesh(H, 4, 3, [0, 1], 1)
    const c = checkManifold(m)
    expect(c.ok).toBe(true)
    expect(c.volume).toBeCloseTo(12, 5)
  })

  it('pinch fix removes diagonal-only contacts', () => {
    const H = new Uint8Array([2, 1, 1, 2])
    expect(fixPinches(H, 2, 2)).toBeGreaterThan(0)
    expect(checkManifold(terraceMesh(H, 2, 2, zsFor(2), 1)).ok).toBe(true)
  })

  for (const [cols, rows, levels, seed] of [
    [7, 5, 2, 1],
    [16, 11, 4, 2],
    [40, 33, 10, 3],
    [3, 60, 6, 4],
    [24, 20, 30, 8], // lithophane scale: >15 levels, exercises the widened vertex-dedup key
  ] as const) {
    it(`random ${cols}x${rows} with ${levels} levels is watertight with the right volume`, () => {
      const H = randGrid(cols, rows, levels, seed)
      fixPinches(H, cols, rows)
      const zs = zsFor(levels)
      const m = terraceMesh(H, cols, rows, zs, 0.1)
      const c = checkManifold(m)
      expect(c.bad).toBe(0)
      expect(c.volume).toBeCloseTo(expectedVolume(H, zs, 0.1), 4)
    })
  }

  it('radius 0 keeps the full rectangle (no mask)', () => {
    expect(cornerMask(10, 10, 0)).toBeNull()
  })

  for (const [cols, rows, levels, seed, pct] of [
    [40, 33, 10, 3, 10],
    [30, 30, 4, 5, 20],
    [12, 48, 6, 7, 15],
  ] as const) {
    it(`rounded ${cols}x${rows} (${pct}% radius) is watertight with the right volume`, () => {
      const H = randGrid(cols, rows, levels, seed)
      const keep = cornerMask(cols, rows, (pct / 100) * Math.max(cols, rows))!
      expect(keep).not.toBeNull()
      expect(keep.some((k) => k === 0)).toBe(true) // corners were actually dropped
      for (let i = 0; i < H.length; i++) if (!keep[i]) H[i] = 0
      fixPinches(H, cols, rows)
      const zs = zsFor(levels)
      const m = terraceMesh(H, cols, rows, zs, 0.1)
      const c = checkManifold(m)
      expect(c.bad).toBe(0)
      expect(c.ok).toBe(true)
      expect(c.volume).toBeCloseTo(expectedVolume(H, zs, 0.1), 4)
    })
  }

  it('rectangular frame (ring with a hole) is watertight with the right volume', () => {
    // The lithophane border reuses terraceMesh over a footprint with a rectangular hole — unlike
    // heightmapMesh's convex-only cap, terraceMesh handles the interior hole. r=2 cell ring.
    const cols = 16,
      rows = 12,
      r = 2
    const H = new Uint8Array(cols * rows)
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++)
        if (x < r || x >= cols - r || y < r || y >= rows - r) H[y * cols + x] = 1
    const zs = [0, 3.2]
    const m = terraceMesh(H, cols, rows, zs, 0.2)
    const c = checkManifold(m)
    expect(c.bad).toBe(0)
    expect(c.ok).toBe(true)
    expect(c.volume).toBeCloseTo(expectedVolume(H, zs, 0.2), 4)
  })

  it('throws when given more than 255 heights', () => {
    expect(() =>
      terraceMesh(
        new Uint8Array(1),
        1,
        1,
        Array.from({ length: 257 }, () => 0),
        1,
      ),
    ).toThrow(/at most 255 heights/)
  })
})

describe('heightmap mesh', () => {
  it('flat constant-thickness slab is a closed box with the right volume', () => {
    // single 2×2 cell: 2 top + 4 skirt quads (8) + a 4-triangle centroid-fan bottom over the 4-point
    // outline = 14 (the bottom is an outline cap, not a per-point grid — see heightmapMesh).
    const one = heightmapMesh(new Float32Array([2, 2, 2, 2]), 2, 2, 1)
    expect(one.triangles.length / 3).toBe(14)
    const c1 = checkManifold(one)
    expect(c1.bad).toBe(0)
    expect(c1.volume).toBeCloseTo(2, 6) // 1 cell · 1×1 · thickness 2
    // multi-cell: the bottom cap scales with the outline, not the area, so a flat slab stays lean —
    // far fewer triangles than the 2·(cols-1)·(rows-1) a full bottom grid would add.
    const Z = new Float32Array(20 * 20).fill(3)
    const slab = heightmapMesh(Z, 20, 20, 1)
    const many = checkManifold(slab)
    expect(many.bad).toBe(0)
    expect(many.volume).toBeCloseTo(3 * 19 * 19, 6) // thickness 3 · (20-1)×(20-1) cells
    const topTris = 2 * 19 * 19
    const bottomGridTris = 2 * 19 * 19
    // bottom is the outline fan (~4·19 tris), well under what a full grid bottom would cost
    expect(slab.triangles.length / 3).toBeLessThan(topTris + bottomGridTris)
  })

  for (const [cols, rows, seed] of [
    [24, 20, 11],
    [40, 33, 12],
    [3, 60, 13],
  ] as const) {
    it(`random ${cols}×${rows} heightmap is watertight with the right volume`, () => {
      const Z = randZ(cols, rows, 0.2, 3.2, seed)
      const mesh = heightmapMesh(Z, cols, rows, 0.1)
      const c = checkManifold(mesh)
      expect(c.bad).toBe(0)
      expect(c.volume).toBeCloseTo(heightmapVolume(Z, cols, rows, 0.1), 4)
    })
  }

  it('respects a rounded-corner keep mask and stays watertight', () => {
    const cols = 40,
      rows = 30
    const Z = randZ(cols, rows, 0.4, 3.0, 21)
    const keep = cornerMask(cols, rows, (20 / 100) * Math.max(cols, rows))!
    expect(keep).not.toBeNull()
    expect(keep.some((k) => k === 0)).toBe(true) // corners actually dropped
    const c = checkManifold(heightmapMesh(Z, cols, rows, 0.1, keep))
    expect(c.bad).toBe(0)
    expect(c.volume).toBeCloseTo(heightmapVolume(Z, cols, rows, 0.1, keep), 4)
  })

  it('rejects a non-star-shaped footprint (the centroid-fan cap needs a convex outline)', () => {
    // U-shape: a deep top-middle notch leaves two prongs joined at the base, with the centroid falling
    // in the empty notch — not star-shaped from its centre, so the centroid fan would self-intersect.
    const cols = 11,
      rows = 11
    const keep = new Uint8Array(cols * rows)
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) keep[y * cols + x] = x >= 4 && x <= 6 && y <= 7 ? 0 : 1
    const Z = new Float32Array(cols * rows).fill(2)
    expect(() => heightmapMesh(Z, cols, rows, 1, keep)).toThrow(/concave/)
  })

  it('throws on a degenerate grid smaller than 2×2', () => {
    expect(() => heightmapMesh(new Float32Array([1]), 1, 1, 1)).toThrow(/2×2/)
  })
})

describe('checkManifold', () => {
  it('flags a non-watertight mesh (a lone triangle)', () => {
    // one triangle: directed edges have no matching reverse → every edge is "bad"
    const m = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangles: new Uint32Array([0, 1, 2]),
    }
    const c = checkManifold(m)
    expect(c.ok).toBe(false)
    expect(c.bad).toBeGreaterThan(0)
  })
})
