// tiles.js (Fish of Fortune version)
// ---------------------------------------------------------------------------
// Each tile is a rounded, beveled 3D "token" with a PNG icon on its face.
// PNG icons are loaded from /Icons/ (public/Icons/) via THREE.TextureLoader
// and cached so each texture is only fetched once.
// If a PNG fails to load the tile falls back to the old procedural canvas icon.
// ---------------------------------------------------------------------------

import * as THREE from "three";
import { SYMBOLS } from "./config.js";
import { assetUrl } from "./assetUrl.js";

// Bright, cartoon-mobile panel base color per tile type.
const PANEL = [
  "#2fd0c8", // 0 fish        -> turquoise
  "#ffd24e", // 1 coin        -> gold
  "#ffd6e8", // 2 pearl       -> soft pink
  "#ff9b54", // 3 shell       -> coral
  "#b58bff", // 4 starfish    -> violet
  "#6be08f", // 5 gem         -> green
  "#22ddaa", // 6 starBomb3x3 -> aqua teal
];

// ---- PNG icon paths (served from public/Icons/) ---------------------------
// ── Easy tuning ─────────────────────────────────────────────────────────────
const ICON_WIDTH    = 0.76;  // ← tune icon size (procedural canvas is square)
const ICON_HEIGHT   = 0.76;  // ← keep equal to ICON_WIDTH for square icons
const ICON_Z_OFFSET = 0.20;  // ← distance in front of tile face (keep > 0.155)
// ─────────────────────────────────────────────────────────────────────────────

const ICON_PATHS = {
  0: assetUrl("Icons/fish_16x9_transparent.png"),
  1: assetUrl("Icons/coin_16x9_transparent.png"),
  2: assetUrl("Icons/pearl_16x9_transparent.png"),
  3: assetUrl("Icons/shell_16x9_transparent.png"),
  4: assetUrl("Icons/starfish_16x9_transparent.png"),
  5: assetUrl("Icons/gem_16x9_transparent.png"),
  6: assetUrl("Icons/bomb_16x9_transparent.png"),
};

// ---- Texture loader & cache -----------------------------------------------
const _loader = new THREE.TextureLoader();
const _iconTex = {}; // type (number) → THREE.Texture | "fallback"

function getIconTexture(type) {
  if (_iconTex[type] !== undefined) return _iconTex[type];

  const path = ICON_PATHS[type];
  if (!path) {
    // No PNG defined for this type — use procedural fallback immediately.
    _iconTex[type] = _proceduralTexture(type);
    return _iconTex[type];
  }

  // Start async load; Three.js returns the texture object right away and fills
  // it in when the image arrives, so createTile() can remain synchronous.
  const tex = _loader.load(
    path,
    (loaded) => { loaded.colorSpace = THREE.SRGBColorSpace; loaded.anisotropy = 4; },
    undefined,
    () => {
      // PNG failed → swap cache entry to procedural so future tiles are correct.
      _iconTex[type] = _proceduralTexture(type);
    }
  );
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  _iconTex[type] = tex;
  return tex;
}

// ---- Rounded, beveled body geometry (shared) ------------------------------
function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
const bodyGeo = new THREE.ExtrudeGeometry(roundedRect(0.92, 0.92, 0.24), {
  depth: 0.16, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 2,
});
bodyGeo.center();

// ---- Procedural symbol textures (fallback, drawn once, cached) ------------
const _procCache = {};

