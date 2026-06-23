import { useEffect, useState } from 'react'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAudioDevices, type DeviceInfo } from './hooks/useAudioDevices'
import {
  PRESETS,
  DEFAULT_PRESET,
  EFFECT_REGISTRY,
  withDefaults,
  type VoicePreset
} from './audio/effects'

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
    monitorElRef,
    cableElRef
  } = useAudioEngine()
  const devices = useAudioDevices()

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
      <header className="header">
        <h1>Voice Changer</h1>
        <p className="tagline">M2 — effects: pick a voice, monitor + route to apps</p>
      </header>

      <section className="card">
        <div className="field">
          <label htmlFor="voice">Voice</label>
          <select id="voice" value={voice.id} onChange={(e) => onVoiceChange(e.target.value)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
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
                        onChange={(e) => onParamChange(i, spec.key, parseFloat(e.target.value))}
                      />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        )}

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

        {running && <p className="stat">Reported monitor latency: {latencyMs.toFixed(1)} ms</p>}
        {(error || devices.error) && <p className="error">⚠ {error || devices.error}</p>}
      </section>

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
