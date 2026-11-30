import { ColorSwatch } from '@/components/ColorSwatch'
import { Hint } from '@/components/Hint'
import { Section } from '@/components/Section'
import type { AppMode, LithophaneSettings } from '@/core/types'

import { FilamentStack, type FilamentStackProps } from './FilamentStack'

interface Props extends FilamentStackProps {
  mode: AppMode
  lithophane: LithophaneSettings
  onLithophaneChange: (patch: Partial<LithophaneSettings>) => void
}

export function FilamentsSection({ mode, lithophane, onLithophaneChange, ...stack }: Props) {
  if (mode === 'lithophane') {
    return (
      <Section title="Filaments">
        <div className="flex items-center gap-1.5">
          <ColorSwatch
            id="litho-color"
            value={lithophane.color}
            label="Lithophane color"
            fallback="#FFFFFF"
            onChange={(color) => onLithophaneChange({ color })}
          />
          <span className="text-body">Single translucent material</span>
        </div>
        <Hint>
          A lithophane prints in one material (usually white). Thickness alone sets the tone, so TD
          and the stack don’t apply.
        </Hint>
      </Section>
    )
  }
  return (
    <Section
      title="Filaments"
      aside={<span className="text-caption text-muted">top of print first</span>}
    >
      <FilamentStack {...stack} />
      <Hint>
        TD is the HueForge transmission distance. A filament reaches full coverage at about TD × 0.1
        mm. Check your values with a printed step wedge.
      </Hint>
    </Section>
  )
}