function _proceduralTexture(type) {
  const symbol = SYMBOLS[type];
  if (_procCache[symbol]) return _procCache[symbol];
  const S = 256;
  const cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d");
  g.translate(S / 2, S / 2);
  g.lineJoin = "round";
  g.lineCap = "round";
  g.shadowColor = "rgba(0,0,0,0.25)";
  g.shadowBlur = 14;
  g.shadowOffsetY = 6;
  const white = "#ffffff";
  switch (symbol) {
    case "fish":        drawFish(g, white); break;
    case "coin":        drawCoin(g); break;
    case "pearl":       drawPearl(g); break;
    case "shell":       drawShell(g); break;
    case "starfish":    drawStarfish(g); break;
    case "gem":         drawGem(g); break;
    case "starBomb3x3": drawStarBomb3x3(g); break;
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 4;
  _procCache[symbol] = tex;
  return tex;
}

// ---- Procedural draw functions (used as fallback only) --------------------
// All icons share these design rules:
//   • Canvas 256×256, origin at centre.
//   • Main shape drawn first with shadow active, then shadow cleared.
//   • Every icon: coloured fill + dark stroke outline + white gloss highlight.
//   • Consistent outline weight (~8–9 px) and highlight style across the set.

// ── Path helpers ─────────────────────────────────────────────────────────────
// starPath() builds the star polygon without filling — lets callers do
// fill+stroke in the right order.  star() is the original fill-only version
// kept for backward compatibility (used in drawCoin and drawStarBomb3x3).
function starPath(g, cx, cy, points, outer, inner) {
  g.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    i === 0 ? g.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
            : g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  g.closePath();
}
function star(g, cx, cy, points, outer, inner) {
  starPath(g, cx, cy, points, outer, inner); g.fill();
}

// ── Fish — white rounded body, forked tail, dorsal fin, eye + catchlight ────
function drawFish(g, fill) {
  const INK = "rgba(0,70,88,0.62)";
  g.shadowColor = "rgba(0,50,70,0.32)"; g.shadowBlur = 14; g.shadowOffsetY = 6;
  // Body
  g.fillStyle = fill; g.strokeStyle = INK; g.lineWidth = 9;
  g.beginPath(); g.ellipse(12, 0, 70, 46, 0, 0, Math.PI * 2); g.fill(); g.stroke();
  // Forked tail
  g.beginPath();
  g.moveTo(-44, 0); g.lineTo(-96, -46); g.lineTo(-70, 0); g.lineTo(-96, 46); g.closePath();
  g.fill(); g.stroke();
  g.shadowColor = "transparent";
  // Dorsal fin
  g.fillStyle = "rgba(255,255,255,0.80)"; g.lineWidth = 6;
  g.beginPath(); g.moveTo(-6, -43); g.quadraticCurveTo(16, -72, 38, -43); g.closePath();
  g.fill(); g.stroke();
  // Eye — dark iris + white catchlight
  g.fillStyle = "#183840";
  g.beginPath(); g.arc(44, -8, 13, 0, Math.PI * 2); g.fill();
  g.fillStyle = fill;
  g.beginPath(); g.arc(39, -14, 5, 0, Math.PI * 2); g.fill();
  // Body gloss
  g.fillStyle = "rgba(255,255,255,0.36)";
  g.beginPath(); g.ellipse(6, -18, 26, 10, -0.25, 0, Math.PI * 2); g.fill();
}

// ── Coin — radial-gradient gold disc, inner ring, star motif, arc shine ─────
function drawCoin(g) {
  const grd = g.createRadialGradient(-18, -18, 6, 0, 0, 94);
  grd.addColorStop(0,   "#fffad0");
  grd.addColorStop(0.38,"#ffd24e");
  grd.addColorStop(0.78,"#e09200");
  grd.addColorStop(1,   "#b46200");
  g.shadowColor = "rgba(120,50,0,0.38)"; g.shadowBlur = 12; g.shadowOffsetY = 5;
  g.fillStyle = grd; g.strokeStyle = "#9e5000"; g.lineWidth = 10;
  g.beginPath(); g.arc(0, 0, 92, 0, Math.PI * 2); g.fill(); g.stroke();
  g.shadowColor = "transparent";
  // Inner decorative ring
  g.strokeStyle = "rgba(255,215,80,0.65)"; g.lineWidth = 5;
  g.beginPath(); g.arc(0, 0, 68, 0, Math.PI * 2); g.stroke();
  // Star motif
  g.fillStyle = "#c06800"; star(g, 0, 0, 5, 32, 14);
  // Shine arc (top-left)
  g.strokeStyle = "rgba(255,255,255,0.58)"; g.lineWidth = 8;
  g.beginPath(); g.arc(0, 0, 72, Math.PI * 1.20, Math.PI * 1.72); g.stroke();
}

// ── Pearl — soft radial gradient, dark-pink stroke, two gloss highlights ────
function drawPearl(g) {
  const grd = g.createRadialGradient(-28, -28, 4, 0, 0, 94);
  grd.addColorStop(0,    "#ffffff");
  grd.addColorStop(0.32, "#fde8f4");
  grd.addColorStop(0.68, "#f0b0d0");
  grd.addColorStop(1,    "#cc7aaa");
  g.shadowColor = "rgba(100,20,60,0.35)"; g.shadowBlur = 12; g.shadowOffsetY = 5;
  g.fillStyle = grd; g.strokeStyle = "#b86898"; g.lineWidth = 7;
  g.beginPath(); g.arc(0, 0, 92, 0, Math.PI * 2); g.fill(); g.stroke();
  g.shadowColor = "transparent";
  // Large primary gloss
  g.fillStyle = "rgba(255,255,255,0.78)";
  g.beginPath(); g.ellipse(-28, -28, 26, 16, -0.55, 0, Math.PI * 2); g.fill();
  // Small secondary gloss
  g.fillStyle = "rgba(255,255,255,0.42)";
  g.beginPath(); g.ellipse(-12, -52, 10, 6, -0.30, 0, Math.PI * 2); g.fill();
}

// ── Shell — coral fan/scallop, linear gradient, curved grooves, highlight ───
function drawShell(g) {
  const grd = g.createLinearGradient(0, -80, 0, 68);
  grd.addColorStop(0,   "#ffc88a");
  grd.addColorStop(0.5, "#ff9b54");
  grd.addColorStop(1,   "#c04c10");
  g.shadowColor = "rgba(100,30,0,0.38)"; g.shadowBlur = 12; g.shadowOffsetY = 5;
  g.fillStyle = grd; g.strokeStyle = "#c04010"; g.lineWidth = 8;
  g.beginPath(); g.moveTo(0, 68); g.arc(0, 68, 95, Math.PI, 0); g.closePath();
  g.fill(); g.stroke();
  g.shadowColor = "transparent";
  // Curved groove lines radiating from the hinge
  g.strokeStyle = "rgba(140,40,0,0.42)"; g.lineWidth = 5;
  for (let i = -2; i <= 2; i++) {
    g.beginPath(); g.moveTo(0, 66);
    g.quadraticCurveTo(i * 22, 10, i * 42, -22); g.stroke();
  }
  // Highlight on upper surface
  g.fillStyle = "rgba(255,255,255,0.30)";
  g.beginPath(); g.ellipse(0, -12, 48, 20, 0, 0, Math.PI * 2); g.fill();
}

// ── Starfish — orange/yellow radial gradient, stroke, arm dots, gloss ───────
function drawStarfish(g) {
  const grd = g.createRadialGradient(-8, -4, 4, 0, 6, 96);
  grd.addColorStop(0,   "#ffe258");
  grd.addColorStop(0.45,"#ff9a1e");
  grd.addColorStop(1,   "#dd5e00");
  g.shadowColor = "rgba(80,25,0,0.38)"; g.shadowBlur = 12; g.shadowOffsetY = 5;
  g.fillStyle = grd;
  starPath(g, 0, 6, 5, 92, 40); g.fill();
  g.strokeStyle = "#bb4800"; g.lineWidth = 9;
  starPath(g, 0, 6, 5, 92, 40); g.stroke();
  g.shadowColor = "transparent";
  // Arm-tip highlight dots
  g.fillStyle = "rgba(255,255,255,0.72)";
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    g.beginPath(); g.arc(Math.cos(a) * 64, Math.sin(a) * 64 + 6, 8, 0, Math.PI * 2); g.fill();
  }
  // Centre gloss spot
  g.fillStyle = "rgba(255,255,255,0.42)";
  g.beginPath(); g.arc(-7, 0, 18, 0, Math.PI * 2); g.fill();
}

