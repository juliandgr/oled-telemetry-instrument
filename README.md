# OLED Telemetry Instrument

Embedded Scientific Instrument / Retro-Futurist Telemetry UI inspired by modular hardware and pure OLED meteorological radar displays.

## Visual Specification

- **Pure OLED Black (`#000000`)** background — zero cards, zero shadows, zero glassmorphism, zero rounded web chrome.
- **Exact Hardware Palette**:
  - Background: `#000000`
  - Primary vector strokes & telemetry text: `#E6F0F5`
  - Dotted graticule & secondary ticks: `rgba(230, 240, 245, 0.25)`
  - Status bar & primary modular clusters: `#A5C9D8` (Ice Blue) with `#000000` text
  - Secondary modular clusters: `#415A66` (Slate Blue)
  - Isolated modular nodes: `#D94E1F` (Burnt Orange)
- **Typography**: `JetBrains Mono` / `IBM Plex Mono`, `tabular-nums`, `9px`–`11px`, `0.06em` letter spacing.

## Interactive Modes

1. **Mode 1 — Topographic Wireframe Globe (`M01:TOPO`, default)**
   - 3D orthographic sphere with dotted meridians and parallels (`[1, 4]` dash pattern).
   - Continuous 1px vector isobar contours extracted directly on the sphere via spherical Marching Squares + Chaikin smoothing.
   - Floating `H` and `L` synoptic extrema markers with pure-black knockouts.
   - Pointer/touch drag rotation with smooth angular inertia and real-time perimeter HUD coordinate & thermal telemetry updates.

2. **Mode 2 — Organic Connected Dot-Grid (`M02:GRID`)**
   - Centered `8×8` modular dot matrix rendered with exact $C^1$-tangent concave metaball bridges.
   - Connected groups render in Ice Blue (`#A5C9D8`) and Slate Blue (`#415A66`); isolated single nodes automatically illuminate in Burnt Orange (`#D94E1F`).
   - Pointer proximity breathing/pull and click-to-mutate topology with propagating ripples.

Click the bottom `#A5C9D8` terminal status bar (`nfc module connected`) or press `M` to toggle instantly between both modes.

## Usage

Open `index.html` directly in any modern browser, deploy statically (e.g. GitHub Pages), or run locally with Node.js:

```bash
npm start
```
