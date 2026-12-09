/**
 * script.js
 * ---------
 * Frontend controller for the Delivery Route Optimizer:
 *  - Initializes Leaflet map with Street, Clean Light, and Satellite layers
 *  - Supports manual address / landmark search (Nominatim + Photon fallback)
 *    plus direct "lat, lng" coordinate entry and map clicks
 *  - Fetches real-road duration & distance matrices from OSRM Table API for
 *    Fastest Delivery optimization (with Haversine fallback)
 *  - Draws unoptimized (grey dashed) vs optimized (blue + arrows) routes
 *  - Displays turn-by-turn road & landmark directions per delivery leg
 *  - Renders Chart.js comparison bar chart, table, and CSV export
 */

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------
const state = {
  stops: [], // Array of { name, lat, lng } where index 0 is the Main Godown (Depot)
  markersLayer: null,
  previewLayer: null,
  markerRefs: [],
  unoptimizedLayer: null,
  optimizedLayer: null,
  arrowsLayer: null,
  lastResponse: null,
  lastLegsInfo: [],
  chartInstance: null,
  isOptimizing: false,
};

// Sample dataset: 1 Depot + 8 delivery stops across Bengaluru, India
const SAMPLE_STOPS = [
  { name: "Central Depot (MG Road)", lat: 12.9756, lng: 77.6066 },
  { name: "Indiranagar Hub", lat: 12.9784, lng: 77.6408 },
  { name: "Koramangala 4th Block", lat: 12.9352, lng: 77.6245 },
  { name: "Jayanagar 4th Block", lat: 12.925, lng: 77.5938 },
  { name: "Malleshwaram", lat: 13.0031, lng: 77.5643 },
  { name: "Hebbal Flyover", lat: 13.0358, lng: 77.597 },
  { name: "Whitefield ITPL", lat: 12.9855, lng: 77.736 },
  { name: "Electronic City", lat: 12.8452, lng: 77.6602 },
  { name: "Banashankari", lat: 12.9255, lng: 77.5468 },
];

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------
const alertBox = document.getElementById("alert-box");
const addressInput = document.getElementById("address-input");
const searchAddressBtn = document.getElementById("search-address-btn");
const searchResultsEl = document.getElementById("search-results");

const depotStatus = document.getElementById("depot-status");
const stopsStatus = document.getElementById("stops-status");
const mapInstruction = document.getElementById("map-instruction");
const goalSelect = document.getElementById("goal-select");
const algorithmSelect = document.getElementById("algorithm-select");
const osrmToggle = document.getElementById("osrm-toggle");
const autoConnectToggle = document.getElementById("auto-connect-toggle");

const optimizeBtn = document.getElementById("optimize-btn");
const sampleBtn = document.getElementById("sample-btn");
const clearBtn = document.getElementById("clear-btn");
const exportBtn = document.getElementById("export-btn");

const resultsSection = document.getElementById("results-section");
const comparisonSection = document.getElementById("comparison-section");
const routeModeBadge = document.getElementById("route-mode-badge");
const metricDistance = document.getElementById("metric-distance");
const metricTimeLabel = document.getElementById("metric-time-label");
const metricTime = document.getElementById("metric-time");
const metricSavingsLabel = document.getElementById("metric-savings-label");
const metricSavings = document.getElementById("metric-savings");
const metricExec = document.getElementById("metric-exec");
const visitingOrderEl = document.getElementById("visiting-order");
const routeLegsListEl = document.getElementById("route-legs-list");
const comparisonTbody = document.getElementById("comparison-tbody");
const stopsListEl = document.getElementById("stops-list");
const stopsEmptyHint = document.getElementById("stops-empty-hint");

// ---------------------------------------------------------------------------
// Initialize Leaflet Map with Multiple Base Layers (Street, Clean, Satellite)
// ---------------------------------------------------------------------------
const osmStreetLayer = L.tileLayer(
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }
);

const cartoVoyagerLayer = L.tileLayer(
  "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
  {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
  }
);

const esriSatelliteLayer = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    maxZoom: 19,
    attribution: "Tiles &copy; Esri",
  }
);

const map = L.map("map", {
  center: [12.9716, 77.5946],
  zoom: 12,
  layers: [osmStreetLayer],
});

L.control
  .layers(
    {
      "Street Map (OSM)": osmStreetLayer,
      "Clean Light (Voyager)": cartoVoyagerLayer,
      "Satellite View": esriSatelliteLayer,
    },
    null,
    { position: "topright" }
  )
  .addTo(map);