// ── Gem — teal/cyan diamond, facet lines, crown highlight, sparkle ──────────
function drawGem(g) {
  const grd = g.createLinearGradient(0, -82, 0, 86);
  grd.addColorStop(0,   "#b8f0ff");
  grd.addColorStop(0.38,"#26ccee");
  grd.addColorStop(0.72,"#0888b8");
  grd.addColorStop(1,   "#004e70");
  g.shadowColor = "rgba(0,50,80,0.42)"; g.shadowBlur = 14; g.shadowOffsetY = 5;
  g.fillStyle = grd; g.strokeStyle = "#005070"; g.lineWidth = 8;
  g.beginPath();
  g.moveTo(0, -82); g.lineTo(78, -18); g.lineTo(0, 86); g.lineTo(-78, -18); g.closePath();
  g.fill(); g.stroke();
  g.shadowColor = "transparent";
  // Facet lines — bright blue-white
  g.strokeStyle = "rgba(185,245,255,0.60)"; g.lineWidth = 5;
  g.beginPath(); g.moveTo(-78, -18); g.lineTo(78, -18); g.stroke();  // belt
  g.beginPath(); g.moveTo(0, -82); g.lineTo(-38, -18); g.stroke();   // top-left
  g.beginPath(); g.moveTo(0, -82); g.lineTo(38, -18);  g.stroke();   // top-right
  g.beginPath(); g.moveTo(-78, -18); g.lineTo(0, 86);  g.stroke();   // bot-left
  g.beginPath(); g.moveTo(78, -18);  g.lineTo(0, 86);  g.stroke();   // bot-right
  // Crown face highlight
  g.fillStyle = "rgba(200,248,255,0.28)";
  g.beginPath(); g.moveTo(0, -82); g.lineTo(38, -18); g.lineTo(-38, -18); g.closePath(); g.fill();
  // Sparkle point
  g.fillStyle = "rgba(255,255,255,0.88)";
  g.beginPath(); g.ellipse(-20, -46, 11, 6, -0.65, 0, Math.PI * 2); g.fill();
}

