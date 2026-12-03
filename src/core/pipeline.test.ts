import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { maxNbrStep } from '@/test/helpers'

import { defaultSettings, LITHO_MAX_SLOPE_DEG } from './defaults'
import { applyCornerAlpha, gridFor } from './image'
import { checkManifold, cornerMask } from './mesh'
import {
  borderRingCells,
  buildBorderMesh,
  buildLithophaneMesh,
  buildMesh,
  exportFilaments,
  grayRGBA,
  heightsFor,
  insetRoundedMask,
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
    s.lithophane = { color: '#F0F0F0', minMm: 0.2, maxMm: 3.2, border: 0 }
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

  it('lithophane border: litho + frame grouped into one assembled object, same material/transform', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.print.heightIn = 1
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2 }
    const g = gridFor(200, 150, s.print.heightIn * 25.4, 0.2)
    const data = new Uint8Array(g.cols * g.rows)
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) data[y * g.cols + x] = Math.round((255 * x) / (g.cols - 1))
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)

    // a real ring applies, and the frame is its own watertight solid the height of the thickest point
    expect(borderRingCells(g.cols, g.rows, g.mmPerPx, s)).toBeGreaterThan(0)
    const border = buildBorderMesh(g.cols, g.rows, s, g.mmPerPx)!
    expect(border).not.toBeNull()
    const bc = checkManifold(border)
    expect(bc.bad).toBe(0)
    expect(bc.volume).toBeGreaterThan(0)
    expect(
      Math.max(
        ...Array.from(
          { length: border.positions.length / 3 },
          (_, i) => border.positions[i * 3 + 2],
        ),
      ),
    ).toBeCloseTo(s.lithophane.maxMm, 6)
    // the clipped litho surface stays watertight (its outer skirt abuts the frame's inner wall)
    const { mesh } = buildLithophaneMesh(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    expect(checkManifold(mesh).bad).toBe(0)

    // Bambu project: both meshes are separate geometry objects, GROUPED into one assembled slicer
    // object (two parts, one build item), single material.
    const files = unzipSync(
      write3mf({
        mesh,
        title: 'Framed',
        plan: p.plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: DEFAULT_LITHOPHANE_TEMPLATE,
        sizeMm: [(g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx],
        extras: [{ mesh: border, name: 'Framed (border)' }],
        groups: [[0, 1]],
        mainName: 'Framed (lithophane)',
        groupNames: ['Framed (assembly)'],
      }),
    )
    const object = strFromU8(files['3D/Objects/object_1.model'])
    // still two distinct geometry objects (litho + frame), all triangles present
    expect((object.match(/<object /g) ?? []).length).toBe(2)
    expect((object.match(/<triangle /g) ?? []).length).toBe(
      (mesh.triangles.length + border.triangles.length) / 3,
    )
    // Every p:UUID must be unique across the whole package (Production Extension) — the geometry and
    // wrapper id ranges must not collide.
    const uuids = [object, strFromU8(files['3D/3dmodel.model'])]
      .flatMap((xml) => xml.match(/p:UUID="([^"]+)"/g) ?? [])
      .map((m) => m.slice(8, -1))
    expect(new Set(uuids).size).toBe(uuids.length)
    const wrapper = strFromU8(files['3D/3dmodel.model'])
    // grouped: ONE wrapper object with two components (the litho + the frame), one build item
    expect((wrapper.match(/<object /g) ?? []).length).toBe(1)
    expect((wrapper.match(/<item /g) ?? []).length).toBe(1)
    const firstObj = wrapper.slice(wrapper.indexOf('<object '), wrapper.indexOf('</object>'))
    expect((firstObj.match(/<component /g) ?? []).length).toBe(2)
    expect(firstObj).toContain('objectid="1"') // litho
    expect(firstObj).toContain('objectid="2"') // frame
    // Bambu's assembled-object layout: the placement transform rides the COMPONENTS (both the same
    // centering matrix) and the build item is identity — net plate position is component ∘ item either way.
    const IDENTITY = '1 0 0 0 1 0 0 0 1 0 0 0'
    const itemTx = wrapper.match(/<item [^>]*transform="([^"]*)"/)![1]
    expect(itemTx).toBe(IDENTITY)
    const compTxs = [...firstObj.matchAll(/<component [^>]*transform="([^"]*)"/g)].map((m) => m[1])
    expect(compTxs).toHaveLength(2)
    expect(compTxs[0]).toBe(compTxs[1]) // one shared centering transform
    expect(compTxs[0]).not.toBe(IDENTITY) // ...and it's the real placement, not identity
    const settings = strFromU8(files['Metadata/model_settings.config'])
    // one model object with two parts, one instance
    expect((settings.match(/<object /g) ?? []).length).toBe(1)
    expect((settings.match(/<part /g) ?? []).length).toBe(2)
    expect((settings.match(/<model_instance>/g) ?? []).length).toBe(1)
    // the assembled object and its two parts carry the fixed names (groupNames + mainName/extras); the
    // object name is distinct from the first part's, so it comes from groupNames, not a fallback.
    const objBlock = settings.slice(settings.indexOf('<object '), settings.indexOf('</object>'))
    expect(objBlock).toContain('<metadata key="name" value="Framed (assembly)"/>')
    expect(objBlock).toContain('<metadata key="name" value="Framed (lithophane)"/>')
    expect(objBlock).toContain('<metadata key="name" value="Framed (border)"/>')
    // the file Title stays the project title, not the part name
    expect(wrapper).toContain('<metadata name="Title">Framed</metadata>')
    // assemble block mirrors Bambu: identity on the object-level item, the placement on each volume item
    const asmInstanceTx = settings.match(
      /<assemble_item [^>]*instance_id="0"[^>]*transform="([^"]*)"/,
    )![1]
    expect(asmInstanceTx).toBe(IDENTITY)
    const volTxs = [
      ...settings.matchAll(/<assemble_item [^>]*volume_id="\d+"[^>]*transform="([^"]*)"/g),
    ].map((m) => m[1])
    expect(volTxs).toHaveLength(2) // one per part
    for (const t of volTxs) expect(t).toBe(compTxs[0]) // same placement as the components
    // the one object + its two parts all assigned to the single extruder → one material
    expect((settings.match(/key="extruder" value="1"/g) ?? []).length).toBe(3) // object + 2 parts
    // still a single filament slot (the frame reuses the lithophane material)
    expect(exportFilaments(s)).toHaveLength(1)
    // the three Bambu loader rules still hold
    expect(wrapper).toContain(`name="Application">${DEFAULT_LITHOPHANE_TEMPLATE.application}<`)
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    expect(files['Metadata/project_settings.config']).toBeDefined()

    // plain geometry doesn't honor grouping — it still emits both objects + a build item each
    const plain = unzipSync(
      write3mf({
        mesh,
        title: 'Framed',
        plan: p.plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: null,
        sizeMm: [(g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx],
        extras: [{ mesh: border, name: 'Framed (border)' }],
        groups: [[0, 1]],
      }),
    )
    const plainModel = strFromU8(plain['3D/3dmodel.model'])
    expect((plainModel.match(/<object /g) ?? []).length).toBe(2)
    expect((plainModel.match(/<item /g) ?? []).length).toBe(2)
  })

  it('lithophane border follows the corner radius when one is set', () => {
    const base = defaultSettings()
    base.mode = 'lithophane'
    base.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2 }
    const g = gridFor(200, 150, 25.4, 0.2)
    const square = buildBorderMesh(
      g.cols,
      g.rows,
      { ...base, print: { ...base.print, cornerRadius: 0 } },
      g.mmPerPx,
    )!
    const rounded = buildBorderMesh(
      g.cols,
      g.rows,
      { ...base, print: { ...base.print, cornerRadius: 10 } },
      g.mmPerPx,
    )!
    const sc = checkManifold(square)
    const rc = checkManifold(rounded)
    // both frames are watertight, and rounding the outer corners removes material (smaller volume)
    expect(sc.bad).toBe(0)
    expect(rc.bad).toBe(0)
    expect(rc.volume).toBeLessThan(sc.volume)
    // height is unaffected by rounding — still the thickest point
    const maxZ = (m: typeof rounded) =>
      Math.max(...Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 2]))
    expect(maxZ(rounded)).toBeCloseTo(base.lithophane.maxMm, 6)
  })

  it('insetRoundedMask: a uniform-width inset band with rounded (not cropped) inner corners', () => {
    const w = 40,
      h = 30,
      r = 4,
      radius = 10 // cells
    const mask = insetRoundedMask(w, h, radius, r)
    const outer = cornerMask(w, h, radius)!
    // never extends into the outer r-cell band (that band is where the frame lives)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (x < r || x >= w - r || y < r || y >= h - r) expect(mask[y * w + x]).toBe(0)
    // strictly inside the rounded footprint — a subset of the outer keep, so the band width never
    // collapses to zero at the corners (the bug: the old outer-only rounding cropped the band there)
    for (let i = 0; i < mask.length; i++) if (mask[i]) expect(outer[i]).toBe(1)
    // the inner corner is ROUNDED: the inset rectangle's own corner cell is dropped when radius > r
    expect(mask[r * w + r]).toBe(0)
    // ...while a rectangular inset (radius 0) keeps that corner — the original square-frame behaviour
    expect(insetRoundedMask(w, h, 0, r)[r * w + r]).toBe(1)
  })

  it('lithophane border degrades gracefully at an extreme corner radius (beyond the UI range)', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    // cornerRadius is contractually 0–10; push far past it so cornerMask's radius clamp is what keeps
    // the rounded interior non-empty (not the rectangular size guard) — the frame must stay a true ring.
    s.print = { ...s.print, cornerRadius: 100 }
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2 }
    const g = gridFor(200, 150, 25.4, 0.2)
    const border = buildBorderMesh(g.cols, g.rows, s, g.mmPerPx)!
    expect(border).not.toBeNull()
    const bc = checkManifold(border)
    expect(bc.bad).toBe(0)
    // a hollow ring, not a filled disc: its volume is a small fraction of a solid maxMm footprint
    const filledVol = (g.cols - 1) * (g.rows - 1) * g.mmPerPx * g.mmPerPx * s.lithophane.maxMm
    expect(bc.volume).toBeGreaterThan(0)
    expect(bc.volume).toBeLessThan(filledVol * 0.6)
    // the litho surface is not clipped away to nothing
    const data = new Uint8Array(g.cols * g.rows).fill(128)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const { mesh } = buildLithophaneMesh(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    expect(checkManifold(mesh).bad).toBe(0)
    expect(mesh.triangles.length).toBeGreaterThan(0)
  })

  it('lithophane border: off → no frame, and single-object output is byte-identical', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 0 }
    const g = gridFor(200, 150, 25.4, 0.2)
    expect(borderRingCells(g.cols, g.rows, g.mmPerPx, s)).toBe(0)
    expect(buildBorderMesh(g.cols, g.rows, s, g.mmPerPx)).toBeNull()

    // Border off (omitted or explicit null) must reproduce the original single-object byte scheme —
    // the multi-object writer reduces to Bambu's 0001…0005 ids/UUIDs for N=1.
    const data = new Uint8Array(g.cols * g.rows).fill(128)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const { mesh } = buildLithophaneMesh(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    const common = {
      mesh,
      title: 'Solo',
      plan: p.plan,
      filaments: exportFilaments(s),
      print: s.print,
      template: DEFAULT_LITHOPHANE_TEMPLATE,
      sizeMm: [(g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx] as [number, number],
    }
    const omitted = unzipSync(write3mf(common))
    const explicit = unzipSync(write3mf({ ...common, extras: [] }))
    const wrapper = strFromU8(omitted['3D/3dmodel.model'])
    const object = strFromU8(omitted['3D/Objects/object_1.model'])
    expect((object.match(/<object /g) ?? []).length).toBe(1)
    expect((wrapper.match(/<item /g) ?? []).length).toBe(1)
    // the original fixed id/UUID scheme for a single object
    expect(wrapper).toContain('<object id="2" p:UUID="00000000-0000-0000-0000-000000000002"')
    expect(wrapper).toContain('objectid="1" p:UUID="00000000-0000-0000-0000-000000000003"')
    expect(wrapper).toContain('<build p:UUID="00000000-0000-0000-0000-000000000004">')
    expect(wrapper).toContain('objectid="2" p:UUID="00000000-0000-0000-0000-000000000005"')
    // an explicit empty extras list is identical to omitting it
    expect(strFromU8(explicit['3D/3dmodel.model'])).toBe(wrapper)
    expect(strFromU8(explicit['3D/Objects/object_1.model'])).toBe(object)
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
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 0 }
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
