import { useEffect, useRef } from 'react'

// The vizAnalyser uses fftSize 2048, so frequencyBinCount = 1024. Keep this in
// sync with AudioEngine if that changes.
const BIN_COUNT = 1024
const BARS = 64

type Props = {
  /** Fills `target` with the post-effects byte spectrum; false when not running. */
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => boolean
  running: boolean
  /** Active accent colorway id. Changing it re-reads the palette tokens so the
   *  canvas (which can't use CSS vars directly) re-tints with the rest of the UI. */
  accent: string
  voiceName?: string
  voiceChainLabel?: string
  latencyMs?: number
  routeEnabled?: boolean
  cableDetected?: boolean
  hearSelf?: boolean
  isRecording?: boolean
}

/**
 * Spectrum-bar HUD visualizer for the processed output (voice + soundboard mix).
 *
 * It owns its own requestAnimationFrame loop and draws straight to a canvas, so
 * the 60 fps updates never touch React state. `running` is mirrored into a ref
 * so the long-lived loop sees the latest value without re-subscribing.
 */
export function Visualizer({
  getFrequencyData,
  running,
  accent,
  voiceName = 'None (raw)',
  voiceChainLabel = 'RAW BYPASS',
  latencyMs = 0,
  routeEnabled = false,
  cableDetected = false,
  hearSelf = false,
  isRecording = false
}: Props): React.JSX.Element {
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
    const amber = css.getPropertyValue('--amber').trim() || '#f5a623'
    const amberDeep = css.getPropertyValue('--amber-deep').trim() || '#b97410'
    const idle = css.getPropertyValue('--hairline').trim() || '#222634'

    const freq = new Uint8Array(BIN_COUNT)
    // Persisted bar heights and peak-hold caps (0..1) so bars rise fast, fall
    // gently, and leave a floating peak cap that decays smoothly.
    const heights = new Float32Array(BARS)
    const peaks = new Float32Array(BARS)
    const peakHold = new Uint16Array(BARS)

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

      // Subtle studio graticule grid lines behind the spectrum bars.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)'
      ctx.lineWidth = Math.max(1, dpr * 0.75)
      ctx.beginPath()
      for (const frac of [0.25, 0.5, 0.75]) {
        const gy = Math.round(h * frac) + 0.5
        ctx.moveTo(0, gy)
        ctx.lineTo(w, gy)
      }

      const live = runningRef.current && getFrequencyData(freq)

      const gap = Math.max(1, Math.round(2 * dpr))
      const barW = (w - gap * (BARS - 1)) / BARS

      for (let i = 8; i < BARS; i += 8) {
        const gx = Math.round(i * (barW + gap) - gap * 0.5) + 0.5
        ctx.moveTo(gx, 0)
        ctx.lineTo(gx, h)
      }
      ctx.stroke()

      const capH = Math.max(1, Math.round(2 * dpr))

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
        heights[i] = target > cur ? target : cur + (target - cur) * 0.18

        if (live) {
          if (heights[i] >= peaks[i]) {
            peaks[i] = heights[i]
            peakHold[i] = 18
          } else if (peakHold[i] > 0) {
            peakHold[i]--
          } else {
            peaks[i] = Math.max(heights[i], peaks[i] - 0.012)
          }
        } else {
          peaks[i] = 0
          peakHold[i] = 0
        }

        const x = i * (barW + gap)

        if (live) {
          const barH = Math.max(dpr, heights[i] * h)
          const y = h - barH
          const grad = ctx.createLinearGradient(0, h, 0, y)
          grad.addColorStop(0, amberDeep)
          grad.addColorStop(1, amber)
          ctx.fillStyle = grad
          ctx.shadowColor = amber
          ctx.shadowBlur = 5 * dpr
          ctx.fillRect(x, y, barW, barH)

          if (peaks[i] > 0.03) {
            const peakY = Math.max(0, h - peaks[i] * h - capH)
            ctx.shadowBlur = 0
            ctx.fillStyle = amber
            ctx.fillRect(x, peakY, barW, capH)
          }
        } else {
          // Dormant: uniform standby baseline ticks across the bottom.
          ctx.fillStyle = idle
          ctx.shadowBlur = 0
          ctx.fillRect(x, h - capH, barW, capH)
        }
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

  const routeLabel = !cableDetected
    ? 'VB-CABLE MISSING'
    : routeEnabled
      ? 'ROUTE: VB-CABLE'
      : 'ROUTE: BYPASS'
  const routeActive = running && cableDetected && routeEnabled

  return (
    <div className="display">
      <div className="display-well">
        <div className="display-hud-top" aria-hidden="true">
          <div className="hud-meta">
            <span className="hud-tag">SPECTRUM // POST-FX MIX</span>
            <span className="hud-voice">VOICE: {voiceName}</span>
            <span className="hud-chain">{voiceChainLabel}</span>
          </div>
          <div className="hud-pills">
            {isRecording && <span className="hud-pill hud-pill--rec">● REC</span>}
            <span className={`hud-pill ${routeActive ? 'hud-pill--active' : ''}`}>
              {routeLabel}
            </span>
            <span className={`hud-pill ${running && hearSelf ? 'hud-pill--active' : ''}`}>
              {hearSelf ? 'MON: HEAR' : 'MON: MUTE'}
            </span>
            <span className={`hud-pill ${running ? 'hud-pill--live' : ''}`}>
              {running ? `${latencyMs.toFixed(1)} MS` : 'STANDBY'}
            </span>
          </div>
        </div>

        <canvas ref={canvasRef} className="display-canvas" aria-hidden="true" />

        <div className="display-hud-scale" aria-hidden="true">
          <span>60 Hz</span>
          <span>250 Hz</span>
          <span>1 kHz</span>
          <span>4 kHz</span>
          <span>12 kHz</span>
        </div>
      </div>
    </div>
  )
}
