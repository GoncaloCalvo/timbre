# TIMBRE

A free, local **voice changer for Windows**, in the spirit of Voicemod, built as a
portfolio piece around **polished UI/UX**. Transform your mic in real time, hear
yourself, route the result into Discord or games, fire soundboard clips, and record
the mix.

Electron · React · TypeScript · Web Audio.

**[⬇ Download the latest installer](https://github.com/GoncaloCalvo/timbre/releases/latest)** — Windows 11 · ~75 MB · or [build from source](#install--run).

![TIMBRE](docs/screenshot-dashboard.png)

---

## What it is

TIMBRE captures your microphone, runs it through a real-time effects chain, and
fans the processed signal out to two places at once:

- a **monitor** output, so you can hear yourself, and
- **VB-CABLE**, a virtual audio device that other apps (Discord, games, OBS) pick
  up as your microphone.

That dual-output split is the core of "hear yourself **and** send the transformed voice to
Discord."

The visual design follows a **Dark Studio Hardware** aesthetic: deep carbon and
obsidian surfaces, precision 1px hairlines, a **Balanced Bento Cockpit** layout,
a **64-bar HUD spectrum analyzer** with peak-hold caps, a **24-segment LED VU
meter**, and a re-tintable LED light source (Amber, Cyan, Crimson, or Green via
the colorway switcher).

![Voices](docs/screenshot-voices.png)

## Features

- **8 voices** — None, Chipmunk, Deep, Robot, Hall, Monster, Telephone, Demon,
  picked from a card grid with live DSP effect-chain tags, each a JSON preset
  over a generic effects engine.
- **Live tuning** — every effect parameter renders as a fader you can move while
  you talk (pitch, ring-mod, reverb, distortion, bandpass), with one-click reset
  to preset defaults.
- **Dual output + routing toggle** — monitor and VB-CABLE outputs with independent
  device pickers, 24-segment LED VU input meter, and instant routing/monitoring
  toggles without restarting the engine.
- **Soundboard** — import local audio files into a pad grid with duration badges
  and **OS-global hotkeys** (work even when another app is focused), mixed into
  the output so others hear them.
- **Record & export** — capture the full voice **+** soundboard mix to a `.webm`
  file (what others hear, not just your voice) with inline preview and save.
- **HUD spectrum visualizer** — a 64-bar canvas spectrum display with peak-hold
  caps, studio graticule lines, and live routing/latency/voice telemetry.
- **Polish** — colorway theming (Amber/Cyan/Crimson/Green), motion & state cues,
  app keyboard shortcuts, empty/error states, and an accessibility pass, all under
  `prefers-reduced-motion`.

### An honest note

Of the features, **routing is the only one that's genuinely hard and has zero UI**.
TIMBRE does **not** ship a kernel audio driver (that's months of work, invisible to
the UI, and needs code signing). Instead it relies on the user-installed **VB-CABLE**
and routes into it. The portfolio value lives in the monitoring, voices, soundboard,
recording, and the polish pass, routing is plumbing that's solved once and left
alone.

---

## Requirements

- **Windows 11**
- **[VB-CABLE](https://vb-audio.com/Cable/)** — a free virtual audio device,
  required only for routing the transformed voice **into other apps**. You can use
  every other feature (voices, monitoring, soundboard, recording) without it.
- **Node.js 20+** and npm — to build/run from source.

## VB-CABLE setup (for routing into Discord/games)

1. Download **VB-CABLE** from <https://vb-audio.com/Cable/> and run the installer
   (it installs a virtual audio device; a reboot may be required).
2. Launch TIMBRE. It auto-detects the **"CABLE Input"** output device. If it's
   missing, the app shows an onboarding card with the download link and a re-check
   button instead of an error.
3. In the app, routing targets **CABLE Input**.
4. In Discord/your game, set the **microphone** to **"CABLE Output"**.

Now: your mic → TIMBRE's effects → CABLE Input → (other app reads CABLE Output) →
your friends hear the transformed voice.

---

## Install & run

```bash
git clone https://github.com/GoncaloCalvo/timbre.git
cd timbre
npm install
npm run dev      # launch with hot reload
```

### Build

```bash
npm run build      # production build into out/
npm start          # preview the production build
npm run typecheck
```

### Package a Windows installer

```bash
npm run build:win  # build + package an NSIS installer into dist/
```

This produces **`dist/timbre-<version>-setup.exe`** — a standard Windows installer
(choose install location, desktop shortcut, uninstaller). The packaged app is
~75 MB; the unpacked app lives in `dist/win-unpacked/`.

> The installer is **not** code-signed, so Windows SmartScreen may warn on first run
> ("More info → Run anyway"). Signing needs a paid certificate — out of scope for a
> portfolio build.
>
> If Electron ever reports *"failed to install correctly,"* re-run
> `node scripts/fix-electron.mjs` (it also runs automatically on `postinstall`).

---

## Keyboard shortcuts

| Shortcut         | Action                          |
| ---------------- | ------------------------------- |
| `Ctrl+Alt+M`     | Toggle monitoring (engine)      |
| `Ctrl+Alt+R`     | Start/stop recording            |
| `Ctrl+Alt+S`     | Stop all soundboard clips       |
| `?`              | Show the shortcut cheat-sheet   |
| *(per-pad)*      | Custom OS-global soundboard hotkeys, bound per pad |

---

## Architecture

```
            mic (getUserMedia)
                 │
          effects chain (data-driven node graph)
                 │
   ┌─────────────┼─────────────┐
   │             │             │
 monitor       CABLE        record
 <audio>       <audio>       (MediaRecorder)
 setSinkId     setSinkId
   │             │
 you hear     Discord/games
 yourself     hear you
```

- A **voice = a JSON preset**: an ordered list of effect nodes + params. The engine
  is generic; the UI renders controls from each effect's parameter metadata, so
  adding an effect needs no new UI code.
- The engine is **native Web Audio**, with **Tone.js** spliced in only for pitch
  shifting.
- Soundboard clips and the recording tap mix into the output **after** the routing
  mute, so a recording always captures what others hear.

Full design rationale, the effect→Web-Audio mapping, and the honest risk notes live
in **[MDD.md](MDD.md)**.

## Tech stack

- **Electron 31** + **electron-vite** (+ @electron-toolkit)
- **React 18** + **TypeScript**
- **Web Audio API** (renderer) + **Tone.js** (`PitchShift`)
- **VB-CABLE** (external dependency) for routing into other apps

## License

[MIT](LICENSE) © 2026 Gonçalo Calvo
