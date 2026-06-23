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
  private analyser: AnalyserNode | null = null
  private levelBuffer: Float32Array<ArrayBuffer> | null = null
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

    // Metering tap — does not affect the monitored signal.
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.levelBuffer = new Float32Array(this.analyser.fftSize)

    // Build the effect chain from the current preset and wire up the graph.
    this.buildChain()
  }

  // Build the effect chain from `preset` and wire source -> chain -> both dests
  // (plus the raw metering tap). Safe to call again to rebuild live: it detaches
  // the source and disposes the previous chain first.
  private buildChain(): void {
    const { ctx, source, monitorDest, cableDest, analyser } = this
    if (!ctx || !source || !monitorDest || !cableDest) return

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

    // Meter the raw input (pre-effects), tapped straight off the source.
    if (analyser) source.connect(analyser)
  }

  /** Swap the active voice. Rebuilds the chain live if running; otherwise the
   *  new preset is applied on the next start(). */
  setPreset(preset: VoicePreset): void {
    this.preset = preset
    if (this.running) this.buildChain()
  }

  /** Live-tune one param of the effect at `index` in the current chain. Also
   *  records it in the stored preset so a later rebuild keeps the value. */
  setParam(index: number, key: string, value: number): void {
    this.chain[index]?.setParam(key, value)
    const node = this.preset.nodes[index]
    if (node) node.params = { ...node.params, [key]: value }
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
    this.source?.disconnect()
    this.analyser?.disconnect()
    for (const fx of this.chain) fx.dispose()
    this.chain = []
    this.monitorDest?.disconnect()
    this.cableDest?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.source = null
    this.monitorDest = null
    this.cableDest = null
    this.analyser = null
    this.levelBuffer = null
  }
}
