// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { NumberField } from './NumberField'

describe('NumberField', () => {
  it('emits null when cleared and a number when finite', () => {
    const onChange = vi.fn()
    render(<NumberField id="n" label="Height" value={8} onChange={onChange} />)
    const input = screen.getByLabelText('Height') as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith(null)
    fireEvent.change(input, { target: { value: '12' } })
    expect(onChange).toHaveBeenLastCalledWith(12)
  })

  it('enables the reset affordance only when the value differs from the default', async () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <NumberField id="n" label="Pitch" value={0.1} defaultValue={0.1} onChange={onChange} />,
    )
    expect(screen.getByRole('button', { name: /reset to default/i })).toBeDisabled()
    rerender(
      <NumberField id="n" label="Pitch" value={0.2} defaultValue={0.1} onChange={onChange} />,
    )
    const reset = screen.getByRole('button', { name: /reset to default/i })
    expect(reset).toBeEnabled()
    await userEvent.click(reset)
    expect(onChange).toHaveBeenCalledWith(0.1)
  })

  it('renders a trailing slot as a sibling of the input (not nested inside it)', () => {
    render(
      <NumberField
        id="n"
        label="Height"
        value={8}
        unit="mm"
        trailing={<button type="button">toggle</button>}
        onChange={vi.fn()}
      />,
    )
    const input = screen.getByLabelText('Height') as HTMLInputElement
    const toggle = screen.getByRole('button', { name: 'toggle' })
    expect(toggle).toBeInTheDocument()
    // the trailing control lives alongside the input wrapper, not within it, so it never overlaps
    // the absolutely-positioned unit span
    expect(input.closest('div')?.contains(toggle)).toBe(false)
    expect(screen.getByText('mm')).toBeInTheDocument() // unit span still present with trailing set
  })
})