state.unoptimizedLayer = L.layerGroup().addTo(map);
state.optimizedLayer = L.layerGroup().addTo(map);
state.arrowsLayer = L.layerGroup().addTo(map);
state.markersLayer = L.layerGroup().addTo(map);
state.previewLayer = L.layerGroup().addTo(map);

// ---------------------------------------------------------------------------
// Helper Functions
// ---------------------------------------------------------------------------
function showAlert(message, type = "error") {
  alertBox.textContent = message;
  alertBox.className = `alert alert-${type}`;
}

function clearAlert() {
  alertBox.textContent = "";
  alertBox.className = "alert hidden";
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDuration(minutes) {
  if (minutes < 60) {
    return `${minutes.toFixed(1)} min`;
  }
  const hrs = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  return `${hrs}h ${mins}m`;
}

function formatStepDistance(meters) {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`;
  }
  return `${Math.round(meters)} m`;
}

function createMarkerIcon(label, isDepot) {
  return L.divIcon({
    className: "custom-marker-wrapper",
    html: `<div class="marker-pin ${isDepot ? "depot" : "stop"}">${label}</div>`,
    iconSize: isDepot ? [34, 34] : [30, 30],
    iconAnchor: isDepot ? [17, 17] : [15, 15],
    popupAnchor: [0, -16],
  });
}

function createArrowMarker(p1, p2, color = "#1d4ed8") {
  const midLat = (p1[0] + p2[0]) / 2;
  const midLng = (p1[1] + p2[1]) / 2;

  const cosLat = Math.cos((midLat * Math.PI) / 180);
  const dx = (p2[1] - p1[1]) * cosLat;
  const dy = p2[0] - p1[0];
  const angleDeg = (Math.atan2(dx, dy) * 180) / Math.PI;

  const arrowHtml = `
    <svg width="18" height="18" viewBox="0 0 24 24" style="transform: rotate(${angleDeg}deg);">
      <path d="M12 2 L20 20 L12 15 L4 20 Z" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>
    </svg>
  `;

  return L.marker([midLat, midLng], {
    interactive: false,
    icon: L.divIcon({
      className: "route-arrow-icon",
      html: arrowHtml,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    }),
  });
}

function clearRoutesOnly() {
  state.unoptimizedLayer.clearLayers();
  state.optimizedLayer.clearLayers();
  state.arrowsLayer.clearLayers();
  resultsSection.classList.add("hidden");
  comparisonSection.classList.add("hidden");
  routeLegsListEl.innerHTML = "";
  exportBtn.disabled = true;
  state.lastResponse = null;
  state.lastLegsInfo = [];
}

function clearSearchPreview() {
  state.previewLayer.clearLayers();
}

/**
 * Point the map directly to a searched place with a pulsing preview marker.
 */
function showSearchPreviewPin(place) {
  state.previewLayer.clearLayers();
  const previewIcon = L.divIcon({
    className: "custom-marker-wrapper",
    html: `<div class="marker-pin preview">?</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -16],
  });

  const marker = L.marker([place.lat, place.lng], { icon: previewIcon });
  const popupDiv = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = `Found: ${place.shortName}`;
  popupDiv.appendChild(strong);
  popupDiv.appendChild(document.createElement("br"));
  const small = document.createElement("span");
  small.textContent = place.fullAddress;
  popupDiv.appendChild(small);

  marker.bindPopup(popupDiv).addTo(state.previewLayer).openPopup();
  map.flyTo([place.lat, place.lng], Math.max(map.getZoom(), 13), {
    duration: 0.7,
  });
}

/**
 * Add or replace Main Godown (Depot at index 0) or append a Delivery Stop.
 */
function addLocation(name, lat, lng, asDepot = false) {
  clearAlert();
  clearRoutesOnly();
  clearSearchPreview();

  const cleanLat = Number(Number(lat).toFixed(6));
  const cleanLng = Number(Number(lng).toFixed(6));

  if (asDepot) {
    const depotObj = { name: name || "Main Godown", lat: cleanLat, lng: cleanLng };
    if (state.stops.length === 0) {
      state.stops.push(depotObj);
    } else {
      state.stops[0] = depotObj;
    }
  } else {
    const stopNum = state.stops.length;
    const stopObj = {
      name: name || (stopNum === 0 ? "Main Godown" : `Godown / Stop ${stopNum}`),
      lat: cleanLat,
      lng: cleanLng,
    };
    state.stops.push(stopObj);
  }

  updateUIState();
  map.setView([cleanLat, cleanLng], Math.max(map.getZoom(), 13));

  if (autoConnectToggle.checked && state.stops.length >= 3) {
    runOptimization(true);
  }
}

