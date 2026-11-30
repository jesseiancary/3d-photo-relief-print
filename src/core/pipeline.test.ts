import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { maxNbrStep } from '@/test/helpers'

import { defaultSettings, LITHO_MAX_SLOPE_DEG } from './defaults'
import { applyCornerAlpha, gridFor } from './image'
import { checkManifold } from './mesh'
import {
  buildLithophaneMesh,
  buildMesh,
  exportFilaments,
  grayRGBA,
  heightsFor,
  lithophanePitch,
  process,
  simulatedRGBA,
  stepWedge,
} from './pipeline'
import { DEFAULT_LITHOPHANE_TEMPLATE, DEFAULT_TEMPLATE } from './template'
import { write3mf } from './threemf'
import { lithophaneLevelCount, lithophaneRange, planTones, type TonePlan } from './tones'

describe('end to end', () => {
  it('gradient image → watertight mesh → 3MF with swaps', () => {
    const s = defaultSettings()
    s.print.heightIn = 1
    const g = gridFor(300, 200, s.print.heightIn * 25.4, 0.2)
    const data = new Uint8Array(g.cols * g.rows)
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++)
        data[y * g.cols + x] = Math.round(
          ((255 * x) / (g.cols - 1)) * (0.5 + 0.5 * Math.sin(y / 5)),
        )
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    expect(p.counts.filter((c) => c > 0).length).toBeGreaterThan(4)
    const { mesh } = buildMesh(p.tones, g.cols, g.rows, p.plan, g.mmPerPx)
    const c = checkManifold(mesh)
    expect(c.bad).toBe(0)
    expect(c.volume).toBeGreaterThan(0)

    // Bambu project export (reuses the slicer template)
    const z = write3mf({
      mesh,
      title: 'Test & <co>',
      plan: p.plan,
      filaments: s.filaments,
      print: s.print,
      template: DEFAULT_TEMPLATE,
      sizeMm: [g.widthMm, g.heightMm],
    })
    const files = unzipSync(z)
    expect(Object.keys(files).sort()).toEqual([
      '3D/3dmodel.model',
      '3D/Objects/object_1.model',
      '3D/_rels/3dmodel.model.rels',
      'Metadata/custom_gcode_per_layer.xml',
      'Metadata/model_settings.config',
      'Metadata/project_settings.config',
      'Metadata/slice_info.config',
      '[Content_Types].xml',
      '_rels/.rels',
      'swap-instructions.txt',
    ])
    // the model's Application tag must name the slicer, or Bambu drops all config
    const model = strFromU8(files['3D/3dmodel.model'])
    expect(model).toContain('Test &amp; &lt;co&gt;')
    expect(model).toContain(`name="Application">${DEFAULT_TEMPLATE.application}<`)
    // Content_Types must NOT declare the JSON project_settings.config as xml
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    const object = strFromU8(files['3D/Objects/object_1.model'])
    expect((object.match(/<triangle /g) ?? []).length).toBe(mesh.triangles.length / 3)
    // project config is the template recolored to our stack, with our layer height
    const cfg = JSON.parse(strFromU8(files['Metadata/project_settings.config']))
    expect(cfg.filament_colour.slice(0, s.filaments.length)).toEqual(
      s.filaments.map((f) => f.color.toUpperCase()),
    )
    expect(cfg.layer_height).toBe(String(s.print.layerMm))
    expect(cfg.initial_layer_print_height).toBe(String(s.print.firstLayerMm))
    // the layer heights must be registered as overrides or Bambu reverts them to the preset
    const overrides = (cfg.different_settings_to_system[0] as string).split(';')
    expect(overrides).toContain('layer_height')
    expect(overrides).toContain('initial_layer_print_height')
    expect(strFromU8(files['Metadata/custom_gcode_per_layer.xml'])).toContain('top_z="0.6400"')
    expect(strFromU8(files['swap-instructions.txt'])).toContain('swap to Elegoo Silk Silver')

    // plain geometry export (no template) for other slicers
    const plain = unzipSync(
      write3mf({
        mesh,
        title: 'Plain',
        plan: p.plan,
        filaments: s.filaments,
        print: s.print,
        template: null,
        sizeMm: [g.widthMm, g.heightMm],
      }),
    )
    expect(Object.keys(plain).sort()).toEqual([
      '3D/3dmodel.model',
      '[Content_Types].xml',
      '_rels/.rels',
      'swap-instructions.txt',
    ])
    expect((strFromU8(plain['3D/3dmodel.model']).match(/<triangle /g) ?? []).length).toBe(
      mesh.triangles.length / 3,
    )

    // the writer reports monotonic progress through 1 when given a callback
    const fracs: number[] = []
    write3mf(
      {
        mesh,
        title: 'Progress',
        plan: p.plan,
        filaments: s.filaments,
        print: s.print,
        template: DEFAULT_TEMPLATE,
        sizeMm: [g.widthMm, g.heightMm],
      },
      (f) => fracs.push(f),
    )
    expect(fracs.length).toBeGreaterThan(0)
    expect(fracs[fracs.length - 1]).toBeCloseTo(1, 5)
    for (let i = 1; i < fracs.length; i++) expect(fracs[i]).toBeGreaterThanOrEqual(fracs[i - 1])
  })

  it('centers the model on the configured bed (bedMm/2)', () => {
    const s = defaultSettings()
    s.print.heightIn = 1
    const g = gridFor(40, 30, s.print.heightIn * 25.4, 0.5)
    const data = new Uint8Array(g.cols * g.rows).fill(128)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const { mesh } = buildMesh(p.tones, g.cols, g.rows, p.plan, g.mmPerPx)
    const sizeMm: [number, number] = [100, 80] // controls the transform independent of mesh bounds
    const wrapper = (bedMm?: number) =>
      strFromU8(
        unzipSync(
          write3mf({
            mesh,
            title: 'c',
            plan: p.plan,
            filaments: s.filaments,
            print: s.print,
            template: DEFAULT_TEMPLATE,
            sizeMm,
            bedMm,
          }),
        )['3D/3dmodel.model'],
      )
    // bedMm 180 → center 90 → tx = 90 - 50, ty = 90 - 40
    expect(wrapper(180)).toContain('1 0 0 0 1 0 0 0 1 40 50 0')
    // omitted bedMm defaults to a 256 mm bed → center 128 (the prior fixed behavior)
    expect(wrapper()).toContain('1 0 0 0 1 0 0 0 1 78 88 0')
  })

  it('lithophane: gradient → watertight mesh → single-material Bambu 3MF', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.print.heightIn = 1
    // 0.16 differs from the lithophane template's own 0.12, so the layer_height assertion below
    // genuinely pins the "force our layer height" override rather than matching the template value.
    s.print.layerMm = 0.16
    s.lithophane = { color: '#F0F0F0', minMm: 0.2, maxMm: 3.2 }
    const g = gridFor(200, 150, s.print.heightIn * 25.4, 0.2)
    const data = new Uint8Array(g.cols * g.rows)
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) data[y * g.cols + x] = Math.round((255 * x) / (g.cols - 1))
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    expect(p.plan.swaps).toEqual([])
    // the discrete tone LUT/quantize/counts are relief-only; lithophane skips them (smooth-mesh path)
    expect(p.tones).toHaveLength(0)
    expect(p.counts).toEqual([])
    // smooth heightmap mesh (the production lithophane path), not the terraced relief builder
    const { mesh } = buildLithophaneMesh(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    expect(checkManifold(mesh).bad).toBe(0)
    // sub-layer smoothness: the top carries far more distinct heights than the ~19 discrete tone steps,
    // i.e. it is NOT snapped to the printable ladder (the slicer quantizes at slice time).
    const topZ = new Set<number>()
    for (let i = 2; i < mesh.positions.length; i += 3)
      if (mesh.positions[i] > 0) topZ.add(Math.round(mesh.positions[i] * 1000))
    expect(topZ.size).toBeGreaterThan(lithophaneLevelCount(s.lithophane, s.print) * 3)

    const files = unzipSync(
      write3mf({
        mesh,
        title: 'Litho',
        plan: p.plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: DEFAULT_LITHOPHANE_TEMPLATE,
        sizeMm: [(g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx],
      }),
    )
    // the three Bambu loader rules still hold
    const model = strFromU8(files['3D/3dmodel.model'])
    expect(model).toContain(`name="Application">${DEFAULT_LITHOPHANE_TEMPLATE.application}<`)
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    const cfg = JSON.parse(strFromU8(files['Metadata/project_settings.config']))
    // single translucent material: slot 0 recolored to the lithophane color, 0.12 mm layers, 100% infill
    expect(cfg.filament_colour[0]).toBe('#F0F0F0')
    expect(cfg.layer_height).toBe('0.16') // forced to our print setting, overriding the template's 0.12
    expect(cfg.sparse_infill_density).toBe('100%') // template ships solid infill for even backlight
    // no filament changes → no tool-change rows in the custom gcode
    expect(strFromU8(files['Metadata/custom_gcode_per_layer.xml'])).not.toContain('tool_change')
  })

  it('lithophanePitch meshes at half the nozzle diameter (not the relief Model-Detail grid)', () => {
    const print = defaultSettings().print
    expect(lithophanePitch({ ...print, nozzleMm: 0.4 })).toBeCloseTo(0.2, 6)
    expect(lithophanePitch({ ...print, nozzleMm: 0.6 })).toBeCloseTo(0.3, 6)
    // independent of the relief pitch (Model Detail doesn't drive lithophanes): a non-default pitchMm
    // still yields the nozzle-derived 0.2, not the relief grid
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, pitchMm: 0.15 })).toBeCloseTo(0.2, 6)
  })

  it('slope-limits the lithophane surface, and only the lithophane surface', () => {
    const s = defaultSettings()
    s.print.heightIn = 1
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2 }
    const g = gridFor(120, 90, s.print.heightIn * 25.4, 0.2)
    // a hard black/white cliff down the middle — the worst case for near-vertical relief walls
    const data = new Uint8Array(g.cols * g.rows)
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) data[y * g.cols + x] = x < g.cols / 2 ? 0 : 255
    const src = { w: g.cols, h: g.rows, data }

    // the grey-step cap process() derives from the ~70° angle, the UI pitch, and the thickness range
    const { minZ, maxZ } = lithophaneRange(s.lithophane, s.print)
    const cap = (Math.tan((LITHO_MAX_SLOPE_DEG * Math.PI) / 180) * g.mmPerPx * 255) / (maxZ - minZ)

    const litho = process(src, { ...s, mode: 'lithophane' }, g.mmPerPx)
    const relief = process(src, { ...s, mode: 'relief' }, g.mmPerPx)

    // lithophane: the cliff is spread so no neighbour step exceeds the cap (small rounding slack)
    expect(maxNbrStep(litho.adjusted)).toBeLessThanOrEqual(Math.ceil(cap) + 1)
    // relief is NOT slope-limited: its adjusted grey keeps the hard edge, far steeper than the cap
    expect(maxNbrStep(relief.adjusted)).toBeGreaterThan(cap * 2)
    // the softened surface is still a watertight solid
    const { mesh } = buildLithophaneMesh(litho.adjusted, g.cols, g.rows, s, g.mmPerPx)
    expect(checkManifold(mesh).bad).toBe(0)
  })

  it('step wedge is watertight and covers every band layer', () => {
    const s = defaultSettings()
    const w = stepWedge(s)
    expect(checkManifold(w.mesh).bad).toBe(0)
    expect(w.plan.tones.length).toBe(w.plan.candidates.length)
  })
})

