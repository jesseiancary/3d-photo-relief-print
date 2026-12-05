import { Button } from '@/components/Button'
import { Segmented } from '@/components/Segmented'

import { ASPECT_IDS, type AspectId } from './geometry'

const LABELS: Record<AspectId, string> = {
  free: 'Free',
  '16:9': '16:9',
  '5:4': '5:4',
  '4:3': '4:3',
  '3:2': '3:2',
  square: 'Square',
}

export type Orientation = 'landscape' | 'portrait'

// A sentinel value that matches no preset, so the Aspect control highlights nothing while a
// manual width:height ratio is driving the crop.
const NO_PRESET = '' as AspectId

interface Props {
  aspectId: AspectId
  /** A valid manual ratio is active, so no preset should read as selected. */
  manual: boolean
  onAspect: (id: AspectId) => void
  orientation: Orientation
  onOrientation: (o: Orientation) => void
  /** Hide the orientation toggle for ratios where it's meaningless (free, square). */
  canOrient: boolean
  /** Raw text of the manual width:height ratio inputs ("" when unset). */
  manualWidth: string
  manualHeight: string
  onManual: (width: string, height: string) => void
  /** Enable reset only when the crop differs from the full frame (otherwise it's a no-op). */
  canReset: boolean
  onReset: () => void
  onDone: () => void
}

/** The crop toolbar: aspect presets, portrait/landscape, reset, done. Rendered inline in the
 *  preview header (replacing the view switcher) while cropping. */
export function CropControls({
  aspectId,
  manual,
  onAspect,
  orientation,
  onOrientation,
  canOrient,
  manualWidth,
  manualHeight,
  onManual,
  canReset,
  onReset,
  onDone,
}: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented
        label="Aspect ratio"
        value={manual ? NO_PRESET : aspectId}
        options={ASPECT_IDS.map((id) => ({ value: id, label: LABELS[id] }))}
        onChange={onAspect}
      />
      {canOrient && (
        <Segmented
          label="Orientation"
          value={orientation}
          options={[
            { value: 'landscape', label: 'Landscape' },
            { value: 'portrait', label: 'Portrait' },
          ]}
          onChange={onOrientation}
        />
      )}
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          aria-label="Custom aspect ratio width"
          placeholder="W"
          value={manualWidth}
          onChange={(e) => onManual(e.target.value, manualHeight)}
          className="num w-14 text-center"
        />
        <span className="text-caption text-muted">:</span>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          aria-label="Custom aspect ratio height"
          placeholder="H"
          value={manualHeight}
          onChange={(e) => onManual(manualWidth, e.target.value)}
          className="num w-14 text-center"
        />
      </div>
      <Button variant="ghost" onClick={onReset} disabled={!canReset}>
        Reset
      </Button>
      <Button variant="primary" onClick={onDone}>
        Done
      </Button>
    </div>
  )
}