function removeLocation(index) {
  clearAlert();
  clearRoutesOnly();
  state.stops.splice(index, 1);
  updateUIState();

  if (autoConnectToggle.checked && state.stops.length >= 3) {
    runOptimization(true);
  }
}

/**
 * Update sidebar status pills, map instruction banner, markers, and stops list.
 */
function updateUIState(visitOrderMap = null) {
  const total = state.stops.length;
  const deliveryCount = Math.max(0, total - 1);

  if (total === 0) {
    depotStatus.textContent = "Depot: Not set";
    depotStatus.className = "pill pill-muted";
    stopsStatus.textContent = "Stops: 0";
    stopsStatus.className = "pill pill-muted";
    mapInstruction.innerHTML =
      "Step 1: Search an address or click the map to set the <strong>Depot</strong>";
  } else if (deliveryCount < 2) {
    depotStatus.textContent = "Depot: Set";
    depotStatus.className = "pill pill-depot";
    stopsStatus.textContent = `Stops: ${deliveryCount}`;
    stopsStatus.className = "pill pill-info";
    const remaining = 2 - deliveryCount;
    mapInstruction.innerHTML = `Step 2: Add at least <strong>${remaining} more</strong> delivery stop(s) via search or map click`;
  } else {
    depotStatus.textContent = "Depot: Set";
    depotStatus.className = "pill pill-depot";
    stopsStatus.textContent = `Stops: ${deliveryCount}`;
    stopsStatus.className = "pill pill-info";
    mapInstruction.innerHTML =
      "Ready! Click <strong>Optimize Route</strong> for the fastest delivery path";
  }

  state.markersLayer.clearLayers();
  state.markerRefs = [];
  stopsListEl.innerHTML = "";

  if (total === 0) {
    stopsEmptyHint.classList.remove("hidden");
  } else {
    stopsEmptyHint.classList.add("hidden");
  }

  state.stops.forEach((stop, idx) => {
    const isDepot = idx === 0;
    const displayLabel = isDepot
      ? "D"
      : visitOrderMap && visitOrderMap[idx] !== undefined
      ? String(visitOrderMap[idx])
      : String(idx);

    const marker = L.marker([stop.lat, stop.lng], {
      icon: createMarkerIcon(displayLabel, isDepot),
    });

    const popupContainer = document.createElement("div");
    const titleEl = document.createElement("strong");
    titleEl.textContent = stop.name;
    popupContainer.appendChild(titleEl);

    if (!isDepot && visitOrderMap && visitOrderMap[idx] !== undefined) {
      popupContainer.appendChild(document.createElement("br"));
      const orderStrong = document.createElement("strong");
      orderStrong.textContent = "Visit Order: ";
      popupContainer.appendChild(orderStrong);
      popupContainer.appendChild(
        document.createTextNode(`#${visitOrderMap[idx]}`)
      );
    }

    popupContainer.appendChild(document.createElement("br"));
    popupContainer.appendChild(
      document.createTextNode(
        `Lat: ${stop.lat.toFixed(4)}, Lng: ${stop.lng.toFixed(4)}`
      )
    );

    marker.bindPopup(popupContainer);
    marker.addTo(state.markersLayer);
    state.markerRefs.push(marker);

    // Sidebar list item with click-to-focus and remove button
    const li = document.createElement("li");
    li.className = "stop-item";

    const leftDiv = document.createElement("div");
    leftDiv.className = "stop-item-left";
    leftDiv.title = "Click to center map on this location";
    leftDiv.addEventListener("click", () => {
      map.setView([stop.lat, stop.lng], Math.max(map.getZoom(), 14));
      marker.openPopup();
    });

    const badge = document.createElement("span");
    badge.className = `stop-badge ${isDepot ? "depot" : "delivery"}`;
    badge.textContent = displayLabel;

    const textWrap = document.createElement("div");
    const nameEl = document.createElement("div");
    nameEl.className = "stop-item-name";
    nameEl.textContent = stop.name;
    const coordsEl = document.createElement("div");
    coordsEl.className = "stop-coords";
    coordsEl.textContent = `${stop.lat.toFixed(4)}, ${stop.lng.toFixed(4)}`;

    textWrap.appendChild(nameEl);
    textWrap.appendChild(coordsEl);
    leftDiv.appendChild(badge);
    leftDiv.appendChild(textWrap);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-stop-btn";
    removeBtn.title = `Remove ${stop.name}`;
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => removeLocation(idx));

    li.appendChild(leftDiv);
    li.appendChild(removeBtn);
    stopsListEl.appendChild(li);
  });
}

