const API = "http://localhost:4000";
let cityData = null;
let eventsList = [];
let latestEventTimestamp = 0;
let selectedDistrictId = null;
let historyChart = null;
let isFirstLoad = true;
let searchQuery = "";
let mapMode = localStorage.getItem("living-city-map-mode") || "satellite";
let retryErrorCount = 0;
let retrySuccessCount = 0;
let snapshotHistory = [];
let snapshotOffset = 0;
let inspectorOffset = { x: 0, y: 0 };
let inspectorDrag = null;
const pinnedDistricts = new Set();
const pendingActions = new Set();
const flashedDistricts = new Set();
let xrayEnabled = false;
let lastPollRtt = null;
const traceEvents = [];
let view3dEnabled = localStorage.getItem("living-city-view-3d") === "true";
let vehicleFrameId = null;
let vehicleLastFrame = null;
let vehicleSprites = [];

const mapPositions = {
  residential: { x: 520, y: 250 },
  commercial: { x: 760, y: 250 },
  industrial: { x: 520, y: 510 },
  green: { x: 760, y: 510 },
};

const zoneRoutes = {
  residential: "M240 210C320 210 330 405 448 405C448 320 448 250 448 210",
  commercial: "M448 210C550 210 600 210 700 210C700 280 700 340 700 405",
  industrial: "M448 405C390 405 330 405 240 405C240 460 240 520 278 590",
  green: "M448 405C520 405 610 405 700 405C700 460 700 520 705 590",
};

const levelClass = (value) => value <= 39 ? "low" : value <= 69 ? "medium" : "high";
const levelColor = (value) => value <= 39 ? "#20a464" : value <= 69 ? "#d4a72c" : "#d94a4a";

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatDuration(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.getElementById("toastContainer").appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

function setConnectionStatus(online) {
  document.getElementById("connectionBanner").classList.toggle("hidden", online);
  document.getElementById("liveStatus").classList.toggle("offline", !online);
  document.getElementById("liveStatusText").textContent = online ? "Live · 2s" : "Offline · Retry";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const button = document.getElementById("themeToggle");
  button.setAttribute("aria-label", theme === "light" ? "Switch to dark theme" : "Switch to light theme");
  localStorage.setItem("living-city-theme", theme);
  if (historyChart) updateChartTheme();
}

function initializeTheme() {
  const saved = localStorage.getItem("living-city-theme");
  applyTheme(saved === "dark" ? "dark" : "light");
}

function applyMapMode(mode) {
  mapMode = mode === "map" ? "map" : "satellite";
  localStorage.setItem("living-city-map-mode", mapMode);
  const stage = document.querySelector(".map-stage");
  stage.classList.toggle("satellite-mode", mapMode === "satellite");
  stage.classList.toggle("map-mode", mapMode === "map");
  document.querySelectorAll("#modeToggle button").forEach((button) => {
    button.classList.toggle("active", button.dataset.mode === mapMode);
  });
}

function applyView3d(enabled) {
  view3dEnabled = Boolean(enabled);
  localStorage.setItem("living-city-view-3d", String(view3dEnabled));
  const stage = document.querySelector(".map-stage");
  const toggle = document.getElementById("toggle3d");
  stage?.classList.toggle("view-3d", view3dEnabled);
  if (toggle) {
    toggle.classList.toggle("active", view3dEnabled);
    toggle.setAttribute("aria-pressed", String(view3dEnabled));
  }
}

const sensorModes = ["Ortho", "Thermal", "Radar"];
let sensorModeIndex = 0;

function applySensorMode(index) {
  sensorModeIndex = ((index % sensorModes.length) + sensorModes.length) % sensorModes.length;
  const stage = document.querySelector(".map-stage");
  const label = document.getElementById("sensorLabel");
  const indicator = document.getElementById("sensorIndicator");
  stage?.classList.toggle("sensor-thermal", sensorModeIndex === 1);
  stage?.classList.toggle("sensor-radar", sensorModeIndex === 2);
  stage?.classList.toggle("sensor-ortho", sensorModeIndex === 0);
  if (label) label.textContent = sensorModes[sensorModeIndex];
  indicator?.classList.toggle("hidden", sensorModeIndex === 0);
  localStorage.setItem("living-city-sensor-mode", String(sensorModeIndex));
}

function cycleSensorMode() {
  applySensorMode(sensorModeIndex + 1);
}

function clampInspectorOffset(x, y) {
  if (window.matchMedia("(max-width: 720px)").matches) return { x: 0, y: 0 };
  const inspector = document.getElementById("inspector");
  const rect = inspector.getBoundingClientRect();
  const baseLeft = rect.left - inspectorOffset.x;
  const baseTop = rect.top - inspectorOffset.y;
  const width = rect.width;
  const height = rect.height;
  const margin = 8;
  const minX = margin - baseLeft;
  const maxX = window.innerWidth - margin - baseLeft - width;
  const minY = margin - baseTop;
  const maxY = window.innerHeight - margin - baseTop - height;
  return {
    x: Math.max(Math.min(x, maxX), minX),
    y: Math.max(Math.min(y, maxY), minY),
  };
}

function applyInspectorOffset(offset, persist = true) {
  inspectorOffset = window.matchMedia("(max-width: 720px)").matches
    ? { x: 0, y: 0 }
    : clampInspectorOffset(offset.x, offset.y);
  const inspector = document.getElementById("inspector");
  inspector.style.transform = `translate3d(${inspectorOffset.x}px, ${inspectorOffset.y}px, 0)`;
  if (persist) localStorage.setItem("living-city-inspector-offset", JSON.stringify(inspectorOffset));
}

function resetInspectorDock() {
  applyInspectorOffset({ x: 0, y: 0 });
  showToast("Inspector dock reset", "success");
}

function initializeInspectorDrag() {
  const inspector = document.getElementById("inspector");
  const header = inspector.querySelector(".inspector-header");
  const grip = document.getElementById("collapseInspector");

  try {
    const saved = JSON.parse(localStorage.getItem("living-city-inspector-offset"));
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      applyInspectorOffset(saved, false);
    }
  } catch {
    applyInspectorOffset({ x: 0, y: 0 }, false);
  }

  grip.addEventListener("dblclick", (event) => {
    event.stopPropagation();
    resetInspectorDock();
  });

  header.addEventListener("pointerdown", (event) => {
    if (window.matchMedia("(max-width: 720px)").matches) return;
    if (event.target.closest("button")) return;
    inspectorDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: inspectorOffset.x,
      offsetY: inspectorOffset.y,
    };
    header.setPointerCapture(event.pointerId);
    inspector.classList.add("dragging");
  });

  header.addEventListener("pointermove", (event) => {
    if (!inspectorDrag || inspectorDrag.pointerId !== event.pointerId) return;
    const x = inspectorDrag.offsetX + event.clientX - inspectorDrag.startX;
    const y = inspectorDrag.offsetY + event.clientY - inspectorDrag.startY;
    applyInspectorOffset({ x, y });
  });

  const endDrag = (event) => {
    if (!inspectorDrag || inspectorDrag.pointerId !== event.pointerId) return;
    inspectorDrag = null;
    inspector.classList.remove("dragging");
  };
  header.addEventListener("pointerup", endDrag);
  header.addEventListener("pointercancel", endDrag);
}

