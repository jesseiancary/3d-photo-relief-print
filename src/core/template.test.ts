import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { filFromPresets } from '@/test/helpers'

import { defaultSettings } from './defaults'
import {
  DEFAULT_RELIEF_TEMPLATE,
  parseTemplate,
  projectConfigFor,
  snapQualityLayer,
  summarize,
  type SlicerTemplate,
} from './template'

// Build a minimal .3mf project zip for parseTemplate. Pass nulls to omit a part.
function makeProject(opts: {
  application?: string | null // the model's Application metadata tag
  config?: string | null // raw project_settings.config bytes (string)
}): Uint8Array {
  const files: Record<string, Uint8Array> = {}
  if (opts.config !== null) files['Metadata/project_settings.config'] = strToU8(opts.config ?? '{}')
  if (opts.application !== null)
    files['3D/3dmodel.model'] = strToU8(
      `<?xml version="1.0"?><model><metadata name="Application">${opts.application ?? 'BambuStudio-02.08.02.61'}</metadata></model>`,
    )
  return zipSync(files)
}

describe('parseTemplate', () => {
  it('rejects a file that is not a valid zip', () => {
    expect(() => parseTemplate(new Uint8Array([1, 2, 3, 4]))).toThrow(/valid 3MF/)
  })

  it('rejects a 3MF with no project settings', () => {
    const bytes = makeProject({ config: null })
    expect(() => parseTemplate(bytes)).toThrow(/No project settings/)
  })

  it('rejects an Application tag without a version', () => {
    expect(() => parseTemplate(makeProject({ application: 'BambuStudio' }))).toThrow(
      /must name a version/,
    )
  })

  it('rejects a 3MF missing the model part entirely (empty application)', () => {
    expect(() => parseTemplate(makeProject({ application: null }))).toThrow(/must name a version/)
  })

  it('rejects a model present but without an Application tag', () => {
    const bytes = zipSync({
      'Metadata/project_settings.config': strToU8('{}'),
      '3D/3dmodel.model': strToU8('<?xml version="1.0"?><model></model>'),
    })
    expect(() => parseTemplate(bytes)).toThrow(/must name a version/)
  })

  it('rejects project settings that are not valid JSON', () => {
    expect(() => parseTemplate(makeProject({ config: 'not json {' }))).toThrow(/not valid JSON/)
  })

  it('round-trips a valid project', () => {
    const bytes = makeProject({
      application: 'OrcaSlicer-02.01.00.59',
      config: JSON.stringify({ printer_settings_id: 'X1C', filament_colour: ['#000000'] }),
    })
    const t = parseTemplate(bytes)
    expect(t.application).toBe('OrcaSlicer-02.01.00.59')
    expect(t.config.printer_settings_id).toBe('X1C')
    expect(t.config.filament_colour).toEqual(['#000000'])
  })
})

describe('summarize', () => {
  it('reads printer, version and slot count from a real template', () => {
    const s = summarize(DEFAULT_RELIEF_TEMPLATE)
    expect(s.application).toBe(DEFAULT_RELIEF_TEMPLATE.application)
    // filament_colour is spelled British in the slicer config — load-bearing (see CLAUDE.md).
    const slots = (DEFAULT_RELIEF_TEMPLATE.config.filament_colour as string[]).length
    expect(s.filamentSlots).toBe(slots)
    expect(s.filamentSlots).toBeGreaterThan(0)
  })

  it('falls back when the config lacks the expected keys', () => {
    const s = summarize({ application: 'X-1', config: {} })
    expect(s).toEqual({
      application: 'X-1',
      printer: 'Unknown printer',
      version: '?',
      filamentSlots: 0, // filament_colour absent → not an array → 0
    })
  })
})

describe('snapQualityLayer', () => {
  it('maps any layer height to the nearest selectable quality value', () => {
    // exact values pass through
    expect(snapQualityLayer(0.08)).toBe(0.08)
    expect(snapQualityLayer(0.2)).toBe(0.2)
    // off-grid values snap to the nearest; a non-quality value must never reach export (it would
    // name a non-existent "0.XXmm High Quality @BBL P2S" preset)
    expect(snapQualityLayer(0.13)).toBe(0.12)
    expect(snapQualityLayer(0.15)).toBe(0.16)
    expect(snapQualityLayer(0.3)).toBe(0.2) // beyond the top clamps to the max
    expect(snapQualityLayer(0.02)).toBe(0.08) // below the floor clamps to the min
    // a near-equidistant value lands on one of the two neighbours — always a real quality value
    expect([0.08, 0.12]).toContain(snapQualityLayer(0.1))
  })
})

describe('projectConfigFor', () => {
  const p = defaultSettings().print

  it('recolors the first N slots and inherits the layer-height preset (built-in template)', () => {
    const filaments = filFromPresets([0, 1, 3])
    // Use 0.16, which DIFFERS from the relief template's own print_settings_id ("0.08mm High
    // Quality @BBL P2S"), so this genuinely tests our reassignment — a 0.08 case would pass even if
    // the assignment were removed, since the fixture already carries that value.
    const { text, warning } = projectConfigFor(DEFAULT_RELIEF_TEMPLATE, filaments, {
      ...p,
      layerMm: 0.16,
    })
    const c = JSON.parse(text)
    expect(warning).toBeUndefined()
    expect((c.filament_colour as string[])[0]).toBe(filaments[0].color.toUpperCase())
    // a built-in template names the matching preset and bundles its per-height settings as
    // registered overrides: layer heights written + registered, plus the delta (e.g. the 0.16
    // bottom_shell_layers = 4) that the relief template doesn't already pin.
    expect(c.print_settings_id).toBe('0.16mm High Quality @BBL P2S')
    expect(c.layer_height).toBe('0.16')
    expect(c.initial_layer_print_height).toBe('0.2')
    const diff0 = new Set((c.different_settings_to_system[0] as string).split(';'))
    expect(diff0.has('layer_height')).toBe(true)
    expect(diff0.has('initial_layer_print_height')).toBe(true)
    expect(c.bottom_shell_layers).toBe('4') // 0.16 delta, bundled
    expect(c.top_shell_layers).toBe('6') // 0.16 delta, bundled
    expect(diff0.has('bottom_shell_layers')).toBe(true)
    expect(diff0.has('top_shell_layers')).toBe(true)
  })

  it('warns when the stack has more filaments than the template has slots', () => {
    const template: SlicerTemplate = {
      application: 'BambuStudio-02.08.02.61',
      config: { filament_colour: ['#000000'] }, // one slot
    }
    const { warning } = projectConfigFor(template, filFromPresets([0, 1, 3]), p)
    expect(warning).toMatch(/3 filaments but the template has 1 slots/)
  })

  it('tolerates a config with no filament_colour or overrides array', () => {
    const template: SlicerTemplate = { application: 'BambuStudio-02.08.02.61', config: {} }
    const { text, warning } = projectConfigFor(template, filFromPresets([0, 1]), p)
    const c = JSON.parse(text)
    expect(c.filament_colour).toEqual([]) // no slots to recolor
    expect(c.different_settings_to_system[0].split(';')).toEqual(
      expect.arrayContaining(['layer_height', 'initial_layer_print_height']),
    )
    expect(warning).toMatch(/2 filaments but the template has 0 slots/)
  })
})
