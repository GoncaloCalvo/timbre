// Data-driven effect model (MDD §4).
//
// A *voice* is a JSON preset: an ordered list of effect nodes + params. The
// engine stays generic — it walks the preset, builds each effect from a
// registry, and chains them. The UI renders over the same data (param specs
// drive the sliders), so "build your own voice" is free once this exists.
//
// Each effect builds to an EffectInstance exposing a single input and output
// (which may be the same node, or two ends of an internal sub-graph). Inputs
// and outputs are connected with Tone's `connect`, which bridges native Web
// Audio nodes and Tone nodes transparently — so an effect can be implemented
// in either world.

import { PitchShift, type ToneAudioNode } from 'tone'

/** A node that can sit in the chain — native Web Audio or Tone. */
export type ChainNode = AudioNode | ToneAudioNode

/** One tunable parameter, with the metadata the UI needs to render a control. */
export interface ParamSpec {
  key: string
  label: string
  min: number
  max: number
  step: number
  default: number
  unit?: string
}

/** A live effect: an input/output pair plus param updates and teardown. */
export interface EffectInstance {
  readonly input: ChainNode
  readonly output: ChainNode
  setParam(key: string, value: number): void
  dispose(): void
}

/** Definition of an effect type: how to describe it and how to build it. */
export interface EffectDef {
  type: string
  label: string
  params: ParamSpec[]
  build(ctx: AudioContext, params: Record<string, number>): EffectInstance
}

/** One entry in a voice: which effect, with which param values. */
export interface EffectNodeConfig {
  type: string
  params: Record<string, number>
}

/** A voice = a named, ordered chain of effect nodes. */
export interface VoicePreset {
  id: string
  name: string
  nodes: EffectNodeConfig[]
}

// --- Effect definitions ----------------------------------------------------

// Pitch: Tone.js PitchShift. windowSize is the latency/quality trade-off proven
// in the M0 spike (~0.03s); pitch is live-tunable in semitones.
const pitch: EffectDef = {
  type: 'pitch',
  label: 'Pitch',
  params: [{ key: 'pitch', label: 'Pitch', min: -12, max: 12, step: 1, default: 0, unit: 'st' }],
  build(_ctx, params) {
    const node = new PitchShift({ pitch: params.pitch, windowSize: 0.03 })
    return {
      input: node,
      output: node,
      setParam(key, value) {
        if (key === 'pitch') node.pitch = value
      },
      dispose() {
        node.dispose()
      }
    }
  }
}

// Robot: ring modulation. An oscillator drives a gain's `gain` param (base 0),
// so the signal is multiplied by the carrier — the classic metallic robot tone.
// Native Web Audio; the signal passes straight through the gain node.
const ringmod: EffectDef = {
  type: 'ringmod',
  label: 'Robot',
  params: [
    { key: 'frequency', label: 'Frequency', min: 10, max: 500, step: 1, default: 50, unit: 'Hz' }
  ],
  build(ctx, params) {
    const ring = ctx.createGain()
    ring.gain.value = 0 // carrier supplies the gain; 0 base = pure ring mod
    const carrier = ctx.createOscillator()
    carrier.frequency.value = params.frequency
    carrier.connect(ring.gain)
    carrier.start()
    return {
      input: ring,
      output: ring,
      setParam(key, value) {
        if (key === 'frequency') carrier.frequency.value = value
      },
      dispose() {
        carrier.stop()
        carrier.disconnect()
        ring.disconnect()
      }
    }
  }
}

// Build a synthetic impulse response: white noise with exponential decay. Good
// enough for a character reverb (we don't ship IR files); quality isn't the goal.
function makeImpulse(ctx: AudioContext, decaySeconds: number): AudioBuffer {
  const rate = ctx.sampleRate
  const length = Math.max(1, Math.floor(rate * decaySeconds))
  const ir = ctx.createBuffer(2, length, rate)
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch)
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.5)
    }
  }
  return ir
}

// Reverb: ConvolverNode on a wet path, mixed against a dry path. `mix` is the
// wet/dry balance (live); `decay` rebuilds the impulse (cheap, on change only).
const reverb: EffectDef = {
  type: 'reverb',
  label: 'Reverb',
  params: [
    { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.01, default: 0.35 },
    { key: 'decay', label: 'Decay', min: 0.3, max: 4, step: 0.1, default: 1.5, unit: 's' }
  ],
  build(ctx, params) {
    const input = ctx.createGain()
    const output = ctx.createGain()
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    const conv = ctx.createConvolver()
    conv.buffer = makeImpulse(ctx, params.decay)
    dry.gain.value = 1 - params.mix
    wet.gain.value = params.mix
    input.connect(dry).connect(output)
    input.connect(conv).connect(wet).connect(output)
    return {
      input,
      output,
      setParam(key, value) {
        if (key === 'mix') {
          wet.gain.value = value
          dry.gain.value = 1 - value
        } else if (key === 'decay') {
          conv.buffer = makeImpulse(ctx, value)
        }
      },
      dispose() {
        for (const n of [input, output, dry, wet, conv]) n.disconnect()
      }
    }
  }
}