function filteredDistricts() {
  if (!cityData) return [];
  const filter = document.getElementById("filterSelect").value;
  const sort = document.getElementById("sortSelect").value;
  let districts = [...cityData.districts];
  if (searchQuery) {
    const query = searchQuery.toLowerCase();
    districts = districts.filter((district) =>
      district.name.toLowerCase().includes(query) ||
      district.id.toLowerCase().includes(query)
    );
  }
  if (filter === "events") districts = districts.filter((district) => district.activeEvent);
  if (filter === "power_off") districts = districts.filter((district) => !district.powerOn);
  if (sort === "pollution_desc") districts.sort((a, b) => b.pollution - a.pollution);
  if (sort === "traffic_desc") districts.sort((a, b) => b.traffic - a.traffic);
  if (sort === "power_desc") districts.sort((a, b) => b.power - a.power);
  return districts;
}

function renderSummary(summary) {
  const values = [
    ["avgHappiness", "barHappiness", summary.happiness],
    ["avgTraffic", "barTraffic", summary.avgTraffic],
    ["avgPower", "barPower", summary.avgPower],
    ["avgPollution", "barPollution", summary.avgPollution],
  ];

  values.forEach(([valueId, barId, value]) => {
    const level = levelClass(value);
    const valueElement = document.getElementById(valueId);
    valueElement.textContent = value;
    valueElement.className = `text-${level}`;
    const bar = document.getElementById(barId);
    bar.style.width = `${value}%`;
    bar.className = `level-${level}`;
  });
}

function renderAlertStrip(districts) {
  const active = districts.filter((district) => district.activeEvent);
  const strip = document.getElementById("alertStrip");
  if (!active.length) {
    strip.classList.add("hidden");
    return;
  }
  const visible = active.slice(0, 2);
  document.getElementById("alertStripText").textContent = visible
    .map((district) => `${district.activeEvent.type} · ${district.name} · ${formatDuration(district.activeEvent.startedAt)}`)
    .join("   /   ") + (active.length > 2 ? `   /   +${active.length - 2} active` : "");
  strip.classList.remove("hidden");
}

