import { Hint } from '@/components/Hint'
import { Section } from '@/components/Section'
import { Segmented } from '@/components/Segmented'
import { Slider } from '@/components/Slider'
import {
  BORDER_WIDTH_MM,
  LITHO_CEIL_MM,
  LITHO_FLOOR_MM,
  MAX_TONES,
  MIN_TONES,
} from '@/core/defaults'
import { lithophaneLevelCount } from '@/core/tones'
import type { AppMode, LithophaneSettings, PrintSettings, ToneSettings } from '@/core/types'

// Thickness sliders use a fixed fine step (not the layer height): the defaults and layer heights are
// all multiples of it, so values never jump off on focus, and the plan snaps the chosen thickness to a
// real layer top regardless. The level-count readout comes from the plan's own helper, not a re-derived
// formula, so it always matches what prints.
const THICKNESS_STEP = 0.02

interface Props {
  mode: AppMode
  tones: ToneSettings
  defaults: ToneSettings
  filamentCount: number
  onChange: (patch: Partial<ToneSettings>) => void
  lithophane: LithophaneSettings
  lithophaneDefaults: LithophaneSettings
  /** print settings — thinnest printable point and the derived level count depend on layer heights */
  print: PrintSettings
  onLithophaneChange: (patch: Partial<LithophaneSettings>) => void
}

export function TonesSection({
  mode,
  tones,
  defaults,
  filamentCount,
  onChange,
  lithophane,
  lithophaneDefaults,
  print,
  onLithophaneChange,
}: Props) {
  if (mode === 'lithophane') {
    // Can't print thinner than the first layer, so that's the slider floor (clamped to the Zod floor).
    const floor = Math.max(LITHO_FLOOR_MM, print.firstLayerMm)
    const levels = lithophaneLevelCount(lithophane, print)
    return (
      <Section title="Tones">
        <Slider
          id="litho-min"
          label="Min Thickness"
          unit="mm"
          min={floor}
          max={LITHO_CEIL_MM}
          step={THICKNESS_STEP}
          digits={2}
          value={lithophane.minMm}
          defaultValue={lithophaneDefaults.minMm}
          onChange={(v) =>
            onLithophaneChange({ minMm: Math.min(v, lithophane.maxMm - print.layerMm) })
          }
        />
        <Slider
          id="litho-max"
          label="Max Thickness"
          unit="mm"
          min={floor}
          max={LITHO_CEIL_MM}
          step={THICKNESS_STEP}
          digits={2}
          value={lithophane.maxMm}
          defaultValue={lithophaneDefaults.maxMm}
          onChange={(v) =>
            onLithophaneChange({ maxMm: Math.max(v, lithophane.minMm + print.layerMm) })
          }
        />
        <Segmented
          label="Border"
          value={lithophane.border ? 'on' : 'off'}
          options={[
            { value: 'off', label: 'No border' },
            { value: 'on', label: `${BORDER_WIDTH_MM} mm border` },
          ]}
          onChange={(v) => onLithophaneChange({ border: v === 'on' })}
        />
        <Hint>
          Backlit: the thinnest point reads white, the thickest black. Smooth relief — the slicer
          renders about {levels} tonal steps at {print.layerMm} mm layers.
          {lithophane.border
            ? ` A ${BORDER_WIDTH_MM} mm frame (same material, ${lithophane.maxMm.toFixed(2)} mm tall) replaces the outer edge and prints as a separate object.`
            : ''}
        </Hint>
      </Section>
    )
  }
  return (
    <Section title="Tones">
      <Segmented
        label="Tone mode"
        value={tones.mode}
        options={[
          { value: 'photo', label: 'Photo · blended' },
          { value: 'graphic', label: 'Graphic · 1 per filament' },
        ]}
        onChange={(m) => onChange({ mode: m })}
      />
      {tones.mode === 'photo' ? (
        <Slider
          id="tones"
          label="Tones"
          min={MIN_TONES}
          max={MAX_TONES}
          step={1}
          value={tones.count}
          defaultValue={defaults.count}
          onChange={(v) => onChange({ count: v })}
        />
      ) : (
        <Hint>
          Each filament printed fully opaque: a crisp poster look with {filamentCount} tones.
        </Hint>
      )}
    </Section>
  )
}