// ---------------------------------------------------------------------------
// Manual Address & Landmark Geocoding (Nominatim + Photon Fallback + lat,lng)
// ---------------------------------------------------------------------------
function parseLatLngQuery(query) {
  const match = query
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    return {
      shortName: `Custom (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      fullAddress: `Direct GPS coordinates: ${lat.toFixed(6)}, ${lng.toFixed(6)}`,
      lat,
      lng,
    };
  }
  return null;
}

async function geocodeAddress(query) {
  const directCoords = parseLatLngQuery(query);
  if (directCoords) {
    return [directCoords];
  }

  // Call Flask backend /geocode endpoint (handles Nominatim, Photon & ArcGIS reliably)
  const res = await fetch(`/geocode?q=${encodeURIComponent(query)}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "Address lookup failed.");
  }
  return data.results || [];
}

function renderSearchResults(candidates) {
  searchResultsEl.innerHTML = "";

  if (candidates.length === 0) {
    searchResultsEl.classList.add("hidden");
    clearSearchPreview();
    showAlert(
      "No matching location found. Try adding city/state (e.g. 'Coimbatore, Tamil Nadu') or click directly on the map."
    );
    return;
  }

  // Immediately point the map to the top search match so the user sees it!
  showSearchPreviewPin(candidates[0]);

  candidates.forEach((place) => {
    const li = document.createElement("li");
    li.className = "search-result-item";

    const title = document.createElement("div");
    title.className = "search-result-title";
    title.textContent = place.shortName;

    const sub = document.createElement("div");
    sub.className = "search-result-sub";
    sub.textContent = place.fullAddress;

    const actions = document.createElement("div");
    actions.className = "search-result-actions";

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "btn-xs btn-xs-preview";
    previewBtn.textContent = "Point on Map";
    previewBtn.addEventListener("click", () => {
      showSearchPreviewPin(place);
    });

    const depotBtn = document.createElement("button");
    depotBtn.type = "button";
    depotBtn.className = "btn-xs btn-xs-depot";
    depotBtn.textContent =
      state.stops.length === 0 ? "Set Main Godown" : "Replace Godown";
    depotBtn.addEventListener("click", () => {
      addLocation(place.shortName, place.lat, place.lng, true);
      searchResultsEl.classList.add("hidden");
      addressInput.value = "";
    });

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "btn-xs btn-xs-stop";
    stopBtn.textContent = "+ Add Delivery Stop";
    stopBtn.addEventListener("click", () => {
      if (state.stops.length === 0) {
        showAlert(
          "First location was set as your Main Godown (Depot). Search/click next places to connect delivery routes!",
          "info"
        );
        addLocation(place.shortName, place.lat, place.lng, true);
      } else {
        addLocation(place.shortName, place.lat, place.lng, false);
      }
      searchResultsEl.classList.add("hidden");
      addressInput.value = "";
    });

    actions.appendChild(previewBtn);
    actions.appendChild(depotBtn);
    actions.appendChild(stopBtn);

    li.appendChild(title);
    li.appendChild(sub);
    li.appendChild(actions);
    searchResultsEl.appendChild(li);
  });

  searchResultsEl.classList.remove("hidden");
}

async function handleAddressSearch(silentEmpty = false) {
  if (!silentEmpty) clearAlert();
  const query = addressInput.value.trim();
  if (!query) {
    if (!silentEmpty) {
      showAlert("Please type an address, town, godown name, or 'lat, lng' first.");
    }
    return;
  }

  searchAddressBtn.disabled = true;
  searchAddressBtn.textContent = "...";

  try {
    const results = await geocodeAddress(query);
    renderSearchResults(results);
  } catch (err) {
    searchResultsEl.classList.add("hidden");
    if (!silentEmpty) {
      showAlert(
        err.message || "Could not look up that address. You can still click on the map."
      );
    }
  } finally {
    searchAddressBtn.disabled = false;
    searchAddressBtn.textContent = "Find";
  }
}

let searchDebounceTimer = null;
searchAddressBtn.addEventListener("click", () => handleAddressSearch(false));
addressInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    clearTimeout(searchDebounceTimer);
    handleAddressSearch(false);
  }
});
addressInput.addEventListener("input", () => {
  clearTimeout(searchDebounceTimer);
  const val = addressInput.value.trim();
  if (val.length < 3) {
    searchResultsEl.classList.add("hidden");
    return;
  }
  searchDebounceTimer = setTimeout(() => {
    handleAddressSearch(true);
  }, 550);
});

// ---------------------------------------------------------------------------
// Map Click Handler: 1st click = Depot, subsequent clicks = Delivery Stops
// ---------------------------------------------------------------------------
map.on("click", (event) => {
  const { lat, lng } = event.latlng;
  const idx = state.stops.length;
  const label = idx === 0 ? "Depot" : `Stop ${idx}`;
  addLocation(label, lat, lng, idx === 0);
});