function renderDistricts() {
  if (!cityData) return;
  const districts = filteredDistricts();
  document.getElementById("districtCount").textContent = `${districts.length} zone${districts.length === 1 ? "" : "s"}`;
  const pinToggle = document.getElementById("pinSelectedToggle");
  if (pinToggle) {
    const isPinned = selectedDistrictId && pinnedDistricts.has(selectedDistrictId);
    pinToggle.textContent = isPinned ? "Unpin District" : "Pin District";
    pinToggle.classList.toggle("active", Boolean(isPinned));
  }
  const list = document.getElementById("districtsList");

  if (!districts.length) {
    list.innerHTML = `<div class="district-card" style="display:block;text-align:center;cursor:default;">No districts match this view.</div>`;
  } else {
    list.innerHTML = districts.map((district) => {
      const busy = pendingActions.has(district.id);
      const flash = flashedDistricts.has(district.id);
      const classes = [
        "district-card",
        !district.powerOn ? "power-off" : "",
        flash ? "action-flash" : "",
        selectedDistrictId === district.id ? "selected" : "",
      ].filter(Boolean).join(" ");
      const eventTag = district.activeEvent
        ? `<div class="event-tag">${district.activeEvent.type} · ${formatDuration(district.activeEvent.startedAt)}</div>`
        : "";
      return `
        <article class="${classes}" data-id="${district.id}">
          <div class="district-card-header">
            <h3>${district.name}</h3>
            <span class="status-label ${district.powerOn ? "" : "off"}">
              ${pinnedDistricts.has(district.id) ? `<b class="pin-indicator" title="Pinned District">PIN</b>` : ""}
              <i></i>${district.powerOn ? "Power On" : "Power Off"}
            </span>
          </div>
          ${eventTag}
          <div class="card-metrics">
            ${metricMarkup("Traffic", district.traffic)}
            ${metricMarkup("Power", district.power)}
            ${metricMarkup("Pollution", district.pollution)}
          </div>
          <div class="card-actions">
            <button class="action-btn" data-action="add_bus" data-district="${district.id}" ${busy ? "disabled" : ""}>
              <span>Add Bus</span><small class="effect-tag">UI hint: traffic −20</small>
            </button>
            <button class="action-btn" data-action="plant_trees" data-district="${district.id}" ${busy || !district.powerOn ? "disabled" : ""}>
              <span>Trees</span><small class="effect-tag">UI hint: pollution −15</small>
            </button>
            <button class="action-btn" data-action="toggle_power" data-district="${district.id}" ${busy ? "disabled" : ""}>
              <span>${district.powerOn ? "Power Off" : "Power On"}</span><small class="effect-tag">UI hint: ${district.powerOn ? "power & service off" : "power restores"}</small>
            </button>
          </div>
        </article>`;
    }).join("");
  }

  list.querySelectorAll(".district-card[data-id]").forEach((card) => {
    const syncHover = (hovered) => {
      card.classList.toggle("hovered", hovered);
      const pin = document.querySelector(`.map-pin[data-id="${card.dataset.id}"]`);
      pin?.classList.toggle("hovered", hovered);
    };
    card.addEventListener("mouseenter", () => syncHover(true));
    card.addEventListener("mouseleave", () => syncHover(false));
    card.addEventListener("click", (event) => {
      if (!event.target.closest("button")) selectDistrict(card.dataset.id, true);
    });
  });
  list.querySelectorAll(".action-btn").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      triggerAction(button.dataset.district, button.dataset.action);
    });
  });
  renderMap();
}

function metricMarkup(label, value) {
  return `<div class="card-metric"><span>${label}</span><strong class="text-${levelClass(value)}">${value}</strong></div>`;
}

function startVehicleAnimation() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (vehicleFrameId) cancelAnimationFrame(vehicleFrameId);
    vehicleFrameId = null;
    drawVehicleFrame();
    return;
  }
  const routes = [
    { p0: { x: 48, y: 390 }, p1: { x: 952, y: 390 }, districtId: "commercial" },
    { p0: { x: 430, y: 76 }, p1: { x: 430, y: 646 }, districtId: "residential" },
    { p0: { x: 500, y: 76 }, p1: { x: 500, y: 646 }, districtId: "industrial" },
    { p0: { x: 48, y: 330 }, p1: { x: 952, y: 330 }, districtId: "residential" },
    { p0: { x: 48, y: 620 }, p1: { x: 952, y: 620 }, districtId: "green" },
    { p0: { x: 210, y: 76 }, p1: { x: 210, y: 646 }, districtId: "commercial" },
    { p0: { x: 760, y: 76 }, p1: { x: 760, y: 646 }, districtId: "green" },
  ];
  vehicleSprites = [];
  routes.forEach((route, routeIndex) => {
    const district = cityData.districts.find((item) => item.id === route.districtId);
    const traffic = district?.traffic ?? 40;
    const count = Math.max(2, Math.min(6, Math.round(1 + traffic / 22)));
    for (let index = 0; index < count; index += 1) {
      vehicleSprites.push({
        route,
        districtId: route.districtId,
        progress: ((index + routeIndex * 0.31) % count) / count,
        type: (index + routeIndex) % 4 === 0 ? "bus" : "car",
        direction: (routeIndex + index) % 2 ? -1 : 1,
        offset: ((index * 17) % 9) - 4,
      });
    }
  });
  if (vehicleFrameId) cancelAnimationFrame(vehicleFrameId);
  vehicleLastFrame = null;
  vehicleFrameId = requestAnimationFrame(vehicleLoop);
}

function vehicleLoop(timestamp) {
  const canvas = document.getElementById("vehicleCanvas");
  if (!canvas) { vehicleFrameId = null; return; }
  const delta = vehicleLastFrame == null ? 0 : Math.min(32, timestamp - vehicleLastFrame);
  vehicleLastFrame = timestamp;
  drawVehicleFrame(delta);
  vehicleFrameId = requestAnimationFrame(vehicleLoop);
}

