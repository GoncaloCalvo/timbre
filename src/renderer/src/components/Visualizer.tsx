import { useEffect, useRef } from 'react'

// The vizAnalyser uses fftSize 2048, so frequencyBinCount = 1024. Keep this in
// sync with AudioEngine if that changes.
const BIN_COUNT = 1024
const BARS = 48

type Props = {
  /** Fills `target` with the post-effects byte spectrum; false when not running. */
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => boolean
  running: boolean
  /** Active accent colorway id. Changing it re-reads the palette tokens so the
   *  canvas (which can't use CSS vars directly) re-tints with the rest of the UI. */
  accent: string
}

/**
 * Spectrum-bar visualizer for the processed output (voice + soundboard mix).
 *
 * It owns its own requestAnimationFrame loop and draws straight to a canvas, so
 * the 60 fps updates never touch React state. `running` is mirrored into a ref
 * so the long-lived loop sees the latest value without re-subscribing.
 */
export function Visualizer({ getFrequencyData, running, accent }: Props): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const runningRef = useRef(running)
  runningRef.current = running

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // Pull the palette from the design tokens so the canvas stays on-theme.
    const css = getComputedStyle(canvas)
    const amber = css.getPropertyValue('--amber').trim() || '#f4a93c'
    const amberDeep = css.getPropertyValue('--amber-deep').trim() || '#c9781e'
    const idle = css.getPropertyValue('--hairline').trim() || '#2a4039'

    const freq = new Uint8Array(BIN_COUNT)
    // Persisted bar heights (0..1) so bars rise fast but fall gently.
    const heights = new Float32Array(BARS)

    // Log-spaced bin bands: voice energy clusters in the low end, so a linear
    // split would waste most bars on near-silent highs. Each bar covers an
    // exponential slice from ~low bins up to ~12 kHz (above that is mostly air).
    const minBin = 1
    const maxBin = 560
    const edges: number[] = []
    for (let i = 0; i <= BARS; i++) {
      edges.push(Math.round(minBin * Math.pow(maxBin / minBin, i / BARS)))
    }

    let dpr = 1
    const resize = (): void => {
      dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    let raf = 0
    const draw = (): void => {
      raf = requestAnimationFrame(draw)
      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)

      const live = runningRef.current && getFrequencyData(freq)

      const gap = Math.max(1, Math.round(2 * dpr))
      const barW = (w - gap * (BARS - 1)) / BARS

      for (let i = 0; i < BARS; i++) {
        let target = 0
        if (live) {
          const lo = edges[i]
          const hi = Math.max(lo + 1, edges[i + 1])
          let sum = 0
          for (let b = lo; b < hi; b++) sum += freq[b]
          // Slight lift so quiet speech still paints visible bars.
          target = Math.min(1, sum / (hi - lo) / 255 + 0.02)
        }

        const cur = heights[i]
        heights[i] = target > cur ? target : cur + (target - cur) * 0.16

        const barH = Math.max(dpr, heights[i] * h)
        const x = i * (barW + gap)
        const y = h - barH

        if (live) {
          const grad = ctx.createLinearGradient(0, h, 0, y)
          grad.addColorStop(0, amberDeep)
          grad.addColorStop(1, amber)
          ctx.fillStyle = grad
          ctx.shadowColor = amber
          ctx.shadowBlur = 6 * dpr
        } else {
          // Dormant: a low, dim baseline row — no glow.
          ctx.fillStyle = idle
          ctx.shadowBlur = 0
        }
        ctx.fillRect(x, y, barW, barH)
      }
      ctx.shadowBlur = 0
    }
    draw()

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
    // `accent` is in deps so the effect re-reads the palette tokens when the
    // colorway changes (the attribute is already on <html> by then).
  }, [getFrequencyData, accent])

  return (
    <div className="display">
      <div className="display-well">
        <canvas ref={canvasRef} className="display-canvas" aria-hidden="true" />
      </div>
    </div>
  )
}
