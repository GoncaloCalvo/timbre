// Web Audio pipe (M1): mic capture -> (passthrough, no effect) -> TWO outputs.
//
// Each output is a MediaStreamAudioDestinationNode feeding its own hidden
// <audio> element, NOT AudioContext.destination. Reason: setSinkId() (output-
// device routing) only works on an HTMLMediaElement. The two destinations are:
//   - monitorDest -> you hear yourself on your speakers/headphones
//   - cableDest   -> routed to "CABLE Input" so Discord/games hear you
// Keeping two separate destinations is deliberate: each needs its own sinkId.
// The effects chain (M2) will sit between `source` and this fan-out point, so
// both outputs carry the same processed signal.

export class AudioEngine {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private monitorDest: MediaStreamAudioDestinationNode | null = null
  private cableDest: MediaStreamAudioDestinationNode | null = null
  private analyser: AnalyserNode | null = null
  private levelBuffer: Float32Array<ArrayBuffer> | null = null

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

    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.monitorDest = this.ctx.createMediaStreamDestination()
    this.cableDest = this.ctx.createMediaStreamDestination()

    // Passthrough fan-out: the same signal goes to both destinations. The
    // effects chain (M2) will be inserted before this split.
    this.source.connect(this.monitorDest)
    this.source.connect(this.cableDest)

    // Metering tap — does not affect the monitored signal.
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.levelBuffer = new Float32Array(this.analyser.fftSize)
    this.source.connect(this.analyser)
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