function drawVehicleFrame(delta = 0) {
  const canvas = document.getElementById("vehicleCanvas");
  if (!canvas || !cityData) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr * rect.width / 1000, 0, 0, dpr * rect.height / 700, 0, 0);
  ctx.clearRect(0, 0, 1000, 700);

  vehicleSprites.forEach((vehicle) => {
    const district = cityData.districts.find((item) => item.id === vehicle.districtId);
    if (!district || !district.powerOn) return;
    const traffic = district.traffic;
    const speed = (0.018 + (100 - traffic) * 0.00028) * vehicle.direction;
    if (delta > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      vehicle.progress += speed * (delta / 1000);
      if (vehicle.progress > 1.08) vehicle.progress = -0.08;
      if (vehicle.progress < -0.08) vehicle.progress = 1.08;
    }
    const t = Math.max(0, Math.min(1, vehicle.progress));
    const route = vehicle.route;
    const dx = route.p1.x - route.p0.x;
    const dy = route.p1.y - route.p0.y;
    const length = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const x = route.p0.x + dx * t;
    const y = route.p0.y + dy * t;
    const normalX = length ? -dy / length : 0;
    const normalY = length ? dx / length : 0;
    const px = x + normalX * vehicle.offset;
    const py = y + normalY * vehicle.offset;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);
    if (vehicle.type === "bus") {
      ctx.fillStyle = "#d7dde2";
      ctx.fillRect(-6, -3.2, 12, 6.4);
      ctx.fillStyle = "#587f91";
      ctx.fillRect(-3.5, -2.5, 7, 2);
    } else {
      ctx.fillStyle = levelColor(traffic);
      ctx.fillRect(-4, -2.2, 8, 4.4);
      ctx.fillStyle = "#dfe9ed";
      ctx.fillRect(-1.5, -1.7, 3, 3);
    }
    ctx.restore();
  });
}

function renderFlowParticles() {
  const particleLayer = document.getElementById("particleLayer");
  if (!particleLayer || !cityData) return;
  particleLayer.innerHTML = "";
  startVehicleAnimation();
}

function renderTelemetryArcs() {
  if (!cityData) return;
  const district = cityData.districts.find((item) => item.id === selectedDistrictId);
  const routeLayer = document.getElementById("routeLayer");
  if (!district) return;
  const position = mapPositions[district.id];
  const sources = district.id === "residential" || district.id === "industrial"
    ? "M430 390 C470 390 470 330 500 330"
    : "M500 330 C510 360 560 390 610 390";
  const arc = `<path class="telemetry-arc" d="${sources} C${position.x - 70} ${position.y - 40} ${position.x - 20} ${position.y - 15} ${position.x} ${position.y}"/>`;
  routeLayer.insertAdjacentHTML("beforeend", arc);
}

function renderMap() {
  if (!cityData) return;
  const visibleIds = new Set(filteredDistricts().map((district) => district.id));
  const pinLayer = document.getElementById("pinLayer");
  const routeLayer = document.getElementById("routeLayer");
  const particleLayer = document.getElementById("particleLayer");

  document.querySelectorAll(".zone").forEach((zone) => {
    const id = zone.id.replace("zone-", "");
    const district = cityData.districts.find((item) => item.id === id);
    zone.classList.toggle("selected", id === selectedDistrictId);
    zone.classList.toggle("power-off", district ? !district.powerOn : false);
  });

  routeLayer.innerHTML = cityData.districts.map((district) => {
    const visible = visibleIds.has(district.id);
    return `<path d="${zoneRoutes[district.id]}" class="${selectedDistrictId === district.id && visible ? "visible" : ""}"></path>`;
  }).join("");

  renderTelemetryArcs();
  renderFlowParticles();

  const trafficById = Object.fromEntries(cityData.districts.map((district) => [district.id, district]));
  document.querySelectorAll(".roads path").forEach((road, index) => {
    const district = [trafficById.commercial, trafficById.commercial, trafficById.industrial,
      trafficById.residential, trafficById.green, trafficById.residential, trafficById.commercial][index];
    road.style.stroke = district ? levelColor(district.traffic) : "#9aa6af";
    const activeJam = district?.activeEvent?.type === "TRAFFIC_JAM";
    road.style.opacity = district && !district.powerOn ? ".22" : activeJam ? ".58" : ".34";
    road.style.strokeWidth = activeJam ? "2.5" : "1.8";
  });

  const residentialPowered = cityData.districts.find((district) => district.id === "residential")?.powerOn;
  const commercialPowered = cityData.districts.find((district) => district.id === "commercial")?.powerOn;
  const industrialPowered = cityData.districts.find((district) => district.id === "industrial")?.powerOn;
  const greenPowered = cityData.districts.find((district) => district.id === "green")?.powerOn;
  document.querySelectorAll(".aerial-blocks rect").forEach((block, index) => {
    const powered = index < 3 ? residentialPowered : index < 7 ? commercialPowered : index < 10 ? industrialPowered : greenPowered;
    block.classList.toggle("outage-dim", !powered);
  });

  pinLayer.innerHTML = cityData.districts.map((district) => {
    if (!visibleIds.has(district.id)) return "";
    const position = mapPositions[district.id];
    const color = levelColor(district.traffic);
    const eventPulse = district.activeEvent
      ? `<circle class="pin-pulse" cx="${position.x}" cy="${position.y}" stroke="${district.activeEvent.type === "POWER_OUTAGE" ? "#d94a4a" : color}"></circle>`
      : "";
    const eventCode = district.activeEvent?.type === "TRAFFIC_JAM"
      ? "JAM"
      : district.activeEvent?.type === "POWER_OUTAGE" ? "OUT" : "";
    const eventCopy = district.activeEvent
      ? ` · ${eventCode} ${formatDuration(district.activeEvent.startedAt)}`
      : "";
    return `
      <g class="map-pin ${district.powerOn ? "" : "power-off"}" data-id="${district.id}" role="button" tabindex="0" aria-label="${district.name}, traffic ${district.traffic}">
        ${eventPulse}
        <circle class="pin-core" cx="${position.x}" cy="${position.y}" r="16" fill="${color}"></circle>
        <text class="pin-label" x="${position.x}" y="${position.y - 38}" text-anchor="middle">${district.name}</text>
        <text class="pin-sublabel" x="${position.x}" y="${position.y - 23}" text-anchor="middle">${district.traffic}${eventCopy}</text>
      </g>`;
  }).join("");

  pinLayer.querySelectorAll(".map-pin").forEach((pin) => {
    const choose = () => selectDistrict(pin.dataset.id, true);
    const syncHover = (hovered) => {
      pin.classList.toggle("hovered", hovered);
      const card = document.querySelector(`.district-card[data-id="${pin.dataset.id}"]`);
      card?.classList.toggle("hovered", hovered);
    };
    pin.addEventListener("mouseenter", () => syncHover(true));
    pin.addEventListener("mouseleave", () => syncHover(false));
    pin.addEventListener("click", choose);
    pin.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") choose();
    });
  });
  if (xrayEnabled) renderXray();
}

