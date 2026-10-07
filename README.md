# Atoll

A cute, bright, tropical 3D fishing game for phone. Sail a little tug around an open-world atoll — 20 named islands, fishing spots found by sonar, fish markets at the settlement docks, autopilot that steers around islands, a Doppler weather layer with storms and a hurricane, and a full day/night cycle (one in-game day ≈ 15 minutes).

Single self-contained `index.html` (WebGL, no build step, no dependencies). Open it on a phone browser or serve the folder statically.

**Current build:** `2026.10.07-fixpack.1` — bottlenose dolphin remodel, autopilot near-edge island avoidance with stuck-detector detour, wildlife frequency pass. Field guide: 38 creatures (fish, wildlife, storm beasts). Synthesized proximity wildlife audio; caustics in the shallows.

## Play

- **Drive (one thumb):** tap-drag anywhere on the water to go, drag sideways to steer, release to coast to a stop. See `assets/ONE_THUMB_DRIVING_RULES.md` — gesture kind decides the action, never screen position.
- **Pinch** to zoom the chase camera; **double-tap** the water to reset zoom.
- **Sea chart** (top-right): islands, markets (gold coins), fishing spots pinged by sonar, Doppler storm cells. Tap an island to autopilot there.
- **Settings** (gear, top-left): sound, and the creature field guide (opens only while the tug is idle).

## Checks

```sh
node assets/one-thumb-driving-check.mjs index.html --prove
node assets/bow-wake-check.mjs index.html
node assets/garbage-recycling-check.mjs "file://$PWD/index.html"
```

The one-thumb check is the pre-publish gate: it must pass the real build and fail a deliberately broken old-style region-control variant.

## Credits

Atoll is original code. These open-source projects inspired specific effects (full in-game credits in Settings → Credits):

- **clearwater** — MIT — caustic water light webs
- **natural-disasters** — MIT — hurricane tier, eyewall and wind-torn crest spray (design inspired by ABYSSAL)
- **ghibli-threejs** — MIT — sideways rain / storm gray-out; fish-school boids; skeletonless creature life
- **webgpu-aquarium** — MIT — parametric fish and creature modelling
- **caustic-volume** — MIT — kraken arm technique
- **webdev2026** — MIT — sea turtle flipper stroke (TIDE turtle)
- **pelagic-jellyfish-webgl** — software MIT; docs/media CC BY 4.0 — moon jellyfish pulse locomotion
- **threejs-volumetric-beam** — MIT — storm lamp volumetric beam
- **endless-fishing** — MIT — mirrored Gerstner waves (surface and boat share one spectrum)
- **Procedurality-3D** — no license file in repo (checked 2026-10-06) — eel undulation, inspiration only; no code used
- **ocean-waves** — no license file in repo (checked 2026-10-04) — one-dial storm orchestration, inspiration only; no code used
- **water-everywhere** — no license file in repo (checked 2026-10-04) — cel-shaded ocean, inspiration only; no code used

The game collects and stores no user data: no analytics, no external requests, no local storage of personal information.
