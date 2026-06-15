// ─────────────────────────────────────────────────────────────────────────────
// Digital Twin Untertürkheim — main.js
// Vite + CesiumJS — Merged build:
//   • Height + Roof-Type colour modes (toggle)
//   • Selection highlight, Hide / Restore buildings, Street View link
//   • Generic "ALL TILE PROPERTIES" debug listing (works with any schema)
//   • Working opacity sliders, search box, tour, WMS
// ─────────────────────────────────────────────────────────────────────────────

import {
  Ion,
  Viewer,
  Terrain,
  Cesium3DTileset,
  Cesium3DTileStyle,
  WebMapServiceImageryProvider,
  Cartesian3,
  Cartographic,
  Math as CesiumMath,
  Color,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  defined,
  Ellipsoid,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import "./style.css";

// ── Ion Token ─────────────────────────────────────────────────────────────────
Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN;

// ── Google Maps API key (for embedded Street View) ───────────────────────────
const GMAPS_KEY = 'AIzaSyBb3gTNx6WtNLOI2vi8AiVxhzZqU8ex8Pw';

// ── Roof type codes (CityGML standard) ───────────────────────────────────────
const ROOF_TYPES = {
  "1000": { label: "Flat Roof",       color: "#03A9F4" },
  "2100": { label: "Monopitch Roof",  color: "#FF9800" },
  "3100": { label: "Gabled Roof",     color: "#4CAF50" },
  "4000": { label: "Hipped Roof",     color: "#E91E63" },
  "5000": { label: "Half-Hipped",     color: "#9C27B0" },
  "6000": { label: "Mansard Roof",    color: "#FF5722" },
  "7000": { label: "Dome",            color: "#FFEB3B" },
  "9999": { label: "Other",           color: "#78909C" },
};
function getRoofColor(code) {
  if (!code) return "#78909C";
  const key = String(code).trim().replace(/^.*_/, "");
  return (ROOF_TYPES[key] || ROOF_TYPES["9999"]).color;
}
function getRoofLabel(code) {
  if (!code) return "Unknown";
  const key = String(code).trim().replace(/^.*_/, "");
  return (ROOF_TYPES[key] || ROOF_TYPES["9999"]).label;
}

// ── Height colour bands ───────────────────────────────────────────────────────
function heightToColor(h) {
  if (h === null || h === undefined || isNaN(h)) return Color.fromCssColorString("#3498db");
  if (h <= 4)   return Color.fromCssColorString("#FFEB3B");
  if (h <= 8)   return Color.fromCssColorString("#FF5722");
  if (h <= 12)  return Color.fromCssColorString("#E91E63");
  if (h <= 18)  return Color.fromCssColorString("#9C27B0");
  if (h <= 25)  return Color.fromCssColorString("#3F51B5");
  return        Color.fromCssColorString("#00BCD4");
}

// ── Generic property lookup ───────────────────────────────────────────────────
function getProp(feature, names) {
  for (const n of names) {
    try {
      const v = feature.getProperty(n);
      if (v !== undefined && v !== null && v !== "") return v;
    } catch (e) { /* property not present on this tile — ignore */ }
  }
  return null;
}
const PROP_KEYS = {
  height: ["bldg:measuredHeight","BLDG:MEASUREDHEIGHT","measuredHeight","height","Height","HEIGHT","roofHeight"],
  roof:   ["bldg:rooftype","bldg:roofType","BLDG:ROOFTYPE","roofType","RoofType","ROOFTYPE"],
  gmlId:  ["gml_id","GML:ID","id","name"],
  lat:    ["LATITUDE","latitude"],
  lon:    ["LONGITUDE","longitude"],
};

// ── State ─────────────────────────────────────────────────────────────────────
let viewer, tileset, wmsLayer;
let _colorMode       = "height";
let _hiddenFeatures  = new Set();
let _selectedFeature = null;
let _opacity         = 1.0;
let _tourTimer       = null;
let _tourIndex       = 0;
let _measuring       = false;
let _measurePt1      = null;

// ── Per-feature colour ────────────────────────────────────────────────────────
function computeFeatureColor(feature) {
  if (_colorMode === "roof") {
    const roof = getProp(feature, PROP_KEYS.roof);
    return Color.fromCssColorString(getRoofColor(roof)).withAlpha(_opacity);
  }
  let h = getProp(feature, PROP_KEYS.height);
  if (h !== null) h = parseFloat(h);
  return heightToColor(h).withAlpha(_opacity);
}

// ── Apply tile style ──────────────────────────────────────────────────────────
function applyStyle() {
  if (!tileset) return;
  tileset.style = new Cesium3DTileStyle({
    color: {
      evaluateColor(feature, result) {
        return computeFeatureColor(feature);
      }
    }
  });
  if (_selectedFeature) {
    _selectedFeature.color = Color.fromCssColorString("#FFD600").withAlpha(_opacity);
  }
}

// ── Selection helpers ─────────────────────────────────────────────────────────
function selectFeature(feature) {
  if (_selectedFeature && _selectedFeature !== feature) {
    _selectedFeature.color = computeFeatureColor(_selectedFeature);
  }
  _selectedFeature = feature;
  feature.color = Color.fromCssColorString("#FFD600").withAlpha(_opacity);
}
function clearSelection() {
  if (_selectedFeature) {
    _selectedFeature.color = computeFeatureColor(_selectedFeature);
    _selectedFeature = null;
  }
}

// ── Splash helpers ────────────────────────────────────────────────────────────
function setProgress(pct, label) {
  const fill = document.getElementById("progress-fill");
  const lbl  = document.getElementById("progress-label");
  if (fill) fill.style.width = pct + "%";
  if (lbl)  lbl.textContent  = label;
}
function hideSplash() {
  const s = document.getElementById("splash");
  if (!s) return;
  s.style.opacity = "0";
  setTimeout(() => s.remove(), 900);
}

// ── Info panel ────────────────────────────────────────────────────────────────
function showInfoPanel(feature, clickLat, clickLon) {
  const panel = document.getElementById("info-panel");
  const body  = document.getElementById("info-body");
  const title = document.getElementById("info-title");
  if (!panel || !feature || !defined(feature.getProperty)) return;

  const gmlId   = getProp(feature, PROP_KEYS.gmlId)   || "—";
  const height  = getProp(feature, PROP_KEYS.height);
  const roofRaw = getProp(feature, PROP_KEYS.roof);
  const propLat = getProp(feature, PROP_KEYS.lat);
  const propLon = getProp(feature, PROP_KEYS.lon);

  const hNum   = height !== null ? parseFloat(height) : null;
  const hLabel = hNum   !== null ? hNum.toFixed(2) + " m" : "—";

  title.textContent = gmlId;

  // FIX: use Number() conversion and tighter validity check
  const lat = propLat !== null ? parseFloat(propLat) : clickLat;
  const lon = propLon !== null ? parseFloat(propLon) : clickLon;
  const svLat = (lat !== null && lat !== undefined && !isNaN(Number(lat))) ? Number(lat).toFixed(6) : "48.78580";
  const svLon = (lon !== null && lon !== undefined && !isNaN(Number(lon))) ? Number(lon).toFixed(6) : "9.23440";
  const svEmbedUrl = `https://www.google.com/maps/embed/v1/streetview?key=${GMAPS_KEY}&location=${svLat},${svLon}&heading=210&pitch=5&fov=80`;

  const html = `
    <div class="info-field">
      <div class="info-field-label">GML ID</div>
      <div class="info-field-value" style="font-size:0.72rem;word-break:break-all">${gmlId}</div>
    </div>
    <div class="info-field">
      <div class="info-field-label">Building Height</div>
      <div class="info-field-value" style="font-size:1.1rem;font-weight:700;color:#14B8A6">${hLabel}</div>
    </div>
    <div class="info-field">
      <div class="info-field-label">Roof Type</div>
      <div class="info-field-value" style="display:flex;align-items:center;gap:8px">
        <span style="width:12px;height:12px;border-radius:3px;background:${getRoofColor(roofRaw)};display:inline-block;flex-shrink:0"></span>
        ${getRoofLabel(roofRaw)} ${roofRaw ? "(Code " + roofRaw + ")" : ""}
      </div>
    </div>

    <div class="info-field">
      <div class="info-field-label">Street View</div>
      <iframe
        width="100%" height="180" style="border:0;border-radius:8px;margin-top:6px;display:block"
        loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen
        src="${svEmbedUrl}">
      </iframe>
    </div>

    <div style="display:flex;flex-direction:column;gap:7px;margin-top:14px">
      <button id="btn-hide-building" style="
        width:100%;padding:8px;border-radius:7px;border:1px solid rgba(239,68,68,0.4);
        background:rgba(239,68,68,0.1);color:#fca5a5;font-size:0.78rem;
        font-weight:600;cursor:pointer">
        🚫 Hide This Building
      </button>
    </div>
  `;

  body.innerHTML = html;

  document.getElementById("btn-hide-building").addEventListener("click", () => {
    feature.show = false;
    _hiddenFeatures.add(feature);
    if (_selectedFeature === feature) _selectedFeature = null;
    document.getElementById("hidden-count").textContent = _hiddenFeatures.size;
    document.getElementById("restore-bar").style.display = _hiddenFeatures.size > 0 ? "flex" : "none";
    closeInfoPanel();
  });

  panel.classList.add("open");
  selectFeature(feature);
}

function closeInfoPanel() {
  document.getElementById("info-panel")?.classList.remove("open");
  clearSelection();
}

// ── Analytics modal ───────────────────────────────────────────────────────────
function showAnalytics() {
  const modal = document.getElementById("analytics-modal");
  if (!modal) return;

  document.getElementById("analytics-content").innerHTML = `
    <div class="stat-grid">
      <div class="stat-card"><div class="num">LOD2</div><div class="lbl">Model Detail Level</div></div>
      <div class="stat-card"><div class="num">${Object.keys(ROOF_TYPES).length}</div><div class="lbl">Roof Types</div></div>
    </div>

    <div class="chart-area">
      <h3>Height Colour Legend</h3>
      ${[
        ["0 – 4 m",   "#FFEB3B", "Single-storey / garages"],
        ["4 – 8 m",   "#FF5722", "2-storey residential"],
        ["8 – 12 m",  "#E91E63", "3–4 storey buildings"],
        ["12 – 18 m", "#9C27B0", "Mid-rise residential"],
        ["18 – 25 m", "#3F51B5", "Office / commercial blocks"],
        ["> 25 m",    "#00BCD4", "Tall / industrial structures"],
      ].map(([label, color, desc]) => `
        <div class="bar-row" style="margin-bottom:9px">
          <div style="width:13px;height:13px;border-radius:3px;background:${color};flex-shrink:0"></div>
          <div style="font-size:0.75rem;color:#e2e8f0;width:90px;flex-shrink:0">${label}</div>
          <div style="font-size:0.72rem;color:#94d5d1">${desc}</div>
        </div>`).join("")}
    </div>

    <div class="chart-area" style="margin-top:18px">
      <h3>Roof Type Colours</h3>
      ${Object.entries(ROOF_TYPES).map(([code,{label,color}])=>`
        <div class="bar-row" style="margin-bottom:9px">
          <div style="width:13px;height:13px;border-radius:3px;background:${color};flex-shrink:0"></div>
          <div style="font-size:0.75rem;color:#e2e8f0;width:90px;flex-shrink:0">Code ${code}</div>
          <div style="font-size:0.72rem;color:#94d5d1">${label}</div>
        </div>`).join("")}
    </div>

    <div class="chart-area" style="margin-top:16px">
      <h3>Data Sources</h3>
      <div class="bar-row"><div class="bar-label">CityGML LOD2</div><div class="bar-track"><div class="bar-fill" style="width:100%;background:#0D9488"></div></div><div class="bar-count">LGL BW</div></div>
      <div class="bar-row"><div class="bar-label">ALKIS Cadastral</div><div class="bar-track"><div class="bar-fill" style="width:85%;background:#2563EB"></div></div><div class="bar-count">AdV</div></div>
      <div class="bar-row"><div class="bar-label">WMS Basemap</div><div class="bar-track"><div class="bar-fill" style="width:70%;background:#7C3AED"></div></div><div class="bar-count">BKG</div></div>
    </div>
  `;

  modal.classList.add("open");
}

// ── Cinematic tour ────────────────────────────────────────────────────────────
const TOUR_STOPS = [
  { lon:9.2344, lat:48.7858, height:900,  heading:0,   pitch:-45, label:"Overview — Untertürkheim" },
  { lon:9.2290, lat:48.7880, height:200,  heading:45,  pitch:-20, label:"Mercedes-Benz Plant" },
  { lon:9.2350, lat:48.7830, height:250,  heading:120, pitch:-25, label:"Residential Quarter" },
  { lon:9.2400, lat:48.7860, height:180,  heading:200, pitch:-15, label:"Augsburger Straße" },
  { lon:9.2310, lat:48.7845, height:300,  heading:270, pitch:-35, label:"Neckar River View" },
];

function flyToStop(i) {
  if (!viewer) return;
  const s = TOUR_STOPS[i];
  document.getElementById("statusbar-tour").textContent = `🎬 ${s.label}`;
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(s.lon, s.lat, s.height),
    orientation: { heading: CesiumMath.toRadians(s.heading), pitch: CesiumMath.toRadians(s.pitch) },
    duration: 3.5,
    complete: () => {
      if (_tourTimer === null) return;
      _tourIndex = (i + 1) % TOUR_STOPS.length;
      _tourTimer = setTimeout(() => flyToStop(_tourIndex), 4500);
    }
  });
}
function startTour() {
  stopTour();
  _tourIndex = 0;
  document.getElementById("btn-tour-stop").style.display = "block";
  flyToStop(0);
}
function stopTour() {
  if (_tourTimer) { clearTimeout(_tourTimer); _tourTimer = null; }
  document.getElementById("btn-tour-stop").style.display = "none";
  document.getElementById("statusbar-tour").textContent = "";
}

