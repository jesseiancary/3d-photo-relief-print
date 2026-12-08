import { Hint } from '@/components/Hint'
import { NumberField } from '@/components/NumberField'
import { Section } from '@/components/Section'
import { Segmented } from '@/components/Segmented'
import { Slider } from '@/components/Slider'
import { BORDER_MAX_MM, NOZZLE_OPTIONS } from '@/core/defaults'
import { QUALITY_FIRST_LAYER_MM, QUALITY_LAYER_HEIGHTS } from '@/core/template'
import type { LithophaneSettings, PrintSettings } from '@/core/types'
import type { PrinterProfileDTO, UnitsPref } from '@/lib/library-types'
import { fromMm, MM_PER_IN, toMm, unitLabel } from '@/lib/units'

interface Props {
  print: PrintSettings
  defaults: PrintSettings
  /** lithophane mode: the opaque base doesn't apply (the floor is the min thickness instead) */
  litho?: boolean
  /** lithophane frame settings — the perimeter border width lives here (litho mode only) */
  lithophane: LithophaneSettings
  lithophaneDefaults: LithophaneSettings
  onLithophaneChange: (patch: Partial<LithophaneSettings>) => void
  nBase: number
  actualBase: number
  heightMm: number
  widthMm: number
  units: UnitsPref
  /** Flip the shared units preference (the Height field's inline toggle drives this). */
  onUnitsChange: (units: UnitsPref) => void
  /** The user's saved printers (empty when signed out) + the active selection, for the picker. */
  printers: PrinterProfileDTO[]
  printerId: string | null
  onSelectPrinter: (id: string | null) => void
  onChange: (patch: Partial<PrintSettings>) => void
}

