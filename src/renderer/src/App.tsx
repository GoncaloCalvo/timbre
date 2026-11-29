import { useEffect, useRef, useState } from 'react'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAudioDevices, type DeviceInfo } from './hooks/useAudioDevices'
import { useSoundboard } from './hooks/useSoundboard'
import { useRecorder } from './hooks/useRecorder'
import { Visualizer } from './components/Visualizer'
import {
  PRESETS,
  DEFAULT_PRESET,
  EFFECT_REGISTRY,
  withDefaults,
  type VoicePreset
} from './audio/effects'

// Monoline glyphs for the voice cards. UI-only (the engine/preset data stay
// untouched); they inherit the card's colour via currentColor, so they tint to
// the active accent on the selected card. Keyed by preset id with a generic
// waveform fallback, so new voices render without needing a bespoke icon.
const Glyph = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
  <svg
    viewBox="0 0 24 24"
    width="22"
    height="22"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.65}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
)

const VOICE_ICONS: Record<string, React.JSX.Element> = {
  none: (
    <Glyph>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </Glyph>
  ),
  chipmunk: (
    <Glyph>
      <path d="M6 13l6-6 6 6" />
      <path d="M6 18l6-6 6 6" />
    </Glyph>
  ),
  deep: (
    <Glyph>
      <path d="M6 6l6 6 6-6" />
      <path d="M6 11l6 6 6-6" />
    </Glyph>
  ),
  robot: (
    <Glyph>
      <path d="M2 14h4V10h4v4h4V10h4v4h4" />
    </Glyph>
  ),
  hall: (
    <Glyph>
      <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <path d="M10 8a6 6 0 0 1 0 8" />
      <path d="M13.5 5a10 10 0 0 1 0 14" />
    </Glyph>
  ),
  monster: (
    <Glyph>
      <path d="M12 5v8" />
      <path d="M8 10l4 4 4-4" />
      <path d="M5 18a9 7 0 0 1 14 0" />
    </Glyph>
  ),
  telephone: (
    <Glyph>
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
    </Glyph>
  ),
  demon: (
    <Glyph>
      <path d="M8 4v5M12 4v5M16 4v5" />
      <path d="M7 9h10" />
      <path d="M12 9v11" />
    </Glyph>
  )
}

const DEFAULT_ICON = (
  <Glyph>
    <path d="M3 12h3l2-5 3 10 2-7 2 4h6" />
  </Glyph>
)

// Colorway switcher (M6). The accent recolors the single light source (LED,
// faders, active cards, spectrum) by swapping CSS accent triplets via a
// data-accent attribute on <html>; swatch colours live in main.css.
type AccentId = 'amber' | 'cyan' | 'crimson' | 'green'
const ACCENTS: { id: AccentId; label: string }[] = [
  { id: 'amber', label: 'Amber' },
  { id: 'cyan', label: 'Cyan' },
  { id: 'crimson', label: 'Crimson' },
  { id: 'green', label: 'Green' }
]
const ACCENT_KEY = 'timbre-accent'
const VU_SEGMENTS = 24

// Windows exposes pseudo-devices ('default'/'communications') alongside the
// real ones; hide them and offer a single explicit "System default" instead.
const realDevices = (list: DeviceInfo[]): DeviceInfo[] =>
  list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')

// VB-CABLE exposes its capture endpoint as an output device labelled
// "CABLE Input". Sending the processed signal there is what lets Discord/games
// (set to use "CABLE Output" as their mic) hear the transformed voice.
const findCableInput = (outputs: DeviceInfo[]): DeviceInfo | undefined =>
  outputs.find((d) => d.label.includes('CABLE Input'))

// A working copy of a preset with every param filled from its def's defaults, so
// the sliders always have a concrete starting value. We edit this copy, never
// the shared PRESETS objects.
const hydrate = (preset: VoicePreset): VoicePreset => ({
  ...preset,
  nodes: preset.nodes.map((n) => {
    const def = EFFECT_REGISTRY[n.type]
    return { type: n.type, params: def ? withDefaults(def, n.params) : { ...n.params } }
  })
})

// Concise studio summary of a preset's active DSP chain for card & HUD badges.
function describePresetChain(preset: VoicePreset): string {
  if (preset.nodes.length === 0) return 'RAW BYPASS'
  const single = preset.nodes.length === 1
  return preset.nodes
    .map((node) => {
      switch (node.type) {
        case 'pitch': {
          const st = node.params.pitch ?? 0
          return single ? `PITCH ${st > 0 ? '+' : ''}${st}st` : 'PITCH'
        }
        case 'ringmod':
          return 'RING MOD'
        case 'reverb':
          return 'REVERB'
        case 'distortion':
          return 'DRIVE'
        case 'bandpass':
          return 'BANDPASS'
        default:
          return node.type.toUpperCase()
      }
    })
    .join(' · ')
}