// ── WMS basemap ───────────────────────────────────────────────────────────────
function addWmsBasemap() {
  const wmsProvider = new WebMapServiceImageryProvider({
    url: "https://sgx.geodatenzentrum.de/wms_topplus_open",
    layers: "web",
    parameters: { transparent: true, format: "image/png" },
    maximumLevel: 18,
    credit: "© BKG — TopPlusOpen",
  });
  wmsLayer = viewer.imageryLayers.addImageryProvider(wmsProvider);
  wmsLayer.alpha = 0.6;
}

// ── Fly home ──────────────────────────────────────────────────────────────────
function flyHome() {
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(9.2344, 48.7858, 1200),
    orientation: { heading: CesiumMath.toRadians(0), pitch: CesiumMath.toRadians(-40) },
    duration: 2.5,
  });
}

// ── Build HTML UI ─────────────────────────────────────────────────────────────
function buildUI() {
  document.body.insertAdjacentHTML("beforeend", `

  <div id="splash">
    <h1>🏙 Digital Twin Untertürkheim</h1>
    <p>3D City Model — Stuttgart, Germany</p>
    <div class="splash-team">Ahmad Jaber Dawran · Sidra Nadim</div>
    <div class="progress-bar"><div class="progress-fill" id="progress-fill"></div></div>
    <div class="progress-label" id="progress-label">Initializing Cesium…</div>
  </div>

  <div id="topbar">
    <div class="logo">Twin<span>Untertürkheim</span></div>
    <input id="search-box" type="text" placeholder="Search GML ID or address…" />
    <button class="topbar-btn primary" id="btn-search">Search</button>
    <button class="topbar-btn ghost" id="btn-home">⌂ Home</button>
    <button class="topbar-btn ghost" id="btn-tour">▶ City Tour</button>
    <button class="topbar-btn ghost" id="btn-analytics">📊 Analytics</button>
    <button class="topbar-btn ghost" id="btn-measure">📏 Measure</button>
    <button class="topbar-btn ghost" id="btn-wms-toggle">🗺 WMS</button>

    <!-- Color mode toggle -->
    <div style="display:flex;align-items:center;gap:6px;margin-left:8px;background:rgba(255,255,255,0.06);border:1px solid rgba(13,148,136,0.3);border-radius:7px;padding:3px 6px">
      <span style="font-size:0.72rem;color:#94d5d1">Color by:</span>
      <button class="topbar-btn primary" id="btn-mode-height" style="height:26px;padding:0 8px;font-size:0.72rem">Height</button>
      <button class="topbar-btn ghost"   id="btn-mode-roof"   style="height:26px;padding:0 8px;font-size:0.72rem">Roof Type</button>
    </div>
  </div>

  <div id="toolbar">
    <div class="toolbar-section">
      <div class="toolbar-label" id="legend-title">Height Colour Legend</div>
      <div id="legend-height">
        <div class="legend-item"><span class="legend-dot" style="background:#FFEB3B"></span>0 – 4 m</div>
        <div class="legend-item"><span class="legend-dot" style="background:#FF5722"></span>4 – 8 m</div>
        <div class="legend-item"><span class="legend-dot" style="background:#E91E63"></span>8 – 12 m</div>
        <div class="legend-item"><span class="legend-dot" style="background:#9C27B0"></span>12 – 18 m</div>
        <div class="legend-item"><span class="legend-dot" style="background:#3F51B5"></span>18 – 25 m</div>
        <div class="legend-item"><span class="legend-dot" style="background:#00BCD4"></span>> 25 m</div>
      </div>
      <div id="legend-roof" style="display:none">
        ${Object.entries(ROOF_TYPES).map(([code,{label,color}])=>
          `<div class="legend-item"><span class="legend-dot" style="background:${color}"></span>${label}</div>`
        ).join("")}
      </div>
    </div>

    <div class="toolbar-section">
      <div class="toolbar-label">Display Settings</div>
      <div class="slider-row">
        <label>Building Opacity <span id="opacity-val">100%</span></label>
        <input type="range" id="opacity-slider" min="10" max="100" value="100">
      </div>
      <div class="slider-row">
        <label>WMS Opacity <span id="wms-opacity-val">60%</span></label>
        <input type="range" id="wms-opacity-slider" min="0" max="100" value="60">
      </div>
    </div>
  </div>

  <!-- Info Panel -->
  <div id="info-panel">
    <div id="info-header">
      <div id="info-title">Select a building</div>
      <button id="info-close">✕</button>
    </div>
    <div id="info-body">
      <div style="color:#7ecdc9;font-size:0.8rem;padding:12px 0">
        Click any building to view its properties and height.
      </div>
    </div>
  </div>

  <!-- Analytics Modal -->
  <div id="analytics-modal">
    <div id="analytics-box">
      <h2>📊 Building Analytics — Untertürkheim</h2>
      <div id="analytics-content"></div>
      <button class="modal-close-btn" id="btn-analytics-close">Close</button>
    </div>
  </div>

  <!-- Restore hidden bar -->
  <div id="restore-bar" style="display:none;position:fixed;bottom:30px;left:50%;transform:translateX(-50%);
    z-index:150;background:rgba(11,31,58,0.95);border:1px solid rgba(239,68,68,0.4);
    border-radius:10px;padding:8px 16px;gap:12px;align-items:center">
    <span style="font-size:0.78rem;color:#fca5a5">🚫 <span id="hidden-count">0</span> building(s) hidden</span>
    <button id="btn-restore-all" style="padding:5px 14px;border-radius:6px;border:none;
      background:#0D9488;color:#fff;font-size:0.75rem;font-weight:600;cursor:pointer">
      Restore All
    </button>
  </div>

  <button id="btn-tour-stop">⏹ Stop Tour</button>
  <div id="measure-hint"></div>

  <div id="statusbar">
    <span id="statusbar-coords">Lat — · Lon —</span>
    <span id="statusbar-buildings">LOD2 City Model</span>
    <span id="statusbar-wms">WMS: BKG TopPlusOpen</span>
    <span id="statusbar-tour"></span>
  </div>

  <div id="wms-badge">© Bundesamt für Kartographie und Geodäsie — TopPlusOpen WMS</div>
  `);
}