// ---------------------------------------------------------------------------
// OSRM Table Matrix (Real-Road Fastest Time & Distance) & Turn-by-Turn Route
// ---------------------------------------------------------------------------
async function fetchOsrmTableMatrix(stops) {
  const coordsParam = stops.map((s) => `${s.lng},${s.lat}`).join(";");
  const url = `https://router.project-osrm.org/table/v1/driving/${coordsParam}?annotations=duration,distance`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`OSRM Table HTTP ${res.status}`);
    const data = await res.json();

    if (
      !data.durations ||
      !data.distances ||
      data.durations.length !== stops.length
    ) {
      throw new Error("Invalid OSRM Table response");
    }

    // Validate no null entries and convert seconds->minutes, meters->km
    const durationMatrix = data.durations.map((row) =>
      row.map((val) => {
        if (val === null || val === undefined) {
          throw new Error("Unroutable road segment in OSRM Table");
        }
        return Number(val) / 60.0;
      })
    );

    const roadDistanceMatrix = data.distances.map((row) =>
      row.map((val) => {
        if (val === null || val === undefined) {
          throw new Error("Unroutable road segment in OSRM Table");
        }
        return Number(val) / 1000.0;
      })
    );

    return { durationMatrix, roadDistanceMatrix };
  } finally {
    clearTimeout(timeoutId);
  }
}

function formatManeuver(step) {
  const m = step.maneuver || {};
  const type = (m.type || "continue").replace(/_/g, " ");
  const mod = m.modifier ? ` ${m.modifier}` : "";
  const road = step.name || step.ref || "local road";
  const dist = formatStepDistance(step.distance || 0);

  if (m.type === "depart") {
    return `Start on ${road} (${dist})`;
  }
  if (m.type === "arrive") {
    return `Arrive at destination`;
  }
  return `${type.charAt(0).toUpperCase() + type.slice(1)}${mod} onto ${road} (${dist})`;
}

async function fetchOsrmRoadDetails(orderedStops) {
  const coordsParam = orderedStops.map((s) => `${s.lng},${s.lat}`).join(";");
  const url = `https://router.project-osrm.org/route/v1/driving/${coordsParam}?overview=full&geometries=geojson&steps=true`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`OSRM HTTP ${response.status}`);
    }
    const data = await response.json();
    if (!data.routes || data.routes.length === 0) {
      throw new Error("No OSRM route geometry returned");
    }

    const route = data.routes[0];
    const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);

    const legs = (route.legs || []).map((leg, idx) => {
      const roadNames = [];
      const steps = (leg.steps || []).map((step) => {
        const label = step.name || step.ref;
        if (label && !roadNames.includes(label)) {
          roadNames.push(label);
        }
        return formatManeuver(step);
      });

      return {
        fromName: orderedStops[idx].name,
        toName: orderedStops[idx + 1].name,
        distanceKm: (leg.distance || 0) / 1000.0,
        durationMin: (leg.duration || 0) / 60.0,
        roadSummary: roadNames.slice(0, 4).join(" -> ") || "Direct local roads",
        steps,
      };
    });

    return { coords, legs };
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildStraightLineLegs(orderedStops) {
  const legs = [];
  for (let i = 0; i < orderedStops.length - 1; i++) {
    const a = orderedStops[i];
    const b = orderedStops[i + 1];
    const distKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
    const durMin = (distKm / 40.0) * 60.0;
    legs.push({
      fromName: a.name,
      toName: b.name,
      distanceKm: distKm,
      durationMin: durMin,
      roadSummary: "Straight-line Haversine path (40 km/h estimate)",
      steps: [],
    });
  }
  return legs;
}

function drawDirectionArrows(coords, color) {
  state.arrowsLayer.clearLayers();
  if (coords.length < 2) return;

  const maxArrows = 14;
  const step = Math.max(1, Math.floor((coords.length - 1) / maxArrows));

  for (let i = 0; i < coords.length - 1; i += step) {
    const p1 = coords[i];
    const p2 = coords[i + 1];
    if (Math.abs(p1[0] - p2[0]) + Math.abs(p1[1] - p2[1]) < 1e-6) continue;
    createArrowMarker(p1, p2, color).addTo(state.arrowsLayer);
  }
}

