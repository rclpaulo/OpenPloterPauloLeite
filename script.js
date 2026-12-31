// ============================================================================
// Plotter Náutico Web - Estilo OpenCPN (Versão Completa e Corrigida)
// Salve este conteúdo como script.js na mesma pasta de index.html e style.css
// ============================================================================

const state = {
  mode: "pan", // "pan" | "waypoint" | "route" | "measure"
  waypoints: [],
  selectedWpIds: [],
  routes: [],
  activeRoutePoints: [],
  activeRouteLayer: null,
  measurePoints: [],
  measureLayer: null,
  pendingChartFiles: [],
  loadedCharts: [],
  chartCounter: 0,
  aisSocket: null,
  aisConnected: false,
  aisVessels: new Map()
};

// Inicialização do Mapa (Leaflet)
const map = L.map("map", {
  center: [-2.55, -44.35],
  zoom: 10,
  preferCanvas: true
});

// Camadas Base sem marca d'água para uso local/web
const esriOcean = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 18, attribution: "Esri Ocean" }
);

const esriDark = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 16, attribution: "Esri Dark" }
);

const esriSatellite = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 18, attribution: "Esri Satellite" }
);

const openSeaMap = L.tileLayer(
  "https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png",
  { maxZoom: 18, opacity: 0.85, attribution: "OpenSeaMap" }
);

esriOcean.addTo(map);
openSeaMap.addTo(map);

L.control.layers(
  {
    "Oceano (Esri)": esriOcean,
    "Noturno (Esri Dark)": esriDark,
    "Satélite (Esri)": esriSatellite
  },
  {
    "Balizamento (OpenSeaMap)": openSeaMap
  },
  { position: "topleft" }
).addTo(map);

// Grupos de Camadas
const chartsLayerGroup = L.layerGroup().addTo(map);
const waypointsLayerGroup = L.layerGroup().addTo(map);
const routesLayerGroup = L.layerGroup().addTo(map);
const aisLayerGroup = L.layerGroup().addTo(map);

// ============================================================================
// Funções Náuticas (Distância NM, Rumo Verdadeiro, Formatação)
// ============================================================================

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

function haversineNM(lat1, lon1, lat2, lon2) {
  const R_NM = 3440.065;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingTrue(lat1, lon1, lat2, lon2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function formatNauticalCoord(lat, lon) {
  const latHem = lat >= 0 ? "N" : "S";
  const lonHem = lon >= 0 ? "E" : "W";
  const absLat = Math.abs(lat);
  const absLon = Math.abs(lon);
  const latDeg = Math.floor(absLat);
  const latMin = ((absLat - latDeg) * 60).toFixed(3).padStart(6, "0");
  const lonDeg = Math.floor(absLon);
  const lonMin = ((absLon - lonDeg) * 60).toFixed(3).padStart(6, "0");
  return `${String(latDeg).padStart(2, "0")}° ${latMin}' ${latHem} | ${String(lonDeg).padStart(3, "0")}° ${lonMin}' ${lonHem}`;
}

function formatDuration(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return "0h 00m";
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ============================================================================
// Modos e Navegação nas Abas
// ============================================================================

function setMode(newMode) {
  state.mode = newMode;
  document.querySelectorAll(".tool-btn").forEach((b) => b.classList.remove("active"));

  const btnMap = {
    pan: "btn-pan",
    waypoint: "btn-waypoint",
    route: "btn-route",
    measure: "btn-measure"
  };
  if (btnMap[newMode]) {
    document.getElementById(btnMap[newMode]).classList.add("active");
  }

  const banner = document.getElementById("active-route-banner");
  if (newMode === "route") {
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
    cancelActiveRouteDraft();
  }

  if (newMode !== "measure") {
    clearMeasure();
  }

  document.getElementById("map").style.cursor = newMode === "pan" ? "grab" : "crosshair";
}

function switchTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabId);
  });
  document.querySelectorAll(".tab-content").forEach((c) => {
    c.classList.toggle("active", c.id === tabId);
  });
}

// ============================================================================
// Waypoints e Criação de Derrotas a partir de Waypoints
// ============================================================================

function addWaypoint(lat, lon, customName = null) {
  const id = "wp_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
  const index = state.waypoints.length + 1;
  const name = customName || `WP${String(index).padStart(2, "0")}`;

  const marker = L.circleMarker([lat, lon], {
    radius: 6,
    color: "#f59e0b",
    fillColor: "#fbbf24",
    fillOpacity: 0.95,
    weight: 2
  }).addTo(waypointsLayerGroup);

  marker.bindTooltip(name, {
    permanent: true,
    direction: "right",
    offset: [8, 0],
    className: "wp-label"
  });

  marker.on("click", (e) => {
    if (state.mode === "route") {
      L.DomEvent.stopPropagation(e);
      appendPointToActiveRoute(lat, lon, name);
    }
  });

  const wp = { id, name, lat, lon, marker };
  state.waypoints.push(wp);
  renderWaypointsList();
  return wp;
}

function toggleWpSelection(id) {
  const idx = state.selectedWpIds.indexOf(id);
  if (idx >= 0) {
    state.selectedWpIds.splice(idx, 1);
  } else {
    state.selectedWpIds.push(id);
  }
  renderWaypointsList();
}

function clearWpSelection() {
  state.selectedWpIds = [];
  renderWaypointsList();
}