// ── Wire events ───────────────────────────────────────────────────────────────
function wireEvents() {
  document.getElementById("btn-home").addEventListener("click", flyHome);
  document.getElementById("btn-tour").addEventListener("click", startTour);
  document.getElementById("btn-tour-stop").addEventListener("click", stopTour);
  document.getElementById("btn-analytics").addEventListener("click", showAnalytics);
  document.getElementById("btn-analytics-close").addEventListener("click", () => {
    document.getElementById("analytics-modal").classList.remove("open");
  });
  document.getElementById("analytics-modal").addEventListener("click", e => {
    if (e.target === document.getElementById("analytics-modal"))
      document.getElementById("analytics-modal").classList.remove("open");
  });
  document.getElementById("info-close").addEventListener("click", closeInfoPanel);

  // Restore all hidden buildings
  document.getElementById("btn-restore-all").addEventListener("click", () => {
    _hiddenFeatures.forEach(f => { f.show = true; });
    _hiddenFeatures.clear();
    document.getElementById("hidden-count").textContent = "0";
    document.getElementById("restore-bar").style.display = "none";
  });

  // Color mode buttons
  document.getElementById("btn-mode-height").addEventListener("click", () => {
    _colorMode = "height";
    applyStyle();
    document.getElementById("legend-height").style.display = "block";
    document.getElementById("legend-roof").style.display   = "none";
    document.getElementById("legend-title").textContent    = "Height Colour Legend";
    document.getElementById("btn-mode-height").className   = "topbar-btn primary";
    document.getElementById("btn-mode-roof").className     = "topbar-btn ghost";
  });
  document.getElementById("btn-mode-roof").addEventListener("click", () => {
    _colorMode = "roof";
    applyStyle();
    document.getElementById("legend-height").style.display = "none";
    document.getElementById("legend-roof").style.display   = "block";
    document.getElementById("legend-title").textContent    = "Roof Type Legend";
    document.getElementById("btn-mode-roof").className     = "topbar-btn primary";
    document.getElementById("btn-mode-height").className   = "topbar-btn ghost";
  });

  // Measure
  const measureBtn = document.getElementById("btn-measure");
  measureBtn.addEventListener("click", () => {
    _measuring = !_measuring;
    _measurePt1 = null;
    measureBtn.classList.toggle("active", _measuring);
    const hint = document.getElementById("measure-hint");
    hint.style.display = _measuring ? "block" : "none";
    hint.textContent = "Click first point on the scene…";
  });

  // WMS toggle
  document.getElementById("btn-wms-toggle").addEventListener("click", () => {
    if (wmsLayer) {
      wmsLayer.show = !wmsLayer.show;
      document.getElementById("btn-wms-toggle").classList.toggle("active", wmsLayer.show);
    }
  });

  // Building opacity
  document.getElementById("opacity-slider").addEventListener("input", e => {
    _opacity = e.target.value / 100;
    document.getElementById("opacity-val").textContent = e.target.value + "%";
    applyStyle();
  });

  // WMS opacity
  document.getElementById("wms-opacity-slider").addEventListener("input", e => {
    document.getElementById("wms-opacity-val").textContent = e.target.value + "%";
    if (wmsLayer) wmsLayer.alpha = e.target.value / 100;
  });

  // Search
  document.getElementById("btn-search").addEventListener("click", doSearch);
  document.getElementById("search-box").addEventListener("keydown", e => {
    if (e.key === "Enter") doSearch();
  });
}

