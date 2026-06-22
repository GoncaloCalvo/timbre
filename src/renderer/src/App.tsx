import { useState } from 'react'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAudioDevices, type DeviceInfo } from './hooks/useAudioDevices'

// Windows exposes pseudo-devices ('default'/'communications') alongside the
// real ones; hide them and offer a single explicit "System default" instead.
const realDevices = (list: DeviceInfo[]): DeviceInfo[] =>
  list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')

function App(): React.JSX.Element {
  const { running, level, latencyMs, error, start, stop, setMonitorSink, monitorElRef } =
    useAudioEngine()
  const devices = useAudioDevices()

  const [inputId, setInputId] = useState('')
  const [outputId, setOutputId] = useState('')

  // RMS speech sits low; scale so the meter reads naturally, clamp at 100%.
  const meterPct = Math.min(100, level * 220)

  const onToggle = async (): Promise<void> => {
    if (running) {
      stop()
    } else {
      await start(inputId || undefined)
      await setMonitorSink(outputId || 'default')
    }
  }

  const onInputChange = async (id: string): Promise<void> => {
    setInputId(id)
    if (running) {
      // Web Audio can't swap a live source's device — restart the pipe.
      stop()
      await start(id || undefined)
      await setMonitorSink(outputId || 'default')
    }
  }

  const onOutputChange = async (id: string): Promise<void> => {
    setOutputId(id)
    await setMonitorSink(id || 'default') // live, no restart needed
  }

  return (
    <div className="app">
      <header className="header">
        <h1>Voice Changer</h1>
        <p className="tagline">M0 — mic passthrough to monitor</p>
      </header>

      <section className="card">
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

      {/* Monitor output element; setSinkId routes it to the chosen device. */}
      <audio ref={monitorElRef} hidden />
    </div>
  )
}

export default App
