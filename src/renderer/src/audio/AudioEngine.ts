// Web Audio pipe (M1): mic capture -> (passthrough, no effect) -> TWO outputs.
//
// Each output is a MediaStreamAudioDestinationNode feeding its own hidden
// <audio> element, NOT AudioContext.destination. Reason: setSinkId() (output-
// device routing) only works on an HTMLMediaElement. The two destinations are:
//   - monitorDest -> you hear yourself on your speakers/headphones
//   - cableDest   -> routed to "CABLE Input" so Discord/games hear you
// Keeping two separate destinations is deliberate: each needs its own sinkId.
//
// The effects chain sits between `source` and the fan-out: it is built from a
// VoicePreset (data) via the effect registry, so both outputs carry the same
// processed signal. Tone's `connect` bridges native and Tone nodes, so the
// chain can mix both. See effects.ts for the model.

import { connect as toneConnect, setContext } from 'tone'
import {
  DEFAULT_PRESET,
  EFFECT_REGISTRY,
  withDefaults,
  type ChainNode,
  type EffectInstance,
  type VoicePreset
} from './effects'

export class AudioEngine {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private monitorDest: MediaStreamAudioDestinationNode | null = null
  private cableDest: MediaStreamAudioDestinationNode | null = null
  // A third fan-out tap dedicated to recording (M5). It carries the same
  // post-effects voice + soundboard mix as the cable, but independent of the
  // routing mute and the "hear clips yourself" toggle, so a recording always
  // captures what others would hear regardless of the live monitor/route state.
  private recordDest: MediaStreamAudioDestinationNode | null = null
  private analyser: AnalyserNode | null = null
  private levelBuffer: Float32Array<ArrayBuffer> | null = null
  // A second analyser for the M6 visualizer. Unlike the RMS meter above (which
  // taps the RAW pre-effects input), this reads the POST-effects mix — the voice
  // chain tail PLUS every soundboard clip — so the display reacts to the active
  // voice and to fired clips, matching what others actually hear.
  private vizAnalyser: AnalyserNode | null = null
  // The effect chain built from `preset`, in order, between source and fan-out.
  private preset: VoicePreset = DEFAULT_PRESET
  private chain: EffectInstance[] = []

  get running(): boolean {
    return this.ctx !== null
  }

  /** Stream to attach to the monitor <audio> element's srcObject. */
  get monitorStream(): MediaStream | null {
    return this.monitorDest?.stream ?? null
  }

  /** Stream to attach to the cable <audio> element's srcObject. */
  get cableStream(): MediaStream | null {
    return this.cableDest?.stream ?? null
  }

  /** Stream of the post-effects voice + soundboard mix, for MediaRecorder (M5). */
  get recordStream(): MediaStream | null {
    return this.recordDest?.stream ?? null
  }

  /** Latency the context reports, in milliseconds (base + output). */
  get latencyMs(): number {
    if (!this.ctx) return 0
    const base = this.ctx.baseLatency ?? 0
    // outputLatency is non-standard but present in Chromium/Electron.
    const out = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0
    return (base + out) * 1000
  }