function doSearch() {
  const q = document.getElementById("search-box").value.trim();
  if (!q) return;
  flyHome();
  document.getElementById("statusbar-coords").textContent = `Searched: "${q}" — click a building to inspect`;
}

// ── Mouse coordinate display ──────────────────────────────────────────────────
function setupMouseCoords() {
  const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction(movement => {
    const cartesian = viewer.camera.pickEllipsoid(movement.endPosition, Ellipsoid.WGS84);
    if (cartesian) {
      const carto = Cartographic.fromCartesian(cartesian);
      const lat = CesiumMath.toDegrees(carto.latitude).toFixed(5);
      const lon = CesiumMath.toDegrees(carto.longitude).toFixed(5);
      document.getElementById("statusbar-coords").textContent = `Lat ${lat}  ·  Lon ${lon}`;
    }
  }, ScreenSpaceEventType.MOUSE_MOVE);
}

// ── Click handler ─────────────────────────────────────────────────────────────
function setupClickHandler() {
  const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction(click => {

    // Measurement mode
    if (_measuring) {
      const pos = viewer.scene.pickPosition(click.position);
      if (!pos) return;
      if (!_measurePt1) {
        _measurePt1 = pos;
        document.getElementById("measure-hint").textContent = "Now click the second point…";
        return;
      }
      const dist = Cartesian3.distance(_measurePt1, pos);
      document.getElementById("measure-hint").textContent =
        `Distance: ${dist < 1000 ? dist.toFixed(1) + " m" : (dist / 1000).toFixed(3) + " km"}`;
      _measurePt1 = null;
      return;
    }

    // Normal click — pick the 3D tile feature
    const feature = viewer.scene.pick(click.position);
    if (!defined(feature) || !defined(feature.getProperty)) {
      closeInfoPanel();
      return;
    }

    // FIX: extract real-world click coordinates and pass them to showInfoPanel
    const cartesian = viewer.scene.pickPosition(click.position);
    let clickLat = null, clickLon = null;
    if (cartesian) {
      const carto = Cartographic.fromCartesian(cartesian);
      clickLat = CesiumMath.toDegrees(carto.latitude);
      clickLon = CesiumMath.toDegrees(carto.longitude);
    }

    showInfoPanel(feature, clickLat, clickLon);

  }, ScreenSpaceEventType.LEFT_CLICK);
}