export function PrintGeometrySection({
  print: p,
  defaults,
  litho = false,
  lithophane,
  lithophaneDefaults,
  onLithophaneChange,
  nBase,
  actualBase,
  heightMm,
  widthMm,
  units,
  onUnitsChange,
  printers,
  printerId,
  onSelectPrinter,
  onChange,
}: Props) {
  // Height is stored in inches; only this one model-size field switches units (layer/base stay mm).
  // The inline toggle drives the *shared* units preference (via onUnitsChange), so the Height field,
  // the preview readouts, and the App bed warning all stay in the same unit — never two at once.
  const inMm = units === 'mm'
  // mm mode allows tenths; inch mode hundredths. The Height field's readout uses these finer digits
  // (not the shared sizeDigits, whose mm precision stays whole for the bed-warning/preview readouts).
  const digits = inMm ? 1 : 2
  const factor = 10 ** digits
  const formatHeightSize = (mm: number) => `${fromMm(mm, units).toFixed(digits)} ${units}`
  // The Height input AND its dimension hint report the NOMINAL set size (height = p.heightIn), not the
  // preview's heightMm. The preview lags the async worker round-trip, so binding the controlled input to
  // it makes the up/down arrows snap back to the stale value and appear dead; reading p.heightIn keeps
  // them responsive. The exported mesh now spans exactly this height in both modes (see gridFor's
  // vertexSpan), so nominal == exported. The hint width is scaled to the nominal height (via the preview
  // aspect) so the W × H pair stays consistent with the entered height even while the preview is in flight.
  const nominalHeightMm = p.heightIn * MM_PER_IN
  const nominalWidthMm = heightMm > 0 ? (widthMm * nominalHeightMm) / heightMm : widthMm
  // Display the nominal height in the active unit, rounded to that unit's precision (tenths of a mm,
  // hundredths of an inch) — so switching mm → in shows e.g. 3.25 in, not 3.2519685 in. Display-only:
  // the stored heightIn is untouched by the toggle, so no precision is lost round-tripping units.
  const heightValue = Math.round(fromMm(nominalHeightMm, units) * factor) / factor
  // Always include the current nozzle as an option, even if it's outside the standard list (e.g. a
  // printer-profile-driven value) — otherwise the controlled <select> would show no selection and
  // silently mismatch state.
  const nozzleOptions = (NOZZLE_OPTIONS as readonly number[]).includes(p.nozzleMm)
    ? NOZZLE_OPTIONS
    : [...NOZZLE_OPTIONS, p.nozzleMm].sort((a, b) => a - b)
  // Same guard for the layer-height dropdown: always include the current value so the controlled
  // <select> never silently mismatches. In practice every load path snaps layerMm to the quality
  // set (mergeSettings / selectPrinter), so this only ever reflects an already-on-grid value — but
  // the guard keeps the select honest if an off-grid value ever reached render.
  const layerOptions = (QUALITY_LAYER_HEIGHTS as readonly number[]).includes(p.layerMm)
    ? QUALITY_LAYER_HEIGHTS
    : [...QUALITY_LAYER_HEIGHTS, p.layerMm].sort((a, b) => a - b)
  return (
    <Section title="Print Geometry">
      {printers.length > 0 && (
        <div className="grid gap-1">
          <label htmlFor="printer-select" className="text-label">
            Printer
          </label>
          <select
            id="printer-select"
            value={printerId ?? ''}
            onChange={(e) => onSelectPrinter(e.target.value || null)}
            className="w-full"
          >
            <option value="">Manual (no profile)</option>
            {printers.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {pr.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {/* Height spans the full width so its input and units toggle each take half the container. */}
      <div className="grid gap-2.5">
        <NumberField
          id="height"
          label="Height"
          unit={unitLabel(units)}
          value={heightValue}
          min={inMm ? 25 : 1}
          max={inMm ? 305 : 12}
          step={inMm ? 0.5 : 0.25}
          trailing={
            <Segmented<UnitsPref>
              className="flex-1"
              label="Height units"
              value={units}
              options={[
                { value: 'in', label: 'in' },
                { value: 'mm', label: 'mm' },
              ]}
              onChange={onUnitsChange}
            />
          }
          note={
            <span className="num">
              {nominalWidthMm ? formatHeightSize(nominalWidthMm) : '–'} ×{' '}
              {formatHeightSize(nominalHeightMm)}
            </span>
          }
          onChange={(v) =>
            v && v > 0 && onChange({ heightIn: Math.min(12, toMm(v, units) / MM_PER_IN) })
          }
        />
        {!litho && (
          <NumberField
            id="base-mm"
            label="Base (first filament)"
            unit="mm"
            value={p.baseMm}
            min={p.firstLayerMm}
            max={3}
            step={p.layerMm}
            note={
              <span className="num">
                {nBase} layers → {actualBase.toFixed(2)} mm
              </span>
            }
            onChange={(v) => v && onChange({ baseMm: Math.max(p.firstLayerMm, v) })}
          />
        )}
      </div>
      {litho && (
        <>
          <Segmented
            label="Orientation"
            value={lithophane.vertical ? 'vertical' : 'flat'}
            options={[
              { value: 'flat', label: 'Flat' },
              { value: 'vertical', label: 'Vertical' },
            ]}
            onChange={(v) => onLithophaneChange({ vertical: v === 'vertical' })}
          />
          {lithophane.vertical ? (
            <Hint>
              The panel stands on its longer edge with two back braces (separate objects) that hold
              it steady as it prints.
            </Hint>
          ) : (
            <Hint>The panel prints lying face-up on the bed - the simplest option, no braces.</Hint>
          )}
        </>
      )}
      <Slider
        id="corner-radius"
        label="Corner Radius"
        min={0}
        max={10}
        step={1}
        digits={0}
        value={p.cornerRadius}
        defaultValue={defaults.cornerRadius}
        onChange={(v) => onChange({ cornerRadius: v })}
      />
      {litho && (
        <Slider
          id="litho-border"
          label="Border"
          unit="mm"
          min={0}
          max={BORDER_MAX_MM}
          step={1}
          digits={0}
          value={lithophane.border}
          defaultValue={lithophaneDefaults.border}
          hint={
            lithophane.border > 0
              ? `A ${lithophane.border} mm frame (same material, ${lithophane.maxMm.toFixed(2)} mm tall) replaces the outer edge and prints as a separate object.`
              : 'A solid frame around the edge, printed as a separate object at the max thickness. 0 = none.'
          }
          onChange={(v) => onLithophaneChange({ border: v })}
        />
      )}
      <details>
        <summary className="cursor-pointer text-body font-medium text-foreground">
          Layer Settings
        </summary>
        <div className="mt-2.5 grid gap-2.5">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="layer-mm" className="text-label">
              Layer Height
            </label>
            {/* One dropdown picks the quality: it sets the mesh layer height AND selects the matching
                "X.XXmm High Quality @BBL P2S" preset the 3MF inherits (see projectConfigFor). The first
                layer is fixed at 0.2 mm (every preset uses it), so set it alongside to stay aligned. */}
            <select
              id="layer-mm"
              value={p.layerMm}
              onChange={(e) =>
                onChange({ layerMm: Number(e.target.value), firstLayerMm: QUALITY_FIRST_LAYER_MM })
              }
            >
              {layerOptions.map((mm) => (
                <option key={mm} value={mm}>
                  {mm.toFixed(2)} mm
                </option>
              ))}
            </select>
          </div>
          {litho ? (
            // A lithophane's detail is bounded by the nozzle, so it meshes at a nozzle-derived pitch —
            // this governs its resolution in place of the relief Model-Detail grid.
            <div className="grid min-w-0 gap-1">
              <label htmlFor="nozzle" className="text-label">
                Nozzle
              </label>
              <select
                id="nozzle"
                value={p.nozzleMm}
                onChange={(e) => onChange({ nozzleMm: Number(e.target.value) })}
              >
                {nozzleOptions.map((mm) => (
                  <option key={mm} value={mm}>
                    {mm.toFixed(1)} mm nozzle
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="grid min-w-0 gap-1">
              <label htmlFor="pitch" className="text-label">
                Model Detail
              </label>
              <select
                id="pitch"
                value={p.pitchMm}
                onChange={(e) => onChange({ pitchMm: Number(e.target.value) })}
              >
                <option value={0.1}>Fine · 0.10 mm grid</option>
                <option value={0.15}>Medium · 0.15 mm grid</option>
                <option value={0.2}>Coarse · 0.20 mm grid (smaller file)</option>
              </select>
            </div>
          )}
          <Hint>
            The 3MF selects the matching print quality and carries the swaps, so the slicer loads
            them for you.
          </Hint>
        </div>
      </details>
    </Section>
  )
}