  async start(inputDeviceId?: string): Promise<void> {
    if (this.running) return

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: inputDeviceId ? { exact: inputDeviceId } : undefined,
        // Raw signal: a voice changer wants the unprocessed mic and the
        // lowest latency, so disable the browser's built-in voice DSP.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      },
      video: false
    })

    this.ctx = new AudioContext({ latencyHint: 'interactive' })
    if (this.ctx.state === 'suspended') await this.ctx.resume()
    // Bind Tone to OUR context so its nodes share the same graph/clock as the
    // native source and destinations (otherwise they can't be connected).
    setContext(this.ctx)

    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.monitorDest = this.ctx.createMediaStreamDestination()
    this.cableDest = this.ctx.createMediaStreamDestination()
    this.recordDest = this.ctx.createMediaStreamDestination()

    // Metering tap — does not affect the monitored signal.
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.levelBuffer = new Float32Array(this.analyser.fftSize)

    // Visualizer tap (post-effects). Smoothing damps frame-to-frame jitter so the
    // bars read as a settled spectrum rather than a flicker.
    this.vizAnalyser = this.ctx.createAnalyser()
    this.vizAnalyser.fftSize = 2048
    this.vizAnalyser.smoothingTimeConstant = 0.82

    // Build the effect chain from the current preset and wire up the graph.
    this.buildChain()
  }

  // Build the effect chain from `preset` and wire source -> chain -> both dests
  // (plus the raw metering tap). Safe to call again to rebuild live: it detaches
  // the source and disposes the previous chain first.
  private buildChain(): void {
    const { ctx, source, monitorDest, cableDest, recordDest, analyser } = this
    if (!ctx || !source || !monitorDest || !cableDest || !recordDest) return

    // Detach the source from everything and tear down the old chain.
    source.disconnect()
    for (const fx of this.chain) fx.dispose()
    this.chain = []

    // Instantiate each effect from the preset, skipping unknown types so a
    // newer preset can't crash an older engine.
    for (const node of this.preset.nodes) {
      const def = EFFECT_REGISTRY[node.type]
      if (!def) continue
      this.chain.push(def.build(ctx, withDefaults(def, node.params)))
    }

    // Wire source -> fx0 -> fx1 -> ... then fan the tail out to both dests.
    // An empty chain leaves head = source, i.e. passthrough.
    let head: ChainNode = source
    for (const fx of this.chain) {
      toneConnect(head, fx.input)
      head = fx.output
    }
    toneConnect(head, monitorDest)
    toneConnect(head, cableDest)
    toneConnect(head, recordDest)
    // Visualizer sees the processed voice tail; clip players add themselves in
    // playClip(), so the spectrum mirrors the full record/cable mix.
    if (this.vizAnalyser) toneConnect(head, this.vizAnalyser)

    // Meter the raw input (pre-effects), tapped straight off the source.
    if (analyser) source.connect(analyser)
  }

  /** Swap the active voice. Rebuilds the chain live if running; otherwise the
   *  new preset is applied on the next start(). */
  setPreset(preset: VoicePreset): void {
    this.preset = preset
    if (this.running) this.buildChain()
  }

  // --- Soundboard (M4) ------------------------------------------------------
  //
  // A soundboard player mixes a decoded clip into the SAME two destinations as
  // the mic chain's post-effects fan-out: monitorDest (you hear it) and cableDest
  // (Discord hears it). Routing to cable inherits the cable element's mute, so a
  // clip is sent to apps only when routing is on — no special-casing. The clip
  // bypasses the voice effects chain (it's already produced audio, not a voice).
  private clipPlayers = new Set<AudioBufferSourceNode>()

  /** Play a decoded clip into both outputs. Pass toMonitor:false to send it only
   *  to the cable (others hear it, you don't). `onEnded` fires when this player
   *  finishes or is stopped (for UI playing-state). Returns a stop() handle. */
  playClip(
    buffer: AudioBuffer,
    opts?: { toMonitor?: boolean; onEnded?: () => void }
  ): () => void {
    const { ctx, monitorDest, cableDest, recordDest } = this
    if (!ctx || !monitorDest || !cableDest || !recordDest) return () => {}

    const src = ctx.createBufferSource()
    src.buffer = buffer
    const gain = ctx.createGain()
    src.connect(gain)
    gain.connect(cableDest)
    // Always in the recording mix (it captures what others hear), regardless of
    // the "hear clips yourself" monitor toggle.
    gain.connect(recordDest)
    // ...and in the visualizer, so firing a pad shows up on the display.
    if (this.vizAnalyser) gain.connect(this.vizAnalyser)
    if (opts?.toMonitor !== false) gain.connect(monitorDest)

    this.clipPlayers.add(src)
    src.onended = (): void => {
      src.disconnect()
      gain.disconnect()
      this.clipPlayers.delete(src)
      opts?.onEnded?.()
    }
    src.start()

    return (): void => {
      try {
        src.stop()
      } catch {
        // already stopped/ended — onended handles cleanup
      }
    }
  }

  /** Stop every in-flight player of one clip (its buffer is its identity) —
   *  used when a clip is removed mid-playback so it doesn't keep sounding. */
  stopClip(buffer: AudioBuffer): void {
    for (const src of this.clipPlayers) {
      if (src.buffer !== buffer) continue
      try {
        src.stop()
      } catch {
        // already ended
      }
    }
  }

  /** Stop every in-flight clip (e.g. a panic/stop-all control). */
  stopAllClips(): void {
    for (const src of this.clipPlayers) {
      try {
        src.stop()
      } catch {
        // already ended
      }
    }
  }

  /** Live-tune one param of the effect at `index` in the current chain. Also
   *  records it in the stored preset so a later rebuild keeps the value. */
  setParam(index: number, key: string, value: number): void {
    this.chain[index]?.setParam(key, value)
    const node = this.preset.nodes[index]
    if (node) node.params = { ...node.params, [key]: value }
  }

  /** Fill `target` with the current post-effects byte spectrum (0..255 per bin)
   *  for the visualizer. `target` should be frequencyBinCount long (fftSize/2 =
   *  1024). Returns false when not running, so the caller can render an idle
   *  state without holding a stale frame. */
  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.vizAnalyser) return false
    this.vizAnalyser.getByteFrequencyData(target)
    return true
  }

  /** RMS input level 0..1 for a simple meter; 0 when stopped. */
  getLevel(): number {
    if (!this.analyser || !this.levelBuffer) return 0
    this.analyser.getFloatTimeDomainData(this.levelBuffer)
    let sum = 0
    for (let i = 0; i < this.levelBuffer.length; i++) {
      sum += this.levelBuffer[i] * this.levelBuffer[i]
    }
    return Math.sqrt(sum / this.levelBuffer.length)
  }

  stop(): void {
    this.stopAllClips()
    this.clipPlayers.clear()
    this.source?.disconnect()
    this.analyser?.disconnect()
    this.vizAnalyser?.disconnect()
    for (const fx of this.chain) fx.dispose()
    this.chain = []
    this.monitorDest?.disconnect()
    this.cableDest?.disconnect()
    this.recordDest?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.source = null
    this.monitorDest = null
    this.cableDest = null
    this.recordDest = null
    this.analyser = null
    this.levelBuffer = null
    this.vizAnalyser = null
  }
}