// ---------------------------------------------------------------------------
// Render Optimization Results, Map Routes, Landmarks, Chart, and Table
// ---------------------------------------------------------------------------
function renderRouteLegs(legs) {
  state.lastLegsInfo = legs;
  routeLegsListEl.innerHTML = "";

  legs.forEach((leg, idx) => {
    const li = document.createElement("li");
    li.className = "leg-item";

    const header = document.createElement("div");
    header.className = "leg-header";

    const title = document.createElement("span");
    title.textContent = `${idx + 1}. ${leg.fromName} -> ${leg.toName}`;

    const stats = document.createElement("span");
    stats.className = "leg-stats";
    stats.textContent = `${leg.distanceKm.toFixed(2)} km • ${formatDuration(
      leg.durationMin
    )}`;

    header.appendChild(title);
    header.appendChild(stats);

    const roads = document.createElement("div");
    roads.className = "leg-roads";
    roads.textContent = `Via: ${leg.roadSummary}`;

    li.appendChild(header);
    li.appendChild(roads);

    if (leg.steps && leg.steps.length > 0) {
      const details = document.createElement("details");
      details.className = "leg-steps-details";
      const summary = document.createElement("summary");
      summary.textContent = `Turn-by-turn directions (${leg.steps.length} steps)`;
      details.appendChild(summary);

      const ol = document.createElement("ol");
      ol.className = "leg-steps-list";
      leg.steps.forEach((stepText) => {
        const stepLi = document.createElement("li");
        stepLi.textContent = stepText;
        ol.appendChild(stepLi);
      });
      details.appendChild(ol);
      li.appendChild(details);
    }

    routeLegsListEl.appendChild(li);
  });
}

async function renderOptimizationResult(data) {
  state.lastResponse = data;
  const selectedKey = data.selected_algorithm;
  const selectedResult = data.results[selectedKey];
  const unoptimized = data.unoptimized;

  // Map each original stop index -> visiting order number (1..N-1)
  const visitOrderMap = {};
  let visitSeq = 1;
  selectedResult.route_indices.forEach((pointIdx, pos) => {
    if (pos > 0 && pos < selectedResult.route_indices.length - 1) {
      visitOrderMap[pointIdx] = visitSeq++;
    }
  });
  updateUIState(visitOrderMap);

  // 1. Draw Unoptimized (Click-Order) Route in Grey Dashed Line
  state.unoptimizedLayer.clearLayers();
  const unoptCoords = unoptimized.ordered_stops.map((s) => [s.lat, s.lng]);
  L.polyline(unoptCoords, {
    color: "#64748b",
    weight: 3,
    opacity: 0.65,
    dashArray: "7, 8",
  }).addTo(state.unoptimizedLayer);

  // 2. Draw Optimized Route (OSRM Real Roads + Turn-by-Turn, or straight lines)
  state.optimizedLayer.clearLayers();
  const straightCoords = selectedResult.ordered_stops.map((s) => [s.lat, s.lng]);
  let routeCoords = straightCoords;
  let legs = buildStraightLineLegs(selectedResult.ordered_stops);
  let usedOsrmRoute = false;

  if (osrmToggle.checked) {
    try {
      const osrmDetails = await fetchOsrmRoadDetails(selectedResult.ordered_stops);
      routeCoords = osrmDetails.coords;
      legs = osrmDetails.legs;
      usedOsrmRoute = true;
    } catch (_err) {
      routeCoords = straightCoords;
      usedOsrmRoute = false;
    }
  }

  L.polyline(routeCoords, {
    color: "#2563eb",
    weight: 4.5,
    opacity: 0.92,
  }).addTo(state.optimizedLayer);

  drawDirectionArrows(routeCoords, "#1d4ed8");

  const bounds = L.latLngBounds(straightCoords);
  map.fitBounds(bounds, { padding: [45, 45] });

  // 3. Populate Results Panel
  const isRoadCost = data.cost_source === "osrm_fastest_time";
  if (isRoadCost && usedOsrmRoute) {
    routeModeBadge.textContent = "Fastest Road Route (OSRM)";
    routeModeBadge.className = "pill pill-info";
  } else if (usedOsrmRoute) {
    routeModeBadge.textContent = "OSRM Road Geometry";
    routeModeBadge.className = "pill pill-info";
  } else {
    routeModeBadge.textContent = "Straight Lines (Haversine)";
    routeModeBadge.className = "pill pill-warn";
  }

  metricDistance.textContent = `${selectedResult.total_distance_km.toFixed(2)} km`;
  metricTimeLabel.textContent = isRoadCost
    ? "Road Travel Time"
    : "Est. Time (40 km/h)";
  metricTime.textContent = formatDuration(selectedResult.estimated_time_min);
  metricSavingsLabel.textContent =
    data.optimize_by === "fastest_time"
      ? "Time Saved vs Click Order"
      : "Dist. Saved vs Click Order";
  metricSavings.textContent = `${selectedResult.savings_percent.toFixed(1)}%`;
  metricExec.textContent = `${selectedResult.execution_time_ms.toFixed(3)} ms`;

  // Visiting order chips
  visitingOrderEl.innerHTML = "";
  selectedResult.ordered_stops.forEach((stop, idx) => {
    const chip = document.createElement("span");
    chip.className = `order-chip ${stop.is_depot ? "depot-chip" : ""}`;
    chip.textContent = stop.name;
    visitingOrderEl.appendChild(chip);

    if (idx < selectedResult.ordered_stops.length - 1) {
      const arrow = document.createElement("span");
      arrow.className = "order-arrow";
      arrow.textContent = "->";
      visitingOrderEl.appendChild(arrow);
    }
  });

  renderRouteLegs(legs);
  resultsSection.classList.remove("hidden");

  // 4. Populate Comparison Table & Chart.js Bar Chart
  renderComparisonChart(data);
  renderComparisonTable(data);
  comparisonSection.classList.remove("hidden");

  exportBtn.disabled = false;
}

