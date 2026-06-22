import { useCallback, useEffect, useState } from 'react'

export interface DeviceInfo {
  deviceId: string
  label: string
}

export interface AudioDevices {
  inputs: DeviceInfo[]
  outputs: DeviceInfo[]
  ready: boolean
  error: string | null
  refresh: () => Promise<void>
}

/**
 * Enumerates audio input/output devices. Device labels come back blank until
 * microphone permission is granted, so this probes getUserMedia first (then
 * immediately releases it) before calling enumerateDevices(). Refreshes when
 * the OS reports a devicechange (e.g. headphones plugged in).
 */
export function useAudioDevices(): AudioDevices {
  const [inputs, setInputs] = useState<DeviceInfo[]>([])
  const [outputs, setOutputs] = useState<DeviceInfo[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const enumerate = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices()
    const toInfo = (d: MediaDeviceInfo): DeviceInfo => ({
      deviceId: d.deviceId,
      label: d.label || 'Unknown device'
    })
    setInputs(all.filter((d) => d.kind === 'audioinput').map(toInfo))
    setOutputs(all.filter((d) => d.kind === 'audiooutput').map(toInfo))
  }, [])

  const refresh = useCallback(async () => {
    setError(null)
    try {
      // Probe for permission so device labels are populated, then release it.
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true })
      probe.getTracks().forEach((t) => t.stop())
      await enumerate()
      setReady(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [enumerate])

  useEffect(() => {
    void refresh()
    const onChange = (): void => void enumerate()
    navigator.mediaDevices.addEventListener('devicechange', onChange)
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange)
  }, [refresh, enumerate])

  return { inputs, outputs, ready, error, refresh }
}