describe('pipeline rasterizers & helpers', () => {
  const s = defaultSettings()
  const plan = planTones(s.filaments, s.print, s.tones)

  it('simulatedRGBA paints each pixel from the tone palette, opaque', () => {
    const tones = new Uint8Array([0, 1, 2, plan.tones.length - 1])
    const rgba = simulatedRGBA(tones, plan)
    expect(rgba).toHaveLength(tones.length * 4)
    for (let j = 3; j < rgba.length; j += 4) expect(rgba[j]).toBe(255) // alpha
    const last = plan.tones[plan.tones.length - 1].rgb.map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255),
    )
    expect([rgba[12], rgba[13], rgba[14]]).toEqual(last)
  })

  it('applyCornerAlpha zeroes dropped pixels and no-ops on a null mask', () => {
    const rgba = new Uint8ClampedArray([1, 1, 1, 255, 2, 2, 2, 255])
    applyCornerAlpha(rgba, null) // no rounding → unchanged
    expect([rgba[3], rgba[7]]).toEqual([255, 255])
    applyCornerAlpha(rgba, new Uint8Array([1, 0])) // drop pixel 1
    expect(rgba[3]).toBe(255)
    expect(rgba[7]).toBe(0)
  })

  it('grayRGBA expands grey to opaque RGBA', () => {
    const rgba = grayRGBA({ w: 2, h: 1, data: new Uint8Array([0, 255]) })
    expect(Array.from(rgba)).toEqual([0, 0, 0, 255, 255, 255, 255, 255])
  })

  it('heightsFor de-dups equal z values into shared height indices', () => {
    const fake = { tones: [{ z: 0.56 }, { z: 0.64 }, { z: 0.64 }] } as unknown as TonePlan
    const { H, zs } = heightsFor(new Uint8Array([0, 1, 2]), fake)
    expect(zs).toEqual([0, 0.56, 0.64])
    expect(Array.from(H)).toEqual([1, 2, 2])
  })

  it('buildMesh with cornerPct > 0 rounds the corners and stays watertight', () => {
    const cols = 24,
      rows = 24
    // a uniform mid-tone fills the plate; corner rounding zeroes cells near the corners
    const mid = Math.min(2, plan.tones.length - 1)
    const tones = new Uint8Array(cols * rows).fill(mid)
    const { mesh, pinches } = buildMesh(tones, cols, rows, plan, 0.1, 15)
    expect(pinches).toBeGreaterThanOrEqual(0)
    expect(checkManifold(mesh).ok).toBe(true)
  })
})
