# The Living City

The `client/` interface is a refined, map-inspired spatial telemetry dashboard for the Living City simulation. It includes a full-viewport cartographic canvas, floating glass controls, district and event overlays, a collapsible inspector, live telemetry, and daylight/dark themes.

## Setup
1. `cd server && npm install && npm start`
2. `cd client && python -m http.server 5500`
3. Open `http://localhost:5500`

The frontend polls `http://localhost:4000/api/city` every 2 seconds and also loads city history and live events. It persists the selected daylight/dark theme in `localStorage`. The server must remain unchanged.