function selectDistrict(id, openDetails) {
  selectedDistrictId = id;
  renderDistricts();
  if (openDetails) openDetailModal(id);
}

function renderEvents() {
  const log = document.getElementById("eventLog");
  log.innerHTML = eventsList.length
    ? eventsList.map((event) => `
      <li class="log-item log-${event.type}">
        <div class="log-meta"><strong>${event.type}</strong><span>${formatTime(event.timestamp)}</span></div>
        <div>${event.message}</div>
      </li>`).join("")
    : `<li class="log-item">No events yet.</li>`;
}

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
  if (id === "detailModal") selectedDistrictId = null;
  renderDistricts();
}

function openDetailModal(id) {
  selectedDistrictId = id;
  updateDetailModal();
  openModal("detailModal");
}

function updateDetailModal() {
  if (!cityData) return;
  const district = cityData.districts.find((item) => item.id === selectedDistrictId);
  if (!district) return;
  document.getElementById("detailTitle").textContent = district.name;
  const eventText = district.activeEvent
    ? `<div class="event-tag" style="margin:0 0 10px">${district.activeEvent.type} · ${formatDuration(district.activeEvent.startedAt)}</div>`
    : "";
  document.getElementById("detailBody").innerHTML = `
    <p class="detail-status">Power status: <strong>${district.powerOn ? "Online" : "Powered Off"}</strong></p>
    ${eventText}
    <div class="detail-metrics">
      ${detailMetric("Traffic", district.traffic)}
      ${detailMetric("Power", district.power)}
      ${detailMetric("Pollution", district.pollution)}
    </div>
    <div class="detail-actions">
      <button id="pinDistrictToggle" type="button" class="copy-button ${pinnedDistricts.has(district.id) ? "active" : ""}">
        ${pinnedDistricts.has(district.id) ? "Unpin District" : "Pin District"}
      </button>
      <button id="copyDetailSnapshot" type="button" class="copy-button">Copy Snapshot</button>
    </div>`;
  document.getElementById("pinDistrictToggle").addEventListener("click", () => {
    pinnedDistricts.has(district.id) ? pinnedDistricts.delete(district.id) : pinnedDistricts.add(district.id);
    updateDetailModal();
    renderDistricts();
  });
  document.getElementById("copyDetailSnapshot").addEventListener("click", () => copySnapshot());
}

function detailMetric(label, value) {
  return `<div class="detail-metric"><span>${label}</span><strong class="text-${levelClass(value)}">${value}</strong></div>`;
}

