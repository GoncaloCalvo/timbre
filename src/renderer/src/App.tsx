import { useEffect, useRef, useState } from 'react'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAudioDevices, type DeviceInfo } from './hooks/useAudioDevices'
import { useSoundboard } from './hooks/useSoundboard'
import { useRecorder } from './hooks/useRecorder'
import {
  PRESETS,
  DEFAULT_PRESET,
  EFFECT_REGISTRY,
  withDefaults,
  type VoicePreset
} from './audio/effects'

// Monoline glyphs for the voice cards. UI-only (the engine/preset data stay
// untouched); they inherit the card's colour via currentColor, so they tint to
// amber on the active card. Keyed by preset id with a generic waveform fallback,
// so new voices render without needing a bespoke icon.
const Glyph = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
  <svg
    viewBox="0 0 24 24"
    width="26"
    height="26"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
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
  )
}

const DEFAULT_ICON = (
  <Glyph>
    <path d="M3 12h3l2-5 3 10 2-7 2 4h6" />
  </Glyph>
)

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
    setPreset,
    setParam,
    playClip,
    stopClip,
    stopAllClips,
    getRecordStream,
    monitorElRef,
    cableElRef
  } = useAudioEngine()
  const devices = useAudioDevices()
  const soundboard = useSoundboard()
  const recorder = useRecorder(getRecordStream)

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

  // While a pad is capturing, the next valid combo registers it globally. Esc
  // cancels. Capture runs at the window level so focus on the pad isn't required.
  useEffect(() => {
    if (!capturingId) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      if (e.key === 'Escape') {
        setCapturingId(null)
        return
      }
      const accel = toAccelerator(e)
      if (!accel) return // wait for a modifier + key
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

  const [inputId, setInputId] = useState('')
  const [outputId, setOutputId] = useState('')
  const [cableId, setCableId] = useState('')
  // Explicit routing on/off. The device picker chooses *where*; this chooses
  // *whether*. Defaults on when VB-CABLE is detected (the common case).
  const [routeEnabled, setRouteEnabled] = useState(false)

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

  // Onboarding only makes sense once we've actually enumerated devices.
  const showOnboarding = devices.ready && !cable

  return (
    <div className="app">
      <header className="brandplate">
        <div className="wordmark">
          <h1>Timbre</h1>
          <p className="tagline">Vocal effects unit</p>
        </div>
        <div className={`live ${running ? 'live-on' : ''}`}>
          <span className="led" aria-hidden="true" />
          <span className="live-label">{running ? 'Live' : 'Idle'}</span>
        </div>
      </header>

      <div className="dashboard">
        {/* --- Voice ----------------------------------------------------------- */}
        <section className="card panel-card">
          <h2 className="panel-title" id="voice-label">
            Voice
          </h2>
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
                    </button>
                  )
                })}
              </div>
            </div>

            {voice.nodes.length > 0 && (
              <div className="field">
                <label>Tuning</label>
                {voice.nodes.map((node, i) => {
                  const def = EFFECT_REGISTRY[node.type]
                  if (!def) return null
                  return (
                    <div key={i} className="effect-params">
                      {voice.nodes.length > 1 && <p className="param-group">{def.label}</p>}
                      {def.params.map((spec) => (
                        <div key={spec.key} className="param">
                          <div className="param-head">
                            <span className="param-label">{spec.label}</span>
                            <span className="param-val">
                              {node.params[spec.key]}
                              {spec.unit ? ` ${spec.unit}` : ''}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={spec.min}
                            max={spec.max}
                            step={spec.step}
                            value={node.params[spec.key]}
                            onChange={(e) =>
                              onParamChange(i, spec.key, parseFloat(e.target.value))
                            }
                          />
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>

        {/* --- Soundboard ------------------------------------------------------ */}
        <section className="card panel-card">
          <h2 className="panel-title" id="soundboard-label">
            Soundboard
          </h2>
          <div className="panel">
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

          {soundboard.clips.length === 0 ? (
            <p className="hint">
              Import local audio files to fill the pads. Tap a pad to play it into your
              monitor and (when routing is on) into other apps.
            </p>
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

            {soundboard.error && <p className="error">⚠ {soundboard.error}</p>}
            {hotkeyError && <p className="error">⚠ {hotkeyError}</p>}
            {soundboard.clips.length > 0 && (
              <p className="hint">
                {running
                  ? 'Hotkeys are global — pads fire even when another app is focused. A bare key (e.g. F8) is captured everywhere while Timbre runs; F-keys are safest, or add Ctrl/Alt to avoid clashing with typing.'
                  : 'Start monitoring to play these clips.'}
              </p>
            )}
          </div>
        </section>

        {/* --- Setup ----------------------------------------------------------- */}
        <section className="card panel-card">
          <h2 className="panel-title">Setup</h2>
          <div className="panel">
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
              <label htmlFor="output">Monitor output</label>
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

            <button className={`btn ${running ? 'btn-stop' : 'btn-start'}`} onClick={onToggle}>
              {running ? 'Stop monitoring' : 'Start monitoring'}
            </button>

            <div
              className="meter"
              role="meter"
              aria-label="input level"
              aria-valuenow={Math.round(meterPct)}
            >
              <div className="meter-fill" style={{ width: `${meterPct}%` }} />
            </div>

            <p className="hint">
              {running
                ? 'Speak — you should hear yourself and see the level move. (Headphones avoid feedback.)'
                : 'Pick devices, click start, and allow the microphone.'}
            </p>

            {running && (
              <p className="stat">Reported monitor latency: {latencyMs.toFixed(1)} ms</p>
            )}
            {(error || devices.error) && <p className="error">⚠ {error || devices.error}</p>}
          </div>
        </section>

        {/* --- Record ---------------------------------------------------------- */}
        <section className="card panel-card">
          <h2 className="panel-title">Record</h2>
          <div className="panel">
            <button
              className={`btn ${recorder.status === 'recording' ? 'btn-stop' : 'btn-start'}`}
              onClick={onRecordToggle}
              disabled={!running}
            >
              {recorder.status === 'recording' ? '■ Stop recording' : '● Record'}
            </button>

            {recorder.status === 'recording' && (
              <p className="stat record-elapsed">
                <span className="record-dot" aria-hidden="true" />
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

            {recorder.error && <p className="error">⚠ {recorder.error}</p>}

            <p className="hint">
              {running
                ? 'Captures your processed voice plus any soundboard clips — the same mix others hear — then saves it as a WebM file.'
                : 'Start monitoring to record your processed voice.'}
            </p>
          </div>
        </section>
      </div>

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
          <h2 className="onboarding-title">Route into Discord &amp; games</h2>
          <p className="onboarding-body">
            To send your voice into other apps, install the free{' '}
            <strong>VB-CABLE</strong> virtual audio device. The app routes your
            processed voice into it; set the other app’s microphone to{' '}
            <strong>“CABLE Output”</strong> to be heard.
          </p>
          <ol className="onboarding-steps">
            <li>Download &amp; install VB-CABLE, then reboot if prompted.</li>
            <li>Come back and click <strong>Re-check</strong>.</li>
            <li>Pick “CABLE Input” under “Send to”, and you’re routed.</li>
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
