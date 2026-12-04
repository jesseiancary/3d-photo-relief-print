// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { defaultSettings } from '@/core/defaults'
import type { UnitsPref } from '@/lib/library-types'

import { PrintGeometrySection } from './PrintGeometrySection'

function renderSection(
  litho: boolean,
  opts: { nozzleMm?: number; heightIn?: number; units?: UnitsPref } = {},
) {
  const { nozzleMm, heightIn, units = 'mm' } = opts
  const onChange = vi.fn()
  const onLithophaneChange = vi.fn()
  const onUnitsChange = vi.fn()
  const s = defaultSettings()
  if (nozzleMm !== undefined) s.print = { ...s.print, nozzleMm }
  if (heightIn !== undefined) s.print = { ...s.print, heightIn }
  const ui = (u: UnitsPref) => (
    <PrintGeometrySection
      print={s.print}
      defaults={s.print}
      litho={litho}
      lithophane={s.lithophane}
      lithophaneDefaults={s.lithophane}
      onLithophaneChange={onLithophaneChange}
      nBase={5}
      actualBase={0.5}
      heightMm={200}
      widthMm={150}
      units={u}
      onUnitsChange={onUnitsChange}
      printers={[]}
      printerId={null}
      onSelectPrinter={vi.fn()}
      onChange={onChange}
    />
  )
  const { rerender } = render(ui(units))
  return {
    onChange,
    onLithophaneChange,
    onUnitsChange,
    rerender: (u: UnitsPref) => rerender(ui(u)),
  }
}

describe('PrintGeometrySection', () => {
  it('relief mode shows Model Detail and no Nozzle control', () => {
    renderSection(false)
    expect(screen.getByLabelText('Model Detail')).toBeInTheDocument()
    expect(screen.queryByLabelText('Nozzle')).not.toBeInTheDocument()
  })

  it('lithophane mode swaps in the Nozzle control and reports nozzleMm changes', () => {
    const { onChange } = renderSection(true)
    expect(screen.queryByLabelText('Model Detail')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Nozzle'), { target: { value: '0.6' } })
    expect(onChange).toHaveBeenCalledWith({ nozzleMm: 0.6 })
  })

  it('renders an option for a nozzle value outside the standard list (no silent mismatch)', () => {
    renderSection(true, { nozzleMm: 0.5 }) // a printer-profile-driven nozzle not in NOZZLE_OPTIONS
    const select = screen.getByLabelText('Nozzle') as HTMLSelectElement
    expect(select.value).toBe('0.5') // the control shows the actual state, not the first option
    expect(screen.getByRole('option', { name: /0\.5 mm/ })).toBeInTheDocument()
  })

  it('lithophane mode shows the Border width slider and reports mm changes', () => {
    const { onLithophaneChange } = renderSection(true)
    // the slider's accessible name also carries the live value (<output>), so match by prefix
    fireEvent.change(screen.getByRole('slider', { name: /Border/ }), { target: { value: '3' } })
    expect(onLithophaneChange).toHaveBeenCalledWith({ border: 3 })
  })

  it('relief mode has no Border control (it is lithophane-only)', () => {
    renderSection(false)
    expect(screen.queryByRole('slider', { name: /Border/ })).not.toBeInTheDocument()
  })

  it('lithophane mode shows the Orientation selector and reports vertical changes', () => {
    const { onLithophaneChange } = renderSection(true)
    expect(screen.getByRole('radiogroup', { name: 'Orientation' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Vertical' }))
    expect(onLithophaneChange).toHaveBeenCalledWith({ vertical: true })
  })

  it('relief mode has no Orientation selector (it is lithophane-only)', () => {
    renderSection(false)
    expect(screen.queryByRole('radiogroup', { name: 'Orientation' })).not.toBeInTheDocument()
  })

  it('rounds the inches display to the nearest hundredth in inch mode', () => {
    // a mm-derived height: 82.6 mm == 3.2519685… in
    renderSection(false, { heightIn: 82.6 / 25.4, units: 'in' })
    const height = screen.getByLabelText('Height') as HTMLInputElement
    expect(height.value).toBe('3.25') // inches rounded to hundredths, not 3.2519685
  })

  it('the Height units toggle flips the shared units preference, not stored geometry', () => {
    // units="mm", so Height starts in mm; the toggle reports the new unit via onUnitsChange
    const { onChange, onUnitsChange } = renderSection(false)
    const height = screen.getByLabelText('Height') as HTMLInputElement
    const heightIn = defaultSettings().print.heightIn // 8 in — the nominal stored height
    // mm mode rounds to tenths (the component's factor), so reconstruct through the same rounding
    // rather than the raw conversion — keeps the test correct if the default heightIn ever changes
    const heightMmShown = `${Math.round(heightIn * 25.4 * 10) / 10}`
    // the input shows the nominal set height converted to mm (not the passed heightMm=200 preview size)
    expect(height.value).toBe(heightMmShown) // 203.2 mm
    expect(height.step).toBe('0.5') // arrows step by half a mm
    // the dimension hint reports the SAME nominal height as the input (not the passed heightMm=200),
    // scaling the width (passed 150 at heightMm 200) to that nominal height — so it stays accurate to
    // the value entered
    const expectedWidth = ((150 * heightIn * 25.4) / 200).toFixed(1) // 152.4 mm
    expect(screen.getByText(/×/).textContent).toBe(`${expectedWidth} mm × ${height.value} mm`)

    fireEvent.click(screen.getByRole('radio', { name: 'in' }))
    // the toggle drives the shared preference rather than a local copy — the parent owns `units`
    expect(onUnitsChange).toHaveBeenCalledWith('in')
    // switching units must not patch the stored heightIn
    expect(onChange).not.toHaveBeenCalled()
    // the Base field is always mm, unaffected by the units preference
    expect((screen.getByLabelText('Base (first filament)') as HTMLInputElement).step).toBe(
      `${defaultSettings().print.layerMm}`,
    )
  })

  it('re-renders the Height field in the shared unit when the preference changes', () => {
    const { rerender } = renderSection(false)
    const height = screen.getByLabelText('Height') as HTMLInputElement
    const heightIn = defaultSettings().print.heightIn // 8 in
    expect(height.value).toBe(`${Math.round(heightIn * 25.4 * 10) / 10}`) // mm, rounded to tenths
    expect(height.step).toBe('0.5')
    // a later change to the shared pref (async sign-in reconcile / settings form) flows through —
    // no stale local copy pins the field to its first-mount unit
    rerender('in')
    expect(height.value).toBe(`${heightIn}`) // now inches
    expect(height.step).toBe('0.25')
  })
})
