// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { defaultFilaments, defaultSettings } from '@/core/defaults'

import { FilamentsSection } from './FilamentsSection'

const s = defaultSettings()

function renderSection(mode: 'relief' | 'lithophane') {
  const onLithophaneChange = vi.fn()
  const onChange = vi.fn()
  render(
    <FilamentsSection
      mode={mode}
      lithophane={s.lithophane}
      onLithophaneChange={onLithophaneChange}
      filaments={defaultFilaments()}
      bands={null}
      print={s.print}
      onChange={onChange}
      onStatus={vi.fn()}
    />,
  )
  return { onLithophaneChange, onChange }
}

describe('FilamentsSection', () => {
  it('relief mode shows the full filament stack', () => {
    renderSection('relief')
    expect(screen.getByLabelText('Add Filament')).toBeInTheDocument()
    expect(screen.queryByLabelText('Lithophane color')).not.toBeInTheDocument()
  })

  it('lithophane mode collapses to a single color and no stack', () => {
    renderSection('lithophane')
    expect(screen.getByLabelText('Lithophane color')).toBeInTheDocument()
    expect(screen.queryByLabelText('Add Filament')).not.toBeInTheDocument()
  })

  it('lithophane color edit reports the uppercased hex', () => {
    const { onLithophaneChange } = renderSection('lithophane')
    fireEvent.change(screen.getByLabelText('Lithophane color'), { target: { value: '#aabbcc' } })
    expect(onLithophaneChange).toHaveBeenCalledWith({ color: '#AABBCC' })
  })
})