function renderComparisonTable(data) {
  comparisonTbody.innerHTML = "";
  const algoKeys = ["nearest_neighbor", "two_opt", "genetic_algorithm"];

  algoKeys.forEach((key) => {
    const item = data.results[key];
    const label = data.algorithm_labels[key];
    const isSelected = key === data.selected_algorithm;

    const tr = document.createElement("tr");
    if (isSelected) {
      tr.className = "active-row";
    }

    const tdName = document.createElement("td");
    tdName.textContent = `${label}${isSelected ? " *" : ""}`;

    const tdDist = document.createElement("td");
    tdDist.textContent = `${item.total_distance_km.toFixed(2)} km`;

    const tdTime = document.createElement("td");
    tdTime.textContent = formatDuration(item.estimated_time_min);

    const tdSaved = document.createElement("td");
    tdSaved.className = "highlight-green";
    tdSaved.textContent = `${item.savings_percent.toFixed(1)}%`;

    const tdRun = document.createElement("td");
    tdRun.textContent = `${item.execution_time_ms.toFixed(2)} ms`;

    tr.appendChild(tdName);
    tr.appendChild(tdDist);
    tr.appendChild(tdTime);
    tr.appendChild(tdSaved);
    tr.appendChild(tdRun);
    comparisonTbody.appendChild(tr);
  });
}