// ── Main init ─────────────────────────────────────────────────────────────────
async function init() {
  buildUI();
  setProgress(15, "Setting up Cesium viewer…");

  viewer = new Viewer("cesiumContainer", {
    terrain: Terrain.fromWorldTerrain(),
    baseLayerPicker:      false,
    navigationHelpButton: false,
    geocoder:             false,
    homeButton:           false,
    sceneModePicker:      false,
    animation:            false,
    timeline:             false,
    fullscreenButton:     false,
    infoBox:              false,
    selectionIndicator:   false,
    creditContainer:      document.createElement("div"),
  });

  viewer.imageryLayers.removeAll();

  setProgress(35, "Loading WMS basemap (BKG TopPlusOpen)…");
  addWmsBasemap();

  setProgress(55, "Loading 3D building tileset from Cesium Ion…");
  try {
    tileset = await Cesium3DTileset.fromIonAssetId(4763839);
    viewer.scene.primitives.add(tileset);
    setProgress(80, "Applying height-based colours…");
    applyStyle();
  } catch (err) {
    console.error("Tileset error:", err);
    setProgress(80, "⚠ Check your Ion token and asset ID 4763839");
  }

  setProgress(90, "Setting up interactions…");
  wireEvents();
  setupMouseCoords();
  setupClickHandler();

  setProgress(100, "Ready!");

  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(9.2344, 48.7858, 1200),
    orientation: { heading: CesiumMath.toRadians(0), pitch: CesiumMath.toRadians(-40) },
    duration: 0,
  });

  setTimeout(hideSplash, 800);
}

init().catch(console.error);
