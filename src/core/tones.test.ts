import { describe, expect, it } from 'vitest'

import { filFromPresets as fil } from '@/test/helpers'

import { defaultSettings } from './defaults'
import {
  autoLayers,
  baseLayers,
  hexToRgb,
  layerTop,
  linToSrgb,
  lithophaneLevelCount,
  lithophaneRange,
  lithophaneThickness,
  lstarGray,
  lstarLin,
  planLithophane,
  planTones,
  stackColorLin,
  toneLut,
} from './tones'

const s = defaultSettings()

describe('tone plan', () => {
  it('snaps the base to layer boundaries', () => {
    expect(baseLayers(s.print)).toBe(6)
    expect(layerTop(6, s.print)).toBe(0.6) // 0.2 first layer + 5 × 0.08
  })

  it('sizes bands from TD', () => {
    expect(autoLayers(3, s.print)).toBe(4) // 0.30 mm
    expect(autoLayers(5, s.print)).toBe(7) // 0.50 mm -> 0.56
    const p = planTones(fil([0, 2, 3]), s.print, { mode: 'photo', count: 8 })
    expect(p.bands.map((b) => [b.firstLayer, b.lastLayer])).toEqual([
      [1, 6],
      [7, 10],
      [11, 17],
    ])
  })

  it('picks distinct tones spread dark to light', () => {
    const p = planTones(fil([0, 2, 3]), s.print, { mode: 'photo', count: 8 })
    expect(p.tones).toHaveLength(8)
    expect(new Set(p.tones.map((t) => t.z)).size).toBe(8)
    for (let i = 1; i < p.tones.length; i++) expect(p.tones[i].L).toBeGreaterThan(p.tones[i - 1].L)
    expect(p.tones[0].z).toBe(0.6)
    expect(p.swaps.map((w) => [w.layer, w.z, w.filament])).toEqual([
      [7, 0.68, 1],
      [11, 1, 2],
    ])
  })

  it('graphic mode gives one fully built tone per filament', () => {
    const p = planTones(fil([0, 1, 3]), s.print, { mode: 'graphic', count: 3 })
    expect(p.tones.map((t) => t.z)).toEqual([0.6, p.bands[1].topZ, p.bands[2].topZ])
  })

  it('clamps the tone count to available heights and warns', () => {
    const f = fil([0, 3])
    f[1].layers = 3
    const p = planTones(f, s.print, { mode: 'photo', count: 10 })
    expect(p.tones).toHaveLength(4)
    expect(p.warnings.some((w) => w.includes('Only 4'))).toBe(true)
  })

  it('maps black to the darkest tone and white to the lightest', () => {
    const p = planTones(fil([0, 1, 3]), s.print, { mode: 'photo', count: 6 })
    const lut = toneLut(p)
    expect(lut[0]).toBe(0)
    expect(lut[255]).toBe(p.tones.length - 1)
    for (let v = 1; v < 256; v++) expect(lut[v]).toBeGreaterThanOrEqual(lut[v - 1])
  })

  it('warns when a filament is darker than the one below', () => {
    const p = planTones(fil([3, 0]), s.print, { mode: 'photo', count: 4 })
    expect(p.warnings.some((w) => w.includes('darker'))).toBe(true)
  })

  it('warns when two chosen tones look almost the same', () => {
    // two identical white filaments → both bands resolve to ~L*100
    const p = planTones(fil([3, 3]), s.print, { mode: 'graphic', count: 2 })
    expect(p.warnings.some((w) => w.includes('look almost the same'))).toBe(true)
  })
})

