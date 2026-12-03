// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { defaultSettings } from '@/core/defaults'

import { PrintGeometrySection } from './PrintGeometrySection'

function renderSection(litho: boolean, nozzleMm?: number) {
  const onChange = vi.fn()
  const onLithophaneChange = vi.fn()
  const s = defaultSettings()
  if (nozzleMm !== undefined) s.print = { ...s.print, nozzleMm }
  render(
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
      units="mm"
      printers={[]}
      printerId={null}
      onSelectPrinter={vi.fn()}
      onChange={onChange}
    />,
  )
  return { onChange, onLithophaneChange }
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
    renderSection(true, 0.5) // e.g. a printer-profile-driven nozzle not in NOZZLE_OPTIONS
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
})
