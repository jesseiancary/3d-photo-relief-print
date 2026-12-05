import { useState } from 'react'

import type { CropSettings } from '@/core/types'

import type { Orientation } from './CropControls'
import { applyAspect, ASPECTS, isFullFrame, swapOrientation, type AspectId } from './geometry'

interface Params {
  /** The image's own pixel aspect (width ÷ height); 1 until an image has loaded. */
  imgAspect: number
  /** The current crop rectangle (normalized fractions), so the editor can tell when reset is a no-op. */
  crop: CropSettings
  /** Commit a new crop rectangle (normalized fractions) to the settings. */
  onChange: (rect: CropSettings) => void
  /** The full-frame crop to restore on reset. */
  fullFrame: CropSettings
}

export interface CropEditorState {
  aspectId: AspectId
  /** Whether a valid manual width:height ratio is driving the crop (so no preset is selected). */
  manual: boolean
  orientation: Orientation
  /** Whether the orientation toggle is meaningful (hidden for free / square or while manual). */
  canOrient: boolean
  /** Locked width ÷ height as an image fraction, or null when unconstrained ("free"). */
  fracAspect: number | null
  /** Whether the crop is already the full frame (reset would be a no-op). */
  isFull: boolean
  /** Raw width/height text of the manual-ratio inputs ("" when unset). */
  manualWidth: string
  manualHeight: string
  chooseAspect: (id: AspectId) => void
  chooseOrientation: (o: Orientation) => void
  /** Type a custom width:height ratio; deselects the presets and applies when both parse. */
  setManual: (width: string, height: string) => void
  reset: () => void
}

const ratioFor = (id: AspectId, o: Orientation): number | null => {
  const r = ASPECTS[id]
  return r == null ? null : o === 'portrait' ? swapOrientation(r) : r
}

/** A manual width:height ratio, or null unless both inputs are positive finite numbers. */
const manualRatioOf = (width: string, height: string): number | null => {
  if (width.trim() === '' || height.trim() === '') return null
  const w = Number(width)
  const h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return w / h
}

/**
 * Owns the ephemeral crop-editing state (selected aspect preset + orientation) and the handlers
 * that reframe the crop. Kept separate from the stage overlay so the toolbar (in the preview
 * header) and the overlay (over the image) can share one source of truth.
 */
export function useCropEditor({ imgAspect, crop, onChange, fullFrame }: Params): CropEditorState {
  const [aspectId, setAspectId] = useState<AspectId>('free')
  const [orientation, setOrientation] = useState<Orientation>('landscape')
  const [manualWidth, setManualWidth] = useState('')
  const [manualHeight, setManualHeight] = useState('')

  const manualRatio = manualRatioOf(manualWidth, manualHeight)
  const ratio = manualRatio ?? ratioFor(aspectId, orientation)
  const fracAspect = ratio == null ? null : ratio / imgAspect
  // Orientation is meaningless for the manual ratio (the user types it directly) and for free/square.
  const canOrient = manualRatio == null && aspectId !== 'free' && aspectId !== 'square'
  const isFull = isFullFrame(crop)

  const chooseAspect = (id: AspectId) => {
    // Picking a preset clears any manual ratio.
    setManualWidth('')
    setManualHeight('')
    setAspectId(id)
    // "free" only unlocks the aspect, keeping the current rect; a real ratio reframes to a
    // centered max-fit of that ratio.
    const r = ratioFor(id, orientation)
    if (r != null) onChange(applyAspect(r, imgAspect))
  }
  const chooseOrientation = (o: Orientation) => {
    setOrientation(o)
    const r = ratioFor(aspectId, o)
    if (r != null) onChange(applyAspect(r, imgAspect))
  }
  const setManual = (width: string, height: string) => {
    setManualWidth(width)
    setManualHeight(height)
    // A manual ratio deselects the presets (and their orientation).
    setAspectId('free')
    setOrientation('landscape')
    const r = manualRatioOf(width, height)
    if (r != null) onChange(applyAspect(r, imgAspect))
  }
  const reset = () => {
    setAspectId('free')
    setOrientation('landscape')
    setManualWidth('')
    setManualHeight('')
    onChange(fullFrame)
  }

  return {
    aspectId,
    manual: manualRatio != null,
    orientation,
    canOrient,
    fracAspect,
    isFull,
    manualWidth,
    manualHeight,
    chooseAspect,
    chooseOrientation,
    setManual,
    reset,
  }
}
