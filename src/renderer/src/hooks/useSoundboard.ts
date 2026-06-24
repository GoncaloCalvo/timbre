import { useCallback, useRef, useState } from 'react'

/** One imported soundboard clip: a decoded buffer plus display metadata. */
export interface Clip {
  id: string
  name: string
  buffer: AudioBuffer
}

// Strip the extension for a tidy pad label ("airhorn.wav" -> "airhorn").
const labelFromFile = (name: string): string => name.replace(/\.[^.]+$/, '')

/**
 * Owns the imported soundboard clips. Decoding uses its own AudioContext so
 * imports work before the mic pipe is started (the engine's context only exists
 * while running). Clips are kept as decoded AudioBuffers in memory — fully local,
 * no files written. Playback is the engine's job (it owns the output routing);
 * this hook only produces the buffers.
 */
export function useSoundboard() {
  const [clips, setClips] = useState<Clip[]>([])
  const [error, setError] = useState<string | null>(null)
  // Lazily-created, long-lived context used only to decodeAudioData. Same system
  // sample rate as the engine's context, so buffers play without resampling.
  const decodeCtxRef = useRef<AudioContext | null>(null)

  const decodeCtx = (): AudioContext => {
    if (!decodeCtxRef.current) decodeCtxRef.current = new AudioContext()
    return decodeCtxRef.current
  }

  const importFiles = useCallback(async (files: FileList | File[]): Promise<void> => {
    setError(null)
    const ctx = decodeCtx()
    const added: Clip[] = []
    for (const file of Array.from(files)) {
      try {
        const data = await file.arrayBuffer()
        // decodeAudioData detaches the buffer; slice() hands it a private copy.
        const buffer = await ctx.decodeAudioData(data.slice(0))
        added.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: labelFromFile(file.name),
          buffer
        })
      } catch {
        setError(`Couldn't decode "${file.name}" — unsupported or corrupt audio.`)
      }
    }
    if (added.length) setClips((prev) => [...prev, ...added])
  }, [])

  const removeClip = useCallback((id: string): void => {
    setClips((prev) => prev.filter((c) => c.id !== id))
  }, [])

  return { clips, error, importFiles, removeClip }
}
