const API = "http://localhost:4000";
let cityData = null, eventsList = [], latestEventTimestamp = 0;
const pendingActions = new Set(), flashedDistricts = new Set();
let isFirstLoad = true, selectedDistrictId = null, historyChart = null;

const getLevelClass = (v) => (v <= 39 ? "low" : v <= 69 ? "medium" : "high");
const formatTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function formatDuration(startedAt) {
  const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
function showToast(msg, type = "success") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.getElementById("toastContainer").appendChild(el);
  setTimeout(() => el.remove(), 3500);
}
function setConnectionStatus(online) {
  document.getElementById("connectionBanner").classList.toggle("hidden", online);
  document.getElementById("liveStatus").classList.toggle("offline", !online);
  document.getElementById("liveStatusText").textContent = online ? "Live • Polling 2s" : "Offline • Retrying";
}
function renderMetric(label, value) {
  const lvl = getLevelClass(value);
  return `<div class="metric"><div class="metric-row"><span>${label}</span><strong class="text-${lvl}">${value}</strong></div><div class="progress-track"><div class="progress-fill level-${lvl}" style="width:${value}%"></div></div></div>`;
}
function renderSummary(s) {
  for (const [vId, bId, val] of [["avgHappiness","barHappiness",s.happiness],["avgTraffic","barTraffic",s.avgTraffic],["avgPower","barPower",s.avgPower],["avgPollution","barPollution",s.avgPollution]]) {
    const lvl = getLevelClass(val);
    document.getElementById(vId).textContent = val;
    document.getElementById(vId).className = `summary-value text-${lvl}`;
    document.getElementById(bId).style.width = `${val}%`;
    document.getElementById(bId).className = `progress-fill level-${lvl}`;
  }
}
function renderAlertBanner(districts) {
  const active = districts.filter((d) => d.activeEvent);
  const banner = document.getElementById("alertBanner");
  if (!active.length) return banner.classList.add("hidden");
  document.getElementById("alertBannerText").textContent = "Active Event Alert: " + active.map((d) => `${d.name} (${d.activeEvent.type} • ${formatDuration(d.activeEvent.startedAt)})`).join(" | ");
  banner.classList.remove("hidden");
}
function renderDistricts() {
  if (!cityData) return;
  const f = document.getElementById("filterSelect").value, s = document.getElementById("sortSelect").value;
  let list = [...cityData.districts];
  if (f === "events") list = list.filter((d) => d.activeEvent);
  if (f === "power_off") list = list.filter((d) => !d.powerOn);
  if (s === "pollution_desc") list.sort((a, b) => b.pollution - a.pollution);
  if (s === "traffic_desc") list.sort((a, b) => b.traffic - a.traffic);
  if (s === "power_desc") list.sort((a, b) => b.power - a.power);

  const grid = document.getElementById("districtsGrid");
  if (!list.length) return void (grid.innerHTML = `<div class="panel" style="grid-column:1/-1;text-align:center;">No districts match filter.</div>`);

  grid.innerHTML = list.map((d) => {
    const busy = pendingActions.has(d.id), flash = flashedDistricts.has(d.id);
    const cls = ["district-card", !d.powerOn ? "power-off" : "", d.activeEvent ? "has-event" : "", flash ? "action-flash" : ""].filter(Boolean).join(" ");
    const ev = d.activeEvent ? `<div class="badge-event">${d.activeEvent.type} • ${formatDuration(d.activeEvent.startedAt)}</div>` : "";
    return `<article class="${cls}" data-id="${d.id}">
      <div class="card-header"><span class="card-title">${d.name}</span><span class="badge ${d.powerOn ? "badge-on" : "badge-off"}">${d.powerOn ? "Power On" : "Power Off"}</span></div>
      ${ev}${renderMetric("Traffic", d.traffic)}${renderMetric("Power", d.power)}${renderMetric("Pollution", d.pollution)}
      <div class="actions-row">
        <button class="action-btn" data-action="add_bus" data-district="${d.id}" ${busy ? "disabled" : ""}>Add Bus</button>
        <button class="action-btn" data-action="plant_trees" data-district="${d.id}" ${busy || !d.powerOn ? "disabled" : ""}>Trees</button>
        <button class="action-btn" data-action="toggle_power" data-district="${d.id}" ${busy ? "disabled" : ""}>${d.powerOn ? "Power Off" : "Power On"}</button>
      </div>
    </article>`;
  }).join("");

  grid.querySelectorAll(".district-card").forEach((c) => c.addEventListener("click", (e) => { if (!e.target.closest("button")) openDetailModal(c.dataset.id); }));
  grid.querySelectorAll(".action-btn").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); triggerAction(b.dataset.district, b.dataset.action); }));
}
function renderEvents() {
  const ul = document.getElementById("eventLog");
  ul.innerHTML = eventsList.length ? eventsList.map((ev) => `<li class="log-item log-${ev.type}"><div class="log-meta"><strong>${ev.type}</strong><span>${formatTime(ev.timestamp)}</span></div><div>${ev.message}</div></li>`).join("") : `<li class="log-item muted">No events yet.</li>`;
}
function openDetailModal(id) { selectedDistrictId = id; updateDetailModal(); document.getElementById("detailModal").classList.remove("hidden"); }
function updateDetailModal() {
  const d = cityData?.districts.find((x) => x.id === selectedDistrictId);
  if (!d) return;
  document.getElementById("detailTitle").textContent = `${d.name} District`;
  document.getElementById("detailBody").innerHTML = `<p class="muted" style="margin-bottom:0.8rem;">Status: <strong>${d.powerOn ? "Online" : "Powered Off"}</strong></p>${d.activeEvent ? `<div class="badge-event">${d.activeEvent.type} • ${formatDuration(d.activeEvent.startedAt)}</div>` : ""}${renderMetric("Traffic", d.traffic)}${renderMetric("Power", d.power)}${renderMetric("Pollution", d.pollution)}`;
}
async function triggerAction(id, action) {
  pendingActions.add(id); renderDistricts();
  try {
    const res = await fetch(`${API}/api/districts/${id}/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Action failed");
    showToast(data.message || "Success", "success");
    flashedDistricts.add(id); setTimeout(() => { flashedDistricts.delete(id); renderDistricts(); }, 1200);
    await Promise.all([fetchCity(), fetchEvents()]);
  } catch (err) { showToast(err.message, "error"); }
  finally { pendingActions.delete(id); renderDistricts(); }
}
async function fetchCity() {
  const res = await fetch(`${API}/api/city`);
  if (!res.ok) throw new Error("City fetch failed");
  cityData = await res.json();
  renderSummary(cityData.summary); renderAlertBanner(cityData.districts); renderDistricts(); updateDetailModal();
}
async function fetchEvents() {
  const url = latestEventTimestamp ? `${API}/api/events?since=${latestEventTimestamp}` : `${API}/api/events`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Events fetch failed");
  const rows = await res.json();
  if (rows.length) {
    latestEventTimestamp = Math.max(latestEventTimestamp, ...rows.map((e) => e.timestamp));
    const seen = new Set(eventsList.map((e) => e.id));
    eventsList = [...rows.filter((e) => !seen.has(e.id)).reverse(), ...eventsList].slice(0, 60);
  }
  renderEvents();
}
async function fetchHistory() {
  const res = await fetch(`${API}/api/city/history?limit=20`);
  if (!res.ok) throw new Error("History fetch failed");
  const rows = await res.json();
  const labels = rows.map((h) => formatTime(h.timestamp));
  const happiness = rows.map((h) => h.happiness), pollution = rows.map((h) => h.avgPollution);
  const ctx = document.getElementById("historyChart").getContext("2d");
  if (!historyChart) {
    historyChart = new Chart(ctx, { type: "line", data: { labels, datasets: [
      { label: "Happiness", data: happiness, borderColor: "#22c55e", tension: 0.3 },
      { label: "Pollution", data: pollution, borderColor: "#ef4444", tension: 0.3 },
    ]}, options: { responsive: true, maintainAspectRatio: false, scales: { y: { min: 0, max: 100 } } } });
  } else {
    historyChart.data.labels = labels; historyChart.data.datasets[0].data = happiness; historyChart.data.datasets[1].data = pollution; historyChart.update();
  }
}
async function poll() {
  try { await Promise.all([fetchCity(), fetchEvents(), fetchHistory()]); setConnectionStatus(true); }
  catch { setConnectionStatus(false); }
  finally { if (isFirstLoad) { isFirstLoad = false; document.getElementById("loadingOverlay").classList.add("hidden"); } }
}
document.getElementById("filterSelect").addEventListener("change", renderDistricts);
document.getElementById("sortSelect").addEventListener("change", renderDistricts);
document.getElementById("closeModal").addEventListener("click", () => { selectedDistrictId = null; document.getElementById("detailModal").classList.add("hidden"); });
document.getElementById("modalBackdrop").addEventListener("click", () => { selectedDistrictId = null; document.getElementById("detailModal").classList.add("hidden"); });
poll(); setInterval(poll, 2000);
