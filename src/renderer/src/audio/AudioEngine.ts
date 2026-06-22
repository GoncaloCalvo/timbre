// Web Audio pipe for M0: mic capture -> (passthrough, no effect) -> monitor.
//
// The monitor signal is routed through a MediaStreamAudioDestinationNode that
// feeds a hidden <audio> element, NOT straight to AudioContext.destination.
// Reason: setSinkId() (output-device routing, Step 4 / M1) only works on an
// HTMLMediaElement. Building that shape now means routing slots in later
// without reworking the graph. The effects chain (M2) goes between `source`
// and `monitorDest`; the cable destination (M1) becomes a second fan-out.

export class AudioEngine {
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private monitorDest: MediaStreamAudioDestinationNode | null = null
  private analyser: AnalyserNode | null = null
  private levelBuffer: Float32Array<ArrayBuffer> | null = null

  get running(): boolean {
    return this.ctx !== null
  }

  /** Stream to attach to the monitor <audio> element's srcObject. */
  get monitorStream(): MediaStream | null {
    return this.monitorDest?.stream ?? null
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

    // M0 passthrough: nothing between source and monitor destination.
    this.source.connect(this.monitorDest)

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
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close()
    this.ctx = null
    this.stream = null
    this.source = null
    this.monitorDest = null
    this.analyser = null
    this.levelBuffer = null
  }
}
