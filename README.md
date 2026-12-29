# The Living City

The `client/` interface is a refined, map-inspired spatial telemetry dashboard for the Living City simulation. It includes a full-viewport cartographic canvas, floating glass controls, district and event overlays, a collapsible inspector, live telemetry, and daylight/dark themes.

## Setup
1. `cd server && npm install && npm start`
2. `cd client && python -m http.server 5500`
3. Open `http://localhost:5500`

The frontend polls `http://localhost:4000/api/city` every 2 seconds and also loads city history and live events. It persists the selected daylight/dark theme in `localStorage`. The server must remain unchanged.

## Spatial & Telemetry Features

- Procedural Map, Satellite, and 3D perspective views with a resettable view mode.
- Persistent light/dark themes, district pins, live event timers, traffic-colored roads, and outage dimming.
- Live car and bus flow along road corridors, scaled by district traffic and paused or dimmed during outages.
- A movable inspector sheet with persisted position, district cards, and Add Bus, Trees, and Power Off/On controls.
- Snapshot scrubbing, Telemetry X-Ray, sensor lens cycling, pinning, copy diagnostics, and JSONL trace export.
- Keyboard shortcuts: `?` for Shortcuts, `1`-`4` for district focus, `Ctrl+K` for the command palette, `Alt+X` for X-Ray, `Alt+L` for sensor lenses, and `Esc` to close overlays.

## Verification & Scope

The frontend is verified through `python -m http.server 5500` and existing API polling against `http://localhost:4000`. All API endpoints, action payloads, modals, polling loops, and toast behavior remain compatible with the original Living City server contract.

The `server/` directory, including `server/package-lock.json`, is not modified.