// Distortion: a WaveShaperNode applies a non-linear curve, adding harmonics/grit.
// `drive` shapes the curve (more = harsher); `level` is makeup gain to tame the
// boosted output. 4x oversampling keeps aliasing down on a voice signal.
function makeDistortionCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 1024
  const curve = new Float32Array(n)
  const deg = Math.PI / 180
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1
    curve[i] = ((3 + drive) * x * 20 * deg) / (Math.PI + drive * Math.abs(x))
  }
  return curve
}

const distortion: EffectDef = {
  type: 'distortion',
  label: 'Distortion',
  params: [
    { key: 'drive', label: 'Drive', min: 0, max: 100, step: 1, default: 25 },
    { key: 'level', label: 'Level', min: 0, max: 1, step: 0.01, default: 0.7 }
  ],
  build(ctx, params) {
    const shaper = ctx.createWaveShaper()
    shaper.curve = makeDistortionCurve(params.drive)
    shaper.oversample = '4x'
    const out = ctx.createGain()
    out.gain.value = params.level
    shaper.connect(out)
    return {
      input: shaper,
      output: out,
      setParam(key, value) {
        if (key === 'drive') shaper.curve = makeDistortionCurve(value)
        else if (key === 'level') out.gain.value = value
      },
      dispose() {
        shaper.disconnect()
        out.disconnect()
      }
    }
  }
}

// Bandpass: a high-pass then low-pass in series, keeping only a frequency band —
// the basis for telephone/radio voices. `low` is the high-pass cutoff (rolls off
// below it); `high` is the low-pass cutoff (rolls off above it).
const bandpass: EffectDef = {
  type: 'bandpass',
  label: 'Band',
  params: [
    { key: 'low', label: 'Low cut', min: 100, max: 2000, step: 10, default: 300, unit: 'Hz' },
    { key: 'high', label: 'High cut', min: 1000, max: 8000, step: 50, default: 3400, unit: 'Hz' }
  ],
  build(ctx, params) {
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = params.low
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = params.high
    hp.connect(lp)
    return {
      input: hp,
      output: lp,
      setParam(key, value) {
        if (key === 'low') hp.frequency.value = value
        else if (key === 'high') lp.frequency.value = value
      },
      dispose() {
        hp.disconnect()
        lp.disconnect()
      }
    }
  }
}

/** Registry of known effect types, keyed by `type`. */
export const EFFECT_REGISTRY: Record<string, EffectDef> = {
  [pitch.type]: pitch,
  [ringmod.type]: ringmod,
  [reverb.type]: reverb,
  [distortion.type]: distortion,
  [bandpass.type]: bandpass
}

/** Fill any params the config omits with the def's defaults. */
export function withDefaults(
  def: EffectDef,
  params: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of def.params) out[p.key] = params[p.key] ?? p.default
  return out
}

/**
 * Built-in starter voices. "Monster" composes two effects to show the chain is
 * data-driven — nothing about it is special-cased in the engine.
 */
export const PRESETS: VoicePreset[] = [
  { id: 'none', name: 'None (raw)', nodes: [] },
  { id: 'chipmunk', name: 'Chipmunk', nodes: [{ type: 'pitch', params: { pitch: 7 } }] },
  { id: 'deep', name: 'Deep', nodes: [{ type: 'pitch', params: { pitch: -6 } }] },
  { id: 'robot', name: 'Robot', nodes: [{ type: 'ringmod', params: { frequency: 50 } }] },
  { id: 'hall', name: 'Hall', nodes: [{ type: 'reverb', params: { mix: 0.4, decay: 2 } }] },
  {
    id: 'monster',
    name: 'Monster',
    nodes: [
      { type: 'pitch', params: { pitch: -7 } },
      { type: 'reverb', params: { mix: 0.3, decay: 2.5 } }
    ]
  },
  {
    id: 'telephone',
    name: 'Telephone',
    nodes: [
      { type: 'bandpass', params: { low: 500, high: 3000 } },
      { type: 'distortion', params: { drive: 12, level: 0.9 } }
    ]
  },
  {
    id: 'demon',
    name: 'Demon',
    nodes: [
      { type: 'pitch', params: { pitch: -8 } },
      { type: 'distortion', params: { drive: 30, level: 0.55 } },
      { type: 'reverb', params: { mix: 0.3, decay: 2.5 } }
    ]
  }
]

/** Default voice on launch: passthrough (raw mic), so the app opens neutral. */
export const DEFAULT_PRESET: VoicePreset = PRESETS[0]
