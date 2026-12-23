import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { defaultSettings } from '@/core/defaults'
import type { Gray } from '@/core/image'
import {
  DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
  DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
} from '@/core/template'

import { createHandler, type SrcRect, type ToGray } from './handler'
import type { Response } from './protocol'

// A fake bitmap + an injected rasterizer let us drive the handler in Node with no
// OffscreenCanvas. The rasterizer returns a uniform grey of the requested size.
const fakeBitmap = { width: 300, height: 200, close() {} } as unknown as ImageBitmap
const uniformGray: ToGray = (_b, cols, rows) => ({
  w: cols,
  h: rows,
  data: new Uint8Array(cols * rows).fill(128) as Gray['data'],
})

function harness() {
  const posts: Response[] = []
  const handle = createHandler((m) => posts.push(m), { toGray: uniformGray })
  return { posts, handle }
}

const smallSettings = () => {
  const s = defaultSettings()
  s.print.heightIn = 1 // keep the grid small for the test
  return s
}

describe('createHandler', () => {
  it('reports image dimensions on load', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    expect(posts).toEqual([{ kind: 'loaded', w: 300, h: 200 }])
  })

  it('produces a preview with a histogram summing to the pixel count', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    handle({ kind: 'preview', reqId: 1, settings: smallSettings() })
    const preview = posts.find((p) => p.kind === 'preview')
    expect(preview).toBeDefined()
    if (preview?.kind !== 'preview') throw new Error('no preview')
    expect(preview.hist).toHaveLength(256)
    expect(preview.hist.reduce((a, b) => a + b, 0)).toBe(preview.cols * preview.rows)
    expect(preview.sim).toHaveLength(preview.cols * preview.rows * 4)
    expect(preview.counts.length).toBe(preview.plan.tones.length)
  })

  it('ignores a preview request before any image is loaded', () => {
    const { posts, handle } = harness()
    handle({ kind: 'preview', reqId: 1, settings: smallSettings() })
    expect(posts).toEqual([])
  })

  it('emits progress then an export with 3MF bytes', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    handle({
      kind: 'export',
      reqId: 2,
      settings: smallSettings(),
      title: 'x',
      template: null,
      bedMm: 256,
    })
    expect(posts.some((p) => p.kind === 'progress')).toBe(true)
    const done = posts.find((p) => p.kind === 'exported')
    if (done?.kind !== 'exported') throw new Error('no export')
    expect(done.bytes.byteLength).toBeGreaterThan(0)
    expect(done.triangles).toBeGreaterThan(0)
  })

  // Heavier than the relief export: the lithophane builds a smooth heightmap mesh (finer grid) and
  // writes the 3MF, so it needs headroom over the 5 s default — comfortable uninstrumented (~1 s), but
  // v8 coverage + 39 parallel workers can push it past 5 s.
  it('exports a lithophane via the smooth heightmap path', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    const s = smallSettings()
    s.mode = 'lithophane'
    handle({ kind: 'export', reqId: 5, settings: s, title: 'litho', template: null, bedMm: 256 })
    const done = posts.find((p) => p.kind === 'exported')
    if (done?.kind !== 'exported') throw new Error('no lithophane export')
    expect(done.bytes.byteLength).toBeGreaterThan(0)
    expect(done.triangles).toBeGreaterThan(0)
  }, 15000)

  it('groups a flat lithophane border with the litho into one assembled object (2 parts)', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    const s = smallSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, border: 2 } // a 2 mm frame
    handle({
      kind: 'export',
      reqId: 6,
      settings: s,
      title: 'litho',
      template: DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
      bedMm: 256,
    })
    const done = posts.find((p) => p.kind === 'exported')
    if (done?.kind !== 'exported') throw new Error('no bordered lithophane export')
    const files = unzipSync(done.bytes)
    const object = strFromU8(files['3D/Objects/object_1.model'])
    const wrapper = strFromU8(files['3D/3dmodel.model'])
    const model = strFromU8(files['Metadata/model_settings.config'])
    // two geometry objects (litho + frame), grouped into ONE slicer object: 1 build item, 1 model
    // object carrying 2 parts, 1 instance
    expect((object.match(/<object /g) ?? []).length).toBe(2)
    expect((wrapper.match(/<item /g) ?? []).length).toBe(1)
    expect((model.match(/<object /g) ?? []).length).toBe(1)
    expect((model.match(/<part /g) ?? []).length).toBe(2)
    expect((model.match(/<model_instance>/g) ?? []).length).toBe(1)
    // the assembled object and its two parts are named off the title: "litho (assembly)" → "(lithophane)", "(border)"
    expect(model).toContain('<metadata key="name" value="litho (assembly)"/>')
    expect(model).toContain('<metadata key="name" value="litho (lithophane)"/>')
    expect(model).toContain('<metadata key="name" value="litho (border)"/>')
    // the project title still drives the file Title, not the part name
    expect(wrapper).toContain('<metadata name="Title">litho</metadata>')
  }, 15000)

  it('groups a vertical lithophane border with the litho into one object (litho+border, 2 scaffolds)', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    const s = smallSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true, border: 2 }
    handle({
      kind: 'export',
      reqId: 7,
      settings: s,
      title: 'v',
      template: DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
      bedMm: 256,
    })
    const done = posts.find((p) => p.kind === 'exported')
    if (done?.kind !== 'exported') throw new Error('no vertical export')
    expect(done.bytes.byteLength).toBeGreaterThan(0)
    const files = unzipSync(done.bytes)
    const wrapper = strFromU8(files['3D/3dmodel.model'])
    const model = strFromU8(files['Metadata/model_settings.config'])
    // 3 slicer objects (litho+border grouped, + 2 scaffolds): 3 build items, 3 model objects
    expect((wrapper.match(/<item /g) ?? []).length).toBe(3)
    expect((model.match(/<object /g) ?? []).length).toBe(3)
    // the grouped object carries 2 parts (litho + border); the other two carry 1 each → 4 parts total
    expect((model.match(/<part /g) ?? []).length).toBe(4)
    expect((model.match(/<model_instance>/g) ?? []).length).toBe(3)
  }, 15000)

  it('meshes lithophanes at the nozzle-derived pitch — a bigger nozzle yields far fewer triangles', () => {
    const trisFor = (nozzleMm: number) => {
      const { posts, handle } = harness()
      handle({ kind: 'load', bitmap: fakeBitmap })
      const s = smallSettings()
      s.mode = 'lithophane'
      s.print.nozzleMm = nozzleMm
      handle({ kind: 'export', reqId: 1, settings: s, title: 'l', template: null, bedMm: 256 })
      const done = posts.find((p) => p.kind === 'exported')
      if (done?.kind !== 'exported') throw new Error('no lithophane export')
      return done.triangles
    }
    const fine = trisFor(0.2) // pitch 0.1
    const coarse = trisFor(0.6) // pitch 0.3 → ~3× coarser per axis → ~9× fewer top triangles
    expect(coarse).toBeLessThan(fine / 4)
  }, 15000)

  it('reports an error when exporting with no image loaded', () => {
    const { posts, handle } = harness()
    handle({
      kind: 'export',
      reqId: 3,
      settings: smallSettings(),
      title: 'x',
      template: null,
      bedMm: 256,
    })
    const err = posts.find((p) => p.kind === 'error')
    expect(err).toMatchObject({ kind: 'error', reqId: 3 })
  })

  it('builds a step wedge export', () => {
    const { posts, handle } = harness()
    handle({
      kind: 'wedge',
      reqId: 4,
      settings: smallSettings(),
      title: 'wedge',
      template: null,
      bedMm: 256,
    })
    const done = posts.find((p) => p.kind === 'exported')
    if (done?.kind !== 'exported') throw new Error('no wedge export')
    expect(done.bytes.byteLength).toBeGreaterThan(0)
  })

  it('passes the crop rectangle to the rasterizer in source pixels', () => {
    const rects: (SrcRect | undefined)[] = []
    const recording: ToGray = (_b, cols, rows, rect) => {
      rects.push(rect)
      return { w: cols, h: rows, data: new Uint8Array(cols * rows).fill(128) as Gray['data'] }
    }
    const posts: Response[] = []
    const handle = createHandler((m) => posts.push(m), { toGray: recording })
    handle({ kind: 'load', bitmap: fakeBitmap })
    const s = smallSettings()
    s.crop = { x: 0.25, y: 0.1, w: 0.5, h: 0.5 } // of a 300×200 bitmap
    handle({ kind: 'preview', reqId: 1, settings: s })
    expect(rects.at(-1)).toEqual({ sx: 75, sy: 20, sw: 150, sh: 100 })
  })

  it('keeps the crop source rect within the bitmap (no rounding overshoot)', () => {
    const rects: (SrcRect | undefined)[] = []
    const recording: ToGray = (_b, cols, rows, rect) => {
      rects.push(rect)
      return { w: cols, h: rows, data: new Uint8Array(cols * rows).fill(128) as Gray['data'] }
    }
    const posts: Response[] = []
    const handle = createHandler((m) => posts.push(m), { toGray: recording })
    // A tiny 10×10 source is where independent rounding of origin/extent would overshoot by 1px.
    const tiny = { width: 10, height: 10, close() {} } as unknown as ImageBitmap
    handle({ kind: 'load', bitmap: tiny })
    const s = smallSettings()
    s.crop = { x: 0.15, y: 0.15, w: 0.85, h: 0.85 }
    handle({ kind: 'preview', reqId: 1, settings: s })
    const r = rects.at(-1)
    if (!r) throw new Error('rasterizer not called')
    expect(r.sx).toBeGreaterThanOrEqual(0)
    expect(r.sy).toBeGreaterThanOrEqual(0)
    expect(r.sw).toBeGreaterThanOrEqual(1)
    expect(r.sh).toBeGreaterThanOrEqual(1)
    expect(r.sx + r.sw).toBeLessThanOrEqual(10)
    expect(r.sy + r.sh).toBeLessThanOrEqual(10)
  })

  it('derives the print footprint from the cropped aspect, not the full image', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    handle({ kind: 'preview', reqId: 1, settings: smallSettings() })
    const cropped = smallSettings()
    cropped.crop = { x: 0, y: 0, w: 0.5, h: 1 } // keep the left half → half the width
    handle({ kind: 'preview', reqId: 2, settings: cropped })
    const fullP = posts.find((p) => p.kind === 'preview' && p.reqId === 1)
    const cropP = posts.find((p) => p.kind === 'preview' && p.reqId === 2)
    if (fullP?.kind !== 'preview' || cropP?.kind !== 'preview') throw new Error('missing previews')
    expect(cropP.heightMm).toBeCloseTo(fullP.heightMm) // guard: crop never scales physical height
    expect(cropP.widthMm).toBeLessThan(fullP.widthMm)
    expect(cropP.widthMm).toBeCloseTo(fullP.widthMm / 2, 0) // ~half the width
  })

  it('previews a flat lithophane at the same sampling density as a vertical one', () => {
    // The displayed bitmap is sampled at the vertical (fine) pitch for BOTH orientations, so switching
    // flat↔vertical no longer shrinks the on-screen grid (flat used to be ~2.5× coarser → smaller/fuzzier).
    const previewFor = (vertical: boolean) => {
      const { posts, handle } = harness()
      handle({ kind: 'load', bitmap: fakeBitmap })
      const s = smallSettings()
      s.mode = 'lithophane'
      s.lithophane = { ...s.lithophane, vertical }
      handle({ kind: 'preview', reqId: 1, settings: s })
      const p = posts.find((x) => x.kind === 'preview')
      if (p?.kind !== 'preview') throw new Error('no lithophane preview')
      return p
    }
    const flat = previewFor(false)
    const vert = previewFor(true)
    expect(flat.cols).toBe(vert.cols)
    expect(flat.rows).toBe(vert.rows)
  }, 15000)

  it('keeps a flat lithophane preview size on the export pitch (matches the export footprint)', () => {
    // The preview grid is now finer than the flat export mesh, but the POSTED physical size must still
    // come from `full` (the export pitch) so the size readout matches what gets sliced. Compare the
    // previewed footprint against the real export's sizeMm for identical settings.
    const s = smallSettings()
    s.mode = 'lithophane'

    const pv = harness()
    pv.handle({ kind: 'load', bitmap: fakeBitmap })
    pv.handle({ kind: 'preview', reqId: 1, settings: s })
    const preview = pv.posts.find((x) => x.kind === 'preview')
    if (preview?.kind !== 'preview') throw new Error('no preview')

    const ex = harness()
    ex.handle({ kind: 'load', bitmap: fakeBitmap })
    ex.handle({ kind: 'export', reqId: 2, settings: s, title: 'l', template: null, bedMm: 256 })
    const exported = ex.posts.find((x) => x.kind === 'exported')
    if (exported?.kind !== 'exported') throw new Error('no export')

    expect(preview.widthMm).toBeCloseTo(exported.sizeMm[0], 6)
    expect(preview.heightMm).toBeCloseTo(exported.sizeMm[1], 6)
    // ...and the finer preview grid carries strictly more samples than the coarse export mesh would.
    expect(preview.rows).toBeGreaterThan(Math.round((s.print.heightIn * 25.4) / 0.2))
  }, 15000)

  it('reports the full requested height for a lithophane (vertex span, no pitch shortfall)', () => {
    const { posts, handle } = harness()
    handle({ kind: 'load', bitmap: fakeBitmap })
    const s = smallSettings()
    s.mode = 'lithophane'
    handle({ kind: 'preview', reqId: 1, settings: s })
    const p = posts.find((x) => x.kind === 'preview' && x.reqId === 1)
    if (p?.kind !== 'preview') throw new Error('no lithophane preview')
    // The heightmap samples are grid vertices; the reported (and exported) footprint must still be the
    // exact nominal height the user set, not one pitch short of it.
    expect(p.heightMm).toBeCloseTo(s.print.heightIn * 25.4, 6)
  })
})
