import { useCallback, useEffect, useRef, useState } from 'react'

// M5 — record & export. Captures the engine's post-effects voice + soundboard
// mix (the `recordDest` stream) with MediaRecorder, into a WebM/Opus blob.
//
// The stream only exists while the engine runs, so the hook is handed a getter
// rather than the stream itself; recording resolves the current stream at start.
// Saving the blob to disk is the caller's job (window.api.saveRecording) — this
// hook owns capture + state only.

const MIME = 'audio/webm;codecs=opus'

export interface Recording {
  blob: Blob
  /** Object URL for previewing in an <audio> element; revoked on clear/replace. */
  url: string
  /** Duration of the capture in milliseconds. */
  durationMs: number
}

export type RecorderStatus = 'idle' | 'recording'

export function useRecorder(getStream: () => MediaStream | null) {
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  // Keep the latest recording in a ref too, so clear()/unmount can revoke its
  // object URL without depending on the render cycle.
  const recordingRef = useRef<Recording | null>(null)

  const [status, setStatus] = useState<RecorderStatus>('idle')
  const [elapsedMs, setElapsedMs] = useState(0)
  const [recording, setRecording] = useState<Recording | null>(null)
  const [error, setError] = useState<string | null>(null)

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // Replace the held recording, revoking the previous URL to avoid a leak.
  const setLatest = useCallback((next: Recording | null) => {
    const prev = recordingRef.current
    if (prev) URL.revokeObjectURL(prev.url)
    recordingRef.current = next
    setRecording(next)
  }, [])

  const start = useCallback(() => {
    if (recorderRef.current) return // already recording
    setError(null)

    const stream = getStream()
    if (!stream) {
      setError('Start monitoring before recording.')
      return
    }

    let rec: MediaRecorder
    try {
      rec = new MediaRecorder(stream, { mimeType: MIME })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    }

    chunksRef.current = []
    rec.ondataavailable = (e): void => {
      if (e.data.size > 0) chunksRef.current.push(e.data)
    }
    rec.onstop = (): void => {
      const durationMs = performance.now() - startedAtRef.current
      const blob = new Blob(chunksRef.current, { type: MIME })
      chunksRef.current = []
      recorderRef.current = null
      stopTimer()
      setStatus('idle')
      if (blob.size > 0) {
        setLatest({ blob, url: URL.createObjectURL(blob), durationMs })
      }
    }

    recorderRef.current = rec
    startedAtRef.current = performance.now()
    setElapsedMs(0)
    rec.start()
    setStatus('recording')

    timerRef.current = window.setInterval(() => {
      setElapsedMs(performance.now() - startedAtRef.current)
    }, 100)
  }, [getStream, setLatest, stopTimer])

  const stop = useCallback(() => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') rec.stop() // onstop builds the blob
  }, [])

  /** Discard the held recording (after saving, or to redo). */
  const clear = useCallback(() => setLatest(null), [setLatest])

  // Stop a live recording and drop its URL on unmount.
  useEffect(() => {
    return () => {
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') rec.stop()
      stopTimer()
      if (recordingRef.current) URL.revokeObjectURL(recordingRef.current.url)
    }
  }, [stopTimer])

  return { status, elapsedMs, recording, error, start, stop, clear }
}
