interface ColorSwatchProps {
  id: string
  /** Current hex (`#rrggbb`); a non-7-char value falls back to `fallback` so the native picker stays valid. */
  value: string
  /** Accessible name for the picker. */
  label: string
  /** Shown when `value` isn't a full 7-char hex. */
  fallback?: string
  /** Called with the picked hex, uppercased. */
  onChange: (hex: string) => void
}

// The native color picker used for filament and lithophane colors. Encapsulates the shared look
// (`swatch-input`), the 7-char guard, and the uppercase convention so the call sites don't re-decide them.
export function ColorSwatch({
  id,
  value,
  label,
  fallback = '#888888',
  onChange,
}: ColorSwatchProps) {
  return (
    <input
      id={id}
      className="swatch-input"
      type="color"
      value={value.length === 7 ? value : fallback}
      aria-label={label}
      onChange={(e) => onChange(e.target.value.toUpperCase())}
    />
  )
}