function renderComparisonChart(data) {
  const ctx = document.getElementById("comparison-chart").getContext("2d");

  const labels = [
    "Unoptimized",
    "Nearest Neighbor",
    "NN + 2-opt",
    "Genetic Algo",
  ];

  const isTimeGoal =
    data.optimize_by === "fastest_time" &&
    data.cost_source === "osrm_fastest_time";

  const values = isTimeGoal
    ? [
        data.unoptimized.estimated_time_min,
        data.results.nearest_neighbor.estimated_time_min,
        data.results.two_opt.estimated_time_min,
        data.results.genetic_algorithm.estimated_time_min,
      ]
    : [
        data.unoptimized.total_distance_km,
        data.results.nearest_neighbor.total_distance_km,
        data.results.two_opt.total_distance_km,
        data.results.genetic_algorithm.total_distance_km,
      ];

  const colors = ["#94a3b8", "#3b82f6", "#10b981", "#8b5cf6"];

  if (state.chartInstance) {
    state.chartInstance.destroy();
  }

  state.chartInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: isTimeGoal ? "Travel Time (min)" : "Total Distance (km)",
          data: values,
          backgroundColor: colors,
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
      },
      scales: {
        y: {
          beginAtZero: true,
          title: {
            display: true,
            text: isTimeGoal ? "Road Time (min)" : "Distance (km)",
          },
        },
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Button Event Listeners
// ---------------------------------------------------------------------------
async function runOptimization(isAuto = false) {
  if (state.isOptimizing) return;
  if (!isAuto) clearAlert();

  if (state.stops.length === 0) {
    if (!isAuto) showAlert("Please add a Main Godown (Depot) and at least 2 delivery stops first.");
    return;
  }
  if (state.stops.length < 3) {
    if (!isAuto) showAlert("Please add at least 2 delivery stops after setting the Main Godown.");
    return;
  }

  state.isOptimizing = true;
  optimizeBtn.disabled = true;
  optimizeBtn.textContent = "Connecting Route...";

  try {
    let optimizeBy = goalSelect.value;
    let durationMatrix = null;
    let roadDistanceMatrix = null;

    if (optimizeBy === "fastest_time" && osrmToggle.checked) {
      try {
        const osrmMatrices = await fetchOsrmTableMatrix(state.stops);
        durationMatrix = osrmMatrices.durationMatrix;
        roadDistanceMatrix = osrmMatrices.roadDistanceMatrix;
      } catch (_err) {
        optimizeBy = "shortest_distance";
        if (!isAuto) {
          showAlert(
            "Real-road matrix unavailable — fell back to shortest Haversine distance.",
            "info"
          );
        }
      }
    } else if (optimizeBy === "fastest_time" && !osrmToggle.checked) {
      optimizeBy = "shortest_distance";
    }

    const requestBody = {
      stops: state.stops,
      algorithm: algorithmSelect.value,
      optimize_by: optimizeBy,
    };

    if (durationMatrix && roadDistanceMatrix) {
      requestBody.duration_matrix = durationMatrix;
      requestBody.road_distance_matrix = roadDistanceMatrix;
    }

    const response = await fetch("/optimize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "Failed to optimize route.");
    }

    await renderOptimizationResult(data);
  } catch (err) {
    showAlert(err.message || "Unable to connect to the optimization server.");
  } finally {
    state.isOptimizing = false;
    optimizeBtn.disabled = false;
    optimizeBtn.textContent = "Optimize Route";
  }
}

optimizeBtn.addEventListener("click", () => runOptimization(false));
algorithmSelect.addEventListener("change", () => {
  if (autoConnectToggle.checked && state.stops.length >= 3) {
    runOptimization(true);
  }
});
goalSelect.addEventListener("change", () => {
  if (autoConnectToggle.checked && state.stops.length >= 3) {
    runOptimization(true);
  }
});

sampleBtn.addEventListener("click", () => {
  clearAlert();
  clearRoutesOnly();
  clearSearchPreview();
  searchResultsEl.classList.add("hidden");

  state.stops = SAMPLE_STOPS.map((s) => ({ ...s }));
  updateUIState();

  const bounds = L.latLngBounds(state.stops.map((s) => [s.lat, s.lng]));
  map.fitBounds(bounds, { padding: [45, 45] });

  if (autoConnectToggle.checked) {
    runOptimization(true);
  } else {
    showAlert(
      "Loaded 1 Main Godown and 8 Bengaluru landmarks. Click 'Optimize Route' to connect them!",
      "info"
    );
  }
});

clearBtn.addEventListener("click", () => {
  clearAlert();
  state.stops = [];
  searchResultsEl.classList.add("hidden");
  clearSearchPreview();
  clearRoutesOnly();
  if (state.chartInstance) {
    state.chartInstance.destroy();
    state.chartInstance = null;
  }
  updateUIState();
});

exportBtn.addEventListener("click", () => {
  if (!state.lastResponse) {
    showAlert("Please optimize a route before exporting CSV.");
    return;
  }

  const selectedKey = state.lastResponse.selected_algorithm;
  const selected = state.lastResponse.results[selectedKey];
  const stops = selected.ordered_stops;

  const rows = [
    [
      "Visit Order",
      "Stop Name",
      "Type",
      "Latitude",
      "Longitude",
      "Leg Distance (km)",
      "Leg Time (min)",
      "Via Road / Path",
      "Cumulative Distance (km)",
    ],
  ];

  let cumulative = 0.0;
  stops.forEach((stop, idx) => {
    let legKm = 0.0;
    let legMin = 0.0;
    let via = "-";

    if (idx > 0) {
      const legInfo = state.lastLegsInfo[idx - 1];
      if (legInfo) {
        legKm = legInfo.distanceKm;
        legMin = legInfo.durationMin;
        via = legInfo.roadSummary;
      } else {
        const prev = stops[idx - 1];
        legKm = haversineKm(prev.lat, prev.lng, stop.lat, stop.lng);
        legMin = (legKm / 40.0) * 60.0;
      }
      cumulative += legKm;
    }

    const typeLabel =
      idx === 0
        ? "Depot (Start)"
        : idx === stops.length - 1
        ? "Depot (Return)"
        : "Delivery Stop";

    const safeName = `"${String(stop.name).replace(/"/g, '""')}"`;
    const safeVia = `"${String(via).replace(/"/g, '""')}"`;

    rows.push([
      idx,
      safeName,
      typeLabel,
      stop.lat.toFixed(6),
      stop.lng.toFixed(6),
      legKm.toFixed(2),
      legMin.toFixed(1),
      safeVia,
      cumulative.toFixed(2),
    ]);
  });

  const csvContent = rows.map((row) => row.join(",")).join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `optimized_route_${selectedKey}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
});

// Initialize empty UI state on page load
updateUIState();