describe('lithophane plan', () => {
  // a clean divisible config: 0.2 mm first layer, 0.12 mm layers, 0.2–3.2 mm range → exactly 26 levels
  const p = { ...s.print, layerMm: 0.12, firstLayerMm: 0.2 }
  const litho = { color: '#FFFFFF', minMm: 0.2, maxMm: 3.2, border: 0, vertical: false }

  it('builds one level per layer from min to max thickness', () => {
    const plan = planLithophane(litho, p)
    // (3.2 - 0.2) / 0.12 = 25 steps → 26 levels
    expect(plan.tones).toHaveLength(26)
    expect(plan.tones[0].z).toBe(0.2)
    expect(plan.tones[plan.tones.length - 1].z).toBe(3.2)
    expect(plan.maxZ).toBe(3.2)
    // every ladder level sits on a real layer top (the production mesh is the smooth heightmap)
    for (let i = 0; i < plan.tones.length; i++)
      expect(plan.tones[i].z).toBe(layerTop(plan.tones[i].layer, p))
    // z ladder is strictly increasing in one-layer steps
    for (let i = 1; i < plan.tones.length; i++) {
      expect(plan.tones[i].z).toBeGreaterThan(plan.tones[i - 1].z)
      expect(plan.tones[i].z - plan.tones[i - 1].z).toBeCloseTo(0.12, 6)
    }
  })

  it('inverts brightness: thinnest reads white, thickest black (L* descending)', () => {
    const plan = planLithophane(litho, p)
    expect(plan.tones[0].rgb).toEqual([1, 1, 1]) // thinnest = white
    expect(plan.tones[plan.tones.length - 1].rgb).toEqual([0, 0, 0]) // thickest = black
    for (let i = 1; i < plan.tones.length; i++)
      expect(plan.tones[i].L).toBeLessThan(plan.tones[i - 1].L)
  })

  it('is single-material: no bands and no swaps', () => {
    const plan = planLithophane(litho, p)
    expect(plan.bands).toEqual([])
    expect(plan.swaps).toEqual([])
  })

  it('lithophaneLevelCount matches the plan it feeds (UI readout == reality)', () => {
    for (const cfg of [
      { l: litho, pr: p },
      {
        l: { ...litho, minMm: 0.1, maxMm: 1.0 },
        pr: { ...s.print, layerMm: 0.1, firstLayerMm: 0.2 },
      },
      { l: { ...litho, maxMm: 1.5 }, pr: s.print }, // default 0.08/0.16 grid
    ])
      expect(lithophaneLevelCount(cfg.l, cfg.pr)).toBe(planLithophane(cfg.l, cfg.pr).tones.length)
  })

  it('clamps a min below the first layer up to the first printable layer', () => {
    // firstLayerMm 0.2, minMm 0.1 → thinnest level is layer 1 (0.2 mm), not a sub-first-layer value
    const plan = planLithophane({ ...litho, minMm: 0.1 }, p)
    expect(plan.tones[0].layer).toBe(1)
    expect(plan.tones[0].z).toBe(0.2)
  })

  it('lithophaneRange reports the thickness span lithophaneThickness maps onto', () => {
    expect(lithophaneRange(litho, p)).toEqual({ minZ: 0.2, maxZ: 3.2 })
    // minMm below the first layer floors to the first printable point; maxZ never drops below minZ
    expect(lithophaneRange({ ...litho, minMm: 0.1 }, { ...p, firstLayerMm: 0.3 }).minZ).toBeCloseTo(
      0.3,
      6,
    )
    expect(lithophaneRange({ ...litho, maxMm: 0.1 }, p).maxZ).toBe(
      lithophaneRange({ ...litho, maxMm: 0.1 }, p).minZ,
    )
  })

  it('lithophaneThickness maps white→min, black→max, linearly, with a first-layer floor', () => {
    const Z = lithophaneThickness({ w: 3, h: 1, data: new Uint8Array([255, 0, 128]) }, litho, p)
    expect(Z[0]).toBeCloseTo(0.2, 6) // white → thinnest
    expect(Z[1]).toBeCloseTo(3.2, 6) // black → thickest
    expect(Z[2]).toBeCloseTo(0.2 + (1 - 128 / 255) * 3.0, 6) // linear midtone
    // minMm below the first layer is floored to the first printable point (firstLayerMm 0.3 here)
    const floored = lithophaneThickness(
      { w: 1, h: 1, data: new Uint8Array([255]) },
      { ...litho, minMm: 0.1 },
      { ...p, firstLayerMm: 0.3 },
    )
    expect(floored[0]).toBeCloseTo(0.3, 6)
  })

  it('warns when the range is too small for more than one level', () => {
    const plan = planLithophane({ ...litho, maxMm: 0.2 }, p)
    expect(plan.tones).toHaveLength(1)
    expect(plan.warnings.some((w) => w.includes('max thickness'))).toBe(true)
  })
})

const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

describe('color science', () => {
  it('hexToRgb expands 3-char shorthand like the full form', () => {
    expect(hexToRgb('#abc')).toEqual(hexToRgb('#aabbcc'))
    expect(hexToRgb('#fff')).toEqual([1, 1, 1])
    expect(hexToRgb('#000')).toEqual([0, 0, 0])
  })

  it('lstarLin hits both branches of the L* piecewise', () => {
    expect(lstarLin([1, 1, 1])).toBeCloseTo(100, 6)
    expect(lstarLin([0, 0, 0])).toBe(0)
    // very dark Y uses the linear branch: L = (24389/27)·Y
    expect(lstarLin([0.001, 0.001, 0.001])).toBeCloseTo((24389 / 27) * 0.001, 6)
  })

  it('linToSrgb hits the low linear knee and round-trips the ends', () => {
    expect(linToSrgb([0, 0, 0])).toEqual([0, 0, 0])
    linToSrgb([1, 1, 1]).forEach((c) => expect(c).toBeCloseTo(1, 6))
    // a tiny linear value uses the ×12.92 branch, not the power curve
    expect(linToSrgb([0.002, 0.002, 0.002])[0]).toBeCloseTo(0.002 * 12.92, 6)
  })

  it('lstarGray is monotonic from 0 to ~100', () => {
    expect(lstarGray(0)).toBe(0)
    expect(lstarGray(255)).toBeCloseTo(100, 6)
    for (let v = 1; v < 256; v++) expect(lstarGray(v)).toBeGreaterThanOrEqual(lstarGray(v - 1))
  })

  it('autoLayers clamps to the 1..25 range and floors tiny TD', () => {
    expect(autoLayers(0, s.print)).toBe(1) // floor at 1 layer
    expect(autoLayers(0.01, s.print)).toBe(autoLayers(0, s.print)) // td floored to 0.05
    expect(autoLayers(100, s.print)).toBe(25) // ceiling at 25
  })

  it('stackColorLin returns the base at z=0 and moves toward the top filament', () => {
    const fils = fil([0, 3]) // black base, jade white band
    const bands = planTones(fils, s.print, { mode: 'photo', count: 8 }).bands
    const base = hexToRgb(fils[0].color).map(toLin)
    expect(stackColorLin(0, bands, fils)).toEqual(base)
    const top = stackColorLin(bands[1].topZ, bands, fils)
    // white band brightens the black base
    expect(top[0]).toBeGreaterThan(base[0])
  })
})
