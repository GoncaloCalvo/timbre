import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioEngine } from '../audio/AudioEngine'
import type { VoicePreset } from '../audio/effects'

/**
 * React binding for the AudioEngine: owns the engine instance and the monitor
 * <audio> element, drives a level meter via requestAnimationFrame, and exposes
 * start/stop. The component renders <audio ref={monitorElRef} />.
 */
export function useAudioEngine() {
  const engineRef = useRef<AudioEngine | null>(null)
  const monitorElRef = useRef<HTMLAudioElement | null>(null)
  const cableElRef = useRef<HTMLAudioElement | null>(null)
  const rafRef = useRef<number | null>(null)
  // Whether routing is enabled. The cable element always plays; we gate it by
  // muting so "off" emits silence to its sink instead of leaking to default.
  const cableEnabledRef = useRef(false)
  // Whether the user hears their own processed voice. Default off — self-
  // monitoring is mostly for testing, and hearing yourself with latency while
  // talking in Discord is unpleasant. Muting the monitor element silences local
  // playback only; the routing cable and the recording mix are untouched.
  const monitorEnabledRef = useRef(false)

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

        const monitorEl = monitorElRef.current
        if (monitorEl) {
          monitorEl.srcObject = engine.monitorStream
          // Apply the self-monitoring state before play() so a fresh start
          // doesn't briefly play the monitor when "Hear yourself" is off.
          monitorEl.muted = !monitorEnabledRef.current
          await monitorEl.play()
        }

        const cableEl = cableElRef.current
        if (cableEl) {
          cableEl.srcObject = engine.cableStream
          // Honour the current routing state immediately so a fresh start never
          // leaks the cable signal to the default sink before sinks are applied.
          cableEl.muted = !cableEnabledRef.current
          await cableEl.play()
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

  // setSinkId is HTMLMediaElement-only; route each <audio> element live, no
  // restart. Shared by the monitor and cable outputs.
  const setSink = useCallback(
    async (el: HTMLAudioElement | null, deviceId: string): Promise<void> => {
      if (el && typeof el.setSinkId === 'function') {
        try {
          await el.setSinkId(deviceId)
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e))
        }
      }
    },
    []
  )

  /** Route the monitor element (you hear yourself) to a chosen output device. */
  const setMonitorSink = useCallback(
    (deviceId: string) => setSink(monitorElRef.current, deviceId),
    [setSink]
  )

  /** Route the cable element (Discord/games hear you) to a chosen output device. */
  const setCableSink = useCallback(
    (deviceId: string) => setSink(cableElRef.current, deviceId),
    [setSink]
  )

  // Enable/disable routing without restarting the pipe: the cable element keeps
  // playing, but muting it emits silence to its sink. Tracked in a ref so a
  // (re)start picks up the current state before play().
  const setCableEnabled = useCallback((enabled: boolean) => {
    cableEnabledRef.current = enabled
    const el = cableElRef.current
    if (el) el.muted = !enabled
  }, [])

  // Toggle self-monitoring (hearing yourself) live: mute/unmute the monitor
  // element. Tracked in a ref so a (re)start applies the current state.
  const setMonitorEnabled = useCallback((enabled: boolean) => {
    monitorEnabledRef.current = enabled
    const el = monitorElRef.current
    if (el) el.muted = !enabled
  }, [])

  /** Switch the active voice; takes effect live when running. */
  const setPreset = useCallback((preset: VoicePreset) => {
    engineRef.current?.setPreset(preset)
  }, [])

  /** Live-tune one param of the effect at `index` in the active voice. */
  const setParam = useCallback((index: number, key: string, value: number) => {
    engineRef.current?.setParam(index, key, value)
  }, [])

  /** The live post-effects voice + soundboard mix stream, for recording (M5).
   *  Stable identity; resolves the current stream (null until started). */
  const getRecordStream = useCallback(() => engineRef.current?.recordStream ?? null, [])

  /** Fill `target` with the current post-effects spectrum for the visualizer (M6).
   *  Stable identity (the Visualizer owns its own RAF loop and reads each frame);
   *  returns false when not running so it can render an idle state. */
  const getFrequencyData = useCallback(
    (target: Uint8Array<ArrayBuffer>) => engineRef.current?.getFrequencyData(target) ?? false,
    []
  )

  /** Play a decoded soundboard clip into both outputs; returns a stop() handle. */
  const playClip = useCallback(
    (buffer: AudioBuffer, opts?: { toMonitor?: boolean; onEnded?: () => void }) =>
      engineRef.current?.playClip(buffer, opts) ?? (() => {}),
    []
  )

  /** Stop every in-flight player of one clip's buffer. */
  const stopClip = useCallback((buffer: AudioBuffer) => {
    engineRef.current?.stopClip(buffer)
  }, [])

  /** Stop every in-flight soundboard clip. */
  const stopAllClips = useCallback(() => {
    engineRef.current?.stopAllClips()
  }, [])

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = null

    if (monitorElRef.current) monitorElRef.current.srcObject = null
    if (cableElRef.current) cableElRef.current.srcObject = null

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

  return {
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
  }
}
