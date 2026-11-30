import { useEffect, useMemo, useState } from 'react'

import { defaultSettings } from '@/core/defaults'
import { mergeSettings } from '@/core/settings'
import type { Settings } from '@/core/types'
import { readJSON, writeJSON } from '@/lib/platform'

const SETTINGS_KEY = 'photo-relief.settings.v1'

function loadSettings(): Settings {
  return mergeSettings(defaultSettings(), readJSON<Partial<Settings>>(SETTINGS_KEY, {}))
}

/** The central `Settings` object: loaded from and persisted to localStorage, with slice updaters. */
export function useSettings() {
  const defs = useMemo(defaultSettings, [])
  const [settings, setSettings] = useState<Settings>(loadSettings)

  useEffect(() => {
    writeJSON(SETTINGS_KEY, settings)
  }, [settings])

  const set = <K extends 'print' | 'adjust' | 'tones' | 'crop' | 'lithophane'>(
    k: K,
    patch: Partial<Settings[K]>,
  ) => setSettings((s) => ({ ...s, [k]: { ...s[k], ...patch } }))
  const setFilaments = (filaments: Settings['filaments']) =>
    setSettings((s) => ({ ...s, filaments }))
  // Top-level output mode (relief vs lithophane) — a scalar, so not covered by the slice `set`.
  const setMode = (mode: Settings['mode']) => setSettings((s) => ({ ...s, mode }))
  // Replace the whole object at once — used to hydrate the working copy from a saved project.
  const replaceSettings = (next: Settings) => setSettings(next)

  return { settings, defs, set, setFilaments, setMode, replaceSettings }
}