// ── StarBomb 3×3 — kept as-is (already polished) ────────────────────────────
function drawStarBomb3x3(g) {
  const halo = g.createRadialGradient(0, 2, 0, 0, 2, 100);
  halo.addColorStop(0,   "rgba(100,255,220,0.50)");
  halo.addColorStop(0.5, "rgba(0,210,170,0.20)");
  halo.addColorStop(1,   "rgba(0,150,120,0)");
  g.fillStyle = halo; g.beginPath(); g.arc(0, 2, 100, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#18e8bb"; g.shadowColor = "#00ffdd"; g.shadowBlur = 18;
  star(g, 0, 2, 8, 70, 34);
  g.shadowBlur = 0;
  const orb = g.createRadialGradient(-14, -10, 2, 0, 2, 40);
  orb.addColorStop(0, "#ffffff"); orb.addColorStop(0.35, "#aafff0");
  orb.addColorStop(0.80, "#00c898"); orb.addColorStop(1, "#007055");
  g.fillStyle = orb; g.shadowColor = "transparent";
  g.beginPath(); g.arc(0, 2, 38, 0, Math.PI * 2); g.fill();
  g.strokeStyle = "rgba(255,255,255,0.55)"; g.lineWidth = 4;
  g.beginPath(); g.arc(0, 2, 22, 0, Math.PI * 2); g.stroke();
  g.fillStyle = "#003322"; g.font = "bold 30px sans-serif";
  g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("3×3", 0, 4);
}

// ---- Tile factory ---------------------------------------------------------
// A tile is a Group: [beveled body] + [PNG icon decal plane].
// Icon decal is a 16:9 PlaneGeometry positioned just in front of the face.
export function createTile(type) {
  const group = new THREE.Group();

  // Rounded beveled body
  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(PANEL[type]),
    roughness: 0.35, metalness: 0.15, transparent: true, opacity: 1,
  });
  group.add(new THREE.Mesh(bodyGeo, bodyMat));

  // Procedural icon decal — canvas texture, slightly in front of the body face
  const iconMat = new THREE.MeshBasicMaterial({
    map: _proceduralTexture(type),
    transparent: true, depthWrite: false, opacity: 1,
  });
  const iconPlane = new THREE.Mesh(new THREE.PlaneGeometry(ICON_WIDTH, ICON_HEIGHT), iconMat);
  iconPlane.position.z = ICON_Z_OFFSET;
  group.add(iconPlane);

  group.userData.type = type;
  return group;
}

// Fade every material in a tile group (used by the pop animation).
export function setTileOpacity(group, o) {
  group.traverse((n) => { if (n.material) n.material.opacity = o; });
}
