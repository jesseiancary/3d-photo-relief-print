// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { BORDER_WIDTH_MM, defaultSettings } from '@/core/defaults'

import { TonesSection } from './TonesSection'

const s = defaultSettings()

function renderSection(mode: 'relief' | 'lithophane') {
  const onChange = vi.fn()
  const onLithophaneChange = vi.fn()
  render(
    <TonesSection
      mode={mode}
      tones={s.tones}
      defaults={s.tones}
      filamentCount={3}
      onChange={onChange}
      lithophane={s.lithophane}
      lithophaneDefaults={s.lithophane}
      print={s.print}
      onLithophaneChange={onLithophaneChange}
    />,
  )
  return { onChange, onLithophaneChange }
}

describe('TonesSection', () => {
  it('relief mode shows the photo/graphic tone mode toggle', () => {
    renderSection('relief')
    expect(screen.getByRole('radiogroup', { name: 'Tone mode' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Max Thickness')).not.toBeInTheDocument()
  })

  it('lithophane mode shows thickness controls, not the tone-mode toggle', () => {
    renderSection('lithophane')
    expect(screen.queryByRole('radiogroup', { name: 'Tone mode' })).not.toBeInTheDocument()
    // the slider's accessible name also carries the live value (<output>), so match by prefix
    expect(screen.getByRole('slider', { name: /Min Thickness/ })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: /Max Thickness/ })).toBeInTheDocument()
  })

  it('editing max thickness reports a lithophane patch', () => {
    const { onLithophaneChange } = renderSection('lithophane')
    // 2.5 is on the slider grid (floor 0.8, step 0.02) and above min+layer, so it passes through
    fireEvent.change(screen.getByRole('slider', { name: /Max Thickness/ }), {
      target: { value: '2.5' },
    })
    expect(onLithophaneChange).toHaveBeenCalledWith({ maxMm: 2.5 })
  })

  it('enabling the border reports a lithophane patch', () => {
    const { onLithophaneChange } = renderSection('lithophane')
    const border = screen.getByRole('radiogroup', { name: 'Border' })
    expect(border).toBeInTheDocument()
    fireEvent.click(within(border).getByText(`${BORDER_WIDTH_MM} mm border`))
    expect(onLithophaneChange).toHaveBeenCalledWith({ border: true })
  })
})
