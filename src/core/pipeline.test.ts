import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { maxNbrStep, meshBounds } from '@/test/helpers'

import { defaultSettings, LITHO_MAX_SLOPE_DEG } from './defaults'
import { applyCornerAlpha, gridFor } from './image'
import { checkManifold, cornerMask } from './mesh'
import {
  borderRingCells,
  buildBorderMesh,
  buildLithophaneMesh,
  buildMesh,
  buildVerticalAssembly,
  exportFilaments,
  grayRGBA,
  heightsFor,
  insetRoundedMask,
  lithophanePitch,
  placeScaffold,
  process,
  simulatedRGBA,
  stepWedge,
} from './pipeline'
import {
  SCAFFOLD_DEPTH_MM,
  SCAFFOLD_LB,
  SCAFFOLD_X_HALF,
  SCAFFOLD_Y_HALF,
  SCAFFOLD_Z_HALF,
} from './scaffoldTemplate'
import {
  DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
  DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
  DEFAULT_RELIEF_TEMPLATE,
  projectConfigFor,
  QUALITY_DELTA,
  QUALITY_LAYER_HEIGHTS,
  type SlicerTemplate,
} from './template'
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
      template: DEFAULT_RELIEF_TEMPLATE,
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
    expect(model).toContain(`name="Application">${DEFAULT_RELIEF_TEMPLATE.application}<`)
    // Content_Types must NOT declare the JSON project_settings.config as xml
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    const object = strFromU8(files['3D/Objects/object_1.model'])
    expect((object.match(/<triangle /g) ?? []).length).toBe(mesh.triangles.length / 3)
    // project config is the template recolored to our stack, inheriting the layer-height preset
    const cfg = JSON.parse(strFromU8(files['Metadata/project_settings.config']))
    expect(cfg.filament_colour.slice(0, s.filaments.length)).toEqual(
      s.filaments.map((f) => f.color.toUpperCase()),
    )
    // The built-in template names the matching quality preset and bundles its per-height settings as
    // registered overrides (0.08 → "0.08mm High Quality @BBL P2S"). The layer heights are written +
    // registered so the slice matches the mesh; a representative delta key (bottom_shell_layers)
    // confirms the bundle ran. (The preset-name value equals the relief fixture's own at 0.08, so
    // that line is a smoke check — the dropdown→preset mapping is pinned by the bundling loop below.)
    expect(cfg.print_settings_id).toBe('0.08mm High Quality @BBL P2S')
    const overrides = (cfg.different_settings_to_system[0] as string).split(';')
    expect(cfg.layer_height).toBe('0.08')
    expect(cfg.initial_layer_print_height).toBe('0.2')
    expect(overrides).toContain('layer_height')
    expect(overrides).toContain('initial_layer_print_height')
    expect(cfg.bottom_shell_layers).toBe('7') // 0.08 delta, bundled
    expect(overrides).toContain('bottom_shell_layers')
    // The relief template is a solid-infill P2S profile tuned for a crisp terraced top: single-wall
    // perimeters, 100% infill (no grid show-through under the color bands), zig-zag surfaces, a nearest
    // seam, and no prime tower. Each deviates from the stock preset, so — same convention as the litho
    // templates (see CLAUDE.md § 3MF export) — assert EVERY non-default key, both value AND its
    // different_settings_to_system registration (unregistered = snaps back on import), and NEVER a value
    // that merely matches the preset default. This map is the complete non-default set for this template
    // (minus the bundled quality delta + layer heights asserted above). Array-valued keys compare [0].
    const reliefOverrides: Record<string, string> = {
      wall_loops: '1',
      sparse_infill_density: '100%',
      skin_infill_density: '100%',
      skeleton_infill_density: '100%',
      sparse_infill_pattern: 'zig-zag', // Bambu's internal name for "Rectilinear"
      top_surface_pattern: 'zig-zag',
      bottom_surface_pattern: 'zig-zag',
      seam_position: 'nearest',
      enable_prime_tower: '0',
    }
    const reliefReg = new Set(overrides)
    for (const [k, v] of Object.entries(reliefOverrides)) {
      const actual = Array.isArray(cfg[k]) ? cfg[k][0] : cfg[k]
      expect(actual).toBe(v) // value
      expect(reliefReg.has(k)).toBe(true) // registered, or it reverts on import
    }
    // swap Z-heights land on layer tops built from the 0.2 mm first layer + 0.08 mm layers
    const swapsXml = strFromU8(files['Metadata/custom_gcode_per_layer.xml'])
    expect(swapsXml).toContain('top_z="0.6800"')
    expect(swapsXml).toContain('top_z="0.9200"')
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
        template: DEFAULT_RELIEF_TEMPLATE,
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
            template: DEFAULT_RELIEF_TEMPLATE,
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
    // 0.16 differs from the lithophane template's own 0.12, so the print_settings_id assertion below
    // genuinely pins the dropdown → preset mapping rather than matching the template's stock preset.
    s.print.layerMm = 0.16
    s.lithophane = { color: '#F0F0F0', minMm: 0.2, maxMm: 3.2, border: 0, vertical: false }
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
        template: DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
        sizeMm: [(g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx],
      }),
    )
    // the three Bambu loader rules still hold
    const model = strFromU8(files['3D/3dmodel.model'])
    expect(model).toContain(`name="Application">${DEFAULT_LITHOPHANE_FLAT_TEMPLATE.application}<`)
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    const cfg = JSON.parse(strFromU8(files['Metadata/project_settings.config']))
    // single translucent material: slot 0 recolored to the lithophane color
    expect(cfg.filament_colour[0]).toBe('#F0F0F0')
    // the matching quality preset is named (0.16 → "0.16mm High Quality @BBL P2S") and the layer
    // heights are bundled as registered overrides (written, not inherited)
    expect(cfg.print_settings_id).toBe('0.16mm High Quality @BBL P2S')
    expect(cfg.layer_height).toBe('0.16')
    expect(cfg.initial_layer_print_height).toBe('0.2')
    // The FLAT lithophane template is a solid-infill P2S profile: 100% infill (even backlight straight
    // down through the layer stack — no grid show-through) and a smooth image-bearing top face (8 top
    // shells). The image face is the TOP here, so the careful 30 mm/s lands on top_surface; the walls
    // are just the rim/interior (not the image) and stay at the preset default.
    //
    // CONVENTION (see CLAUDE.md § 3MF export): assert EVERY setting this template overrides from the
    // stock preset — every key whose value differs — both its value AND its different_settings_to_system
    // registration (an unregistered override silently snaps back to the preset on import), and NEVER a
    // value that just matches the preset default (outer/inner wall, bridge: reverted, so absent here).
    // Array-valued speeds compare element [0]. This map is the complete non-default set for this template.
    const flatOverrides: Record<string, string> = {
      sparse_infill_density: '100%',
      skin_infill_density: '100%',
      skeleton_infill_density: '100%',
      top_shell_layers: '8',
      sparse_infill_pattern: 'zig-zag', // Bambu's internal name for "Rectilinear"
      seam_position: 'back',
      top_surface_speed: '30', // image face (= vertical's outer-wall speed)
      internal_solid_infill_speed: '45',
      sparse_infill_speed: '45',
      gap_infill_speed: '80', // slowed for even internal fill (light-path)
      initial_layer_speed: '15',
      initial_layer_infill_speed: '15',
      travel_speed: '80',
      // inherited from the genuine solid-infill base export — not lithophane-specific, but they DO
      // deviate from the stock preset, so the convention pins them too (regenerate the base → update these)
      wall_loops: '3',
      top_shell_thickness: '0',
      top_color_penetration_layers: '3',
      // (outer/inner wall ACCELERATION were reverted to the stock default — follow the preset, so absent)
    }
    const flatReg = new Set((cfg.different_settings_to_system[0] as string).split(';'))
    for (const [k, v] of Object.entries(flatOverrides)) {
      const actual = Array.isArray(cfg[k]) ? cfg[k][0] : cfg[k]
      expect(actual).toBe(v) // value
      expect(flatReg.has(k)).toBe(true) // registered, or it reverts on import
    }
    // layer heights are bundled (written + registered) for the 0.16 quality preset
    expect(flatReg.has('layer_height')).toBe(true)
    expect(flatReg.has('initial_layer_print_height')).toBe(true)
    // a non-skipped 0.16 delta key is bundled + registered; a key the flat template already pins
    // (top_shell_layers = 8) is NOT clobbered by the delta's 6
    expect(cfg.bottom_shell_layers).toBe('4')
    expect(flatReg.has('bottom_shell_layers')).toBe(true)
    expect(cfg.top_shell_layers).toBe('8') // flat's own value kept (delta skipped)
    // no filament changes → no tool-change rows in the custom gcode
    expect(strFromU8(files['Metadata/custom_gcode_per_layer.xml'])).not.toContain('tool_change')
  })

  it('lithophane border: litho + frame grouped into one assembled object, same material/transform', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.print.heightIn = 1
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2, vertical: false }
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
        template: DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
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
    expect(wrapper).toContain(`name="Application">${DEFAULT_LITHOPHANE_FLAT_TEMPLATE.application}<`)
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    expect(files['Metadata/project_settings.config']).toBeDefined()

    // plain geometry honors grouping too — it MERGES the grouped meshes into one multi-shell object
    // (one build item), so the two triangle sets are fused into a single object that reaches the bed.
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
    expect((plainModel.match(/<object /g) ?? []).length).toBe(1)
    expect((plainModel.match(/<item /g) ?? []).length).toBe(1)
    // the single object carries both meshes' triangles (litho + frame merged)
    expect((plainModel.match(/<triangle /g) ?? []).length).toBe(
      (mesh.triangles.length + border.triangles.length) / 3,
    )
  })

  it('lithophane border follows the corner radius when one is set', () => {
    const base = defaultSettings()
    base.mode = 'lithophane'
    base.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2, vertical: false }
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
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 2, vertical: false }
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
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 0, vertical: false }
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
      template: DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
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
    // flat is independent of the layer height too — thickness is in Z, resolved continuously by the layers
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.08 }, false)).toBeCloseTo(0.2, 6)
  })

  it('lithophanePitch refines to the layer height when printing vertically', () => {
    const print = defaultSettings().print
    // vertical: the standing image axis is built up in Z one layer at a time, so a layer finer than
    // half-nozzle must drive the mesh (else the 0.2 mm grid under-samples what 0.08/0.12 mm layers print)
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.08 }, true)).toBeCloseTo(0.08, 6)
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.12 }, true)).toBeCloseTo(0.12, 6)
    // but it never COARSENS past the nozzle-bound grid: a layer thicker than half-nozzle still meshes at
    // 0.2 (the in-plane axis is still nozzle-limited)
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.28 }, true)).toBeCloseTo(0.2, 6)
    // ...and it never REFINES past the floor (nozzle × 0.2 = 0.08 for a 0.4 nozzle): a very fine layer
    // height clamps there so the isotropic grid can't balloon the triangle count / OOM the tab
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.04 }, true)).toBeCloseTo(0.08, 6)
    expect(lithophanePitch({ ...print, nozzleMm: 0.4, layerMm: 0.02 }, true)).toBeCloseTo(0.08, 6)
    // the floor scales with the nozzle (a 0.6 nozzle floors at 0.12), so it tracks printable detail
    expect(lithophanePitch({ ...print, nozzleMm: 0.6, layerMm: 0.04 }, true)).toBeCloseTo(0.12, 6)
    // ...but never below the ABSOLUTE 0.08 mm backstop: a fine 0.2 nozzle's fraction alone would reach
    // 0.04 mm (quadrupling the triangle count), so it clamps to 0.08 instead — the OOM guard holds for
    // every nozzle, not just 0.4
    expect(lithophanePitch({ ...print, nozzleMm: 0.2, layerMm: 0.04 }, true)).toBeCloseTo(0.08, 6)
  })

  it('slope-limits the lithophane surface, and only the lithophane surface', () => {
    const s = defaultSettings()
    s.print.heightIn = 1
    s.lithophane = { color: '#FFFFFF', minMm: 1.0, maxMm: 3.2, border: 0, vertical: false }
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

describe('vertical lithophane assembly', () => {
  const litho = (sw: number, sh: number) => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true }
    // A realistic size (~100 mm) at a coarse pitch — the scaffold is a fixed 45 mm deep along the
    // width, so a real-sized panel keeps the two corner scaffolds within [0, width]; the coarse pitch
    // keeps the panel triangle count small (the scaffold geometry is pitch-independent).
    const g = gridFor(sw, sh, 100, 1)
    // Black fill → the panel reaches the full maxMm thickness, so its front face sits exactly at the
    // reserved slab depth (lets the depth-bound assertions be exact rather than image-dependent).
    const data = new Uint8Array(g.cols * g.rows).fill(0)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    return { s, g, a: buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx) }
  }
  it('builds a watertight panel and two scaffolds, each a separate manifold solid', () => {
    const { a } = litho(200, 150)
    expect(a.border).toBeNull() // border off by default; no separate margin object either
    expect(a.scaffolds).toHaveLength(2)
    for (const m of [a.panel, ...a.scaffolds]) {
      const c = checkManifold(m)
      expect(c.bad).toBe(0)
      // positive signed volume → wound outward (a reflected/inside-out part would go negative)
      expect(c.volume).toBeGreaterThan(0)
    }
  })

  it('stays watertight at the refined (layer-height) vertical pitch', () => {
    // The coarse fixture above pins the assembly's geometry; this one guards the MESHER at the dense
    // grid the feature actually exports — vertical meshes as fine as the layer height (lithophanePitch),
    // far below the half-nozzle 0.2 mm. A small footprint keeps the triangle count bounded.
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true }
    s.print = { ...s.print, layerMm: 0.08 }
    const pitch = lithophanePitch(s.print, true)
    expect(pitch).toBeCloseTo(0.08, 6) // genuinely refined below the half-nozzle 0.2 mm grid
    const g = gridFor(60, 40, 12, pitch, Infinity, true) // ~12 mm-tall panel at 0.08 mm
    // a diagonal grey gradient → a non-flat sloped surface (not a trivial slab)
    const data = new Uint8Array(g.cols * g.rows)
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) data[y * g.cols + x] = ((x + y) * 3) & 0xff
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    for (const m of [a.panel, ...a.scaffolds]) {
      const c = checkManifold(m)
      expect(c.bad).toBe(0)
      expect(c.volume).toBeGreaterThan(0)
    }
  })

  it('scaffolds: behind the panel, full lithophane height, welded to the two back corner edges', () => {
    const { g, a } = litho(200, 150)
    const W = (g.cols - 1) * g.mmPerPx
    const Hh = (g.rows - 1) * g.mmPerPx
    const Wb = Math.max(W, Hh)
    const Hb = Math.min(W, Hh) // the standing height the scaffolds must match
    const [left, right] = a.scaffolds.map((m) => meshBounds(m))
    // reach from the bed back plane (Xs=SCAFFOLD_DEPTH_MM, flush with the panel back) out to Xs=0
    expect(left.max[0]).toBeCloseTo(SCAFFOLD_DEPTH_MM, 4)
    expect(left.min[0]).toBeCloseTo(0, 4)
    expect(right.max[0]).toBeCloseTo(SCAFFOLD_DEPTH_MM, 4)
    // full height: grounded at z=0, top at the lithophane height Hb
    expect(left.min[2]).toBeCloseTo(0, 4)
    expect(left.max[2]).toBeCloseTo(Hb, 4)
    expect(right.max[2]).toBeCloseTo(Hb, 4)
    // welded to the two back corner edges by width: left's contact edge at Ys=0, right's at Ys=Wb
    expect(left.min[1]).toBeCloseTo(0, 4)
    expect(right.max[1]).toBeCloseTo(Wb, 4)
  })

  it('stands a landscape image on its longer edge, whole assembly grounded in the first octant', () => {
    const { g, a } = litho(200, 150) // wider than tall ⇒ width is the longer edge
    const W = (g.cols - 1) * g.mmPerPx
    const Hh = (g.rows - 1) * g.mmPerPx
    const Wb = Math.max(W, Hh)
    const Hb = Math.min(W, Hh)
    // [scaffold depth + deepest relief, width]; black fill → the panel reaches maxMm (Float32, so ~1e-4)
    expect(a.sizeMm[0]).toBeCloseTo(SCAFFOLD_DEPTH_MM + 3.2, 4)
    expect(a.sizeMm[1]).toBeCloseTo(Wb, 6)

    const all = meshBounds(a.panel, ...a.scaffolds)
    // first octant, grounded at z=0 (Float32 positions, so compare at ~1e-4)
    for (const k of [0, 1, 2]) expect(all.min[k]).toBeCloseTo(0, 4)
    expect(all.max[0]).toBeCloseTo(a.sizeMm[0], 4)
    expect(all.max[1]).toBeCloseTo(a.sizeMm[1], 4)
    expect(all.max[2]).toBeCloseTo(Hb, 4) // up-height = the shorter edge
    // longer edge is on the bed: the bed-Y span exceeds the vertical span
    expect(a.sizeMm[1]).toBeGreaterThan(all.max[2])

    // panel sits on the bed; its flat back is flush with the scaffold weld plane at Xs=SCAFFOLD_DEPTH_MM
    const pb = meshBounds(a.panel)
    expect(pb.min[2]).toBeCloseTo(0, 4)
    expect(pb.min[0]).toBeCloseTo(SCAFFOLD_DEPTH_MM, 4)
  })

  it('stands a portrait image on its longer edge too (image rotated so the long side is down)', () => {
    const { g, a } = litho(150, 200) // taller than wide ⇒ height is the longer edge
    const W = (g.cols - 1) * g.mmPerPx
    const Hh = (g.rows - 1) * g.mmPerPx
    expect(Hh).toBeGreaterThan(W) // confirm the fixture really is portrait
    const all = meshBounds(a.panel, ...a.scaffolds)
    // the LONGER dimension (height) lands on the bed-Y; the shorter (width) rises in Z
    expect(a.sizeMm[1]).toBeCloseTo(Math.max(W, Hh), 6)
    expect(all.max[2]).toBeCloseTo(Math.min(W, Hh), 4) // Float32 bounds
    expect(a.sizeMm[1]).toBeGreaterThan(all.max[2])
  })

  it('placeScaffold reproduces the sample shape exactly at the native height', () => {
    const nativeH = 2 * SCAFFOLD_Z_HALF // 108 mm — the height the template was authored at
    const placed = placeScaffold(SCAFFOLD_LB, SCAFFOLD_Y_HALF, nativeH)
    expect(checkManifold(placed).bad).toBe(0)
    // at the native height the placement is provably a PURE TRANSLATION of the template
    // (+X_HALF, +Y_HALF, +Z_HALF) — assert every vertex matches, so "exactly" is literal.
    expect(placed.positions.length).toBe(SCAFFOLD_LB.positions.length)
    expect(Array.from(placed.triangles)).toEqual(Array.from(SCAFFOLD_LB.triangles))
    const off = [SCAFFOLD_X_HALF, SCAFFOLD_Y_HALF, SCAFFOLD_Z_HALF]
    for (let i = 0; i < placed.positions.length; i++)
      expect(placed.positions[i]).toBeCloseTo(SCAFFOLD_LB.positions[i] + off[i % 3], 4)
  })

  it('placeScaffold sets height by moving the top cap, keeping the foot grounded and manifold', () => {
    for (const h of [60, 200]) {
      const m = placeScaffold(SCAFFOLD_LB, 0, h)
      const c = checkManifold(m)
      expect(c.bad).toBe(0) // monotonic z-remap preserves edge pairing
      expect(c.volume).toBeGreaterThan(0) // ...and orientation (no reflection)
      const b = meshBounds(m)
      expect(b.min[2]).toBeCloseTo(0, 4) // foot stays on the bed
      expect(b.max[2]).toBeCloseTo(h, 4) // top cap at the requested height
    }
  })

  it('keeps a tiny narrow/short panel in the first octant with a clamped scaffold height', () => {
    // a panel narrower than the scaffold Y-depth (2·Y_HALF=45) AND shorter than the height floor
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true }
    const g = gridFor(20, 30, 20, 1) // ~20 mm portrait → Wb≈19 (<45), Hb≈12 (<20)
    const data = new Uint8Array(g.cols * g.rows)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    const parts = [a.panel, ...a.scaffolds]
    // still a valid, first-octant, manifold assembly whose sizeMm matches the true footprint
    for (const m of parts) {
      const c = checkManifold(m)
      expect(c.bad).toBe(0)
      expect(c.volume).toBeGreaterThan(0) // height clamp kept the strut from folding (no reflection)
    }
    const all = meshBounds(...parts)
    for (const k of [0, 1, 2]) expect(all.min[k]).toBeCloseTo(0, 4)
    expect(all.max[1]).toBeCloseTo(a.sizeMm[1], 4)
    // scaffold height floored above the panel's own (short) standing height = the shorter edge
    const Hb = Math.min((g.cols - 1) * g.mmPerPx, (g.rows - 1) * g.mmPerPx)
    expect(meshBounds(a.scaffolds[0]).max[2]).toBeGreaterThan(Hb)
  })

  it('border: the litho surface is centered in the border (floats at the border width), border grounded', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true, border: 2 }
    const g = gridFor(200, 150, 100, 1) // realistic size (pitch 1 → border inset = exactly 2 mm)
    const data = new Uint8Array(g.cols * g.rows) // black → full thickness
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    expect(a.border).not.toBeNull()
    const panelB = meshBounds(a.panel)
    const borderB = meshBounds(a.border!)
    // the border frame reaches the bed; the litho surface is lifted (its bottom at ≈ the border width)
    expect(borderB.min[2]).toBeCloseTo(0, 4)
    expect(panelB.min[2]).toBeCloseTo(s.lithophane.border, 1)
    // centered: the top gap equals the bottom gap inside the border's full height
    expect(borderB.max[2] - panelB.max[2]).toBeCloseTo(panelB.min[2] - borderB.min[2], 1)
  })

  it('border export: litho + border GROUPED into one object (2 parts) so the floating surface is held', () => {
    // mirror the handler: panel + border + 2 scaffolds, grouping [litho,border] as one object.
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true, border: 2 }
    const g = gridFor(200, 150, 100, 1)
    const data = new Uint8Array(g.cols * g.rows)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    const files = unzipSync(
      write3mf({
        mesh: a.panel,
        title: 'V',
        plan: p.plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
        sizeMm: a.sizeMm,
        extras: [
          { mesh: a.border!, name: 'V (border)' },
          { mesh: a.scaffolds[0], name: 'V (left scaffold)' },
          { mesh: a.scaffolds[1], name: 'V (right scaffold)' },
        ],
        groups: [[0, 1], [2], [3]],
      }),
    )
    const object = strFromU8(files['3D/Objects/object_1.model'])
    const wrapper = strFromU8(files['3D/3dmodel.model'])
    const model = strFromU8(files['Metadata/model_settings.config'])
    // 4 geometry objects (litho, border, 2 scaffolds), but 3 slicer objects (3 build items)
    expect((object.match(/<object /g) ?? []).length).toBe(4)
    expect((wrapper.match(/<item /g) ?? []).length).toBe(3)
    expect((wrapper.match(/<object /g) ?? []).length).toBe(3) // 3 wrapper objects
    // the first wrapper object groups exactly the litho (geometry objectid 1) + border (2)
    const firstObj = wrapper.slice(wrapper.indexOf('<object '), wrapper.indexOf('</object>'))
    expect((firstObj.match(/<component /g) ?? []).length).toBe(2)
    expect(firstObj).toContain('objectid="1"') // litho
    expect(firstObj).toContain('objectid="2"') // border
    // model_settings: 3 objects, 4 parts total (the grouped object's 2 + 1 each for the scaffolds, which
    // the per-object part count below pins), one model_instance per object
    expect((model.match(/<object /g) ?? []).length).toBe(3)
    expect((model.match(/<part /g) ?? []).length).toBe(4)
    // the first model object carries 2 parts (litho+border); the drop-regression would make it 1
    const firstModelObj = model.slice(model.indexOf('<object '), model.indexOf('</object>'))
    expect((firstModelObj.match(/<part /g) ?? []).length).toBe(2)
    expect((model.match(/<model_instance>/g) ?? []).length).toBe(3)
    // every p:UUID still unique across the package, and the Bambu loader rules hold
    const uuids = [object, wrapper]
      .flatMap((xml) => xml.match(/p:UUID="([^"]+)"/g) ?? [])
      .map((m) => m.slice(8, -1))
    expect(new Set(uuids).size).toBe(uuids.length)
    expect(wrapper).toContain(
      `name="Application">${DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE.application}<`,
    )
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    expect(files['Metadata/project_settings.config']).toBeDefined()
  })

  it('exports a 3-object Bambu plate (panel + 2 scaffolds) that obeys the loader rules', () => {
    const { s, a } = litho(200, 150)
    const extras = [
      { mesh: a.scaffolds[0], name: 'V (left scaffold)' },
      { mesh: a.scaffolds[1], name: 'V (right scaffold)' },
    ]
    const files = unzipSync(
      write3mf({
        mesh: a.panel,
        title: 'V',
        plan: process({ w: 4, h: 4, data: new Uint8Array(16).fill(128) }, s, 0.2).plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
        sizeMm: a.sizeMm,
        extras,
      }),
    )
    const object = strFromU8(files['3D/Objects/object_1.model'])
    const wrapper = strFromU8(files['3D/3dmodel.model'])
    const model = strFromU8(files['Metadata/model_settings.config'])
    expect((object.match(/<object /g) ?? []).length).toBe(3)
    const items = wrapper.match(/<item [^>]*>/g) ?? []
    expect(items.length).toBe(3)
    // every object shares the ONE centering transform (all authored in one world frame)
    const txOf = (item: string) => item.match(/transform="([^"]*)"/)![1]
    expect(new Set(items.map(txOf)).size).toBe(1)
    expect((model.match(/<model_instance>/g) ?? []).length).toBe(3)
    expect((model.match(/<assemble_item /g) ?? []).length).toBe(3)
    // the part matrices are identity (geometry is pre-positioned, not placed by a matrix)
    const matrices = model.match(/key="matrix" value="([^"]*)"/g) ?? []
    expect(matrices).toHaveLength(3) // one per object — guard against a vacuous loop below
    for (const m of matrices) expect(m).toContain('1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1')
    // every p:UUID unique across the package
    const uuids = [object, wrapper]
      .flatMap((xml) => xml.match(/p:UUID="([^"]+)"/g) ?? [])
      .map((m) => m.slice(8, -1))
    expect(new Set(uuids).size).toBe(uuids.length)
    // one material, and the three Bambu loader rules
    expect(exportFilaments(s)).toHaveLength(1)
    expect(wrapper).toContain(
      `name="Application">${DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE.application}<`,
    )
    expect(strFromU8(files['[Content_Types].xml'])).not.toContain('project_settings.config')
    expect(files['Metadata/project_settings.config']).toBeDefined()
    // The VERTICAL template is the MML base with 100% solid infill, a back seam, and slow lithophane
    // speeds (image face = the OUTER WALL standing up) as deliberate overrides.
    //
    // CONVENTION (see CLAUDE.md § 3MF export): assert EVERY setting this template deliberately overrides
    // from the stock preset — value AND its different_settings_to_system registration (unregistered =
    // snaps back on import) — and NEVER a value that just matches the preset default (top_shell_layers 5,
    // bridge: preset defaults, so absent here). Array-valued speeds compare element [0].
    const cfg = JSON.parse(strFromU8(files['Metadata/project_settings.config']))
    const vertOverrides: Record<string, string> = {
      sparse_infill_density: '100%',
      skin_infill_density: '100%',
      skeleton_infill_density: '100%',
      sparse_infill_pattern: 'zig-zag', // Bambu's internal name for "Rectilinear"
      seam_position: 'back',
      brim_type: 'no_brim',
      outer_wall_speed: '45', // image face
      inner_wall_speed: '45',
      top_surface_speed: '45',
      internal_solid_infill_speed: '45',
      sparse_infill_speed: '45',
      gap_infill_speed: '80', // slowed for even internal fill (light-path)
      initial_layer_speed: '15',
      initial_layer_infill_speed: '15',
      travel_speed: '80',
    }
    const vReg = new Set((cfg.different_settings_to_system[0] as string).split(';'))
    for (const [k, v] of Object.entries(vertOverrides)) {
      const actual = Array.isArray(cfg[k]) ? cfg[k][0] : cfg[k]
      expect(actual).toBe(v) // value
      expect(vReg.has(k)).toBe(true) // registered, or it reverts on import
    }
    // the matching quality preset is named (0.08 → "0.08mm High Quality @BBL P2S") and the layer
    // heights are bundled as registered overrides
    expect(cfg.print_settings_id).toBe('0.08mm High Quality @BBL P2S')
    expect(cfg.layer_height).toBe('0.08')
    expect(cfg.initial_layer_print_height).toBe('0.2')
    expect(vReg.has('layer_height')).toBe(true)
    expect(vReg.has('initial_layer_print_height')).toBe(true)
    // a non-skipped 0.08 delta key is bundled + registered; the slow lithophane speeds the vertical
    // template pins (inner_wall_speed = 45) are NOT clobbered by the delta's 120
    expect(cfg.bottom_shell_layers).toBe('7')
    expect(vReg.has('bottom_shell_layers')).toBe(true)
    expect(
      Array.isArray(cfg.inner_wall_speed) ? cfg.inner_wall_speed[0] : cfg.inner_wall_speed,
    ).toBe('45')
  })

  it('reserves only the real panel thickness in X when no border (centered, not over-reserved)', () => {
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true }
    const g = gridFor(200, 150, 100, 1)
    // White → the thinnest point (minMm), so the whole panel is well under maxMm — the slab must not be
    // reserved at the full maxMm or the plate off-centers in X.
    const data = new Uint8Array(g.cols * g.rows).fill(255)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    const all = meshBounds(a.panel, ...a.scaffolds)
    // X depth is the true extent (panel's own max), strictly below the full maxMm slab
    expect(a.sizeMm[0]).toBeLessThan(SCAFFOLD_DEPTH_MM + s.lithophane.maxMm)
    expect(a.sizeMm[0]).toBeCloseTo(all.max[0], 4) // sizeMm matches the real footprint → centered
    expect(all.max[0]).toBeGreaterThan(SCAFFOLD_DEPTH_MM) // the panel does stick out past the scaffolds
  })

  it('plain export of a bordered vertical litho MERGES litho+border into one grounded object', () => {
    // The inset litho surface floats ~border-width above the bed; plain geometry must still fuse it to
    // the full-height frame (one multi-shell object) so a generic slicer can't drop the floating part.
    const s = defaultSettings()
    s.mode = 'lithophane'
    s.lithophane = { ...s.lithophane, vertical: true, border: 2 }
    const g = gridFor(200, 150, 100, 1)
    const data = new Uint8Array(g.cols * g.rows)
    const p = process({ w: g.cols, h: g.rows, data }, s, g.mmPerPx)
    const a = buildVerticalAssembly(p.adjusted, g.cols, g.rows, s, g.mmPerPx)
    const plain = unzipSync(
      write3mf({
        mesh: a.panel,
        title: 'V',
        plan: p.plan,
        filaments: exportFilaments(s),
        print: s.print,
        template: null, // plain geometry
        sizeMm: a.sizeMm,
        extras: [
          { mesh: a.border!, name: 'V (border)' },
          { mesh: a.scaffolds[0], name: 'V (left scaffold)' },
          { mesh: a.scaffolds[1], name: 'V (right scaffold)' },
        ],
        groups: [[0, 1], [2], [3]],
      }),
    )
    const model = strFromU8(plain['3D/3dmodel.model'])
    // 3 objects (merged litho+border, + 2 scaffolds), 3 build items — not 4 separate objects
    expect((model.match(/<object /g) ?? []).length).toBe(3)
    expect((model.match(/<item /g) ?? []).length).toBe(3)
    // all four triangle sets are present (the merge kept the litho AND the border geometry)
    const total =
      (a.panel.triangles.length +
        a.border!.triangles.length +
        a.scaffolds[0].triangles.length +
        a.scaffolds[1].triangles.length) /
      3
    expect((model.match(/<triangle /g) ?? []).length).toBe(total)
  })

  it('write3mf rejects a groups list that does not cover each mesh exactly once', () => {
    const { s, a } = litho(200, 150)
    const common = {
      mesh: a.panel,
      title: 'V',
      plan: process({ w: 4, h: 4, data: new Uint8Array(16).fill(128) }, s, 0.2).plan,
      filaments: exportFilaments(s),
      print: s.print,
      template: DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
      sizeMm: a.sizeMm,
      extras: [{ mesh: a.scaffolds[0], name: 'V (left scaffold)' }], // 2 meshes total (indices 0,1)
    }
    expect(() => write3mf({ ...common, groups: [[0]] })).toThrow(/each of the 2 meshes/) // orphans mesh 1
    expect(() => write3mf({ ...common, groups: [[0, 0, 1]] })).toThrow(/exactly once/) // repeats mesh 0
    expect(() => write3mf({ ...common, groups: [[0, 2]] })).toThrow(/exactly once/) // index 2 out of range
    expect(() => write3mf({ ...common, groups: [[0, 1], []] })).toThrow(/exactly once/) // empty group
    // the well-formed grouping writes fine
    expect(() => write3mf({ ...common, groups: [[0, 1]] })).not.toThrow()
  })
})

