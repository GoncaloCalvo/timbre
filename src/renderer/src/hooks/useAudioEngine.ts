import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioEngine } from '../audio/AudioEngine'

/**
 * React binding for the AudioEngine: owns the engine instance and the monitor
 * <audio> element, drives a level meter via requestAnimationFrame, and exposes
 * start/stop. The component renders <audio ref={monitorElRef} />.
 */
export function useAudioEngine() {
  const engineRef = useRef<AudioEngine | null>(null)
  const monitorElRef = useRef<HTMLAudioElement | null>(null)
  const rafRef = useRef<number | null>(null)

  const [running, setRunning] = useState(false)
  const [level, setLevel] = useState(0)
  const [latencyMs, setLatencyMs] = useState(0)
  const [error, setError] = useState<string | null>(null)

  if (!engineRef.current) engineRef.current = new AudioEngine()

  const tick = useCallback(() => {
    const engine = engineRef.current
    if (engine) setLevel(engine.getLevel())
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  const start = useCallback(
    async (inputDeviceId?: string) => {
      setError(null)
      try {
        const engine = engineRef.current!
        await engine.start(inputDeviceId)

        const el = monitorElRef.current
        if (el) {
          el.srcObject = engine.monitorStream
          await el.play()
        }

        setLatencyMs(engine.latencyMs)
        setRunning(true)
        rafRef.current = requestAnimationFrame(tick)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    },
    [tick]
  )

  /** Route the monitor element to a chosen output device (live, no restart). */
  const setMonitorSink = useCallback(async (deviceId: string) => {
    const el = monitorElRef.current
    if (el && typeof el.setSinkId === 'function') {
      try {
        await el.setSinkId(deviceId)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    }
  }, [])

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = null

    const el = monitorElRef.current
    if (el) el.srcObject = null

    engineRef.current?.stop()
    setRunning(false)
    setLevel(0)
  }, [])

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      engineRef.current?.stop()
    }
  }, [])

  return { running, level, latencyMs, error, start, stop, setMonitorSink, monitorElRef }
}