function createRouteFromSelectedWps() {
  if (state.selectedWpIds.length < 2) {
    alert("Selecione pelo menos 2 waypoints na ordem desejada para gerar a derrota.");
    return;
  }

  const orderedPoints = state.selectedWpIds
    .map((id) => state.waypoints.find((w) => w.id === id))
    .filter(Boolean)
    .map((w) => ({ lat: w.lat, lon: w.lon, name: w.name }));

  if (orderedPoints.length < 2) return;

  const routeName = `Derrota ${orderedPoints[0].name} → ${orderedPoints[orderedPoints.length - 1].name}`;
  createRouteObject(orderedPoints, routeName);
  clearWpSelection();
  switchTab("tab-routes");
}

function removeWaypoint(id) {
  const idx = state.waypoints.findIndex((w) => w.id === id);
  if (idx === -1) return;
  waypointsLayerGroup.removeLayer(state.waypoints[idx].marker);
  state.waypoints.splice(idx, 1);
  state.selectedWpIds = state.selectedWpIds.filter((selId) => selId !== id);
  renderWaypointsList();
}

function renderWaypointsList() {
  const container = document.getElementById("waypoints-list");
  const previewEl = document.getElementById("selected-wps-preview");
  const createBtn = document.getElementById("btn-create-route-from-wps");

  if (state.selectedWpIds.length === 0) {
    previewEl.textContent = "Nenhum (marque os WPs abaixo na ordem)";
    createBtn.disabled = true;
  } else {
    const names = state.selectedWpIds
      .map((id) => state.waypoints.find((w) => w.id === id)?.name)
      .filter(Boolean);
    previewEl.textContent = names.join(" → ");
    createBtn.disabled = names.length < 2;
  }

  if (state.waypoints.length === 0) {
    container.innerHTML = `<p class="empty-msg">Nenhum waypoint plotado. Selecione 📍 Waypoint e clique na carta.</p>`;
    return;
  }

  container.innerHTML = state.waypoints
    .map((wp) => {
      const orderIdx = state.selectedWpIds.indexOf(wp.id);
      const isSelected = orderIdx >= 0;
      const orderBadge = isSelected ? `<span class="badge-count">#${orderIdx + 1}</span>` : "";

      return `
      <div class="nav-card" style="${isSelected ? "border-color:#facc15;" : ""}">
        <div class="nav-card-header">
          <label class="nav-card-title" style="cursor:pointer;">
            <input type="checkbox" ${isSelected ? "checked" : ""} onchange="toggleWpSelection('${wp.id}')" />
            <span>📍 ${wp.name}</span>
            ${orderBadge}
          </label>
          <div class="card-actions">
            <button class="mini-btn" onclick="map.setView([${wp.lat}, ${wp.lon}], 13)" title="Centralizar">🎯</button>
            <button class="del-btn" onclick="removeWaypoint('${wp.id}')" title="Remover">✕</button>
          </div>
        </div>
        <div class="nav-card-meta">${formatNauticalCoord(wp.lat, wp.lon)}</div>
      </div>`;
    })
    .join("");
}

// ============================================================================
// Derrotas (Traçado Livre + Criação por WPs)
// ============================================================================

function appendPointToActiveRoute(lat, lon, label = null) {
  const ptName = label || `P${state.activeRoutePoints.length + 1}`;
  state.activeRoutePoints.push({ lat, lon, name: ptName });

  if (state.activeRouteLayer) {
    routesLayerGroup.removeLayer(state.activeRouteLayer);
  }

  const latlngs = state.activeRoutePoints.map((p) => [p.lat, p.lon]);
  state.activeRouteLayer = L.polyline(latlngs, {
    color: "#ff2a85",
    weight: 3,
    dashArray: "6, 6"
  }).addTo(routesLayerGroup);
}

function cancelActiveRouteDraft() {
  if (state.activeRouteLayer) {
    routesLayerGroup.removeLayer(state.activeRouteLayer);
    state.activeRouteLayer = null;
  }
  state.activeRoutePoints = [];
}

function finishActiveRoute() {
  if (state.activeRoutePoints.length < 2) {
    alert("Adicione pelo menos 2 pontos para concluir a derrota.");
    return;
  }
  const pts = [...state.activeRoutePoints];
  cancelActiveRouteDraft();
  createRouteObject(pts);
  setMode("pan");
  switchTab("tab-routes");
}

function createRouteObject(points, customName = null) {
  const id = "rte_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
  const name = customName || `Derrota ${state.routes.length + 1}`;
  const group = L.layerGroup().addTo(routesLayerGroup);

  const latlngs = points.map((p) => [p.lat, p.lon]);
  L.polyline(latlngs, {
    color: "#ff2a85",
    weight: 3
  }).addTo(group);

  const legs = [];
  let totalDist = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    L.circleMarker([p.lat, p.lon], {
      radius: 4,
      color: "#ffffff",
      fillColor: "#ff2a85",
      fillOpacity: 1,
      weight: 1.5
    }).addTo(group);

    if (i > 0) {
      const prev = points[i - 1];
      const dist = haversineNM(prev.lat, prev.lon, p.lat, p.lon);
      const cog = bearingTrue(prev.lat, prev.lon, p.lat, p.lon);
      totalDist += dist;
      legs.push({
        from: prev.name,
        to: p.name,
        cog,
        dist
      });

      const midLat = (prev.lat + p.lat) / 2;
      const midLon = (prev.lon + p.lon) / 2;
      L.marker([midLat, midLon], { opacity: 0 })
        .bindTooltip(`${String(Math.round(cog)).padStart(3, "0")}° / ${dist.toFixed(2)} NM`, {
          permanent: true,
          direction: "center",
          className: "leg-label"
        })
        .addTo(group);
    }
  }

  state.routes.push({ id, name, points, legs, totalDist, layerGroup: group });
  renderRoutesList();
}

