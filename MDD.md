# MDD — TIMBRE (Voice Changer)

A free, desktop voice changer in the spirit of Voicemod. Windows-only.
Built as a portfolio piece, optimised to show off **polished UI/UX**.

> Design & architecture document. For setup and usage, see the [README](README.md).

---

## 1. Goal & scope

A Windows desktop app that captures the mic, applies real-time voice effects,
and can route the result into other apps (Discord, games) so other people hear
the transformed voice. Plus a soundboard and clip recording.

**Explicit non-goals**
- No custom virtual audio *driver*. Routing depends on the user installing
  VB-CABLE; the app detects it and guides setup. Writing/signing a kernel-mode
  audio driver is out of scope (months of work, invisible to the UI).
- No macOS / Linux for v1.
- No account system, no cloud, no telemetry. Fully local.

**The one tension to stay honest about:** of the four features, *routing* is the
only one with zero UI surface and the only one that's hard. The UI/UX portfolio
value lives in monitoring, the effects/voice picker, the soundboard, and the
polish pass. Routing is plumbing — get it working once, then stop touching it.

---

## 2. Stack

- **Shell:** Electron + React + TypeScript (reuses existing Web Audio knowledge).
- **Audio:** Web Audio API in the renderer. `AudioWorklet` for any custom DSP.
- **Pitch shifting:** lean on a library (Tone.js `PitchShift`, or SoundTouchJS for
  formant-aware shifting). Do *not* hand-roll a phase-vocoder — accept some
  artifacts; character effects don't need studio quality.
- **Routing:** `navigator.mediaDevices.enumerateDevices()` for the device list,
  `setSinkId()` for output selection. VB-CABLE as the external bridge.
- **Recording:** `MediaRecorder` on the processed stream → WAV/WebM → Electron
  `dialog` + `fs` to save.

---

## 3. Audio architecture

```
            mic (getUserMedia)
                 │
        MediaStreamAudioSourceNode
                 │
        ┌────────▼────────┐
        │  EFFECTS CHAIN  │   (data-driven node graph — see §4)
        └────────┬────────┘
                 │  (single processed node)
        ┌────────┴─────────────────────┐
        │                              │
 MediaStreamAudioDest          MediaStreamAudioDest
        │                              │
   <audio> #monitor              <audio> #cable
   setSinkId(speakers)           setSinkId("CABLE Input")
        │                              │
   you hear yourself          Discord/games hear you
                                  (mic = "CABLE Output")
```

Soundboard players mix into the **cable** destination too (so others hear the
clips), and optionally into the monitor.

**Routing onboarding flow**
1. On launch, enumerate devices; check for a device named like `CABLE Input`.
2. If absent → onboarding screen: "Install VB-CABLE to route into Discord",
   link + a "re-check" button.
3. If present → it appears in the output picker; selecting it enables routing.

---

## 4. Effects / voice model

A **voice** = a named preset = an ordered list of effect nodes + params, stored
as JSON. This keeps the engine generic and makes the UI a renderer over data.

Effect → Web Audio mapping:

| Effect            | Implementation                                        |
|-------------------|-------------------------------------------------------|
| Pitch up/down     | library `PitchShift` (chipmunk / deep)                |
| Robot             | ring modulation (oscillator → gain.gain, signal thru) |
| Echo / delay      | `DelayNode` + feedback `GainNode`                     |
| Reverb            | `ConvolverNode` + impulse response                    |
| Distortion        | `WaveShaperNode`                                      |
| Telephone / radio | `BiquadFilter` bandpass + light distortion            |
| Monster / deep    | pitch down + distortion + reverb (composed preset)    |

A preset is just a chain of these with parameter values — so "build your own
voice" in the UI is free once the engine exists.

---

## 5. Milestones

- **M0 — Pipe.** Electron+React shell. Enumerate devices. Mic → (no effect) →
  monitor output. Proves capture + playback.
- **M1 — Routing core.** Dual-output fan-out (monitor + cable). Output device
  picker. VB-CABLE detection + onboarding. *Definition of done: friend on Discord
  hears my unmodified mic through the app.*
- **M2 — Effects engine.** Data-driven node-graph model + 2–3 effects
  (pitch, robot, reverb) with live parameter controls.
- **M3 — Voices.** Preset data model + a starter library of named voices +
  the selection UI. (First real UI showcase.)
- **M4 — Soundboard.** Pad grid, file import, hotkeys, routed to cable.
- **M5 — Record & export.** Capture processed stream, save clips.
- **M6 — UX polish.** The portfolio centrepiece: level meters, waveform/spectrum
  viz, transitions, theming, empty/error states, keyboard shortcuts.

Recommended order respects dependencies but you could swap M4/M5.

---

## 6. Risks & honest notes

- **VB-CABLE dependency.** App can't route without it; can't silently auto-install
  (driver install needs admin, sometimes a reboot). Onboarding must own this, and
  the portfolio write-up should state it plainly.
- **Monitoring latency.** Web Audio + AudioWorklet is ~10–30 ms — fine for voice,
  but test early; hearing yourself with lag is unpleasant.
- **Pitch-shift quality** is the hardest DSP corner. Library + accept artifacts.
- **Electron bundle size** (~150 MB). Acceptable for desktop; note it.

---

## 7. Open questions — resolved

- **Project name** → **TIMBRE**.
- **Windows version floor** → **Windows 11**.
- **Starter voices** → **8** (None, Chipmunk, Deep, Robot, Hall, Monster,
  Telephone, Demon).
- **Soundboard sounds** → **import-only** (no bundled clips; avoids licensing).