// Check whether any fader in the working preset copy differs from its defaults.
function isPresetModified(current: VoicePreset): boolean {
  const base = hydrate(PRESETS.find((p) => p.id === current.id) ?? DEFAULT_PRESET)
  if (current.nodes.length !== base.nodes.length) return true
  return current.nodes.some((node, i) => {
    const baseParams = base.nodes[i].params
    return Object.keys(baseParams).some((key) => node.params[key] !== baseParams[key])
  })
}

// Turn a keydown into an Electron accelerator (e.g. "F" or "Ctrl+Alt+H"). A bare
// key is allowed (no modifier required) — but note it's captured OS-wide while
// the app runs, so a plain letter/digit will intercept that key in every app.
// Function keys (F1-F12) are the safe choice. Returns null until a usable key
// (letter / digit / F-key) is pressed, ignoring lone modifier presses.
function toAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  const code = e.code
  let key = ''
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3)
  else if (/^Digit\d$/.test(code)) key = code.slice(5)
  else if (/^F\d{1,2}$/.test(code)) key = code
  else return null

  return [...mods, key].join('+')
}

// "M:SS" from milliseconds, for the record elapsed / duration readouts.
const fmtClock = (ms: number): string => {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

// Short duration badge for soundboard pads ("1.4s" for stings, "0:12" for longer clips).
const fmtClipDuration = (seconds: number): string =>
  seconds < 10 ? `${seconds.toFixed(1)}s` : fmtClock(seconds * 1000)

// Timestamped default filename so saved takes don't collide in the save dialog.
const defaultRecordingName = (): string => {
  const d = new Date()
  const p = (n: number): string => n.toString().padStart(2, '0')
  return `timbre-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.webm`
}

function App(): React.JSX.Element {
  const {
    running,
    level,
    latencyMs,
    error,
    start,
    stop,
    setMonitorSink,
    setCableSink,
    setCableEnabled,
    setMonitorEnabled,
    setPreset,
    setParam,
    playClip,
    stopClip,
    stopAllClips,
    getRecordStream,
    getFrequencyData,
    monitorElRef,
    cableElRef
  } = useAudioEngine()
  const devices = useAudioDevices()
  const soundboard = useSoundboard()
  const recorder = useRecorder(getRecordStream)

  // Accent colorway, persisted locally (a UI pref, no network). The initializer
  // sets the <html> attribute during render — before any effect — so the canvas
  // visualizer reads the saved accent's tokens on its first mount, not a flash
  // of the default. Changes go through setAccent, which updates the DOM first.
  const [accent, setAccentState] = useState<AccentId>(() => {
    const saved = localStorage.getItem(ACCENT_KEY) as AccentId | null
    const initial = saved && ACCENTS.some((a) => a.id === saved) ? saved : 'amber'
    document.documentElement.dataset.accent = initial
    return initial
  })
  const setAccent = (id: AccentId): void => {
    document.documentElement.dataset.accent = id
    localStorage.setItem(ACCENT_KEY, id)
    setAccentState(id)
  }
  // Radiogroup keyboard nav: arrows move and select the accent (roving tabindex
  // handles which swatch is tab-reachable), wrapping around the four colours.
  const onAccentKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0
    if (!dir) return
    e.preventDefault()
    const idx = ACCENTS.findIndex((a) => a.id === accent)
    const nextIdx = (idx + dir + ACCENTS.length) % ACCENTS.length
    setAccent(ACCENTS[nextIdx].id)
    e.currentTarget.querySelectorAll<HTMLButtonElement>('.swatch')[nextIdx]?.focus()
  }

  // Cheat-sheet popover visibility (M6).
  const [showShortcuts, setShowShortcuts] = useState(false)

  const onRecordToggle = (): void => {
    if (recorder.status === 'recording') recorder.stop()
    else recorder.start()
  }

  // Save the held recording: hand its bytes to main for the dialog + file write,
  // then clear it on success so the card returns to its idle state.
  const onSaveRecording = async (): Promise<void> => {
    if (!recorder.recording) return
    const buf = await recorder.recording.blob.arrayBuffer()
    const res = await window.api.saveRecording(buf, defaultRecordingName())
    if (res.saved) recorder.clear()
  }

  // Whether you hear your own clips. Off = clips go only to the cable (others
  // hear them, you don't) — handy for stealth stings. On by default.
  const [monitorClips, setMonitorClips] = useState(true)

  // Live count of in-flight players per clip id (clips can overlap), so a pad
  // lights while any instance of it is sounding. Reset whenever the pipe stops.
  const [playing, setPlaying] = useState<Record<string, number>>({})
  const bumpPlaying = (id: string, delta: number): void =>
    setPlaying((m) => ({ ...m, [id]: Math.max(0, (m[id] ?? 0) + delta) }))

  const onPlayPad = (clip: { id: string; buffer: AudioBuffer }): void => {
    // Pads can be fired by a global hotkey even when the pipe is stopped; do
    // nothing then (playClip would no-op and never fire onEnded -> stuck LED).
    if (!running) return
    bumpPlaying(clip.id, 1)
    playClip(clip.buffer, { toMonitor: monitorClips, onEnded: () => bumpPlaying(clip.id, -1) })
  }

  // --- Global hotkeys (M4) ---------------------------------------------------
  // clip id -> registered accelerator; which pad is capturing a keypress; last
  // bind error. All in-memory for the session, like the clips themselves.
  const [bindings, setBindings] = useState<Record<string, string>>({})
  const [capturingId, setCapturingId] = useState<string | null>(null)
  const [hotkeyError, setHotkeyError] = useState<string | null>(null)

  const onSetKey = (id: string): void => {
    setHotkeyError(null)
    setCapturingId((cur) => (cur === id ? null : id)) // click again to cancel
  }

  const onClearKey = async (id: string): Promise<void> => {
    await window.api.unregisterHotkey(id)
    setBindings(({ [id]: _gone, ...rest }) => rest)
  }

  // Removing a clip must silence any in-flight player AND release its hotkey.
  const onRemoveClip = (id: string, buffer: AudioBuffer): void => {
    stopClip(buffer)
    void window.api.unregisterHotkey(id)
    setBindings(({ [id]: _gone, ...rest }) => rest)
    if (capturingId === id) setCapturingId(null)
    soundboard.removeClip(id)
  }

  // While a pad is capturing, the next valid combo binds it globally. Esc cancels.
  // Capture runs at the window level so focus on the pad isn't required.
  //
  // This handles only FRESH (not-yet-registered) keys. Once a combo is registered
  // as a global shortcut, Windows swallows its keydown before it reaches the
  // window — so pressing an already-bound key never fires this listener. That
  // case (stealing a combo from another pad) is handled on the trigger path
  // below, where main reports the press instead.
  useEffect(() => {
    if (!capturingId) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      if (e.key === 'Escape') {
        setCapturingId(null)
        return
      }
      const accel = toAccelerator(e)
      if (!accel) return // wait for a usable key
      const id = capturingId
      void window.api.registerHotkey(id, accel).then((ok) => {
        if (ok) {
          setBindings((b) => ({ ...b, [id]: accel }))
          setHotkeyError(null)
        } else {
          setHotkeyError(`"${accel}" is already in use — try another combo.`)
        }
        setCapturingId(null)
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturingId])

  // Subscribe once to global-hotkey triggers; route through a ref so the handler
  // always sees the latest clips / running / monitor state without re-subscribing.
  const triggerRef = useRef<(id: string) => void>(() => {})
  triggerRef.current = (id: string): void => {
    // While binding a pad, a fired pad means its already-registered combo was the
    // key pressed (Windows swallows the keydown for registered globals, so we
    // can't see it directly — main reports the press as this trigger). Steal that
    // combo for the capturing pad instead of playing the fired clip.
    if (capturingId) {
      const target = capturingId
      if (id === target) {
        // Pressed this pad's own current key — nothing to change; just finish.
        setCapturingId(null)
        setHotkeyError(null)
        return
      }
      const accel = bindings[id]
      if (!accel) return
      void (async () => {
        await window.api.unregisterHotkey(id) // free it from the old owner
        const ok = await window.api.registerHotkey(target, accel)
        if (ok) {
          setBindings((b) => {
            const next = { ...b }
            delete next[id] // old pad reverts to "Set key…"
            next[target] = accel
            return next
          })
          setHotkeyError(null)
        } else {
          await window.api.registerHotkey(id, accel) // restore on failure
          setHotkeyError(`"${accel}" couldn't be bound — try another combo.`)
        }
        setCapturingId(null)
      })()
      return
    }
    const clip = soundboard.clips.find((c) => c.id === id)
    if (clip) onPlayPad(clip)
  }
  useEffect(() => window.api.onHotkeyTrigger((id) => triggerRef.current(id)), [])

  // Active voice as an editable working copy. Switching applies live when
  // running, and is picked up on the next start when stopped (the engine holds
  // the preset either way). Param edits flow to the engine live.
  const [voice, setVoice] = useState<VoicePreset>(() => hydrate(DEFAULT_PRESET))

  const onVoiceChange = (id: string): void => {
    const preset = PRESETS.find((p) => p.id === id) ?? DEFAULT_PRESET
    const next = hydrate(preset)
    setVoice(next)
    setPreset(next)
  }

  const onParamChange = (index: number, key: string, value: number): void => {
    setParam(index, key, value)
    setVoice((v) => ({
      ...v,
      nodes: v.nodes.map((n, i) =>
        i === index ? { ...n, params: { ...n.params, [key]: value } } : n
      )
    }))
  }

  const onResetTuning = (): void => {
    const base = PRESETS.find((p) => p.id === voice.id) ?? DEFAULT_PRESET
    const next = hydrate(base)
    setVoice(next)
    setPreset(next)
  }

  const [inputId, setInputId] = useState('')
  const [outputId, setOutputId] = useState('')
  const [cableId, setCableId] = useState('')
  // Explicit routing on/off. The device picker chooses *where*; this chooses
  // *whether*. Defaults on when VB-CABLE is detected (the common case).
  const [routeEnabled, setRouteEnabled] = useState(false)

  // Whether you hear your own processed voice. Default off — self-monitoring is
  // mostly for testing (constant self-echo while talking is unpleasant); routing
  // and recording are unaffected either way.
  const [hearSelf, setHearSelf] = useState(false)

  // Auto-select VB-CABLE for the routing output once devices resolve, and turn
  // routing on by default, so the common case needs no manual picking.
  const cable = findCableInput(devices.outputs)
  useEffect(() => {
    if (cable && !cableId) {
      setCableId(cable.deviceId)
      setRouteEnabled(true)
    }
  }, [cable, cableId])

  // Apply the routing state to the cable element: live when running, and synced
  // into the engine's ref so the next start picks it up before play().
  useEffect(() => {
    setCableEnabled(routeEnabled)
  }, [routeEnabled, setCableEnabled])

  // Apply the self-monitoring state: live when running, synced into the engine's
  // ref so the next start picks it up before play().
  useEffect(() => {
    setMonitorEnabled(hearSelf)
  }, [hearSelf, setMonitorEnabled])

  // Stopping the pipe disposes every clip player; clear the pad-lit state too.
  useEffect(() => {
    if (!running) setPlaying({})
  }, [running])

  // Stopping monitoring kills the record-mix stream, but MediaRecorder won't
  // notice (its dest track doesn't fire 'ended'), so it would keep "recording"
  // silence with the timer ticking. Finalize the take when the pipe stops so the
  // card resets and the user keeps what they captured.
  useEffect(() => {
    if (!running && recorder.status === 'recording') recorder.stop()
  }, [running, recorder.status, recorder.stop])

  // RMS speech sits low; scale so the meter reads naturally, clamp at 100%.
  const meterPct = Math.min(100, level * 220)

  // Route both outputs to their chosen sinks. Called after every (re)start.
  const applySinks = async (): Promise<void> => {
    await setMonitorSink(outputId || 'default')
    if (cableId) await setCableSink(cableId)
  }

  const onToggle = async (): Promise<void> => {
    if (running) {
      stop()
    } else {
      await start(inputId || undefined)
      await applySinks()
    }
  }

  const onInputChange = async (id: string): Promise<void> => {
    setInputId(id)
    if (running) {
      // Web Audio can't swap a live source's device — restart the pipe.
      stop()
      await start(id || undefined)
      await applySinks()
    }
  }

  const onOutputChange = async (id: string): Promise<void> => {
    setOutputId(id)
    await setMonitorSink(id || 'default') // live, no restart needed
  }

  const onCableChange = async (id: string): Promise<void> => {
    setCableId(id)
    if (id) await setCableSink(id) // live, no restart needed
  }

  // Soundboard: hidden file input drives import; pads play through the engine
  // into both outputs (so others hear clips), enabled only while monitoring.
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const onImportClick = (): void => fileInputRef.current?.click()
  const onFilesChosen = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    if (e.target.files?.length) await soundboard.importFiles(e.target.files)
    e.target.value = '' // let the same file be re-imported later
  }

  const [rechecking, setRechecking] = useState(false)
  const onRecheck = async (): Promise<void> => {
    setRechecking(true)
    await devices.refresh()
    setRechecking(false)
  }

  // App-level keyboard shortcuts (M6) — active only while the Timbre window is
  // focused (the soundboard pads have their own OS-global hotkeys). A stable
  // window listener calls through a ref to the latest handler, so it never
  // re-subscribes or closes over stale state. The command chord is Ctrl+Alt+<key>,
  // chosen to dodge the reserved reload/devtools/menu accelerators.
  const shortcutHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  shortcutHandlerRef.current = (e: KeyboardEvent): void => {
    // Never hijack keys while a pad is capturing a hotkey.
    if (capturingId) return

    if (e.key === '?') {
      e.preventDefault()
      setShowShortcuts((v) => !v)
      return
    }
    if (e.key === 'Escape' && showShortcuts) {
      setShowShortcuts(false)
      return
    }

    if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return
    switch (e.code) {
      case 'KeyM':
        e.preventDefault()
        void onToggle()
        break
      case 'KeyR':
        // Recording requires a running pipe; ignore otherwise.
        if (running) {
          e.preventDefault()
          onRecordToggle()
        }
        break
      case 'KeyS':
        if (running) {
          e.preventDefault()
          stopAllClips()
        }
        break
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => shortcutHandlerRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Onboarding only makes sense once we've actually enumerated devices.
  const showOnboarding = devices.ready && !cable
  const voiceModified = voice.nodes.length > 0 && isPresetModified(voice)
  const recordClockMs =
    recorder.status === 'recording'
      ? recorder.elapsedMs
      : recorder.recording
        ? recorder.recording.durationMs
        : 0

  return (
    <div className="app">
      <header className="brandplate">
        <div className="brand-identity">
          <div className="brand-badge" aria-hidden="true">
            DSP-01
          </div>
          <div className="wordmark">
            <h1>Timbre</h1>
            <p className="tagline">Vocal effects &amp; routing unit</p>
          </div>
        </div>

        <div className="brand-controls">
          <button
            type="button"
            className={`transport-pill ${running ? 'transport-pill--on' : ''}`}
            onClick={onToggle}
            title="Start or stop audio engine (Ctrl+Alt+M)"
          >
            {running ? 'Engine On' : 'Start Engine'}
          </button>

          <div className={`live ${running ? 'live-on' : ''}`}>
            <span className="led" aria-hidden="true" />
            <span className="live-label" role="status">
              {running ? 'Live' : 'Idle'}
            </span>
          </div>

          <div
            className="accent-picker"
            role="radiogroup"
            aria-label="Accent colour"
            onKeyDown={onAccentKey}
          >
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={accent === a.id}
                aria-label={a.label}
                title={`${a.label} accent`}
                tabIndex={accent === a.id ? 0 : -1}
                className={`swatch swatch--${a.id}`}
                onClick={() => setAccent(a.id)}
              />
            ))}
          </div>

          <button
            type="button"
            className="help-btn"
            aria-label="Keyboard shortcuts"
            aria-haspopup="dialog"
            aria-expanded={showShortcuts}
            aria-controls="shortcuts-pop"
            title="Keyboard shortcuts (?)"
            onClick={() => setShowShortcuts((v) => !v)}
          >
            ?
          </button>

          {showShortcuts && (
            <>
              <button
                type="button"
                className="shortcuts-backdrop"
                aria-label="Close keyboard shortcuts"
                onClick={() => setShowShortcuts(false)}
              />
              <div
                id="shortcuts-pop"
                className="shortcuts-pop"
                role="dialog"
                aria-label="Keyboard shortcuts"
              >
                <p className="shortcuts-title">Keyboard shortcuts</p>
                <dl className="shortcuts-list">
                  <div>
                    <dt>
                      <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd>
                    </dt>
                    <dd>Start / stop monitoring</dd>
                  </div>
                  <div>
                    <dt>
                      <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd>
                    </dt>
                    <dd>Record / stop (while monitoring)</dd>
                  </div>
                  <div>
                    <dt>
                      <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd>
                    </dt>
                    <dd>Stop all clips</dd>
                  </div>
                  <div>
                    <dt>
                      <kbd>?</kbd>
                    </dt>
                    <dd>Toggle this list</dd>
                  </div>
                </dl>
                <p className="shortcuts-note">
                  Soundboard pads have their own global hotkeys — set each under its pad;
                  they fire even when another app is focused.
                </p>
              </div>
            </>
          )}
        </div>
      </header>

      <Visualizer
        getFrequencyData={getFrequencyData}
        running={running}
        accent={accent}
        voiceName={voice.name}
        voiceChainLabel={describePresetChain(voice)}
        latencyMs={latencyMs}
        routeEnabled={routeEnabled}
        cableDetected={Boolean(cable)}
        hearSelf={hearSelf}
        isRecording={recorder.status === 'recording'}
      />

      <main className="dashboard bento-grid">
        {/* --- Column 1: Voice Processor & Tuning ---------------------------- */}
        <section className="card panel-card bento-voice">
          <div className="panel-header">
            <h2 className="panel-title" id="voice-label">
              <span className="panel-index">01</span>Voice
            </h2>
            <span className="panel-badge">{PRESETS.length} presets</span>
          </div>

          <div className="panel">
            <div className="field">
              <div className="voice-grid" role="group" aria-labelledby="voice-label">
                {PRESETS.map((p) => {
                  const active = p.id === voice.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`voice-card ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => onVoiceChange(p.id)}
                    >
                      <span className="voice-led" aria-hidden="true" />
                      <span className="voice-icon" aria-hidden="true">
                        {VOICE_ICONS[p.id] ?? DEFAULT_ICON}
                      </span>
                      <span className="voice-name">{p.name}</span>
                      <span className="voice-chain">{describePresetChain(p)}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="tuning-rack">
              <div className="tuning-head">
                <label>Tuning</label>
                {voiceModified && (
                  <button type="button" className="btn-reset" onClick={onResetTuning}>
                    Reset
                  </button>
                )}
              </div>

              {voice.nodes.length > 0 ? (
                voice.nodes.map((node, i) => {
                  const def = EFFECT_REGISTRY[node.type]
                  if (!def) return null
                  return (
                    <div key={i} className="effect-params">
                      {voice.nodes.length > 1 && <p className="param-group">{def.label}</p>}
                      {def.params.map((spec) => {
                        const val = node.params[spec.key]
                        // Filled portion of the track (0–100%), driving the accent
                        // fill behind the thumb via a CSS custom property.
                        const fill = ((val - spec.min) / (spec.max - spec.min)) * 100
                        return (
                          <div key={spec.key} className="param">
                            <div className="param-head">
                              <span className="param-label">{spec.label}</span>
                              <span className="param-val">
                                {val}
                                {spec.unit ? ` ${spec.unit}` : ''}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={spec.min}
                              max={spec.max}
                              step={spec.step}
                              value={val}
                              style={{ '--fill': `${fill}%` } as React.CSSProperties}
                              onChange={(e) =>
                                onParamChange(i, spec.key, parseFloat(e.target.value))
                              }
                            />
                          </div>
                        )
                      })}
                    </div>
                  )
                })
              ) : (
                <div className="tuning-bypass">
                  Direct mic passthrough — select an effect preset above to expose live DSP faders.
                </div>
              )}
            </div>
          </div>
        </section>

        {/* --- Column 2: Soundboard ------------------------------------------ */}
        <section className="card panel-card bento-soundboard">
          <div className="panel-header">
            <h2 className="panel-title" id="soundboard-label">
              <span className="panel-index">02</span>Soundboard
            </h2>
            <div className="board-actions">
              {soundboard.clips.length > 0 && running && (
                <button type="button" className="btn btn-ghost btn-mini" onClick={stopAllClips}>
                  Stop all
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-mini" onClick={onImportClick}>
                Import sounds
              </button>
            </div>
          </div>

          <div className="panel">
            {soundboard.clips.length === 0 ? (
              <div className="empty">
                <span className="empty-icon" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    width="34"
                    height="34"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="3" y="3" width="7" height="7" rx="1.5" />
                    <rect x="14" y="3" width="7" height="7" rx="1.5" />
                    <rect x="3" y="14" width="7" height="7" rx="1.5" />
                    <rect x="14" y="14" width="7" height="7" rx="1.5" />
                  </svg>
                </span>
                <p className="empty-title">No sounds yet</p>
                <p className="empty-text">
                  Use <strong>Import sounds</strong> to load local audio onto the pads. Tap a pad
                  to play it into your monitor and, when routing is on, into other apps.
                </p>
                <button type="button" className="btn btn-ghost btn-mini" onClick={onImportClick}>
                  Import sounds
                </button>
              </div>
            ) : (
              <>
                <div className="field-row soundboard-monitor">
                  <label htmlFor="monitor-clips">Hear clips yourself</label>
                  <label className="switch">
                    <input
                      id="monitor-clips"
                      type="checkbox"
                      checked={monitorClips}
                      onChange={(e) => setMonitorClips(e.target.checked)}
                    />
                    <span className="switch-track" aria-hidden="true" />
                    <span className="switch-label">{monitorClips ? 'On' : 'Off'}</span>
                  </label>
                </div>
                <div className="pad-grid" role="group" aria-labelledby="soundboard-label">
                  {soundboard.clips.map((clip) => {
                    const isPlaying = (playing[clip.id] ?? 0) > 0
                    const accel = bindings[clip.id]
                    const capturing = capturingId === clip.id
                    return (
                      <div key={clip.id} className="pad-wrap">
                        <button
                          type="button"
                          className={`pad ${isPlaying ? 'playing' : ''}`}
                          disabled={!running}
                          title={running ? clip.name : 'Start monitoring to play clips'}
                          onClick={() => onPlayPad(clip)}
                        >
                          <span className="pad-led" aria-hidden="true" />
                          <span className="pad-name">{clip.name}</span>
                          <span className="pad-dur">{fmtClipDuration(clip.buffer.duration)}</span>
                        </button>
                        <button
                          type="button"
                          className="pad-remove"
                          aria-label={`Remove ${clip.name}`}
                          onClick={() => onRemoveClip(clip.id, clip.buffer)}
                        >
                          ✕
                        </button>
                        <div className="pad-key">
                          {capturing ? (
                            <button
                              type="button"
                              className="pad-key-btn capturing"
                              onClick={() => onSetKey(clip.id)}
                            >
                              Press keys… <span className="pad-key-esc">Esc</span>
                            </button>
                          ) : accel ? (
                            <>
                              <button
                                type="button"
                                className="pad-key-btn bound"
                                title="Click to rebind"
                                onClick={() => onSetKey(clip.id)}
                              >
                                {accel}
                              </button>
                              <button
                                type="button"
                                className="pad-key-clear"
                                aria-label={`Clear hotkey for ${clip.name}`}
                                onClick={() => onClearKey(clip.id)}
                              >
                                ✕
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="pad-key-btn"
                              onClick={() => onSetKey(clip.id)}
                            >
                              Set key…
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {soundboard.error && (
              <p className="error" role="alert">
                ⚠ {soundboard.error}
              </p>
            )}
            {hotkeyError && (
              <p className="error" role="alert">
                ⚠ {hotkeyError}
              </p>
            )}
            {soundboard.clips.length > 0 && (
              <p className="hint">
                {running
                  ? 'Hotkeys are global — pads fire even when another app is focused. A bare key (e.g. F8) is captured everywhere while Timbre runs; F-keys are safest, or add Ctrl/Alt to avoid clashing with typing.'
                  : 'Start monitoring to play these clips.'}
              </p>
            )}
          </div>
        </section>

        {/* --- Column 3: Stacked Setup & Record ------------------------------ */}
        <div className="bento-stack">
          <section className="card panel-card bento-setup">
            <div className="panel-header">
              <h2 className="panel-title">
                <span className="panel-index">03</span>Setup &amp; Routing
              </h2>
              {running && <span className="panel-badge panel-badge--live">{latencyMs.toFixed(1)} ms</span>}
            </div>

            <div className="panel">
              <button className={`btn ${running ? 'btn-stop' : 'btn-start'}`} onClick={onToggle}>
                {running ? 'Stop monitoring' : 'Start monitoring'}
              </button>

              <div className="vu-meter">
                <div className="vu-head">
                  <span className="vu-label">Input signal</span>
                  <span className="vu-readout">
                    {running ? `${Math.round(meterPct)}%` : 'OFFLINE'}
                  </span>
                </div>
                <div
                  className="vu-bars"
                  role="meter"
                  aria-label="Input level"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(meterPct)}
                >
                  {Array.from({ length: VU_SEGMENTS }, (_, i) => {
                    const threshold = (i / VU_SEGMENTS) * 100
                    const lit = running && meterPct > threshold
                    const zone =
                      i >= 20 ? 'vu-seg--peak' : i >= 15 ? 'vu-seg--warn' : 'vu-seg--good'
                    return (
                      <span
                        key={i}
                        className={`vu-seg ${zone} ${lit ? 'lit' : ''}`}
                        aria-hidden="true"
                      />
                    )
                  })}
                </div>
              </div>

              <div className="field">
                <label htmlFor="input">Microphone</label>
                <select
                  id="input"
                  value={inputId}
                  onChange={(e) => onInputChange(e.target.value)}
                  disabled={!devices.ready}
                >
                  <option value="">System default</option>
                  {realDevices(devices.inputs).map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <div className="field-row">
                  <label htmlFor="output">Monitor output</label>
                  <label className="switch">
                    <input
                      id="hear-self"
                      type="checkbox"
                      aria-label="Hear yourself"
                      checked={hearSelf}
                      onChange={(e) => setHearSelf(e.target.checked)}
                    />
                    <span className="switch-track" aria-hidden="true" />
                    <span className="switch-label">{hearSelf ? 'Hear' : 'Muted'}</span>
                  </label>
                </div>
                <select
                  id="output"
                  value={outputId}
                  onChange={(e) => onOutputChange(e.target.value)}
                  disabled={!devices.ready}
                >
                  <option value="">System default</option>
                  {realDevices(devices.outputs).map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>

              {cable && (
                <div className="field">
                  <div className="field-row">
                    <label htmlFor="route">Route to apps (Discord/games)</label>
                    <label className="switch">
                      <input
                        id="route"
                        type="checkbox"
                        checked={routeEnabled}
                        onChange={(e) => setRouteEnabled(e.target.checked)}
                        disabled={!devices.ready}
                      />
                      <span className="switch-track" aria-hidden="true" />
                      <span className="switch-label">{routeEnabled ? 'On' : 'Off'}</span>
                    </label>
                  </div>
                  <select
                    id="cable"
                    value={cableId}
                    onChange={(e) => onCableChange(e.target.value)}
                    disabled={!devices.ready || !routeEnabled}
                  >
                    {realDevices(devices.outputs).map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                  <p className="hint">
                    {routeEnabled
                      ? 'VB-CABLE detected. Set Discord’s input to “CABLE Output” to be heard.'
                      : 'Routing is off — your voice is monitored only, not sent to other apps.'}
                  </p>
                </div>
              )}

              <p className="hint">
                {!running
                  ? 'Pick devices, click start, and allow the microphone.'
                  : hearSelf
                    ? 'Speak — you should hear yourself and see the level move. (Headphones avoid feedback.)'
                    : 'Self-monitoring is off — flip “Hear” above to check your voice. It still routes to apps and records.'}
              </p>

              {(error || devices.error) && (
                <p className="error" role="alert">
                  ⚠ {error || devices.error}
                </p>
              )}
            </div>
          </section>

          <section className="card panel-card bento-record">
            <div className="panel-header">
              <h2 className="panel-title">
                <span className="panel-index">04</span>Record
              </h2>
              <span
                className={`panel-badge ${
                  recorder.status === 'recording'
                    ? 'panel-badge--rec'
                    : running
                      ? 'panel-badge--live'
                      : ''
                }`}
              >
                {recorder.status === 'recording' ? 'REC ●' : running ? 'READY' : 'STANDBY'}
              </span>
            </div>

            <div className="panel">
              <div className="record-console" aria-hidden="true">
                <div className="record-console-left">
                  <span
                    className={`record-dot ${recorder.status === 'recording' ? 'active' : ''}`}
                  />
                  <span className="record-mix-label">POST-FX VOICE + SOUNDBOARD MIX</span>
                </div>
                <span className="record-clock">{fmtClock(recordClockMs)}</span>
              </div>

              <button
                className={`btn ${recorder.status === 'recording' ? 'btn-stop' : 'btn-start'}`}
                onClick={onRecordToggle}
                disabled={!running}
              >
                {recorder.status === 'recording' ? '■ Stop recording' : '● Record'}
              </button>

              {/* Screen-reader status announces discrete transitions; the visible
                  timer below is hidden from it so the ticking clock isn't read out. */}
              <span className="sr-only" role="status">
                {recorder.status === 'recording'
                  ? 'Recording in progress'
                  : recorder.recording
                    ? 'Recording ready to preview and save'
                    : ''}
              </span>

              {recorder.status === 'recording' && (
                <p className="stat record-elapsed" aria-hidden="true">
                  <span className="record-dot active" />
                  Recording… {fmtClock(recorder.elapsedMs)}
                </p>
              )}

              {recorder.recording && recorder.status !== 'recording' && (
                <div className="record-result">
                  <audio className="record-preview" src={recorder.recording.url} controls />
                  <div className="record-actions">
                    <button className="btn btn-start" onClick={onSaveRecording}>
                      Save…
                    </button>
                    <button className="btn btn-ghost" onClick={recorder.clear}>
                      Discard
                    </button>
                  </div>
                  <p className="stat">
                    {fmtClock(recorder.recording.durationMs)} ·{' '}
                    {(recorder.recording.blob.size / 1024).toFixed(0)} KB
                  </p>
                </div>
              )}

              {recorder.error && (
                <p className="error" role="alert">
                  ⚠ {recorder.error}
                </p>
              )}

              <p className="hint">
                {running
                  ? 'Captures your processed voice plus any soundboard clips — the same mix others hear — then saves it as a WebM file.'
                  : 'Start monitoring to record your processed voice.'}
              </p>
            </div>
          </section>
        </div>
      </main>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        multiple
        hidden
        onChange={onFilesChosen}
      />

      {showOnboarding && (
        <section className="card onboarding">
          <div className="onboarding-head">
            <span className="panel-badge">ROUTING MODULE</span>
            <h2 className="onboarding-title">Route into Discord &amp; games</h2>
          </div>
          <p className="onboarding-body">
            To send your voice into other apps, install the free{' '}
            <strong>VB-CABLE</strong> virtual audio device. The app routes your processed voice
            into it; set the other app’s microphone to <strong>“CABLE Output”</strong> to be heard.
          </p>
          <ol className="onboarding-steps">
            <li>Download &amp; install VB-CABLE, then reboot if prompted.</li>
            <li>
              Come back and click <strong>Re-check</strong>.
            </li>
            <li>Back in Timbre, routing turns on with “CABLE Input” selected automatically.</li>
          </ol>
          <div className="onboarding-actions">
            <a
              className="btn btn-start"
              href="https://vb-audio.com/Cable/"
              target="_blank"
              rel="noreferrer"
            >
              Get VB-CABLE
            </a>
            <button className="btn btn-ghost" onClick={onRecheck} disabled={rechecking}>
              {rechecking ? 'Checking…' : 'Re-check'}
            </button>
          </div>
          <p className="hint">Monitoring works without VB-CABLE — this is only for routing.</p>
        </section>
      )}

      {/* Dual output: each <audio> is routed by setSinkId to its own device —
          monitor (you hear yourself) and cable (Discord/games hear you). */}
      <audio ref={monitorElRef} hidden />
      <audio ref={cableElRef} hidden />
    </div>
  )
}

export default App