async function triggerAction(id, action) {
  pendingActions.add(id);
  renderDistricts();
  updateXrayHud();
  try {
    const response = await fetch(`${API}/api/districts/${id}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Action failed");
    showToast(data.message || "Action completed", "success");
    flashedDistricts.add(id);
    setTimeout(() => {
      flashedDistricts.delete(id);
      renderDistricts();
    }, 1200);
    await Promise.all([fetchCity(), fetchEvents()]);
  } catch (error) {
    traceEvents.unshift({ timestamp: Date.now(), type: "action_error", districtId: id, action, error: error.message });
    traceEvents.splice(60);
    showToast(error.message || "Action failed", "error");
  } finally {
    pendingActions.delete(id);
    renderDistricts();
    updateXrayHud();
  }
}

async function fetchCity() {
  const response = await fetch(`${API}/api/city`);
  if (!response.ok) throw new Error("City fetch failed");
  cityData = await response.json();
  captureSnapshot();
  renderSummary(cityData.summary);
  renderAlertStrip(cityData.districts);
  renderDistricts();
  updateDetailModal();
}

async function fetchEvents() {
  const url = latestEventTimestamp
    ? `${API}/api/events?since=${latestEventTimestamp}`
    : `${API}/api/events`;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Events fetch failed");
  const rows = await response.json();
  if (rows.length) {
    latestEventTimestamp = Math.max(latestEventTimestamp, ...rows.map((event) => event.timestamp));
    const seen = new Set(eventsList.map((event) => event.id));
    eventsList = [...rows.filter((event) => !seen.has(event.id)).reverse(), ...eventsList].slice(0, 60);
  }
  renderEvents();
}

function updateChartTheme() {
  if (!historyChart) return;
  const dark = document.documentElement.dataset.theme === "dark";
  historyChart.options.scales.x.ticks.color = dark ? "#9aa7b6" : "#718096";
  historyChart.options.scales.y.ticks.color = dark ? "#9aa7b6" : "#718096";
  historyChart.options.scales.x.grid.color = dark ? "rgba(188,202,220,.08)" : "rgba(67,84,105,.10)";
  historyChart.options.scales.y.grid.color = dark ? "rgba(188,202,220,.08)" : "rgba(67,84,105,.10)";
  historyChart.update();
}

async function fetchHistory() {
  const response = await fetch(`${API}/api/city/history?limit=20`);
  if (!response.ok) throw new Error("History fetch failed");
  const rows = await response.json();
  const labels = rows.map((history) => formatTime(history.timestamp));
  const happiness = rows.map((history) => history.happiness);
  const pollution = rows.map((history) => history.avgPollution);
  const context = document.getElementById("historyChart").getContext("2d");

  if (!historyChart) {
    historyChart = new Chart(context, {
      type: "line",
      data: {
        labels,
        datasets: [
          { label: "Happiness", data: happiness, borderColor: "#20a464", backgroundColor: "rgba(32,164,100,.08)", fill: true, tension: 0.35, pointRadius: 1.5 },
          { label: "Pollution", data: pollution, borderColor: "#d94a4a", backgroundColor: "rgba(217,74,74,.07)", fill: true, tension: 0.35, pointRadius: 1.5 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { intersect: false, mode: "index" },
        plugins: { legend: { labels: { usePointStyle: true, boxWidth: 7, font: { family: "Segoe UI", size: 10 } } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 6, font: { size: 9 } } },
          y: { min: 0, max: 100, grid: { drawBorder: false }, ticks: { font: { size: 9 } } },
        },
      },
    });
  } else {
    historyChart.data.labels = labels;
    historyChart.data.datasets[0].data = happiness;
    historyChart.data.datasets[1].data = pollution;
    historyChart.update();
  }
  updateChartTheme();
}

function captureSnapshot() {
  if (!cityData) return;
  snapshotHistory.unshift({
    timestamp: Date.now(),
    districts: cityData.districts.map((district) => ({
      ...district,
      activeEvent: district.activeEvent ? { ...district.activeEvent } : null,
    })),
    summary: { ...cityData.summary },
  });
  snapshotHistory = snapshotHistory.slice(0, 12);
  updateSnapshotScrubber();
  if (snapshotOffset > 0) {
    cityData = snapshotHistory[snapshotOffset] || snapshotHistory[0];
    renderSummary(cityData.summary);
    renderDistricts();
    updateDetailModal();
  }
}

function updateSnapshotScrubber() {
  const range = document.getElementById("snapshotRange");
  const label = document.getElementById("snapshotLabel");
  const badge = document.getElementById("historicalBadge");
  if (!range || !label || !badge) return;
  range.max = String(Math.max(0, snapshotHistory.length - 1));
  range.value = String(snapshotOffset);
  if (snapshotOffset === 0) {
    label.textContent = "Live";
    badge.classList.add("hidden");
  } else {
    const snapshot = snapshotHistory[snapshotOffset];
    label.textContent = snapshot ? `-${snapshotOffset * 2}s` : "Historical";
    badge.classList.remove("hidden");
  }
}

function showSnapshot(snapshotOffsetValue) {
  snapshotOffset = snapshotOffsetValue;
  if (!snapshotHistory.length) return;
  const snapshot = snapshotHistory[snapshotOffset] || snapshotHistory[0];
  cityData = snapshot;
  renderSummary(snapshot.summary);
  renderDistricts();
  updateDetailModal();
  updateSnapshotScrubber();
}

async function copySnapshot() {
  const snapshot = snapshotOffset > 0 && snapshotHistory[snapshotOffset]
    ? snapshotHistory[snapshotOffset]
    : snapshotHistory[0] || cityData;
  const payload = JSON.stringify({
    capturedAt: snapshot?.timestamp ? new Date(snapshot.timestamp).toISOString() : new Date().toISOString(),
    historicalOffsetSeconds: snapshotOffset * 2,
    view: snapshotOffset ? "historical" : "live",
    summary: snapshot?.summary || cityData?.summary,
    districts: snapshot?.districts || cityData?.districts,
  }, null, 2);
  try {
    await navigator.clipboard.writeText(payload);
    showToast("Snapshot copied", "success");
  } catch {
    showToast("Clipboard unavailable", "error");
  }
}

function updateResilienceCounter() {
  const errors = document.getElementById("retryErrorCount");
  const successes = document.getElementById("retrySuccessCount");
  if (errors) errors.textContent = String(retryErrorCount);
  if (successes) successes.textContent = String(retrySuccessCount);
}

function updateXrayHud() {
  const hud = document.getElementById("xrayHud");
  const rtt = document.getElementById("pollRtt");
  const locks = document.getElementById("actionLockCount");
  if (rtt) rtt.textContent = `RTT ${lastPollRtt == null ? "--" : lastPollRtt} ms`;
  const drawerRtt = document.getElementById("pollRttDrawer");
  if (drawerRtt) drawerRtt.textContent = `${lastPollRtt == null ? "--" : lastPollRtt} ms`;
  if (locks) locks.textContent = `${pendingActions.size} lock${pendingActions.size === 1 ? "" : "s"}`;
  hud?.classList.toggle("hidden", !xrayEnabled);
  if (xrayEnabled) renderXray();
}

function toggleXray(force) {
  xrayEnabled = typeof force === "boolean" ? force : !xrayEnabled;
  document.getElementById("xrayLayer")?.classList.toggle("active", xrayEnabled);
  document.getElementById("cityMap")?.classList.toggle("xray-active", xrayEnabled);
  const button = document.getElementById("toggleXray");
  if (button) button.innerHTML = `X-Ray: ${xrayEnabled ? "On" : "Off"} <kbd>Alt+X</kbd>`;
  updateXrayHud();
}

function renderXray() {
  const layer = document.getElementById("xrayLayer");
  if (!layer) return;
  if (!xrayEnabled) { layer.innerHTML = ""; return; }
  const bounds = {
    residential: "M90 120H430V330H90Z",
    commercial: "M430 120H920V330H430Z",
    industrial: "M90 330H500V620H90Z",
    green: "M500 330H920V620H500Z",
  };
  layer.innerHTML = (cityData?.districts || []).map((district) =>
    `<path class="hitbox ${pendingActions.has(district.id) ? "locked" : ""}" d="${bounds[district.id] || ""}">
      <title>${district.name}: ${pendingActions.has(district.id) ? "ACTION LOCK" : "hitbox idle"} · traffic ${district.traffic}</title>
    </path>`
  ).join("");
}

function exportTrace() {
  const exportedAt = new Date().toISOString();
  const header = {
    type: "trace_header",
    exportedAt,
    pollRttMs: lastPollRtt,
    retryErrors: retryErrorCount,
    successfulRecoveries: retrySuccessCount,
    pendingActionLocks: [...pendingActions],
    pinnedDistricts: [...pinnedDistricts],
  };
  const lines = [
    header,
    ...snapshotHistory.map((snapshot) => ({ type: "snapshot", ...snapshot })),
    ...traceEvents.map((event) => ({ type: "client_event", ...event })),
  ].map((line) => JSON.stringify(line)).join("\n");
  const blob = new Blob([lines + "\n"], { type: "application/x-ndjson" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `living-city-trace-${Date.now()}.jsonl`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  showToast("Trace exported", "success");
}

const paletteCommands = [
  { label: "Jump to Residential", keywords: "district residential", run: () => selectDistrict("residential", false) },
  { label: "Jump to Commercial", keywords: "district commercial", run: () => selectDistrict("commercial", false) },
  { label: "Jump to Industrial", keywords: "district industrial", run: () => selectDistrict("industrial", false) },
  { label: "Jump to Green Zone", keywords: "district green", run: () => selectDistrict("green", false) },
  { label: "Switch to Map", keywords: "map style", run: () => applyMapMode("map") },
  { label: "Switch to Satellite", keywords: "satellite style", run: () => applyMapMode("satellite") },
  { label: "Toggle Theme", keywords: "theme dark light", run: () => applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light") },
  { label: "Toggle Telemetry X-Ray", keywords: "xray overlay alt", run: () => toggleXray() },
];

function openCommandPalette() {
  const palette = document.getElementById("commandPalette");
  palette.classList.remove("hidden");
  const input = document.getElementById("commandInput");
  input.value = "";
  renderCommandList("");
  setTimeout(() => input.focus(), 0);
}

function closeCommandPalette() {
  document.getElementById("commandPalette").classList.add("hidden");
}

function toggleShortcuts() {
  const modal = document.getElementById("shortcutsModal");
  if (modal.classList.contains("hidden")) openModal("shortcutsModal");
  else closeModal("shortcutsModal");
  if (!modal.classList.contains("hidden")) modal.querySelector("[data-close-modal]")?.focus();
}

function renderCommandList(query) {
  const list = document.getElementById("commandList");
  const needle = query.trim().toLowerCase();
  const matches = paletteCommands.filter((command) =>
    `${command.label} ${command.keywords}`.toLowerCase().includes(needle)
  );
  list.innerHTML = matches.length
    ? matches.map((command, index) =>
      `<button type="button" data-command-index="${paletteCommands.indexOf(command)}" class="${index === 0 ? "active" : ""}">
        <span>${command.label}</span><kbd>↵</kbd>
      </button>`
    ).join("")
    : `<div class="command-empty">No matching commands</div>`;
  list.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => runPaletteCommand(Number(button.dataset.commandIndex)));
  });
}

function runPaletteCommand(index) {
  closeCommandPalette();
  paletteCommands[index]?.run();
}

async function poll() {
  const pollStartedAt = performance.now();
  try {
    await Promise.all([fetchCity(), fetchEvents(), fetchHistory()]);
    lastPollRtt = Math.round(performance.now() - pollStartedAt);
    traceEvents.unshift({ timestamp: Date.now(), type: "poll_success", rttMs: lastPollRtt });
    traceEvents.splice(60);
    retrySuccessCount += 1;
    updateResilienceCounter();
    updateXrayHud();
    setConnectionStatus(true);
  } catch (error) {
    lastPollRtt = Math.round(performance.now() - pollStartedAt);
    traceEvents.unshift({ timestamp: Date.now(), type: "poll_error", rttMs: lastPollRtt, error: error.message });
    traceEvents.splice(60);
    retryErrorCount += 1;
    updateResilienceCounter();
    setConnectionStatus(false);
  } finally {
    if (isFirstLoad) {
      isFirstLoad = false;
      document.getElementById("loadingOverlay").classList.add("hidden");
    }
  }
}

initializeTheme();
applyMapMode(mapMode);
applyView3d(view3dEnabled);
applySensorMode(Number(localStorage.getItem("living-city-sensor-mode") || 0));
initializeInspectorDrag();
updateResilienceCounter();
document.querySelectorAll("#modeToggle button").forEach((button) => {
  button.addEventListener("click", () => applyMapMode(button.dataset.mode));
});
document.getElementById("toggle3d").addEventListener("click", () => applyView3d(!view3dEnabled));
document.getElementById("resetView").addEventListener("click", () => applyView3d(false));
document.getElementById("filterSelect").addEventListener("change", renderDistricts);
document.getElementById("sortSelect").addEventListener("change", renderDistricts);
document.getElementById("themeToggle").addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
});
document.getElementById("openTelemetry").addEventListener("click", () => openModal("telemetryModal"));
document.getElementById("shortcutsButton").addEventListener("click", toggleShortcuts);
document.getElementById("toggleXray").addEventListener("click", () => toggleXray());
document.getElementById("exportTrace").addEventListener("click", () => exportTrace());
document.getElementById("snapshotRange").addEventListener("input", (event) => {
  showSnapshot(Number(event.target.value));
});
document.getElementById("copySnapshot").addEventListener("click", () => copySnapshot());
document.getElementById("pinSelectedToggle").addEventListener("click", () => {
  if (!selectedDistrictId) {
    const first = filteredDistricts()[0];
    if (first) selectedDistrictId = first.id;
  }
  if (!selectedDistrictId) return;
  pinnedDistricts.has(selectedDistrictId)
    ? pinnedDistricts.delete(selectedDistrictId)
    : pinnedDistricts.add(selectedDistrictId);
  renderDistricts();
  updateDetailModal();
});
document.getElementById("collapseInspector").addEventListener("click", () => {
  document.getElementById("inspector").classList.toggle("collapsed");
});
document.querySelectorAll("[data-close-modal]").forEach((button) => {
  button.addEventListener("click", () => closeModal(button.dataset.closeModal));
});
document.getElementById("commandInput").addEventListener("input", (event) => renderCommandList(event.target.value));
document.getElementById("commandInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    const first = document.querySelector("#commandList button");
    if (first) runPaletteCommand(Number(first.dataset.commandIndex));
  }
});
document.querySelector(".palette-backdrop").addEventListener("click", closeCommandPalette);
document.addEventListener("keydown", (event) => {
  const target = event.target;
  const isTextEntry = target instanceof HTMLElement &&
    (target.matches("input, textarea, select") || target.isContentEditable);
  if (!isTextEntry && event.key === "?") {
    event.preventDefault();
    toggleShortcuts();
    return;
  }
  if (event.ctrlKey && (event.key.toLowerCase() === "k" || event.code === "KeyK")) {
    event.preventDefault();
    openCommandPalette();
    return;
  }
  if (event.altKey && event.key.toLowerCase() === "x") {
    event.preventDefault();
    toggleXray();
    return;
  }
  if (event.altKey && event.key.toLowerCase() === "l") {
    event.preventDefault();
    cycleSensorMode();
    return;
  }
  if (event.key === "Escape") {
    if (!document.getElementById("shortcutsModal").classList.contains("hidden")) {
      closeModal("shortcutsModal");
      return;
    }
    if (!document.getElementById("commandPalette").classList.contains("hidden")) {
      closeCommandPalette();
      return;
    }
    closeModal("telemetryModal");
    closeModal("detailModal");
    return;
  }
  if (/^[1-4]$/.test(event.key)) {
    const districts = ["residential", "commercial", "industrial", "green"];
    const id = districts[Number(event.key) - 1];
    if (cityData?.districts.some((district) => district.id === id)) selectDistrict(id, false);
  }
});

poll();
setInterval(poll, 2000);
window.addEventListener("resize", () => applyInspectorOffset(inspectorOffset, false));
window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => startVehicleAnimation());
setInterval(() => {
  renderAlertStrip(cityData?.districts || []);
  renderDistricts();
  updateDetailModal();
}, 1000);