describe('projectConfigFor layer-height inheritance', () => {
  const { filaments, print } = defaultSettings()

  it('built-in templates select the quality preset and bundle its per-height settings', () => {
    // Every dropdown value maps to its "X.XXmm High Quality @BBL P2S" preset via print_settings_id,
    // the layer heights are written + registered, and the preset's per-height delta is bundled as
    // registered overrides. Preset names are hardcoded (NOT printSettingsIdFor) so the 0.2 → "0.20mm"
    // formatting is pinned by a literal real Bambu preset name, independent of the function.
    const expectedPreset: Record<string, string> = {
      '0.08': '0.08mm High Quality @BBL P2S',
      '0.12': '0.12mm High Quality @BBL P2S',
      '0.16': '0.16mm High Quality @BBL P2S',
      '0.2': '0.20mm High Quality @BBL P2S',
    }
    expect(Object.keys(expectedPreset).sort()).toEqual(
      [...QUALITY_LAYER_HEIGHTS].map(String).sort(),
    )
    // literal spot-checks of two bundled delta values per height, pinned independent of QUALITY_DELTA
    // (so a data-entry error in that table is caught, not echoed back by the test).
    const topShellLayers: Record<string, string> = {
      '0.08': '9',
      '0.12': '5',
      '0.16': '6',
      '0.2': '5',
    }
    const bottomShellLayers: Record<string, string> = {
      '0.08': '7',
      '0.12': '5',
      '0.16': '4',
      '0.2': '3',
    }
    for (const mm of QUALITY_LAYER_HEIGHTS) {
      const cfg = JSON.parse(
        projectConfigFor(DEFAULT_RELIEF_TEMPLATE, filaments, { ...print, layerMm: mm }).text,
      )
      const reg = new Set((cfg.different_settings_to_system[0] as string).split(';'))
      expect(cfg.print_settings_id).toBe(expectedPreset[String(mm)])
      // layer heights are written AND registered (bundled, not inherited)
      expect(cfg.layer_height).toBe(String(mm))
      expect(cfg.initial_layer_print_height).toBe('0.2')
      expect(reg.has('layer_height')).toBe(true)
      expect(reg.has('initial_layer_print_height')).toBe(true)
      // the relief template registers none of the delta keys, so every one is bundled + registered
      for (const k of Object.keys(QUALITY_DELTA[String(mm)])) {
        expect(cfg).toHaveProperty(k)
        expect(reg.has(k)).toBe(true) // registered, or Bambu reverts it to the preset on import
      }
      expect(cfg.top_shell_layers).toBe(topShellLayers[String(mm)])
      expect(cfg.bottom_shell_layers).toBe(bottomShellLayers[String(mm)])
    }
  })

  it('a custom imported template forces layer heights but does NOT bundle the quality delta', () => {
    // We don't know a custom preset's layer heights, so force ours + register them to keep swaps
    // aligned; but we must NOT inject the High-Quality delta onto an unknown preset.
    const custom: SlicerTemplate = {
      application: 'BambuStudio-02.08.02.61',
      config: {
        filament_colour: ['#000000'],
        print_settings_id: 'My Custom Preset',
        different_settings_to_system: [''],
      },
    }
    const cfg = JSON.parse(
      projectConfigFor(custom, filaments, { ...print, layerMm: 0.12, firstLayerMm: 0.2 }).text,
    )
    expect(cfg.print_settings_id).toBe('My Custom Preset')
    expect(cfg.layer_height).toBe('0.12')
    expect(cfg.initial_layer_print_height).toBe('0.2')
    const reg = (cfg.different_settings_to_system[0] as string).split(';')
    expect(reg).toContain('layer_height')
    expect(reg).toContain('initial_layer_print_height')
    // no delta bundled: a representative delta key is neither written nor registered
    expect(cfg).not.toHaveProperty('bottom_shell_layers')
    expect(reg).not.toContain('bottom_shell_layers')
  })

  it('built-in classification survives the structured-clone worker boundary', () => {
    // postMessage structured-clones the template into the worker, which BREAKS reference identity
    // but preserves the `builtin` value flag. This guards against a regression to an identity check,
    // which would silently reclassify every built-in as custom on the production worker path. All
    // three built-ins use the same spread mechanism, so exercise each.
    for (const t of [
      DEFAULT_RELIEF_TEMPLATE,
      DEFAULT_LITHOPHANE_FLAT_TEMPLATE,
      DEFAULT_LITHOPHANE_VERTICAL_TEMPLATE,
    ]) {
      const cloned = structuredClone(t)
      expect(cloned).not.toBe(t) // identity gone, as it is across postMessage
      expect(cloned.builtin).toBe(true)
      const cfg = JSON.parse(projectConfigFor(cloned, filaments, print).text)
      const reg = new Set((cfg.different_settings_to_system[0] as string).split(';'))
      // the built-in bundle ran: bottom_shell_layers is a delta key ONLY the built-in branch
      // registers (a custom-branch misclassification would never add it), so it is the discriminator.
      expect(reg.has('bottom_shell_layers')).toBe(true)
    }
  })
})