function removeRoute(id) {
  const idx = state.routes.findIndex((r) => r.id === id);
  if (idx === -1) return;
  routesLayerGroup.removeLayer(state.routes[idx].layerGroup);
  state.routes.splice(idx, 1);
  renderRoutesList();
}

function renderRoutesList() {
  const container = document.getElementById("routes-list");
  const speed = parseFloat(document.getElementById("vessel-speed").value) || 10;

  if (state.routes.length === 0) {
    container.innerHTML = `<p class="empty-msg">Nenhuma derrota traçada. Crie na carta, a partir dos WPs ou abra um <strong>.GPX</strong>.</p>`;
    return;
  }

  container.innerHTML = state.routes
    .map((rte) => {
      const totalHours = rte.totalDist / speed;
      const legsRows = rte.legs
        .map(
          (l) => `
          <tr>
            <td>${l.from} → ${l.to}</td>
            <td>${String(Math.round(l.cog)).padStart(3, "0")}°</td>
            <td>${l.dist.toFixed(2)} NM</td>
            <td>${formatDuration(l.dist / speed)}</td>
          </tr>`
        )
        .join("");

      return `
      <div class="nav-card">
        <div class="nav-card-header">
          <span class="nav-card-title">🧭 ${rte.name}</span>
          <button class="del-btn" onclick="removeRoute('${rte.id}')">✕</button>
        </div>
        <div class="nav-card-meta">
          Total: <strong>${rte.totalDist.toFixed(2)} NM</strong> | ETA (${speed} kn): <strong>${formatDuration(totalHours)}</strong>
        </div>
        <table class="leg-table">
          <thead>
            <tr><th>Pernada</th><th>Rumo</th><th>Dist</th><th>Tempo</th></tr>
          </thead>
          <tbody>${legsRows}</tbody>
        </table>
      </div>`;
    })
    .join("");
}

// ============================================================================
// Régua Rápida (EBL / VRM)
// ============================================================================

function handleMeasureClick(lat, lon) {
  if (state.measurePoints.length >= 2) {
    clearMeasure();
  }
  state.measurePoints.push([lat, lon]);

  if (state.measurePoints.length === 2) {
    const [p1, p2] = state.measurePoints;
    const dist = haversineNM(p1[0], p1[1], p2[0], p2[1]);
    const cog = bearingTrue(p1[0], p1[1], p2[0], p2[1]);

    state.measureLayer = L.polyline([p1, p2], {
      color: "#38bdf8",
      weight: 2,
      dashArray: "4, 4"
    }).addTo(map);

    state.measureLayer
      .bindTooltip(`EBL: ${String(Math.round(cog)).padStart(3, "0")}° | VRM: ${dist.toFixed(2)} NM`, {
        permanent: true,
        className: "leg-label"
      })
      .openTooltip();
  }
}

function clearMeasure() {
  if (state.measureLayer) {
    map.removeLayer(state.measureLayer);
    state.measureLayer = null;
  }
  state.measurePoints = [];
}

// ============================================================================
// Importação e Exportação GPX
// ============================================================================

function exportGPX() {
  if (state.waypoints.length === 0 && state.routes.length === 0) {
    alert("Não há waypoints ou derrotas para exportar.");
    return;
  }

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Plotter Nautico Web" xmlns="http://www.topografix.com/GPX/1/1">
`;

  state.waypoints.forEach((wp) => {
    xml += `  <wpt lat="${wp.lat.toFixed(6)}" lon="${wp.lon.toFixed(6)}">
    <name>${escapeXml(wp.name)}</name>
  </wpt>
`;
  });

  state.routes.forEach((rte) => {
    xml += `  <rte>
    <name>${escapeXml(rte.name)}</name>
`;
    rte.points.forEach((p) => {
      xml += `    <rtept lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">
      <name>${escapeXml(p.name)}</name>
    </rtept>
`;
    });
    xml += `  </rte>
`;
  });

  xml += `</gpx>`;

  const blob = new Blob([xml], { type: "application/gpx+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `derrota_plotter_${new Date().toISOString().slice(0, 10)}.gpx`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importGPXFile(file) {
  const text = await file.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, "application/xml");

  const wpts = doc.querySelectorAll("wpt");
  wpts.forEach((w) => {
    const lat = parseFloat(w.getAttribute("lat"));
    const lon = parseFloat(w.getAttribute("lon"));
    const name = w.querySelector("name")?.textContent || null;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      addWaypoint(lat, lon, name);
    }
  });

  const rtes = doc.querySelectorAll("rte");
  rtes.forEach((r) => {
    const name = r.querySelector("name")?.textContent || null;
    const pts = [];
    r.querySelectorAll("rtept").forEach((rp, idx) => {
      const lat = parseFloat(rp.getAttribute("lat"));
      const lon = parseFloat(rp.getAttribute("lon"));
      const pName = rp.querySelector("name")?.textContent || `P${idx + 1}`;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        pts.push({ lat, lon, name: pName });
      }
    });
    if (pts.length >= 2) {
      createRouteObject(pts, name);
    }
  });

  if (state.waypoints.length > 0) {
    const last = state.waypoints[state.waypoints.length - 1];
    map.setView([last.lat, last.lon], 11);
  }
}

// ============================================================================
// Integração AIS ao Vivo (Open Waters AIS via WebSocket)
// ============================================================================

const DEFAULT_OPEN_WATERS_TOKEN = "ak1.eyJraWQiOiJwZXJzb25hbC0yMDI2LTA4Iiwic3ViIjoiZWQyNTUxOTprajlqb1pDZ2c2VG9UOHVzWHJKbWxGQ0lrd014QkZ2X1BFXzJ5eUhrb25NIiwicm9sZSI6InBlcnNvbmFsIiwiZXhwIjowLCJpYXQiOjE3OTg2ODA1MzEsImNvbm5zIjoyLCJyYXRlIjo1MCwiYXJlYSI6NDAwLCJtbXNpcyI6NTB9.L8ZGkq80aw_T89ipB5HZ_Wz_xMDxa07OtE_d-i33SM_LRqFhB5GQR9tSDkSYhkmUmQixEdbmhZpywvIj6Zp1Ag";

function getAISApiKey() {
  const inputEl = document.getElementById("ais-api-key");
  const typedKey = inputEl ? inputEl.value.trim() : "";
  return typedKey || DEFAULT_OPEN_WATERS_TOKEN;
}

function getMapBoundingBoxesForAIS() {
  const b = map.getBounds();
  const south = Math.max(-90, b.getSouth());
  const north = Math.min(90, b.getNorth());
  const west = Math.max(-180, b.getWest());
  const east = Math.min(180, b.getEast());
  return [[[south, west], [north, east]]];
}

function connectAIS() {
  const apiKey = getAISApiKey();
  const inputEl = document.getElementById("ais-api-key");
  if (inputEl && !inputEl.value.trim()) {
    inputEl.value = apiKey;
  }

  disconnectAIS(false);

  const badge = document.getElementById("ais-status-badge");
  badge.textContent = "Conectando...";
  badge.className = "ais-offline";

  try {
    const ws = new WebSocket("wss://ais.openwaters.io/v0/stream");
    state.aisSocket = ws;

    ws.onopen = () => {
      state.aisConnected = true;
      badge.textContent = "Conectado (Ao Vivo)";
      badge.className = "ais-online";
      document.getElementById("btn-ais-connect").classList.add("hidden");
      document.getElementById("btn-ais-disconnect").classList.remove("hidden");

      const subMsg = {
        APIKey: apiKey,
        BoundingBoxes: getMapBoundingBoxesForAIS(),
        FilterMessageTypes: ["PositionReport", "ShipStaticData"]
      };
      ws.send(JSON.stringify(subMsg));
    };

    ws.onmessage = async (event) => {
      try {
        const rawText = event.data instanceof Blob ? await event.data.text() : event.data;
        const msg = JSON.parse(rawText);
        processAISMessage(msg);
      } catch (err) {
        console.warn("Erro ao interpretar pacote AIS:", err);
      }
    };

    ws.onerror = () => {
      badge.textContent = "Erro de Conexão";
      badge.className = "ais-offline";
    };

    ws.onclose = () => {
      state.aisConnected = false;
      badge.textContent = "Desconectado";
      badge.className = "ais-offline";
      document.getElementById("btn-ais-connect").classList.remove("hidden");
      document.getElementById("btn-ais-disconnect").classList.add("hidden");
    };
  } catch (e) {
    alert("Falha ao iniciar WebSocket AIS: " + e.message);
  }
}

function disconnectAIS(clearVessels = true) {
  if (state.aisSocket) {
    try {
      state.aisSocket.close();
    } catch (_) {}
    state.aisSocket = null;
  }
  state.aisConnected = false;
  if (clearVessels) {
    state.aisVessels.clear();
    aisLayerGroup.clearLayers();
    renderAISList();
  }
}

function updateAISSubscriptionBounds() {
  if (!state.aisConnected || !state.aisSocket || state.aisSocket.readyState !== WebSocket.OPEN) {
    return;
  }
  const apiKey = getAISApiKey();
  if (!apiKey) return;

  const subMsg = {
    APIKey: apiKey,
    BoundingBoxes: getMapBoundingBoxesForAIS(),
    FilterMessageTypes: ["PositionReport", "ShipStaticData"]
  };
  state.aisSocket.send(JSON.stringify(subMsg));
}

function processAISMessage(msg) {
  const meta = msg.MetaData || {};
  const mmsi = String(meta.MMSI || "");
  if (!mmsi) return;

  let vessel = state.aisVessels.get(mmsi) || {
    mmsi,
    name: (meta.ShipName || "").trim() || `MMSI ${mmsi}`,
    lat: meta.latitude,
    lon: meta.longitude,
    cog: 0,
    sog: 0,
    hdg: 511,
    draught: null,
    destination: "",
    lastUpdate: Date.now(),
    marker: null
  };

  if (meta.ShipName && meta.ShipName.trim()) {
    vessel.name = meta.ShipName.trim();
  }

  if (msg.MessageType === "PositionReport" && msg.Message?.PositionReport) {
    const pos = msg.Message.PositionReport;
    vessel.lat = pos.Latitude ?? vessel.lat;
    vessel.lon = pos.Longitude ?? vessel.lon;
    vessel.cog = Number.isFinite(pos.Cog) ? pos.Cog : vessel.cog;
    vessel.sog = Number.isFinite(pos.Sog) ? pos.Sog : vessel.sog;
    vessel.hdg = Number.isFinite(pos.TrueHeading) && pos.TrueHeading < 360 ? pos.TrueHeading : vessel.cog;
    vessel.lastUpdate = Date.now();
  }

  if (msg.MessageType === "ShipStaticData" && msg.Message?.ShipStaticData) {
    const st = msg.Message.ShipStaticData;
    if (st.Name && st.Name.trim()) vessel.name = st.Name.trim();
    if (st.Destination && st.Destination.trim()) vessel.destination = st.Destination.trim();
    if (st.MaximumStaticDraught) vessel.draught = (st.MaximumStaticDraught / 10).toFixed(1);
  }

  if (!Number.isFinite(vessel.lat) || !Number.isFinite(vessel.lon)) return;

  const heading = vessel.hdg < 360 ? vessel.hdg : vessel.cog;
  const isMoving = vessel.sog >= 0.5;
  const color = isMoving ? "#22c55e" : "#facc15";

    const svgIcon = L.divIcon({
    className: "ais-vessel-icon",
    iconSize: L.point(22, 22),
    iconAnchor: L.point(11, 11),
    html: `<svg width="22" height="22" viewBox="0 0 24 24" style="transform: rotate(${heading}deg);">
             <polygon points="12,2 20,21 12,17 4,21" fill="${color}" stroke="#061321" stroke-width="1.5"/>
           </svg>`
  });



  const popupHtml = `
    <div style="font-size:12px; line-height:1.45;">
      <strong>🚢 ${vessel.name}</strong><br/>
      MMSI: ${vessel.mmsi}<br/>
      SOG: <strong>${vessel.sog.toFixed(1)} kn</strong> | COG: <strong>${Math.round(vessel.cog)}°</strong><br/>
      ${vessel.draught ? `Calado: ${vessel.draught} m<br/>` : ""}
      ${vessel.destination ? `Destino: ${vessel.destination}` : ""}
    </div>`;

  if (vessel.marker) {
    vessel.marker.setLatLng([vessel.lat, vessel.lon]);
    vessel.marker.setIcon(svgIcon);
    vessel.marker.setPopupContent(popupHtml);
  } else {
    vessel.marker = L.marker([vessel.lat, vessel.lon], { icon: svgIcon })
      .bindPopup(popupHtml)
      .addTo(aisLayerGroup);
  }

  state.aisVessels.set(mmsi, vessel);
  renderAISList();
}

function renderAISList() {
  const listEl = document.getElementById("ais-vessels-list");
  const countEl = document.getElementById("ais-vessel-count");
  const vessels = Array.from(state.aisVessels.values()).sort((a, b) => b.sog - a.sog);

  countEl.textContent = `${vessels.length} navio${vessels.length === 1 ? "" : "s"}`;

  if (vessels.length === 0) {
    listEl.innerHTML = `<p class="empty-msg">Nenhuma embarcação recebida na área atual.</p>`;
    return;
  }

  listEl.innerHTML = vessels
    .slice(0, 60)
    .map(
      (v) => `
      <div class="nav-card">
        <div class="nav-card-header">
          <span class="nav-card-title">🚢 ${v.name}</span>
          <button class="mini-btn" onclick="map.setView([${v.lat}, ${v.lon}], 13)">🎯</button>
        </div>
        <div class="nav-card-meta">
          MMSI: ${v.mmsi} | SOG: <strong>${v.sog.toFixed(1)} kn</strong> | COG: <strong>${Math.round(v.cog)}°</strong><br/>
          ${v.draught ? `Calado: ${v.draught}m ` : ""}${v.destination ? `| Dest: ${v.destination}` : ""}
        </div>
      </div>`
    )
    .join("");
}


// ============================================================================
// Leitura de Cartas Náuticas (BSB/KAP, GeoTIFF, Raster + Mosaico Adjacente)
// ============================================================================

async function parseKAPFile(file) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  let headerEnd = 0;
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] === 0x1a && bytes[i + 1] === 0x00) {
      headerEnd = i;
      break;
    }
  }
  if (headerEnd === 0) throw new Error("Cabeçalho BSB/KAP inválido.");

  const headerText = new TextDecoder("latin1").decode(bytes.subarray(0, headerEnd));
  const lines = headerText.split(/\r?\n/);

  let width = 0;
  let height = 0;
  const palette = {};
  const refs = [];
  const plys = [];
  let chartTitle = file.name;

  for (const line of lines) {
    if (line.startsWith("BSB/")) {
      const naMatch = line.match(/NA=([^,]+)/);
      if (naMatch) chartTitle = naMatch[1].trim();
      const raMatch = line.match(/RA=(\d+),(\d+)/);
      if (raMatch) {
        width = parseInt(raMatch[1], 10);
        height = parseInt(raMatch[2], 10);
      }
    } else if (line.startsWith("RGB/")) {
      const m = line.match(/RGB\/(\d+),(\d+),(\d+),(\d+)/);
      if (m) {
        palette[parseInt(m[1], 10)] = [parseInt(m[2], 10), parseInt(m[3], 10), parseInt(m[4], 10)];
      }
    } else if (line.startsWith("REF/")) {
      const parts = line.slice(4).split(",");
      if (parts.length >= 5) {
        refs.push({
          x: parseFloat(parts[1]),
          y: parseFloat(parts[2]),
          lat: parseFloat(parts[3]),
          lon: parseFloat(parts[4])
        });
      }
    } else if (line.startsWith("PLY/")) {
      const parts = line.slice(4).split(",");
      if (parts.length >= 3) {
        plys.push({ lat: parseFloat(parts[1]), lon: parseFloat(parts[2]) });
      }
    }
  }

  if (!width || !height) throw new Error("Dimensões RA= não encontradas no KAP.");

  const geoSource = plys.length >= 3 ? plys : refs;
  if (geoSource.length < 2) throw new Error("Coordenadas geográficas não encontradas no KAP.");

  const lats = geoSource.map((p) => p.lat);
  const lons = geoSource.map((p) => p.lon);
  const north = Math.max(...lats);
  const south = Math.min(...lats);
  const west = Math.min(...lons);
  const east = Math.max(...lons);

  let cropX0 = 0, cropY0 = 0, cropX1 = width, cropY1 = height;
  if (refs.length >= 2) {
    const xs = refs.map((r) => r.x);
    const ys = refs.map((r) => r.y);
    const refMinX = Math.max(0, Math.floor(Math.min(...xs)));
    const refMaxX = Math.min(width, Math.ceil(Math.max(...xs)));
    const refMinY = Math.max(0, Math.floor(Math.min(...ys)));
    const refMaxY = Math.min(height, Math.ceil(Math.max(...ys)));
    if (refMaxX - refMinX > 50 && refMaxY - refMinY > 50) {
      cropX0 = refMinX;
      cropX1 = refMaxX;
      cropY0 = refMinY;
      cropY1 = refMaxY;
    }
  }

  let pos = headerEnd + 2;
  const bitsPerPixel = bytes[pos++];
  const colorMask = (1 << (7 - bitsPerPixel)) - 1;
  const countShift = 7 - bitsPerPixel;

  const indexStart = bytes.length - (height + 1) * 4;
  const view = new DataView(buffer);

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = width;
  fullCanvas.height = height;
  const fullCtx = fullCanvas.getContext("2d");
  const imgData = fullCtx.createImageData(width, height);
  const pixels = imgData.data;

  for (let row = 0; row < height; row++) {
    let ptr = view.getUint32(indexStart + row * 4, false);
    if (ptr >= indexStart) continue;

    while (ptr < indexStart && (bytes[ptr] & 0x80) !== 0) ptr++;
    ptr++;

    let col = 0;
    while (ptr < indexStart && bytes[ptr] !== 0x00 && col < width) {
      const b = bytes[ptr++];
      const colorIdx = (b & 0x7f) >> countShift;
      let run = b & colorMask;
      while ((b & 0x80) !== 0 && ptr < indexStart) {
        const nextB = bytes[ptr++];
        run = (run << 7) | (nextB & 0x7f);
        if ((nextB & 0x80) === 0) break;
      }
      run += 1;

      const rgb = palette[colorIdx] || [255, 255, 255];
      const endCol = Math.min(width, col + run);
      for (let c = col; c < endCol; c++) {
        const idx = (row * width + c) * 4;
        pixels[idx] = rgb[0];
        pixels[idx + 1] = rgb[1];
        pixels[idx + 2] = rgb[2];
        pixels[idx + 3] = 255;
      }
      col = endCol;
    }
  }

  fullCtx.putImageData(imgData, 0, 0);

  const cropW = cropX1 - cropX0;
  const cropH = cropY1 - cropY0;
  const maxDim = 3200;
  const scale = Math.min(1, maxDim / Math.max(cropW, cropH));

  const outCanvas = document.createElement("canvas");
  outCanvas.width = Math.round(cropW * scale);
  outCanvas.height = Math.round(cropH * scale);
  const outCtx = outCanvas.getContext("2d");
  outCtx.drawImage(fullCanvas, cropX0, cropY0, cropW, cropH, 0, 0, outCanvas.width, outCanvas.height);

  const blob = await new Promise((res) => outCanvas.toBlob(res, "image/png"));
  const imageUrl = URL.createObjectURL(blob);

  return {
    title: chartTitle,
    format: "BSB/KAP",
    imageUrl,
    bounds: { north, south, west, east }
  };
}

async function parseGeoTIFFFile(file) {
  const buffer = await file.arrayBuffer();
  const tiff = await GeoTIFF.fromArrayBuffer(buffer);
  const image = await tiff.getImage();

  const origW = image.getWidth();
  const origH = image.getHeight();
  const maxDim = 3200;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const targetW = Math.round(origW * scale);
  const targetH = Math.round(origH * scale);

  const rasters = await image.readRasters({
    width: targetW,
    height: targetH,
    interleave: true
  });

  const samples = image.getSamplesPerPixel();
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  const imgData = ctx.createImageData(targetW, targetH);
  const out = imgData.data;

  for (let i = 0, p = 0; i < targetW * targetH; i++, p += samples) {
    const idx = i * 4;
    if (samples >= 3) {
      out[idx] = rasters[p];
      out[idx + 1] = rasters[p + 1];
      out[idx + 2] = rasters[p + 2];
      out[idx + 3] = samples >= 4 ? rasters[p + 3] : 255;
    } else {
      const v = rasters[p];
      out[idx] = v;
      out[idx + 1] = v;
      out[idx + 2] = v;
      out[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
  const imageUrl = URL.createObjectURL(blob);

  let bounds = null;
  try {
    const bbox = image.getBoundingBox();
    if (bbox && bbox.length === 4 && Math.abs(bbox[0]) <= 180 && Math.abs(bbox[1]) <= 90) {
      bounds = { west: bbox[0], south: bbox[1], east: bbox[2], north: bbox[3] };
    }
  } catch (_) {}

  return {
    title: file.name,
    format: "GeoTIFF",
    imageUrl,
    bounds
  };
}

async function handleChartFilesSelection(files) {
  if (!files || files.length === 0) return;

  const badge = document.getElementById("chart-format-badge");
  const fileLabel = document.getElementById("selected-file-name");
  fileLabel.textContent = `${files.length} arquivo(s) selecionado(s)`;
  badge.classList.remove("hidden");
  badge.textContent = "⏳ Processando carta(s)...";

  if (files.length > 1) {
    let loadedCount = 0;
    for (const file of files) {
      try {
        const lower = file.name.toLowerCase();
        let parsed = null;
        if (lower.endsWith(".kap") || lower.endsWith(".bsb")) {
          parsed = await parseKAPFile(file);
        } else if (lower.endsWith(".tif") || lower.endsWith(".tiff")) {
          parsed = await parseGeoTIFFFile(file);
        }
        if (parsed && parsed.bounds) {
          addChartToMosaic(parsed.title, parsed.format, parsed.imageUrl, parsed.bounds);
          loadedCount++;
        }
      } catch (err) {
        console.error(`Erro ao carregar ${file.name}:`, err);
      }
    }
    badge.textContent = `✅ ${loadedCount} carta(s) adicionada(s) ao mosaico.`;
    fitAllChartsBounds();
    return;
  }

  const file = files[0];
  const lower = file.name.toLowerCase();

  try {
    let parsed = null;
    if (lower.endsWith(".kap") || lower.endsWith(".bsb")) {
      parsed = await parseKAPFile(file);
    } else if (lower.endsWith(".tif") || lower.endsWith(".tiff")) {
      parsed = await parseGeoTIFFFile(file);
    } else {
      const imageUrl = URL.createObjectURL(file);
      parsed = { title: file.name, format: "Raster", imageUrl, bounds: null };
    }

    state.pendingChartFiles = [parsed];
    badge.textContent = `Formato detectado: ${parsed.format}`;

    if (parsed.bounds) {
      document.getElementById("bound-north").value = parsed.bounds.north.toFixed(6);
      document.getElementById("bound-south").value = parsed.bounds.south.toFixed(6);
      document.getElementById("bound-west").value = parsed.bounds.west.toFixed(6);
      document.getElementById("bound-east").value = parsed.bounds.east.toFixed(6);
      badge.textContent += " (Coordenadas preenchidas automaticamente!)";
    }
  } catch (err) {
    badge.textContent = `❌ Erro: ${err.message}`;
  }
}

function addChartToMosaic(title, format, imageUrl, bounds) {
  const opacity = parseFloat(document.getElementById("chart-opacity").value) || 0.9;
  const leafletBounds = [
    [bounds.south, bounds.west],
    [bounds.north, bounds.east]
  ];

  const area = Math.abs((bounds.north - bounds.south) * (bounds.east - bounds.west));
  const overlay = L.imageOverlay(imageUrl, leafletBounds, { opacity }).addTo(chartsLayerGroup);

  const chartObj = {
    id: "cht_" + ++state.chartCounter,
    title,
    format,
    imageUrl,
    bounds,
    area,
    visible: true,
    overlay
  };

  state.loadedCharts.push(chartObj);
  reorderChartsByScale();
  renderLoadedChartsList();
  return chartObj;
}

function reorderChartsByScale() {
  const sorted = [...state.loadedCharts].sort((a, b) => b.area - a.area);
  sorted.forEach((c) => {
    if (c.visible && c.overlay) {
      c.overlay.bringToFront();
    }
  });
}

function fitAllChartsBounds() {
  if (state.loadedCharts.length === 0) return;
  const allBounds = L.latLngBounds(
    state.loadedCharts.map((c) => [
      [c.bounds.south, c.bounds.west],
      [c.bounds.north, c.bounds.east]
    ])
  );
  map.fitBounds(allBounds);
}

function toggleChartVisibility(id) {
  const c = state.loadedCharts.find((item) => item.id === id);
  if (!c) return;
  c.visible = !c.visible;
  if (c.visible) {
    c.overlay.addTo(chartsLayerGroup);
    reorderChartsByScale();
  } else {
    chartsLayerGroup.removeLayer(c.overlay);
  }
  renderLoadedChartsList();
}

function removeLoadedChart(id) {
  const idx = state.loadedCharts.findIndex((c) => c.id === id);
  if (idx === -1) return;
  chartsLayerGroup.removeLayer(state.loadedCharts[idx].overlay);
  state.loadedCharts.splice(idx, 1);
  renderLoadedChartsList();
}

function renderLoadedChartsList() {
  const container = document.getElementById("loaded-charts-list");
  if (state.loadedCharts.length === 0) {
    container.innerHTML = "";
    return;
  }

  const headerBtn =
    state.loadedCharts.length > 1
      ? `<button class="mini-btn" style="width:100%;" onclick="fitAllChartsBounds()">🔍 Enquadrar Todas as Cartas (${state.loadedCharts.length})</button>`
      : "";

  container.innerHTML =
    headerBtn +
    state.loadedCharts
      .map(
        (c) => `
      <div class="nav-card">
        <div class="nav-card-header">
          <span class="nav-card-title" style="cursor:pointer;" onclick="map.fitBounds([[${c.bounds.south},${c.bounds.west}],[${c.bounds.north},${c.bounds.east}]])">
            🗺️ ${c.title}
          </span>
          <div class="card-actions">
            <button class="mini-btn" onclick="toggleChartVisibility('${c.id}')" title="Ocultar/Mostrar">${c.visible ? "👁️" : "🚫"}</button>
            <a class="mini-btn" href="${c.imageUrl}" download="${c.title}.png" style="text-decoration:none;" title="Baixar PNG">⬇</a>
            <button class="del-btn" onclick="removeLoadedChart('${c.id}')">✕</button>
          </div>
        </div>
        <div class="nav-card-meta">${c.format} | N:${c.bounds.north.toFixed(3)} S:${c.bounds.south.toFixed(3)}</div>
      </div>`
      )
      .join("");
}

// ============================================================================
// Eventos de Mapa e Interface
// ============================================================================

map.on("mousemove", (e) => {
  document.getElementById("cursor-coords").textContent = formatNauticalCoord(e.latlng.lat, e.latlng.lng);

  if (state.mode === "route" && state.activeRoutePoints.length > 0) {
    const last = state.activeRoutePoints[state.activeRoutePoints.length - 1];
    const dist = haversineNM(last.lat, last.lon, e.latlng.lat, e.latlng.lng);
    const cog = bearingTrue(last.lat, last.lon, e.latlng.lat, e.latlng.lng);
    document.getElementById("cursor-vector").textContent = `${String(Math.round(cog)).padStart(3, "0")}° / ${dist.toFixed(2)} NM`;
  } else {
    document.getElementById("cursor-vector").textContent = "---° / --- NM";
  }
});

map.on("click", (e) => {
  if (state.mode === "waypoint") {
    addWaypoint(e.latlng.lat, e.latlng.lng);
  } else if (state.mode === "route") {
    appendPointToActiveRoute(e.latlng.lat, e.latlng.lng);
  } else if (state.mode === "measure") {
    handleMeasureClick(e.latlng.lat, e.latlng.lng);
  }
});

map.on("moveend", () => {
  updateAISSubscriptionBounds();
});

// Botões da Barra Superior
document.getElementById("btn-pan").addEventListener("click", () => setMode("pan"));
document.getElementById("btn-waypoint").addEventListener("click", () => setMode("waypoint"));
document.getElementById("btn-route").addEventListener("click", () => setMode("route"));
document.getElementById("btn-measure").addEventListener("click", () => setMode("measure"));
document.getElementById("btn-finish-route").addEventListener("click", finishActiveRoute);

document.getElementById("btn-load-chart").addEventListener("click", () => switchTab("tab-charts"));
document.getElementById("btn-ais-panel").addEventListener("click", () => switchTab("tab-ais"));

document.getElementById("btn-import-gpx").addEventListener("click", () => {
  document.getElementById("gpx-file-input").click();
});
document.getElementById("gpx-file-input").addEventListener("change", (e) => {
  if (e.target.files && e.target.files[0]) importGPXFile(e.target.files[0]);
  e.target.value = "";
});

document.getElementById("btn-export-gpx").addEventListener("click", exportGPX);

document.getElementById("btn-clear-all").addEventListener("click", () => {
  if (!confirm("Deseja remover todos os waypoints e derrotas?")) return;
  waypointsLayerGroup.clearLayers();
  routesLayerGroup.clearLayers();
  state.waypoints = [];
  state.selectedWpIds = [];
  state.routes = [];
  cancelActiveRouteDraft();
  clearMeasure();
  renderWaypointsList();
  renderRoutesList();
});

// Abas da Sidebar
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// Construtor de Derrotas a partir de Waypoints
document.getElementById("btn-create-route-from-wps").addEventListener("click", createRouteFromSelectedWps);
document.getElementById("btn-clear-wp-selection").addEventListener("click", clearWpSelection);

// Velocidade da embarcação
document.getElementById("vessel-speed").addEventListener("input", renderRoutesList);

// Modal Waypoint Manual
document.getElementById("btn-add-wp-manual").addEventListener("click", () => {
  document.getElementById("wp-modal").classList.remove("hidden");
});
document.getElementById("btn-cancel-wp").addEventListener("click", () => {
  document.getElementById("wp-modal").classList.add("hidden");
});
document.getElementById("btn-save-wp").addEventListener("click", () => {
  const name = document.getElementById("wp-name-input").value.trim() || null;
  const lat = parseFloat(document.getElementById("wp-lat-input").value);
  const lon = parseFloat(document.getElementById("wp-lon-input").value);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    alert("Informe latitude e longitude válidas.");
    return;
  }
  addWaypoint(lat, lon, name);
  map.setView([lat, lon], 12);
  document.getElementById("wp-modal").classList.add("hidden");
});

// Formulário de Cartas
document.getElementById("chart-file-input").addEventListener("change", (e) => {
  handleChartFilesSelection(e.target.files);
});

document.getElementById("chart-opacity").addEventListener("input", (e) => {
  const val = parseFloat(e.target.value);
  document.getElementById("opacity-val").textContent = `${Math.round(val * 100)}%`;
  state.loadedCharts.forEach((c) => c.overlay.setOpacity(val));
});

document.getElementById("btn-apply-chart").addEventListener("click", () => {
  if (state.pendingChartFiles.length === 0) {
    alert("Selecione uma carta náutica primeiro.");
    return;
  }
  const north = parseFloat(document.getElementById("bound-north").value);
  const south = parseFloat(document.getElementById("bound-south").value);
  const west = parseFloat(document.getElementById("bound-west").value);
  const east = parseFloat(document.getElementById("bound-east").value);

  if (![north, south, west, east].every(Number.isFinite)) {
    alert("Preencha os 4 limites geográficos (Norte, Sul, Oeste, Leste).");
    return;
  }

  const pending = state.pendingChartFiles[0];
  const chart = addChartToMosaic(pending.title, pending.format, pending.imageUrl, {
    north,
    south,
    west,
    east
  });
  map.fitBounds([
    [chart.bounds.south, chart.bounds.west],
    [chart.bounds.north, chart.bounds.east]
  ]);
});

// Controles AIS
document.getElementById("btn-ais-connect").addEventListener("click", connectAIS);
document.getElementById("btn-ais-disconnect").addEventListener("click", () => disconnectAIS(true));
