// main.js (Fish of Fortune version)
// ---------------------------------------------------------------------------
// Same gameplay loop as the primitive version (identical logic.js/tween.js),
// reskinned: ocean background, beveled tokens, soft lighting, sparkle splash
// particles on matches, eased falling, and an animated "Level Complete".
// ---------------------------------------------------------------------------

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  ROWS, COLS, FISH, COIN, STARFISH, GEM, START_MOVES,
  TILE_SPACING, CAMERA_POS, CAMERA_FOV,
  SWAP_DURATION, FALL_DURATION, POP_DURATION, CASCADE_DELAY, COL_GOLD,
  STAR_BOMB_3X3, TREASURE_CHARGE_MAX,
  MAX_SPENDABLE_COINS, SHOP_MOVE_COST, SHOP_BOMB_COST, SHOP_WAVE_COST,
} from "./config.js";
import {
  makeRng, makeGrid, findMatches, findMatchRuns, isAdjacent,
  swapCells, applyGravity, refill, hasAnyMove,
  isBomb,
} from "./logic.js";
import { createTile, setTileOpacity } from "./tiles.js";
import { assetUrl } from "./assetUrl.js";
import { Particles } from "./particles.js";
import {
  updateTweens, tween, delay,
  easeInOutQuad, easeOutQuad, easeInQuad, easeOutBack,
} from "./tween.js";

// ---- Scene (transparent canvas over a CSS ocean gradient) -----------------
const canvas = document.getElementById("game");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0); // let the CSS ocean show through
// No global tone-mapping change — board tiles must not be affected.
// GLB models are brightened via brightenGLBModel() + per-group local lights below.

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100);
camera.position.set(...CAMERA_POS);
camera.lookAt(0, 0, 0);

// Soft, warm lighting — original values restored so board tiles are unchanged.
// GLB model brightness is handled separately (see brightenGLBModel + local lights).
scene.add(new THREE.AmbientLight(0xffffff, 0.85));
const key = new THREE.DirectionalLight(0xffffff, 0.7);
key.position.set(-4, 6, 8);
scene.add(key);
const fill = new THREE.PointLight(0x9fe8ff, 0.6, 50);
fill.position.set(5, -3, 6);
scene.add(fill);

// ---- Environment canvas texture helpers ------------------------------------
function makeRayTex() {
  const W = 64, H = 512;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0,    'rgba(210,250,255,0.0)');
  grd.addColorStop(0.22, 'rgba(215,252,255,0.62)');
  grd.addColorStop(0.65, 'rgba(190,242,255,0.30)');
  grd.addColorStop(1,    'rgba(190,240,255,0.0)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  return new THREE.CanvasTexture(cv);
}

// ---- Environment group (behind the board at z = -2 to -5) ------------------
const envGroup = new THREE.Group();
scene.add(envGroup); // must be before boardGroup for correct transparent sort

const envAnimFish    = []; // { mesh, tailGroup, dir, speed, y, yAmp, yPhase, ySpeed, wigglePhase, wiggleSpeed }
const envAnimBubbles = []; // { mesh, x, yStart, y, speed, xAmp, xPhase, xSpeed }
const envAnimSeaweed = []; // { mesh, phase, speed }
const envAnimRays    = []; // { mesh, baseOp, phase, speed }

const boardGroup = new THREE.Group();
scene.add(boardGroup);

// Frame groups — decorative only, NEVER holds clickable tiles
const boardFrameGroup = new THREE.Group();
const coralGroupLeft  = new THREE.Group();
const coralGroupRight = new THREE.Group();
scene.add(boardFrameGroup);
scene.add(coralGroupLeft);
scene.add(coralGroupRight);

// Shark antagonist group — decorative, outside the board, not raycasted
const sharkGroup = new THREE.Group();
scene.add(sharkGroup);
let _sharkMixer    = null; // AnimationMixer if the GLB has embedded animations
const sharkEyes    = [];   // { mesh, origScaleY } — populated if GLB has named eye/pupil meshes
const sharkEyelids = [];   // { mesh } — fake dark eyelid planes (fallback when sharkEyes is empty)
let _blinkNextT    = 99;   // time (seconds) for next blink; set after model loads
let _blinkStartT   = -1;   // time blink started; -1 = not blinking

// Octopod decorative background character — left side of board, never raycasted.
// Added to envGroup (not scene root) so it sorts behind boardFrameGroup in the
// transparent render pass — the frame PNG draws on top of it correctly.
const octopodDecorGroup = new THREE.Group();
envGroup.add(octopodDecorGroup);
let _octopodDecorMixer = null; // AnimationMixer if Octopod_optimized.glb has clips
const _octopodClickTargets = []; // meshes collected at GLB load, used for squeak raycasting

// Emerald King animated character — left side, three separate GLBs
const emeraldKingGroup = new THREE.Group();
scene.add(emeraldKingGroup);
let _kingIdleModel     = null;
let _kingWaveModel     = null;
let _kingConfusedModel = null;
let _kingIdleMixer     = null;
let _kingWaveMixer     = null;
let _kingConfusedMixer = null;
let _kingIdleClips     = [];
let _kingWaveClips     = [];
let _kingConfusedClips = [];
let _kingChargedModel  = null;
let _kingHappyModel    = null;
let _kingChargedMixer  = null;
let _kingHappyMixer    = null;
let _kingChargedClips  = [];
let _kingHappyClips    = [];
let _kingFallingModel  = null;
let _kingFallingMixer  = null;
let _kingFallingClips  = [];
let kingBubblePopped   = false;  // guard: pop fires once per fail cinematic
let _kingState         = 'none'; // 'none' | 'idle' | 'wave' | 'confused' | 'charged' | 'happy' | 'falling'
let _kingLoaded        = 0;      // increments to 3 as core GLBs finish loading
let _kingGeneration    = 0;      // bumped on restart to invalidate stale callbacks
let lastKingConfusedTriggerMove = 0;
let victorySequencePlaying = false;

const particles = new Particles(scene);

// ---- Environment builders --------------------------------------------------
const _coralMatCache = {};
function coralMat(hex) {
  if (!_coralMatCache[hex])
    _coralMatCache[hex] = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.58, metalness: 0.05 });
  return _coralMatCache[hex];
}

function addCoral(px, py, pz, hex, s = 1) {
  const mat = coralMat(hex);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.06 * s, 0.11 * s, 1.5 * s, 6), mat);
  trunk.position.set(px, py + 0.75 * s, pz);
  envGroup.add(trunk);
  const n = 3 + Math.floor(Math.random() * 2);
  for (let i = 0; i < n; i++) {
    const ang = ((i / n) - 0.5) * 2.2 + (Math.random() - 0.5) * 0.4;
    const bL = (0.45 + Math.random() * 0.35) * s;
    const t = 0.45 + (i / n) * 0.5;
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.035 * s, 0.06 * s, bL, 5), mat);
    branch.position.set(px + Math.sin(ang) * bL * 0.5, py + 1.5 * s * t + 0.15 * s, pz);
    branch.rotation.z = -ang * 0.5;
    envGroup.add(branch);
    const tr = (0.17 + Math.random() * 0.13) * s;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(tr, 7, 5), mat);
    tip.position.set(px + Math.sin(ang) * bL, py + 1.5 * s * t + 0.3 * s, pz);
    envGroup.add(tip);
  }
  const topR = (0.22 + Math.random() * 0.1) * s;
  const topTip = new THREE.Mesh(new THREE.SphereGeometry(topR, 7, 5), mat);
  topTip.position.set(px, py + 1.62 * s, pz);
  envGroup.add(topTip);
}

function addSeaweed(px, py, pz, hex) {
  const h = 1.6 + Math.random() * 1.4;
  const mat = new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false });
  const geo = new THREE.PlaneGeometry(0.28, h);
  geo.translate(0, h / 2, 0); // pivot at bottom so sway looks correct
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(px, py, pz);
  envGroup.add(mesh);
  envAnimSeaweed.push({ mesh, phase: Math.random() * Math.PI * 2, speed: 0.55 + Math.random() * 0.45 });
}

function createBgFish3D(x, y, z, dir, s, color) {
  const group = new THREE.Group();

  // Derive belly + accent colors from the base hue
  const baseCol   = new THREE.Color(color);
  const bellyCol  = baseCol.clone().lerp(new THREE.Color(0xffffff), 0.48);
  const accentCol = baseCol.clone().lerp(new THREE.Color(0x001133), 0.30);

  const mat      = new THREE.MeshStandardMaterial({ color: baseCol,   roughness: 0.38, metalness: 0.10 });
  const bellyMat = new THREE.MeshStandardMaterial({ color: bellyCol,  roughness: 0.52, metalness: 0.04 });
  const finMat   = new THREE.MeshStandardMaterial({ color: accentCol, transparent: true, opacity: 0.82,
                                                    roughness: 0.50, side: THREE.DoubleSide });

  // Body — rounder ellipsoid with more segments for smooth cartoon look
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.52, 14, 10), mat);
  body.scale.set(1.0, 0.60, 0.46);
  group.add(body);

  // Belly — lighter patch offset slightly downward
  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.46, 10, 7), bellyMat);
  belly.scale.set(0.84, 0.44, 0.35);
  belly.position.set(0.05, -0.12, 0);
  group.add(belly);

  // Tail — two-lobe fan, pivots for wiggle
  const tailGroup = new THREE.Group();
  tailGroup.position.x = -0.54;
  const tg1 = new THREE.ConeGeometry(0.24, 0.48, 4); tg1.rotateZ(Math.PI / 2 + 0.32);
  const tg2 = new THREE.ConeGeometry(0.20, 0.42, 4); tg2.rotateZ(Math.PI / 2 - 0.32);
  const tl1 = new THREE.Mesh(tg1, finMat); tl1.position.y =  0.14;
  const tl2 = new THREE.Mesh(tg2, finMat); tl2.position.y = -0.11;
  tailGroup.add(tl1, tl2);
  group.add(tailGroup);

  // Dorsal fin (top spine)
  const dorsalGeo = new THREE.ConeGeometry(0.13, 0.32, 4);
  dorsalGeo.rotateZ(-Math.PI / 2);
  const dorsal = new THREE.Mesh(dorsalGeo, finMat);
  dorsal.position.set(0.06, 0.46, 0);
  group.add(dorsal);

  // Pectoral fin (side paddle)
  const pectGeo = new THREE.ConeGeometry(0.09, 0.21, 4);
  pectGeo.rotateZ(-Math.PI / 5);
  const pect = new THREE.Mesh(pectGeo, finMat);
  pect.position.set(0.16, 0.02, 0.24);
  group.add(pect);

  // Eyes on both sides so they show regardless of facing direction
  const eyeWhiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28 });
  const pupilMat    = new THREE.MeshStandardMaterial({ color: 0x111122, roughness: 0.50 });
  const eyeHLMat    = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (const zs of [1, -1]) {
    const ew = new THREE.Mesh(new THREE.SphereGeometry(0.090, 7, 5), eyeWhiteMat);
    ew.position.set(0.35, 0.14, zs * 0.28);
    group.add(ew);
    const ep = new THREE.Mesh(new THREE.SphereGeometry(0.052, 6, 5), pupilMat);
    ep.position.set(0.40, 0.14, zs * 0.31);
    group.add(ep);
    const eh = new THREE.Mesh(new THREE.SphereGeometry(0.022, 5, 4), eyeHLMat);
    eh.position.set(0.42, 0.17, zs * 0.32);
    group.add(eh);
  }

  group.scale.setScalar(s);
  group.position.set(x, y, z);
  group.rotation.y = dir > 0 ? 0 : Math.PI;
  envGroup.add(group);
  return { group, tailGroup };
}

function buildEnvironment() {
  // --- Subtle dark backdrop behind board for tile readability ---------------
  const backdropMat = new THREE.MeshBasicMaterial({ color: 0x022030, transparent: true, opacity: 0.38, depthWrite: false });
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(10.0, 11.0), backdropMat);
  backdrop.position.z = -1.2;
  envGroup.add(backdrop);

  // --- Light rays from above ------------------------------------------------
  const rayTex = makeRayTex();
  const rayDef = [
    { x: -7.5, ang: -0.22, w: 0.85 },
    { x: -3.2, ang: -0.10, w: 1.30 },
    { x:  0.8, ang:  0.03, w: 1.65 },
    { x:  4.5, ang:  0.13, w: 1.10 },
    { x:  8.2, ang:  0.23, w: 0.80 },
  ];
  for (const rd of rayDef) {
    const mat = new THREE.MeshBasicMaterial({
      map: rayTex, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, opacity: 0.28 + Math.random() * 0.18,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(rd.w, 20), mat);
    mesh.position.set(rd.x, 2, -3.5);
    mesh.rotation.z = rd.ang;
    envGroup.add(mesh);
    envAnimRays.push({ mesh, baseOp: mat.opacity, phase: Math.random() * Math.PI * 2, speed: 0.22 + Math.random() * 0.28 });
  }

  // --- Corals ---------------------------------------------------------------
  // Bottom-left cluster
  addCoral(-8.8, -5.5, -2.8, 0xff7a5a, 1.25);
  addCoral(-6.8, -5.5, -2.6, 0xff9bcc, 1.02);
  addCoral(-5.6, -5.5, -3.2, 0x5be0b0, 0.88);
  addCoral(-10.2,-5.5, -3.4, 0xffd34e, 0.80);
  // Bottom-right cluster
  addCoral( 7.5, -5.5, -2.8, 0xff5fa0, 1.18);
  addCoral( 9.2, -5.5, -2.6, 0x9be8ff, 0.95);
  addCoral( 6.0, -5.5, -3.2, 0xff7a5a, 0.85);
  addCoral(10.8, -5.5, -3.4, 0xffd34e, 0.72);
  // Center-bottom (further back, smaller so they don't obscure the board)
  addCoral(-2.5, -5.5, -4.2, 0xff9bcc, 0.55);
  addCoral( 0.6, -5.5, -4.6, 0x5be0b0, 0.50);
  addCoral( 3.5, -5.5, -4.2, 0xffd34e, 0.58);

  // --- Seaweed --------------------------------------------------------------
  const swCols = [0x2ec898, 0x4ed880, 0x3dc8a0, 0x5be080, 0x22a870];
  const swPos  = [
    [-11.0, -5.5, -2.5], [-10.2, -5.5, -3.0], [-11.8, -5.5, -3.5],
    [ 11.0, -5.5, -2.5], [ 10.2, -5.5, -3.0], [ 11.8, -5.5, -3.5],
    [  5.2, -5.5, -4.6], [ -4.2, -5.5, -4.6], [  1.2, -5.5, -5.0],
    [ -7.2, -5.5, -3.8], [  7.2, -5.5, -3.8],
  ];
  for (const [x, y, z] of swPos)
    addSeaweed(x, y, z, swCols[Math.floor(Math.random() * swCols.length)]);

  // --- Background fish (procedural) ----------------------------------------
  const fishColors = [
    0x00ccff,  // bright cyan-blue
    0xff7722,  // vivid orange
    0x00dd88,  // tropical teal-green
    0xffee11,  // sunny yellow
    0xff2288,  // hot pink
    0xaa55ff,  // lavender purple
    0xff5533,  // coral red-orange
    0x11eecc,  // mint cyan
  ];
  for (let i = 0; i < 8; i++) {
    const dir   = Math.random() > 0.5 ? 1 : -1;
    const s     = 0.55 + Math.random() * 0.55;
    const yPos  = -4.0 + Math.random() * 8.5;
    const zPos  = -2.5 - Math.random() * 2.0;
    const xPos  = dir > 0 ? -(6 + Math.random() * 14) : (6 + Math.random() * 14);
    const color = fishColors[Math.floor(Math.random() * fishColors.length)];
    const { group, tailGroup } = createBgFish3D(xPos, yPos, zPos, dir, s, color);
    envAnimFish.push({
      mesh: group, tailGroup, dir,
      speed:       0.8  + Math.random() * 1.4,
      y:           yPos,
      yAmp:        0.14 + Math.random() * 0.22,
      yPhase:      Math.random() * Math.PI * 2,
      ySpeed:      0.45 + Math.random() * 0.50,
      wigglePhase: Math.random() * Math.PI * 2,
      wiggleSpeed: 3.0  + Math.random() * 2.5,
    });
  }

  // --- Bubbles --------------------------------------------------------------
  for (let i = 0; i < 24; i++) {
    const r   = 0.06 + Math.random() * 0.13;
    const mat = new THREE.MeshBasicMaterial({ color: 0xc8f5ff, transparent: true, opacity: 0.22 + Math.random() * 0.28, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 7, 5), mat);
    const x = (Math.random() - 0.5) * 20;
    const yStart = -8.0 - Math.random() * 1.5;
    const yInit  = yStart + Math.random() * 16;
    mesh.position.set(x, yInit, -2.2 - Math.random() * 2.2);
    envGroup.add(mesh);
    envAnimBubbles.push({ mesh, x, yStart, y: yInit,
      speed: 0.45 + Math.random() * 0.85, xAmp: 0.12 + Math.random() * 0.18,
      xPhase: Math.random() * Math.PI * 2, xSpeed: 0.72 + Math.random() * 0.55 });
  }

  // --- Treasure (coins, pearls, gems) at seabed ----------------------------
  const coinMat   = new THREE.MeshStandardMaterial({ color: 0xffd34e, roughness: 0.28, metalness: 0.75 });
  const pearlMat  = new THREE.MeshStandardMaterial({ color: 0xf4d0e8, roughness: 0.12, metalness: 0.30 });
  const gemMat    = new THREE.MeshStandardMaterial({ color: 0x9be8ff, roughness: 0.08, metalness: 0.65, emissive: 0x1a6080, emissiveIntensity: 0.35 });
  const coinGeo   = new THREE.CylinderGeometry(0.22, 0.22, 0.06, 10);
  const pearlGeo  = new THREE.SphereGeometry(0.14, 8, 6);
  const gemGeo    = new THREE.OctahedronGeometry(0.16);
  const tXs = [-10.5, -8.5, -7.0, -5.0, -2.8, -0.8, 1.5, 3.5, 5.2, 7.8, 10.2];
  for (const tx of tXs) {
    const type = Math.floor(Math.random() * 3);
    const obj = new THREE.Mesh(
      [coinGeo, pearlGeo, gemGeo][type],
      [coinMat, pearlMat, gemMat][type]
    );
    obj.rotation.set(Math.random() * 0.5, Math.random() * Math.PI * 2, Math.random() * 0.4);
    obj.position.set(tx + (Math.random() - 0.5) * 0.8, -5.8 + Math.random() * 0.3, -2.6 - Math.random() * 0.6);
    envGroup.add(obj);
  }
}

// ---- Board frame & corner decorations ------------------------------------
const frameAnimGlow = []; // { mesh, baseOp, phase, speed }

// Returns a THREE.Shape for a centered rounded rectangle
function roundedRectShape(w, h, r) {
  const x = -w / 2, y = -h / 2;
  const shape = new THREE.Shape();
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  shape.closePath();
  return shape;
}

function buildCornerShell(x, y, z, flipX) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xeeb0f8, roughness: 0.30, metalness: 0.15 });
  const sh = new THREE.Mesh(new THREE.SphereGeometry(0.40, 12, 10), mat);
  sh.scale.set(flipX, 0.65, 0.44);
  sh.rotation.z = flipX > 0 ? 0.38 : -0.38;
  sh.position.set(x, y, z);
  boardFrameGroup.add(sh);
  // Stripe lines via thin cylinders
  for (let i = 0; i < 4; i++) {
    const ang = ((i / 4) - 0.5) * 1.6;
    const stripe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.015, 0.015, 0.72, 4),
      new THREE.MeshBasicMaterial({ color: 0xcc88ee, transparent: true, opacity: 0.45 })
    );
    stripe.position.set(x + Math.sin(ang) * 0.22 * flipX, y + Math.cos(ang) * 0.20, z + 0.06);
    stripe.rotation.z = ang * flipX * 0.5 + Math.PI / 2;
    boardFrameGroup.add(stripe);
  }
  // Pearl
  const pm = new THREE.MeshStandardMaterial({ color: 0xfceefc, roughness: 0.10, metalness: 0.30 });
  const pearl = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), pm);
  pearl.position.set(x + flipX * 0.26, y + 0.26, z + 0.10);
  boardFrameGroup.add(pearl);
}

function buildFrameCoral(group, bx, by, bz) {
  const palette = [0xff7abc, 0xdd55ff, 0xff9bcc, 0xff6677];
  const layout = [
    { ox: -0.30, s: 0.78 },
    { ox:  0.30, s: 0.94 },
    { ox:  0.82, s: 0.64 },
  ];
  for (const l of layout) {
    const col = palette[Math.floor(Math.random() * palette.length)];
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.52, metalness: 0.05 });
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.055 * l.s, 0.095 * l.s, 1.1 * l.s, 6), mat);
    trunk.position.set(bx + l.ox, by + 0.55 * l.s, bz);
    group.add(trunk);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.14 * l.s, 7, 5), mat);
    tip.position.set(bx + l.ox, by + 1.12 * l.s, bz);
    group.add(tip);
    // tiny pearl beside tip
    const pm = new THREE.Mesh(new THREE.SphereGeometry(0.065, 6, 4),
      new THREE.MeshStandardMaterial({ color: 0xf8ddf4, roughness: 0.12, metalness: 0.30 }));
    pm.position.set(bx + l.ox + 0.15, by + 1.02 * l.s, bz + 0.06);
    group.add(pm);
  }
}

function buildBoardFrame() {
  // Board tile area: x ∈ [-3.85, 3.85], y ∈ [-3.85, 3.85]  (TILE_SPACING=1.1, 8 tiles)
  // Frame sits at z = -0.55 (behind tiles at z=0, in front of env at z=-2..)
  const FZ = -0.55;

  // --- Dark felt backing behind tiles --------------------------------------
  const backMat = new THREE.MeshBasicMaterial({
    color: 0x021525, transparent: true, opacity: 0.76, depthWrite: false,
  });
  const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.0, 9.0), backMat);
  backMesh.position.z = FZ - 0.12;
  boardFrameGroup.add(backMesh);

  // --- Aqua glass sheen (additive glow over backing) -----------------------
  const glassMat = new THREE.MeshBasicMaterial({
    color: 0x22eedd, transparent: true, opacity: 0.07,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glassM = new THREE.Mesh(new THREE.PlaneGeometry(9.0, 9.0), glassMat);
  glassM.position.z = FZ - 0.04;
  boardFrameGroup.add(glassM);

  // --- PNG board frame ------------------------------------------------------
  // ── Easy tuning ──────────────────────────────────────────────────────────
  const FRAME_WIDTH  = 16.5;  // ← wider/narrower  (board tile span ≈ 7.7 units)
  const FRAME_HEIGHT = 12.4;  // ← taller/shorter
  const FRAME_X      =  0.0;  // ← horizontal shift (0 = centred)
  const FRAME_Y      = 0; // ← vertical shift   (negative = down)
  const FRAME_Z      = -0.45; // ← depth behind tiles (keep negative)
  // ─────────────────────────────────────────────────────────────────────────

  const frameTexLoader = new THREE.TextureLoader();
  const frameTex = frameTexLoader.load(assetUrl('Ui/board_frame.png'), (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
  });
  frameTex.colorSpace = THREE.SRGBColorSpace;
  const framePlaneMat = new THREE.MeshBasicMaterial({
    map: frameTex, transparent: true, depthWrite: false, alphaTest: 0.01,
  });
  const framePlane = new THREE.Mesh(new THREE.PlaneGeometry(FRAME_WIDTH, FRAME_HEIGHT), framePlaneMat);
  framePlane.position.set(FRAME_X, FRAME_Y, FRAME_Z);
  boardFrameGroup.add(framePlane);

  // --- Subtle inner glow ring (pulses slowly) ------------------------------
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0x55ffee, transparent: true, opacity: 0.09,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glowM = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 9.4), glowMat);
  glowM.position.z = FZ + 0.02;
  boardFrameGroup.add(glowM);
  frameAnimGlow.push({ mesh: glowM, baseOp: 0.09, phase: 0.0, speed: 0.48 });

  // --- Shell crest — top center -------------------------------------------
  const postMat = new THREE.MeshStandardMaterial({ color: 0xffd34e, roughness: 0.18, metalness: 0.82 });
  // Support post
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.105, 0.58, 8), postMat);
  post.position.set(0, 5.72, FZ - 0.04);
  boardFrameGroup.add(post);
  // Flanking gold balls
  for (const sx of [-0.48, 0.48]) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), postMat);
    b.position.set(sx, 5.50, FZ);
    boardFrameGroup.add(b);
  }
  // Shell body — canvas-textured flattened sphere
  const shellCv = document.createElement('canvas');
  shellCv.width = 128; shellCv.height = 128;
  const sg = shellCv.getContext('2d');
  const shellGrd = sg.createRadialGradient(64, 42, 5, 64, 64, 68);
  shellGrd.addColorStop(0,   '#ffffff');
  shellGrd.addColorStop(0.38, '#ffd8f4');
  shellGrd.addColorStop(1,   '#c060a8');
  sg.fillStyle = shellGrd;
  sg.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 9; i++) {
    const a0 = (i / 9) * Math.PI * 2, a1 = a0 + Math.PI / 12;
    sg.beginPath(); sg.moveTo(64, 64);
    sg.arc(64, 64, 72, a0, a1); sg.closePath();
    sg.fillStyle = `rgba(140, 40, 110, ${0.15 + i * 0.012})`;
    sg.fill();
  }
  const shellTex = new THREE.CanvasTexture(shellCv);
  const shellMat = new THREE.MeshStandardMaterial({ map: shellTex, roughness: 0.28, metalness: 0.10 });
  const shellM = new THREE.Mesh(new THREE.SphereGeometry(0.64, 16, 12), shellMat);
  shellM.scale.set(1.05, 0.70, 0.50);
  shellM.position.set(0, 6.18, FZ + 0.02);
  boardFrameGroup.add(shellM);
  // Crown pearl
  const crownPearl = new THREE.Mesh(
    new THREE.SphereGeometry(0.23, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xfceef8, roughness: 0.08, metalness: 0.38 })
  );
  crownPearl.position.set(0, 6.72, FZ + 0.12);
  boardFrameGroup.add(crownPearl);

  // --- Corner shell ornaments — top-left and top-right ----------------------
  buildCornerShell(-4.78, 5.05, FZ + 0.04,  1);
  buildCornerShell( 4.78, 5.05, FZ + 0.04, -1);

  // --- Pearl row along top and bottom frame edges ---------------------------
  for (const [px, py] of [
    [-2.8, -5.20], [-1.4, -5.26], [0, -5.28], [1.4, -5.26], [2.8, -5.20],
    [-2.8,  5.20], [-1.4,  5.26], [0,  5.28], [1.4,  5.26], [2.8,  5.20],
  ]) {
    const pm = new THREE.Mesh(
      new THREE.SphereGeometry(0.088, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0xf4ddf0, roughness: 0.12, metalness: 0.28 })
    );
    pm.position.set(px, py, FZ + 0.08);
    boardFrameGroup.add(pm);
  }

  // --- Corner coral clusters — bottom-left and bottom-right ----------------
  buildFrameCoral(coralGroupLeft,  -5.10, -5.60, FZ + 0.10);
  buildFrameCoral(coralGroupRight,  4.40, -5.60, FZ + 0.10);
}

function updateEnvironment(dt, now) {
  const t = now * 0.001; // convert ms → seconds

  // Frame inner glow shimmer
  for (const g of frameAnimGlow) {
    if (g.mesh.material && g.mesh.material.transparent) {
      g.mesh.material.opacity = g.baseOp + Math.sin(t * g.speed + g.phase) * 0.04;
    }
  }

  // Light rays: slow opacity pulse
  for (const r of envAnimRays)
    r.mesh.material.opacity = r.baseOp + Math.sin(t * r.speed + r.phase) * 0.10;

  // Background fish: swim + tail wiggle
  for (const f of envAnimFish) {
    f.mesh.position.x += f.dir * f.speed * dt;
    f.mesh.position.y  = f.y + Math.sin(t * f.ySpeed + f.yPhase) * f.yAmp;
    f.wigglePhase += f.wiggleSpeed * dt;
    if (f.tailGroup) f.tailGroup.rotation.z = Math.sin(f.wigglePhase) * 0.35;
    f.mesh.rotation.z = Math.cos(t * f.ySpeed + f.yPhase) * 0.055;
    if (f.dir > 0 && f.mesh.position.x > 16) {
      f.mesh.position.x = -16 - Math.random() * 4;
      f.y = -4.0 + Math.random() * 8.5;
    } else if (f.dir < 0 && f.mesh.position.x < -16) {
      f.mesh.position.x =  16 + Math.random() * 4;
      f.y = -4.0 + Math.random() * 8.5;
    }
  }

  // Bubbles: rise upward with sideways wobble; loop from bottom when off top
  for (const b of envAnimBubbles) {
    b.y += b.speed * dt;
    b.mesh.position.y = b.y;
    b.mesh.position.x = b.x + Math.sin(t * b.xSpeed + b.xPhase) * b.xAmp;
    if (b.y > 8.5) b.y = b.yStart;
  }

  // Seaweed: gentle sway (rotation around planted base)
  for (const s of envAnimSeaweed)
    s.mesh.rotation.z = Math.sin(t * s.speed + s.phase) * 0.13;

  // ---- Shark swim in place ---------------------------------------------------
  // GLB skeleton animation always advances (gives life during idle AND attack).
  if (_sharkMixer) _sharkMixer.update(dt);

  // Group transform (bob / sway / roll / breath) is owned by the fail-attack
  // tween while that cinematic runs; suppress it here to avoid fighting.
  if (!failAttackPlaying && !victorySharkPushing) {
    sharkGroup.position.y = SHARK_Y + Math.sin(t * SHARK_BOB_SPEED) * SHARK_BOB_AMOUNT;
    sharkGroup.rotation.z = Math.sin(t * SHARK_BOB_SPEED * 1.25)    * SHARK_ROLL_AMOUNT;
    sharkGroup.rotation.y = SHARK_ROT_Y + Math.sin(t * SHARK_SWAY_SPEED) * SHARK_SWAY_AMOUNT;
    // Subtle scale breathing — gentle inhale / exhale rhythm at half the bob rate
    const _breathScale = 1.0 + Math.sin(t * SHARK_BOB_SPEED * 0.5) * SHARK_BREATH_AMOUNT;
    sharkGroup.scale.setScalar(_breathScale);
  }

  // ---- Shark blink (idle only — suppressed during fail attack) ---------------
  // Supports two modes:
  //   Real eye meshes (sharkEyes)    → scale Y toward 0 to "close" the eye geometry.
  //   Fake eyelid planes (sharkEyelids) → scale Y from 0→1→0 to flash a dark cover.
  const _hasRealEyes = sharkEyes.length    > 0;
  const _hasFakeLids = sharkEyelids.length > 0;
  if (!failAttackPlaying && !victorySharkPushing && (_hasRealEyes || _hasFakeLids)) {
    if (_blinkStartT < 0 && t >= _blinkNextT) _blinkStartT = t;
    if (_blinkStartT >= 0) {
      const bp    = Math.min((t - _blinkStartT) / SHARK_BLINK_DURATION, 1.0);
      const curve = Math.sin(bp * Math.PI); // 0 → 1 → 0 over the blink duration
      if (_hasRealEyes) {
        // Shrink real eye mesh Y scale to simulate closing
        const eyeScaleY = 1 - curve * 0.95; // 1 → ~0.05 → 1
        for (const e of sharkEyes) e.mesh.scale.y = e.origScaleY * eyeScaleY;
      }
      if (_hasFakeLids) {
        // Grow eyelid plane Y scale from 0 (open) to 1 (closed) and back
        for (const e of sharkEyelids) e.mesh.scale.y = curve;
      }
      if (bp >= 1.0) {
        // Reset to open state
        if (_hasRealEyes) for (const e of sharkEyes)    e.mesh.scale.y = e.origScaleY;
        if (_hasFakeLids) for (const e of sharkEyelids) e.mesh.scale.y = 0;
        _blinkStartT = -1;
        _blinkNextT  = t + SHARK_BLINK_MIN_INTERVAL
          + Math.random() * (SHARK_BLINK_MAX_INTERVAL - SHARK_BLINK_MIN_INTERVAL);
      }
    }
  }

  // ---- Octopod decorative idle bob + sway ------------------------------------
  if (_octopodDecorMixer) _octopodDecorMixer.update(dt);
  octopodDecorGroup.position.y = OCTOPOD_DECOR_Y + Math.sin(t * OCTOPOD_DECOR_BOB_SPEED + 0.6) * OCTOPOD_DECOR_BOB_AMOUNT;
  // Hint bounce: one-shot arch (sin * decay) when _octopodBounceStart is set
  const _bdt = t - _octopodBounceStart;
  if (_bdt >= 0 && _bdt < 0.6) {
    octopodDecorGroup.position.y += Math.sin(_bdt / 0.6 * Math.PI * 2) * 0.55 * (1 - _bdt / 0.6);
  }
  octopodDecorGroup.rotation.y = OCTOPOD_DECOR_ROT_Y + Math.sin(t * OCTOPOD_DECOR_BOB_SPEED * 0.7 + 1.2) * OCTOPOD_DECOR_SWAY_AMOUNT;
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

function world(row, col) {
  return new THREE.Vector3(
    (col - (COLS - 1) / 2) * TILE_SPACING,
    ((ROWS - 1) / 2 - row) * TILE_SPACING,
    0
  );
}

// ---- Game state -----------------------------------------------------------
const FISH_GOAL_OPTIONS = [18, 21, 25]; // ← possible fish goals per game  ← tune
let goalFish = FISH_GOAL_OPTIONS[0];    // set randomly in buildBoard() each restart
let rng, grid, meshes;
let moves, fish, coin, treasureCharge, spendableCoins;
let busy = false, over = false, selected = null;
let _sharkLaughYellow = false; // SFX: played once when moves first hits warning
let _sharkLaughRed    = false; // SFX: played once when moves first hits danger
let _matchSfxIndex    = 0;     // SFX: alternates A/B per cascade step
// Tiles-breaking SFX throttle — prevents spamming during shark fail sweep
const TILES_BREAKING_SFX_COOLDOWN_MS = 120; // ← ms between tile-crunch plays ← tune
let _lastTilesBreakingSfxTime = 0;
// ---- Octopod hint machine state -------------------------------------------
let hintsEnabled             = true;  // toggled by #hint-toggle button; persisted to localStorage
const HINT_DELAY_MS          = 20000; // ← ms idle before auto-hint        ← tune
const HINT_DURATION_MS       = 2600;  // ← ms hint stays visible            ← tune
const HINT_PULSE_SPEED       = 3.2;   // ← radians/s for glow oscillation   ← tune
const HINT_TILE_SCALE_BOOST  = 0.10;  // ← peak scale inflate factor        ← tune
const HINT_GLOW_OPACITY      = 0.72;  // ← outer aqua glow peak opacity     ← tune
const HINT_CONNECTOR_OPACITY = 0.60;  // ← connector line peak opacity      ← tune
let _hintLastMatchTime   = performance.now();
let _hintActive          = false;
let _hintMeshes          = [];    // all hint Three.js objects (for cleanup)
let _hintObjects         = [];    // {mesh, role, phase, baseY, baseX} for animation
let _hintStartTime       = 0;     // performance.now() ms when hint was shown
let _hintTimeout         = null;
let _octopodBounceStart  = -999;  // seconds (t = now*0.001), set on hint trigger
let failAttackPlaying    = false; // true while shark-fail cinematic is running
let victorySharkPushing  = false; // true while victory push cinematic owns sharkGroup transform
const _victorySwarmFish  = [];    // THREE.Groups added to envGroup; cleaned up after victory cinematic
// Track the cell the player swapped FROM so bomb spawns land on that tile.
let lastSwapR = -1, lastSwapC = -1;

function hasBombOnBoard() {
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++)
      if (grid[r][c] !== null && isBomb(grid[r][c])) return true;
  return false;
}

function buildBoard() {
  if (meshes)
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (meshes[r][c]) boardGroup.remove(meshes[r][c]);

  rng = makeRng();
  grid = makeGrid(rng);
  meshes = Array.from({ length: ROWS }, () => Array(COLS).fill(null));

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const m = createTile(grid[r][c]);
      m.position.copy(world(r, c));
      meshes[r][c] = m;
      boardGroup.add(m);
    }
  }
  goalFish = FISH_GOAL_OPTIONS[Math.floor(Math.random() * FISH_GOAL_OPTIONS.length)];
  moves = START_MOVES; fish = 0; coin = 0; treasureCharge = 0; spendableCoins = 0;
  busy = false; over = false; selected = null; failAttackPlaying = false;
  victorySequencePlaying = false;
  victorySharkPushing = false;
  cleanupVictoryFishSwarm();
  lastKingConfusedTriggerMove = 0;
  _kingGeneration++; // invalidate any in-flight wave/confused callbacks
  if (_kingState !== 'none') playKingWaveIntro(); // restart intro sequence on each new game
  // Reset shark to normal idle position in case a fail attack or victory push was in progress.
  // updateEnvironment() resumes normal bob/sway once failAttackPlaying/victorySharkPushing are false.
  sharkGroup.position.set(SHARK_X, SHARK_Y, SHARK_Z);
  sharkGroup.rotation.set(0, 0, 0); // updateEnvironment applies ROT_Y + sway each frame
  sharkGroup.scale.setScalar(1);
  // Restore moves bubble visibility (may have been hidden by the fail animation)
  if (_sharkBubbleEl) _sharkBubbleEl.classList.remove('moves-fade-out');
  // Restore King bubble (may have been popped by the fail cinematic)
  kingBubblePopped = false;
  if (_kingBubbleEl) {
    _kingBubbleEl.classList.remove('king-bubble-pop');
    _kingBubbleEl.style.opacity = '';
    _kingBubbleEl.style.transform = ''; // let updateKingBubblePosition re-apply translate
  }
  _sharkLaughYellow = false; _sharkLaughRed = false; _matchSfxIndex = 0;
  clearOctopodHint(); resetHintTimer();
  updateHud(); updateShop(); hideOverlay();
}

// ---- HUD ------------------------------------------------------------------
const movesEl   = document.getElementById("moves");
const fishEl    = document.getElementById("fish");
const chargeEl  = document.getElementById("charge");
const overlay      = document.getElementById("overlay");
const overlayTitle = document.getElementById("overlay-title");
const overlaySub   = document.getElementById("overlay-sub");

// ---- Shop DOM refs --------------------------------------------------------
const spendableCoinsEl = document.getElementById("spendable-coins");
const buyMoveBtn = document.getElementById("buy-move");
const buyBombBtn = document.getElementById("buy-bomb");
const buyWaveBtn = document.getElementById("buy-wave");

// ── Moves-bubble colour thresholds (easy tuning) ──────────────────────────
const warningThreshold = 10; // ← yellow/gold at this count or below
const dangerThreshold  =  5; // ← red at this count or below
// ── Flying coin animation tuning ──────────────────────────────────────────
const COIN_FLY_DUR  = 0.60; // ← flight duration (seconds)
const COIN_FLY_ARC  = 90;   // ← arc height (px, 0 = straight line)
// ── Flying fish animation tuning ──────────────────────────────────────────
const FISH_FLY_DUR  = 0.65; // ← flight duration (seconds)
const FISH_FLY_ARC  = 80;   // ← arc height (px)
// ── Flying gem animation tuning ───────────────────────────────────────────
const GEM_FLY_DUR     = 0.60; // ← flight duration (seconds)
const GEM_FLY_ARC     = 70;   // ← arc height (px)
const GEM_FLY_STAGGER = 0.12; // ← delay before 2nd gem (seconds, for 4+ runs)
// ──────────────────────────────────────────────────────────────────────────

function updateHud() {
  movesEl.textContent = moves;
  movesEl.className   = moves <= dangerThreshold  ? 'bubble-num danger'
                      : moves <= warningThreshold  ? 'bubble-num warning'
                      : 'bubble-num';
  fishEl.textContent   = `${Math.min(fish, goalFish)}/${goalFish}`;
  chargeEl.textContent = `${Math.min(treasureCharge, TREASURE_CHARGE_MAX)}/${TREASURE_CHARGE_MAX}`;
  // Shark laugh fires once at warning, once at danger — never again until restart
  if (moves <= dangerThreshold && !_sharkLaughRed) {
    _sharkLaughRed = true;
    playSfx('sharkLaugh');
  } else if (moves <= warningThreshold && !_sharkLaughYellow) {
    _sharkLaughYellow = true;
    playSfx('sharkLaugh');
  }
}

// ---- Shop helpers ---------------------------------------------------------
function addSpendableCoins(n) {
  spendableCoins = Math.min(spendableCoins + n, MAX_SPENDABLE_COINS);
  updateShop();
  pulseWallet();
}
function spendCoins(n)  { spendableCoins = Math.max(0, spendableCoins - n); updateShop(); }
function canAfford(n)   { return spendableCoins >= n; }
function updateShop() {
  if (!spendableCoinsEl) return;
  spendableCoinsEl.textContent = spendableCoins;
  buyMoveBtn.disabled = !canAfford(SHOP_MOVE_COST);
  buyBombBtn.disabled = !canAfford(SHOP_BOMB_COST);
  buyWaveBtn.disabled = !canAfford(SHOP_WAVE_COST);
}
function pulseWallet() {
  const w = document.querySelector('.wallet-row');
  if (!w) return;
  w.classList.remove('wallet-pulse');
  void w.offsetWidth; // force reflow to restart animation
  w.classList.add('wallet-pulse');
}

// Pulses the nearest .panel ancestor of the given element (fish / charge HUD).
// Uses the same force-reflow trick so rapid arrivals each restart the animation.
function pulseGoalPanel(el) {
  const panel = el ? el.closest('.panel') : null;
  if (!panel) return;
  panel.classList.remove('goal-pulse');
  void panel.offsetWidth; // force reflow
  panel.classList.add('goal-pulse');
}

// ---- Flying coin visual effect -------------------------------------------
// Projects a world-space tile position to screen pixels, then animates a gold
// coin div from that spot to the shop wallet counter.
// Call this whenever a coin tile is collected — it is purely cosmetic and does
// NOT affect any game state.
//
// Tuning:
//   COIN_FLY_DUR  — flight duration in seconds
//   COIN_FLY_ARC  — pixel height of the upward arc
//   .flying-coin  — size, colour and glow (style.css)
function spawnFlyingCoinFromWorld(worldPos) {
  // ── 3-D world → 2-D screen pixels ──
  const vec = worldPos.clone();
  vec.project(camera); // mutates to NDC [-1..1]
  const cw = renderer.domElement.clientWidth;
  const ch = renderer.domElement.clientHeight;
  const sx = (vec.x *  0.5 + 0.5) * cw;
  const sy = (vec.y * -0.5 + 0.5) * ch;

  // ── Target: centre of the wallet-row element ──
  const walletEl = document.querySelector('.wallet-row');
  if (!walletEl) return;
  const wr = walletEl.getBoundingClientRect();
  const tx = wr.left + wr.width  * 0.5;
  const ty = wr.top  + wr.height * 0.5;

  // ── Create the coin div ──
  const coinEl = document.createElement('div');
  coinEl.className   = 'flying-coin';
  coinEl.textContent = '🪙';
  coinEl.style.left      = sx + 'px';
  coinEl.style.top       = sy + 'px';
  coinEl.style.transform = 'translate(-50%,-50%) scale(0.8)';
  document.body.appendChild(coinEl);

  // ── Animate flight using the existing tween system ──
  // easeInOutQuad is imported from tween.js; the arc keeps the path visually
  // interesting even when source and target are close together.
  tween(COIN_FLY_DUR, easeInOutQuad, (e) => {
    const x     = sx + (tx - sx) * e;
    // parabolic arc: peaks at e=0.5, back to straight at e=1
    const y     = sy + (ty - sy) * e - Math.sin(e * Math.PI) * COIN_FLY_ARC;
    const scale = 0.8 + Math.sin(e * Math.PI) * 0.35;   // swell mid-flight
    const alpha = e > 0.75 ? 1 - (e - 0.75) / 0.25 : 1; // fade last 25%
    coinEl.style.left      = x + 'px';
    coinEl.style.top       = y + 'px';
    coinEl.style.transform = `translate(-50%,-50%) scale(${scale.toFixed(3)})`;
    coinEl.style.opacity   = alpha.toFixed(3);
  }).then(() => {
    coinEl.remove();
    pulseWallet(); // visual confirmation coin reached the counter
  });
}

// ---- Flying fish visual effect -------------------------------------------
// Projects a world-space tile to screen pixels, then animates a fish icon
// from that spot to the fish goal panel in the HUD.
// Call whenever a fish tile is collected — purely cosmetic, no state change.
//
// Tuning:
//   FISH_FLY_DUR — flight duration (seconds)
//   FISH_FLY_ARC — arc height (px)
//   .flying-fish — size and glow in style.css
function spawnFlyingFishFromWorld(worldPos) {
  // ── world → screen ──
  const vec = worldPos.clone();
  vec.project(camera);
  const cw = renderer.domElement.clientWidth;
  const ch = renderer.domElement.clientHeight;
  const sx = (vec.x *  0.5 + 0.5) * cw;
  const sy = (vec.y * -0.5 + 0.5) * ch;

  // ── target: centre of the fish goal panel ──
  const panel = fishEl ? fishEl.closest('.panel') : null;
  if (!panel) return;
  const pr = panel.getBoundingClientRect();
  const tx = pr.left + pr.width  * 0.5;
  const ty = pr.top  + pr.height * 0.5;

  // ── element: <img> with emoji fallback ──
  const el = document.createElement('div');
  el.className  = 'flying-fish';
  el.style.left = sx + 'px';
  el.style.top  = sy + 'px';
  el.style.transform = 'translate(-50%,-50%) scale(0.9)';

  const img = document.createElement('img');
  img.src = assetUrl('Icons/fish_icon.png');
  img.alt = '🐟';
  img.onerror = () => {
    el.removeChild(img);
    el.classList.add('emoji-fish');
    el.textContent = '🐟';
  };
  el.appendChild(img);
  document.body.appendChild(el);

  tween(FISH_FLY_DUR, easeInOutQuad, (e) => {
    const x     = sx + (tx - sx) * e;
    const y     = sy + (ty - sy) * e - Math.sin(e * Math.PI) * FISH_FLY_ARC;
    const scale = 0.9 + Math.sin(e * Math.PI) * 0.30;
    const alpha = e > 0.78 ? 1 - (e - 0.78) / 0.22 : 1;
    el.style.left      = x + 'px';
    el.style.top       = y + 'px';
    el.style.transform = `translate(-50%,-50%) scale(${scale.toFixed(3)})`;
    el.style.opacity   = alpha.toFixed(3);
  }).then(() => {
    el.remove();
    pulseGoalPanel(fishEl);
  });
}

// ---- Flying gem visual effect --------------------------------------------
// Spawns 1 or 2 gem icons flying from a world-space run-centre to the charge
// panel.  amount should be 1 (3-gem run) or 2 (4+-gem run) — matching the
// existing treasureCharge increment logic.  Purely cosmetic.
//
// Tuning:
//   GEM_FLY_DUR     — flight duration (seconds)
//   GEM_FLY_ARC     — arc height (px)
//   GEM_FLY_STAGGER — delay before 2nd gem (seconds)
//   .flying-gem     — size and glow in style.css
function spawnFlyingGemFromWorld(worldPos, amount) {
  const vec = worldPos.clone();
  vec.project(camera);
  const cw = renderer.domElement.clientWidth;
  const ch = renderer.domElement.clientHeight;
  const sx = (vec.x *  0.5 + 0.5) * cw;
  const sy = (vec.y * -0.5 + 0.5) * ch;

  const panel = chargeEl ? chargeEl.closest('.panel') : null;
  if (!panel) return;
  const pr = panel.getBoundingClientRect();
  const tx = pr.left + pr.width  * 0.5;
  const ty = pr.top  + pr.height * 0.5;

  function launchGem(jitterX, jitterY) {
    const osx = sx + jitterX, osy = sy + jitterY;
    const el  = document.createElement('div');
    el.className   = 'flying-gem';
    el.textContent = '💎';
    el.style.left      = osx + 'px';
    el.style.top       = osy + 'px';
    el.style.transform = 'translate(-50%,-50%) scale(0.85)';
    document.body.appendChild(el);
    tween(GEM_FLY_DUR, easeInOutQuad, (e) => {
      const x     = osx + (tx - osx) * e;
      const y     = osy + (ty - osy) * e - Math.sin(e * Math.PI) * GEM_FLY_ARC;
      const scale = 0.85 + Math.sin(e * Math.PI) * 0.30;
      const alpha = e > 0.78 ? 1 - (e - 0.78) / 0.22 : 1;
      el.style.left      = x + 'px';
      el.style.top       = y + 'px';
      el.style.transform = `translate(-50%,-50%) scale(${scale.toFixed(3)})`;
      el.style.opacity   = alpha.toFixed(3);
    }).then(() => {
      el.remove();
      pulseGoalPanel(chargeEl);
    });
  }

  launchGem(0, 0);
  if (amount >= 2) {
    // 2nd gem launches after a short stagger with a small random jitter
    delay(GEM_FLY_STAGGER).then(() =>
      launchGem((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 14)
    );
  }
}

function showOverlay(title, sub, win) {
  overlayTitle.textContent = title;
  overlaySub.textContent = sub;
  overlay.classList.toggle("win", !!win);
  overlay.classList.add("show");
}
function hideOverlay() { overlay.classList.remove("show"); }

// ---- Animation helpers (groups) ------------------------------------------
function moveMesh(group, to, dur, ease) {
  const from = group.position.clone();
  return tween(dur, ease, (e) => group.position.lerpVectors(from, to, e));
}
function popMesh(group, dur) {
  const s0 = group.scale.x;
  return tween(dur, easeInQuad, (e) => {
    group.scale.setScalar(s0 * (1 - e));
    setTileOpacity(group, 1 - e);
  });
}
function setSelected(cell) {
  if (selected && meshes[selected.r][selected.c]) meshes[selected.r][selected.c].scale.setScalar(1);
  selected = cell;
  if (selected && meshes[selected.r][selected.c]) meshes[selected.r][selected.c].scale.setScalar(1.16);
}

// ---- FX helpers -----------------------------------------------------------
// Brief board shake: sine-damped on x/y, resets when done.
function screenShake(intensity = 0.18, duration = 0.28) {
  return tween(duration, t => t, e => {
    const d = 1 - e;
    boardGroup.position.x = Math.sin(e * Math.PI * 7.0) * intensity * d;
    boardGroup.position.y = Math.cos(e * Math.PI * 5.5) * intensity * d * 0.65;
  }).then(() => { boardGroup.position.x = 0; boardGroup.position.y = 0; });
}

// Additive-blended flash plane at a world position, fades out quickly.
function flashAt(pos, color = 0xaaffee, duration = 0.22) {
  const mat = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.80,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2), mat);
  mesh.position.copy(pos); mesh.position.z = 0.4;
  scene.add(mesh);
  return tween(duration, easeInQuad, e => { mat.opacity = 0.80 * (1 - e); })
    .then(() => { scene.remove(mesh); mat.dispose(); });
}

// ---- Compact 3×3 bomb burst FX --------------------------------------------
// Visual-only helper — no game state changes.
// ── Easy tuning ──────────────────────────────────────────────────────────────
//   BOMB_FLASH_SIZE → central glow plane (TILE_SPACING × 3.1 = 3×3 footprint)
//   BOMB_RING_R     → expanding ring max radius  (≈ 3×3 corner diagonal)
//   BOMB_RING_DUR   → ring expand duration (seconds)
//   BOMB_FLASH_DUR  → central glow fade  (seconds)
// ─────────────────────────────────────────────────────────────────────────────
const BOMB_FLASH_SIZE = TILE_SPACING * 3.1;  // ← keeps flash within 3×3 area ← tune
const BOMB_RING_R     = TILE_SPACING * 1.62; // ← ring max radius (3×3 diagonal) ← tune
const BOMB_RING_DUR   = 0.42;                // ← ring expand duration (s) ← tune
const BOMB_FLASH_DUR  = 0.22;                // ← central glow fade (s) ← tune

function compactBombBurst(centerPos) {
  // ① Central glow disc — same footprint as the 3×3 blast area
  const flashMat = new THREE.MeshBasicMaterial({
    color: 0x88ffee, transparent: true, opacity: 0.78,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const flashMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(BOMB_FLASH_SIZE, BOMB_FLASH_SIZE), flashMat);
  flashMesh.position.copy(centerPos); flashMesh.position.z = 0.44;
  scene.add(flashMesh);
  tween(BOMB_FLASH_DUR, easeInQuad, e => { flashMat.opacity = 0.78 * (1 - e); })
    .then(() => { scene.remove(flashMesh); flashMat.dispose(); });

  // ② Expanding ring — scales from tiny dot to 3×3 diagonal, then fades
  const ringGeo = new THREE.RingGeometry(0.88, 1.0, 32);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x44ffdd, transparent: true, opacity: 0.92,
    depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.position.copy(centerPos); ringMesh.position.z = 0.50;
  ringMesh.scale.setScalar(0.05);
  scene.add(ringMesh);
  tween(BOMB_RING_DUR, easeOutQuad, e => {
    ringMesh.scale.setScalar(BOMB_RING_R * e + 0.05);
    ringMat.opacity = 0.92 * (1 - e);
  }).then(() => {
    scene.remove(ringMesh); ringMat.dispose(); ringGeo.dispose();
  });

  // ③ Compact radial sparkle burst from center
  particles.burst(centerPos, 0x44ffdd, 7, 2.8);
}

// ---- Lucky Wave sweep FX --------------------------------------------------
// Visual-only helper — no game state changes.  Returns a Promise that resolves
// when the sweep animation completes so triggerLuckyWave can await it.
// ── Easy tuning ──────────────────────────────────────────────────────────────
//   WAVE_SWEEP_DUR → sweep duration (s) — also drives the pop-stagger timing
//   WAVE_BG_OP     → background row/col strip glow intensity (0–1)
//   WAVE_CREST_OP  → leading wave-crest opacity (0–1)
//   WAVE_FOAM_OP   → foam trail opacity (0–1)
//   WAVE_FOAM_LAG  → foam lag behind crest (0 = no lag, 0.1 = slight lag)
// ─────────────────────────────────────────────────────────────────────────────
const WAVE_SWEEP_DUR = 0.50;  // ← sweep time (s) ← tune
const WAVE_BG_OP     = 0.26;  // ← background strip glow
const WAVE_CREST_OP  = 0.95;  // ← leading edge brightness
const WAVE_FOAM_OP   = 0.52;  // ← foam trail opacity
const WAVE_FOAM_LAG  = 0.07;  // ← foam lag behind crest (fraction 0–1)

function luckyWaveSweep(useRow, idx) {
  const startPos = useRow ? world(idx, 0).clone()        : world(0, idx).clone();
  const endPos   = useRow ? world(idx, COLS - 1).clone() : world(ROWS - 1, idx).clone();

  // Background strip: full row/col, very dim — telegraphs the wave path
  const bgW = useRow ? TILE_SPACING * (COLS + 0.4)    : TILE_SPACING * 1.12;
  const bgH = useRow ? TILE_SPACING * 1.12             : TILE_SPACING * (ROWS + 0.4);
  const bgCenter = new THREE.Vector3(
    useRow ? 0                : world(0, idx).x,
    useRow ? world(idx, 0).y  : 0,
    0.32
  );
  const bgGeo = new THREE.PlaneGeometry(bgW, bgH);
  const bgMat = new THREE.MeshBasicMaterial({
    color: 0x33aaff, transparent: true, opacity: 0,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.position.copy(bgCenter);
  scene.add(bgMesh);
  tween(WAVE_SWEEP_DUR + 0.18, t => t, e => {
    bgMat.opacity = e < 0.16
      ? WAVE_BG_OP * (e / 0.16)
      : WAVE_BG_OP * Math.max(0, 1 - (e - 0.16) / 0.84);
  }).then(() => { scene.remove(bgMesh); bgMat.dispose(); bgGeo.dispose(); });

  // Leading wave crest: bright, narrow in the travel direction
  const cW = useRow ? 0.30                : TILE_SPACING * 1.12;
  const cH = useRow ? TILE_SPACING * 1.12 : 0.30;
  const cGeo = new THREE.PlaneGeometry(cW, cH);
  const cMat = new THREE.MeshBasicMaterial({
    color: 0x99eeff, transparent: true, opacity: WAVE_CREST_OP,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const crest = new THREE.Mesh(cGeo, cMat);
  crest.position.copy(startPos); crest.position.z = 0.62;
  scene.add(crest);

  // Foam trail: wider than crest, dimmer, lags slightly behind
  const fW = useRow ? 0.60                : TILE_SPACING * 1.20;
  const fH = useRow ? TILE_SPACING * 1.20 : 0.60;
  const fGeo = new THREE.PlaneGeometry(fW, fH);
  const fMat = new THREE.MeshBasicMaterial({
    color: 0x55ccff, transparent: true, opacity: WAVE_FOAM_OP,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const foam = new THREE.Mesh(fGeo, fMat);
  foam.position.copy(startPos); foam.position.z = 0.52;
  scene.add(foam);

  return tween(WAVE_SWEEP_DUR, easeInOutQuad, e => {
    crest.position.lerpVectors(startPos, endPos, e);
    foam.position.lerpVectors(startPos, endPos, Math.max(0, e - WAVE_FOAM_LAG));
    cMat.opacity = WAVE_CREST_OP * (1 - e * 0.22);
    fMat.opacity = WAVE_FOAM_OP  * (1 - e * 0.28);
  }).then(() => {
    scene.remove(crest); cMat.dispose(); cGeo.dispose();
    scene.remove(foam);  fMat.dispose(); fGeo.dispose();
  });
}

// ---- Star bomb explosion FX -----------------------------------------------
// Anticipation → compact 3×3 burst → slow-motion pop → screen shake → gravity+refill.
// Does NOT consume a move. Fish/coin counted toward goals + spendable wallet.
async function explodeBomb3x3(r, c) {
  playSfx('bomb');
  const bombMesh = meshes[r][c];

  // Anticipation: bomb pulses up + small anticipation sparkle
  if (bombMesh) {
    particles.burst(world(r, c), 0x44ffdd, 6);
    await tween(0.15, t => t, e => { if (meshes[r][c]) meshes[r][c].scale.setScalar(1 + e * 0.48); });
  }

  // Compact burst contained to 3×3 area (fire-and-forget, runs in parallel)
  compactBombBurst(world(r, c));

  // Collect 3×3 area
  const toDestroy = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS && grid[nr][nc] !== null)
        toDestroy.push([nr, nc]);
    }

  // Per-cell burst — compact sparkles at each affected tile
  for (const [br, bc] of toDestroy)
    particles.burst(world(br, bc),
      grid[br][bc] === COIN ? COL_GOLD : isBomb(grid[br][bc]) ? 0x44ffdd : 0xbff7ff, 10);

  // Count goals + spawn flying visuals for each collected tile
  for (const [br, bc] of toDestroy) {
    if (grid[br][bc] === FISH) {
      fish++;
      spawnFlyingFishFromWorld(world(br, bc)); // visual: fish flies to goal counter
      playSfx('fish');
    } else if (grid[br][bc] === COIN) {
      coin++; addSpendableCoins(1);
      spawnFlyingCoinFromWorld(world(br, bc)); // visual: coin flies to wallet
      playSfx('coin');
    }
  }
  updateHud();

  // Slower pop for dramatic slow-motion feel
  const validMeshes = toDestroy.filter(([br, bc]) => meshes[br][bc]);
  await Promise.all(validMeshes.map(([br, bc]) => popMesh(meshes[br][bc], 0.30)));
  for (const [br, bc] of validMeshes) {
    boardGroup.remove(meshes[br][bc]); meshes[br][bc] = null; grid[br][bc] = null;
  }

  // Screen shake runs in parallel with gravity so tiles shake while falling
  screenShake(0.14, 0.22);

  const anims = [];
  for (const m of applyGravity(grid)) {
    const mesh = meshes[m.fromRow][m.col];
    meshes[m.toRow][m.col] = mesh; meshes[m.fromRow][m.col] = null;
    anims.push(moveMesh(mesh, world(m.toRow, m.col), FALL_DURATION, easeOutQuad));
  }
  for (const s of refill(grid, rng)) {
    const mesh = createTile(s.type);
    const target = world(s.row, s.col);
    // Spawn inside the frame: start just half a tile-step above the top row
    // so tiles never visually fly in from outside the board frame.
    mesh.position.set(target.x, world(0, s.col).y + TILE_SPACING * 0.5, 0);
    meshes[s.row][s.col] = mesh; boardGroup.add(mesh);
    anims.push(moveMesh(mesh, target, FALL_DURATION, easeOutQuad));
  }
  await Promise.all(anims);
}

// Full flow when player clicks a star bomb (no move cost).
async function activateStarBombFlow(r, c) {
  busy = true;
  await explodeBomb3x3(r, c);
  await resolveCascades();
  if (!over && !hasAnyMove(grid) && !hasBombOnBoard()) await reshuffle();
  checkEnd();
  busy = false;
}

// ---- Lucky Wave FX --------------------------------------------------------
// Animated sweep bar crosses a random row or column; tiles pop in sequence.
// Fish/coin count toward goals + spendable wallet; gems do NOT charge meter.
async function triggerLuckyWave() {
  playSfx('luckyWave');
  const useRow = Math.random() < 0.5;
  const idx    = Math.floor(Math.random() * (useRow ? ROWS : COLS));

  const toDestroy = [];
  if (useRow) {
    for (let c = 0; c < COLS; c++)
      if (grid[idx][c] !== null) toDestroy.push([idx, c]);
  } else {
    for (let r = 0; r < ROWS; r++)
      if (grid[r][idx] !== null) toDestroy.push([r, idx]);
  }
  if (toDestroy.length === 0) return;

  // Count goals while grid is still intact + spawn flying visuals
  for (const [r, c] of toDestroy) {
    if (grid[r][c] === FISH) {
      fish++;
      spawnFlyingFishFromWorld(world(r, c)); // visual: fish flies to goal counter
      playSfx('fish');
    } else if (grid[r][c] === COIN) {
      coin++; addSpendableCoins(1);
      spawnFlyingCoinFromWorld(world(r, c)); // visual: coin flies to wallet
      playSfx('coin');
    }
  }
  updateHud();

  // Lucky Wave sweep — aqua crest + foam ribbon across the affected row/col
  const sweepP = luckyWaveSweep(useRow, idx);
  await delay(0.08); // brief pause before tiles start popping

  // Staggered tile pops — each tile bursts as the wave crest passes it
  const sorted   = [...toDestroy].sort((a, b) => useRow ? a[1] - b[1] : a[0] - b[0]);
  const perDelay = sorted.length > 1 ? (WAVE_SWEEP_DUR * 0.80) / (sorted.length - 1) : 0;
  const popPs = sorted.map(([r, c], i) =>
    delay(i * perDelay).then(() => {
      if (!meshes[r][c]) return;
      particles.burst(world(r, c), grid[r][c] === COIN ? COL_GOLD : 0x66ccff, 10);
      return popMesh(meshes[r][c], 0.26);
    })
  );

  await Promise.all([sweepP, ...popPs]);

  // Remove from board
  for (const [r, c] of toDestroy) {
    if (meshes[r][c]) { boardGroup.remove(meshes[r][c]); meshes[r][c] = null; }
    grid[r][c] = null;
  }

  // Gentle shake at end of wave
  await screenShake(0.10, 0.22);

  const anims = [];
  for (const m of applyGravity(grid)) {
    const mesh = meshes[m.fromRow][m.col];
    meshes[m.toRow][m.col] = mesh; meshes[m.fromRow][m.col] = null;
    anims.push(moveMesh(mesh, world(m.toRow, m.col), FALL_DURATION, easeOutQuad));
  }
  for (const s of refill(grid, rng)) {
    const mesh = createTile(s.type);
    const target = world(s.row, s.col);
    // Spawn inside the frame: start just half a tile-step above the top row
    // so tiles never visually fly in from outside the board frame.
    mesh.position.set(target.x, world(0, s.col).y + TILE_SPACING * 0.5, 0);
    meshes[s.row][s.col] = mesh; boardGroup.add(mesh);
    anims.push(moveMesh(mesh, target, FALL_DURATION, easeOutQuad));
  }
  await Promise.all(anims);
}

// ---- Core swap + cascade resolution --------------------------------------
async function trySwap(r1, c1, r2, c2) {
  if (busy || over || !isAdjacent(r1, c1, r2, c2)) return;
  busy = true; setSelected(null);

  const a = meshes[r1][c1], b = meshes[r2][c2];
  const posA = world(r1, c1), posB = world(r2, c2);

  swapCells(grid, r1, c1, r2, c2);
  meshes[r1][c1] = b; meshes[r2][c2] = a;
  await Promise.all([
    moveMesh(a, posB, SWAP_DURATION, easeInOutQuad),
    moveMesh(b, posA, SWAP_DURATION, easeInOutQuad),
  ]);

  // Normal swap: must create a match or it reverses.
  // Bombs are activated by clicking, not swapping — a swap involving a bomb
  // will simply fail the match check and reverse.
  if (findMatches(grid).length === 0) {
    playSfx('invalidMove'); // play immediately on rejection, alongside snap-back
    swapCells(grid, r1, c1, r2, c2);
    meshes[r1][c1] = a; meshes[r2][c2] = b;
    await Promise.all([
      moveMesh(a, posA, SWAP_DURATION, easeInOutQuad),
      moveMesh(b, posB, SWAP_DURATION, easeInOutQuad),
    ]);
    busy = false; return;
  }

  clearOctopodHint(); resetHintTimer(); // valid move — clear hint and restart idle timer
  lastSwapR = r1; lastSwapC = c1;
  moves--; updateHud();
  // Confused Scratch every-5-moves trigger disabled.
  await resolveCascades();
  if (!over && !hasAnyMove(grid) && !hasBombOnBoard()) await reshuffle();
  checkEnd();
  busy = false;
}

async function resolveCascades() {
  let first = true;
  while (true) {
    const runs = findMatchRuns(grid);
    if (runs.length === 0) break;
    if (!first) await delay(CASCADE_DELAY);
    first = false;
    playMatchSfxRotating(); // one alternating pop per cascade step

    // ---- Classify runs: starfish-4+ → bomb spawn; gem → charge; normal → remove
    const bombSpawns = [];      // { r, c }
    const bombSpawnKeys = new Set();
    const toRemoveKeys = new Set();

    for (const run of runs) {
      if (run.type === STARFISH && run.length >= 4) {
        // Spawn one STAR_BOMB_3X3 at the swapped cell if possible.
        let spawnCell = run.cells[0];
        const swapMatch = run.cells.find(([r, c]) => r === lastSwapR && c === lastSwapC);
        if (swapMatch) spawnCell = swapMatch;

        bombSpawns.push({ r: spawnCell[0], c: spawnCell[1] });
        bombSpawnKeys.add(spawnCell[0] * COLS + spawnCell[1]);

        for (const [r, c] of run.cells) {
          const key = r * COLS + c;
          if (!bombSpawnKeys.has(key)) toRemoveKeys.add(key);
        }
      } else {
        // Normal match: count goals, particles, queue removal.
        for (const [r, c] of run.cells) {
          const key = r * COLS + c;
          if (bombSpawnKeys.has(key)) continue;
          if (grid[r][c] === FISH) {
            fish++;
            spawnFlyingFishFromWorld(world(r, c)); // visual: fish flies to goal counter
            playSfx('fish');
          } else if (grid[r][c] === COIN) {
            coin++; addSpendableCoins(1);
            spawnFlyingCoinFromWorld(world(r, c)); // visual: coin flies to wallet
            playSfx('coin');
          }
          particles.burst(world(r, c), grid[r][c] === COIN ? COL_GOLD : 0xbff7ff, 8);
          toRemoveKeys.add(key);
        }
        // Green gem Treasure Charge: +1 for 3-match, +2 for 4+-match.
        if (run.type === GEM) {
          const chargeGain = run.length >= 4 ? 2 : 1;
          treasureCharge += chargeGain;
          // ── Gem fly animation: 1 icon for +1, 2 icons for +2 ─────────────
          const midCell = run.cells[Math.floor(run.cells.length / 2)];
          spawnFlyingGemFromWorld(world(midCell[0], midCell[1]), chargeGain);
          playSfx('diamond');
        }
      }
    }

    // Trigger Lucky Wave if charge reached max (reset immediately so overflow doesn't carry).
    let luckyWaveTriggered = false;
    if (treasureCharge >= TREASURE_CHARGE_MAX) {
      luckyWaveTriggered = true;
      treasureCharge = 0;
    }
    updateHud();

    // ---- Remove matched cells -----------------------------------------------
    const removeCells = [...toRemoveKeys]
      .map(k => [Math.floor(k / COLS), k % COLS])
      .filter(([r, c]) => meshes[r][c]);

    await Promise.all(removeCells.map(([r, c]) => popMesh(meshes[r][c], POP_DURATION)));
    for (const [r, c] of removeCells) {
      boardGroup.remove(meshes[r][c]); meshes[r][c] = null; grid[r][c] = null;
    }

    // ---- Spawn STAR_BOMB_3X3 tiles (pop-in) ----------------------------------
    const spawnAnims = bombSpawns.map(({ r, c }) => {
      if (meshes[r][c]) { boardGroup.remove(meshes[r][c]); meshes[r][c] = null; }
      grid[r][c] = STAR_BOMB_3X3;
      const m = createTile(STAR_BOMB_3X3);
      m.position.copy(world(r, c));
      m.scale.setScalar(0.01);
      meshes[r][c] = m; boardGroup.add(m);
      return tween(POP_DURATION * 2.5, easeOutBack, e => m.scale.setScalar(e));
    });
    await Promise.all(spawnAnims);

    // ---- Gravity + refill ---------------------------------------------------
    const fallAnims = [];
    for (const m of applyGravity(grid)) {
      const mesh = meshes[m.fromRow][m.col];
      meshes[m.toRow][m.col] = mesh; meshes[m.fromRow][m.col] = null;
      fallAnims.push(moveMesh(mesh, world(m.toRow, m.col), FALL_DURATION, easeOutQuad));
    }
    for (const s of refill(grid, rng)) {
      const mesh = createTile(s.type);
      const target = world(s.row, s.col);
      // Spawn inside the frame: start just half a tile-step above the top row
    // so tiles never visually fly in from outside the board frame.
    mesh.position.set(target.x, world(0, s.col).y + TILE_SPACING * 0.5, 0);
      meshes[s.row][s.col] = mesh; boardGroup.add(mesh);
      fallAnims.push(moveMesh(mesh, target, FALL_DURATION, easeOutQuad));
    }
    await Promise.all(fallAnims);

    // ---- Lucky Wave fires after gravity so the board is settled -------------
    if (luckyWaveTriggered) {
      await triggerLuckyWave();
    }
  }
}

async function reshuffle() {
  do { rng = makeRng(); grid = makeGrid(rng); } while (!hasAnyMove(grid));
  const anims = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      boardGroup.remove(meshes[r][c]);
      const m = createTile(grid[r][c]);
      m.position.copy(world(r, c)); m.scale.setScalar(0.01);
      meshes[r][c] = m; boardGroup.add(m);
      anims.push(tween(POP_DURATION, easeOutBack, (e) => m.scale.setScalar(e)));
    }
  }
  await Promise.all(anims);
}

// ---- Extra easing helpers used by the fail-attack cinematic ---------------
// Not exported from tween.js so defined locally here.
// easeInOutCubic — smooth S-curve; used for the prep reposition (feels controlled).
function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
// easeInCubic — starts slow, accelerates hard; used for the rush (feels like a lunge).
function easeInCubic(t) {
  return t * t * t;
}

// Pops the King air bubble with a CSS animation (fires once per fail cinematic).
function popKingBubble() {
  if (kingBubblePopped) return;
  kingBubblePopped = true;
  playBubblePopBoosted(); // boosted via Web Audio GainNode — much louder than clamped HTML audio
  setTimeout(() => playSfx('kingOhNo'), 120); // king reacts 120 ms later
  if (!_kingBubbleEl) return;
  _kingBubbleEl.classList.add('king-bubble-pop');
}

// Plays the Falling Down animation once; resolves when it finishes or after fallback timeout.
function playKingFallingDown() {
  if (!_kingFallingModel || !_kingFallingMixer || !_kingFallingClips.length) {
    console.warn('[king] Falling Down animation not loaded — skipping');
    return delay(0.4); // short fallback so the sequence still continues
  }
  return _playKingOnce(_kingFallingModel, _kingFallingMixer, _kingFallingClips, 'falling', 3000);
}

// ---- Shark fail-attack cinematic ------------------------------------------
// Three-phase sequence triggered when the player runs out of moves:
//
//   Phase 1 · PREP   — bubble fades; shark smoothly slides to staging position
//   Phase 2 · PAUSE  — brief anticipation beat (120 ms)
//   Phase 3 · RUSH   — shark lunges through the board, destroying tiles
//
// No gravity / refill / cascades / reshuffle happen at any point.
// Fail overlay appears only after the shark is fully off the left edge.
//
// ── Tuning ───────────────────────────────────────────────────────────────────
//   All SHARK_ATTACK_* constants are in the block near the other SHARK_* values.
// ─────────────────────────────────────────────────────────────────────────────
async function playSharkFailAttack() {
  failAttackPlaying = true;
  busy = true; // belt-and-suspenders: over=true already blocks all input

  // ── Phase 1 · Bubble fade + smooth reposition ────────────────────────────
  // Fade moves bubble immediately — CSS transition handles the 0.35 s ease.
  if (_sharkBubbleEl) _sharkBubbleEl.classList.add('moves-fade-out');

  // Capture current shark transform.  failAttackPlaying=true has just been set,
  // so updateEnvironment will stop overwriting the group next frame.
  // Reading position NOW gives us the last-rendered idle pose with no snap.
  const fromX    = sharkGroup.position.x;
  const fromY    = sharkGroup.position.y;
  const fromZ    = sharkGroup.position.z;
  const fromRotY = sharkGroup.rotation.y;
  const fromRotZ = sharkGroup.rotation.z;

  // Tween from current idle pose → prep position (right of board, facing left).
  // easeInOutCubic gives a smooth, controlled feel with no sudden jerk.
  await tween(SHARK_ATTACK_PREP_DURATION, easeInOutCubic, (e) => {
    sharkGroup.position.set(
      fromX + (SHARK_ATTACK_PREP_X - fromX) * e,
      fromY + (SHARK_ATTACK_PREP_Y - fromY) * e,
      fromZ + (SHARK_ATTACK_PREP_Z - fromZ) * e
    );
    // Simultaneously rotate nose toward -X (left) — eliminates the snap
    sharkGroup.rotation.y = fromRotY + (-Math.PI / 2 - fromRotY) * e;
    sharkGroup.rotation.z = fromRotZ * (1 - e); // smooth roll back to zero
  });

  // ── Phase 2 · Anticipation beat ──────────────────────────────────────────
  // Shark holds at prep position for a beat; the bubble fade finishes here.
  await delay(0.12);

  // ── Phase 3 · Rush sweep through the board ───────────────────────────────
  // easeInCubic: starts slow then accelerates — reads as a sudden lunge.
  // Bubble contact is detected inside this tween so pop + Falling Down fire
  // the instant the shark nose reaches the bubble's right edge.
  playSfx('sharkDash');
  const destroyed = new Set(); // Set<r * COLS + c> — prevents double-destroy
  let shakeTriggered  = false; // one screen-shake as shark enters the frame
  let kingFallingPromise = null; // resolves when Falling Down finishes (or times out)

  await tween(SHARK_ATTACK_RUSH_DURATION, easeInCubic, (e) => {
    const cx = SHARK_ATTACK_PREP_X + (SHARK_ATTACK_END_X - SHARK_ATTACK_PREP_X) * e;
    sharkGroup.position.set(cx, SHARK_ATTACK_PREP_Y, SHARK_ATTACK_Z);

    // Single screen-shake burst as the shark crosses the right board edge
    const boardRightEdge = ((COLS - 1) / 2) * TILE_SPACING; // ≈ 3.85 world units
    if (!shakeTriggered && cx <= boardRightEdge + TILE_SPACING) {
      shakeTriggered = true;
      screenShake(0.22, 0.38); // fire-and-forget
    }

    // ── Instant bubble contact: test shark nose against bubble right edge ──
    // sharkNoseX is the leading (leftmost) point of the shark.
    // Trigger fires the frame the nose enters the bubble's world-space radius.
    if (!kingBubblePopped) {
      const sharkNoseX = cx - SHARK_FAIL_FRONT_OFFSET_X;
      const dy = Math.abs(SHARK_ATTACK_PREP_Y - KING_Y);
      if (sharkNoseX <= SHARK_FAIL_BUBBLE_TRIGGER_X && dy <= KING_BUBBLE_WORLD_RADIUS_Y) {
        popKingBubble();                        // CSS pop animation fires immediately
        kingFallingPromise = playKingFallingDown(); // Falling Down starts simultaneously
      }
    }

    // Destroy every live tile inside the shark's bite zone
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const key = r * COLS + c;
        if (destroyed.has(key)) continue;
        if (grid[r][c] === null || !meshes[r][c]) continue;
        const tp = world(r, c);
        const _sdx = Math.abs(tp.x - cx);
        const _sdy = tp.y - SHARK_ATTACK_PREP_Y; // positive = above shark (up)
        if (_sdx < SHARK_ATTACK_RADIUS_X &&
            _sdy < SHARK_ATTACK_RADIUS_Y + SHARK_ATTACK_EXTRA_Y_UP && // extended upward
            _sdy > -SHARK_ATTACK_RADIUS_Y) {                           // original lower bound
          destroyed.add(key);
          _playTilesBreakingSfxThrottled(); // throttled — max once per 120 ms
          const mesh = meshes[r][c];
          const pos  = tp.clone();
          meshes[r][c] = null; // null immediately — gravity/refill never reads this
          grid[r][c]   = null;
          particles.burst(pos, 0x55ddff, 8, 3.2); // water-splash
          // Fire-and-forget pop — no cascades / gravity / refill triggered
          tween(SHARK_ATTACK_TILE_POP_DUR, easeInQuad, (te) => {
            mesh.scale.setScalar(Math.max(0, 1 - te));
            setTileOpacity(mesh, Math.max(0, 1 - te));
          }).then(() => boardGroup.remove(mesh));
        }
      }
    }
  });
  // Shark is now at SHARK_ATTACK_END_X = -16, entirely off the left edge.

  // ── Phase 4 · Wait for Falling Down (started mid-rush on contact) ───────
  // Fallback: if the shark somehow crossed the King area without triggering
  // (e.g. constant tuning pushed trigger X past the travel range), fire now.
  if (!kingBubblePopped) {
    console.warn('[FAIL] bubble contact missed during rush — triggering fallback');
    popKingBubble();
    kingFallingPromise = playKingFallingDown();
  }
  if (kingFallingPromise) await kingFallingPromise;

  // ── Phase 5 · Show fail overlay ──────────────────────────────────────────
  playSfx('sharkBite');
  showOverlay("Out of Moves", `Fish ${Math.min(fish, goalFish)}/${goalFish}`, false);

  failAttackPlaying = false;
  busy = false;
}

function checkEnd() {
  if (over) return;
  if (fish >= goalFish) {
    // Victory sequence: king plays Charged Spell → 2s pause → Happy Jump → overlay.
    // victorySequencePlaying guard prevents re-entry during cascades that may call
    // checkEnd() multiple times before the sequence finishes.
    if (!victorySequencePlaying) playKingVictorySequence();
  } else if (moves <= 0) {
    over = true;           // blocks all input immediately (pointer handlers check over)
    updateShop();          // disable shop buttons
    playSharkFailAttack(); // fire-and-forget async; shows fail overlay when done
  }
}

// ---- Input ----------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let down = null;

function pickCell(ev) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(boardGroup.children, true)[0];
  if (!hit) return null;
  // climb to the tile group, then locate its cell
  let obj = hit.object;
  while (obj && obj.parent !== boardGroup) obj = obj.parent;
  if (!obj) return null;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (meshes[r][c] === obj) return { r, c };
  return null;
}

canvas.addEventListener("pointerdown", (ev) => {
  if (_checkOctopodClick(ev)) { playSfx('squeak'); showOctopodHint(); } // octopod → hint
  if (busy || over) return;
  clearOctopodHint(); resetHintTimer(); // any board touch clears hint and restarts timer
  const cell = pickCell(ev);
  if (cell) down = { ...cell, x: ev.clientX, y: ev.clientY };
});
canvas.addEventListener("pointermove", (ev) => {
  if (!down || busy || over) return;
  const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
  if (Math.hypot(dx, dy) < 24) return;
  let nr = down.r, nc = down.c;
  if (Math.abs(dx) > Math.abs(dy)) nc += dx > 0 ? 1 : -1; else nr += dy > 0 ? 1 : -1;
  const from = down; down = null;
  if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS) trySwap(from.r, from.c, nr, nc);
});
canvas.addEventListener("pointerup", (ev) => {
  if (!down || busy || over) return;
  const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
  const cell = { r: down.r, c: down.c }; down = null;
  if (Math.hypot(dx, dy) >= 24) return;

  // Tapping a star bomb activates it directly — no move consumed.
  if (grid[cell.r][cell.c] === STAR_BOMB_3X3) {
    setSelected(null);
    activateStarBombFlow(cell.r, cell.c);
    return;
  }

  if (!selected) { setSelected(cell); return; }
  if (selected.r === cell.r && selected.c === cell.c) { setSelected(null); return; }
  if (isAdjacent(selected.r, selected.c, cell.r, cell.c)) {
    const s = selected; trySwap(s.r, s.c, cell.r, cell.c);
  } else setSelected(cell);
});

document.getElementById("restart").addEventListener("click", () => {
  playSfx('squeak');
  buildBoard();
});

// DEBUG: press Q to set moves to 1 for fail-animation testing
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "q") return;
  if (over || busy) return;
  moves = 1;
  updateHud();
  console.log("[DEBUG] moves set to 1 — make one move to trigger shark fail animation");
});

// DEBUG: press W to set fish to 17 (one match away from victory)
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "w") return;
  if (over || busy) return;
  fish = Math.max(0, goalFish - 1);
  updateHud();
  console.log("[DEBUG] fish set to", fish, "— make one fish match to trigger victory sequence (goal:", goalFish, ")");
});

// H key — manual hint (Octopod Hint Machine)
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "h") return;
  showOctopodHint();
});

// ---- Shop logic -----------------------------------------------------------
function chooseValidBombSpawnCell() {
  const valid = [];
  for (let r = 1; r <= ROWS - 2; r++)
    for (let c = 1; c <= COLS - 2; c++)
      if (grid[r][c] !== null && !isBomb(grid[r][c])) valid.push([r, c]);
  if (!valid.length) return null;
  return valid[Math.floor(Math.random() * valid.length)];
}

async function spawnShopBomb() {
  const cell = chooseValidBombSpawnCell();
  if (!cell) return;
  const [r, c] = cell;
  if (meshes[r][c]) { boardGroup.remove(meshes[r][c]); meshes[r][c] = null; }
  grid[r][c] = STAR_BOMB_3X3;
  const m = createTile(STAR_BOMB_3X3);
  m.position.copy(world(r, c)); m.scale.setScalar(0.01);
  meshes[r][c] = m; boardGroup.add(m);
  flashAt(world(r, c), 0x44ffdd, 0.30);
  particles.burst(world(r, c), 0x44ffdd, 12);
  await tween(POP_DURATION * 2.5, easeOutBack, e => m.scale.setScalar(e));
}

buyMoveBtn.addEventListener("click", () => {
  if (!canAfford(SHOP_MOVE_COST) || over || busy) return;
  spendCoins(SHOP_MOVE_COST);
  moves++;
  updateHud();
  pulseWallet();
  // Tiny gold burst near the shark / moves bubble (right side)
  particles.burst(new THREE.Vector3(SHARK_X - 2.0, SHARK_Y + 0.6, 0), COL_GOLD, 10);
});

buyBombBtn.addEventListener("click", async () => {
  if (!canAfford(SHOP_BOMB_COST) || over || busy) return;
  spendCoins(SHOP_BOMB_COST);
  busy = true;
  await spawnShopBomb();
  busy = false;
  updateShop();
});

buyWaveBtn.addEventListener("click", async () => {
  if (!canAfford(SHOP_WAVE_COST) || over || busy) return;
  spendCoins(SHOP_WAVE_COST);
  busy = true;
  await triggerLuckyWave();
  await resolveCascades();
  if (!over && !hasAnyMove(grid) && !hasBombOnBoard()) await reshuffle();
  checkEnd();
  busy = false;
  updateShop();
});

// ---- Shop dropdown ----------------------------------------------------------
const _shopToggleBtn = document.getElementById('shop-dropdown-toggle');
const _shopDropdown  = document.getElementById('shop-dropdown-menu');

function closeShopDropdown() {
  if (_shopDropdown)  _shopDropdown.classList.remove('open');
  if (_shopToggleBtn) _shopToggleBtn.classList.remove('open');
}
function toggleShopDropdown() {
  if (!_shopDropdown) return;
  const opening = !_shopDropdown.classList.contains('open');
  _shopDropdown.classList.toggle('open', opening);
  if (_shopToggleBtn) _shopToggleBtn.classList.toggle('open', opening);
}
if (_shopToggleBtn)
  _shopToggleBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleShopDropdown(); });
// Click anywhere outside the panel → close dropdown
document.addEventListener('click', closeShopDropdown);
// Clicks inside the dropdown do NOT propagate to document (keeps it open)
if (_shopDropdown)
  _shopDropdown.addEventListener('click', (e) => e.stopPropagation());
// Auto-close after a successful (non-disabled) purchase
[buyMoveBtn, buyBombBtn, buyWaveBtn].forEach(btn => {
  if (btn) btn.addEventListener('click', () => { if (!btn.disabled) closeShopDropdown(); });
});

// ---- Shark antagonist -------------------------------------------------------
// ── Easy tuning ──────────────────────────────────────────────────────────────
const SHARK_X     =  9.5;         // ← right of frame (frame right edge ≈ 5.1)
const SHARK_Y     =  0;           // ← vertical centre (animation bobs around this)
const SHARK_Z     = -0.8;         // ← depth (behind tiles)
const SHARK_SCALE =  3.2;         // ← clear antagonist size
// SHARK_ROT_Y is applied to the GROUP only (not the model) to avoid double-rotation.
// Try: -Math.PI/2 (faces -X, toward board), Math.PI/2, Math.PI, 0
const SHARK_ROT_Y = -Math.PI / 2; // ← group Y-rotation; -π/2 = nose toward -X (toward board)
const SHARK_TILT_Z =  0.0;        // ← model-local Z tilt in radians (e.g. -0.08 for a lean)
// Swim animation  (all tunable — increase values for more visible motion)
const SHARK_BOB_SPEED    = 0.90;   // ← bob up/down frequency (rad/s)
const SHARK_BOB_AMOUNT   = 0.25;   // ← bob amplitude (world units)
const SHARK_SWAY_SPEED   = 1.30;   // ← yaw sway frequency (rad/s)
const SHARK_SWAY_AMOUNT  = 0.12;   // ← yaw sway amplitude (radians)
const SHARK_ROLL_AMOUNT  = 0.06;   // ← roll/tilt amplitude (radians)
const SHARK_BREATH_AMOUNT = 0.035; // ← scale pulse amplitude (fraction of unit scale)
// Blinking
const SHARK_BLINK_MIN_INTERVAL = 3.0;  // ← minimum seconds between blinks
const SHARK_BLINK_MAX_INTERVAL = 5.0;  // ← maximum seconds between blinks
const SHARK_BLINK_DURATION     = 0.15; // ← total blink duration (seconds)
// Fake eyelid planes — positions in sharkGroup local space (tune these to sit over shark eyes)
// X: left(-) / right(+),  Y: up(+) / down(-),  Z: forward toward camera(+)
const SHARK_EYELID_LEFT_X  = -0.35;   // ← left eyelid horizontal position
const SHARK_EYELID_LEFT_Y  =  0.30;   // ← left eyelid vertical position
const SHARK_EYELID_LEFT_Z  =  0.55;   // ← left eyelid depth (increase to bring in front of face)
const SHARK_EYELID_RIGHT_X =  0.35;   // ← right eyelid horizontal position
const SHARK_EYELID_RIGHT_Y =  0.30;   // ← right eyelid vertical position
const SHARK_EYELID_RIGHT_Z =  0.55;   // ← right eyelid depth
const SHARK_EYELID_SCALE   =  0.22;   // ← eyelid plane size (world units, square)
// Moves bubble: pixel offset from projected shark-head position
const MOVES_BUBBLE_OFFSET_X = -180;   // ← horizontal nudge (px, negative = left)
const MOVES_BUBBLE_OFFSET_Y = -100;    // ← vertical nudge   (px, negative = above shark head)
// ─────────────────────────────────────────────────────────────────────────────

// ---- Shark fail-attack cinematic constants (all tunable) ------------------
// Two-phase cinematic: smooth reposition → brief pause → fast rush.
// ── Easy tuning ──────────────────────────────────────────────────────────────
//   ─── Phase 1 · Prep (smooth slide to attack position) ────────────────────
//   SHARK_ATTACK_PREP_X        → target x right of board (visible staging spot)
//   SHARK_ATTACK_PREP_Y        → target y (0 = board centre row)
//   SHARK_ATTACK_PREP_Z        → target z (positive = in front of tiles)
//   SHARK_ATTACK_PREP_DURATION → how long the smooth reposition takes (s)
//   ─── Phase 2 · Rush (fast sweep, tile destruction) ────────────────────────
//   SHARK_ATTACK_END_X         → x when fully off left edge — make more negative
//                                if any part of the model is still visible
//   SHARK_ATTACK_Z             → z during the rush (keep ≥ prep z)
//   SHARK_ATTACK_RUSH_DURATION → rush sweep duration (s) — lower = faster lunge
//   SHARK_ATTACK_RADIUS_X      → horizontal bite reach (world units)
//   SHARK_ATTACK_RADIUS_Y      → vertical   bite reach (world units)
//   SHARK_ATTACK_TILE_POP_DUR  → per-tile pop-out animation time (s)
// ─────────────────────────────────────────────────────────────────────────────
// Phase 1 — prep / reposition
const SHARK_ATTACK_PREP_X        =  7.2;  // ← prep x right of board   ← tune
const SHARK_ATTACK_PREP_Y        =  0.0;  // ← prep y (board centre)   ← tune
const SHARK_ATTACK_PREP_Z        =  0.7;  // ← prep z (in front)       ← tune
const SHARK_ATTACK_PREP_DURATION =  0.55; // ← reposition time (s)     ← tune
// Phase 2 — rush sweep
const SHARK_ATTACK_END_X         = -16.0; // ← full off-screen left — increase magnitude if model still visible ← tune
const SHARK_ATTACK_Z             =  0.8;  // ← rush z (in front)       ← tune
const SHARK_ATTACK_RUSH_DURATION =  1.4;  // ← rush sweep time (s)     ← tune
const SHARK_ATTACK_RADIUS_X      =  1.15; // ← horiz bite radius       ← tune
const SHARK_ATTACK_RADIUS_Y      =  1.0;  // ← vert  bite radius       ← tune
const SHARK_ATTACK_EXTRA_Y_UP    =  TILE_SPACING * 2.0; // ← extra upward reach (≈2 rows) ← tune
const SHARK_ATTACK_TILE_POP_DUR  =  0.12; // ← tile pop-out time (s)   ← tune

// ---- Victory fish-swarm cinematic constants (all tunable) ------------------
const VICTORY_FISH_SWARM_COUNT      =  50;   // ← number of summoned fish
const VICTORY_FISH_SWARM_MIN_SIZE   =  0.70; // ← minimum fish scale (Three.js world units)
const VICTORY_FISH_SWARM_MAX_SIZE   =  1.15; // ← maximum fish scale
const VICTORY_FISH_SPAWN_OFFSET_X   = -2;  // ← spawn X offset from King (negative = behind/left of King)
const VICTORY_FISH_SPAWN_OFFSET_Y   =  2.0;  // ← spawn Y offset from King Y
const VICTORY_FISH_SPAWN_SPREAD_X   =  1.8;  // ← random X spread around spawn point (world units)
const VICTORY_FISH_SPAWN_SPREAD_Y   =  5.0;  // ← random Y spread — controls vertical swarm fan
const VICTORY_FISH_CHARGE_DELAY     =  0.40; // ← seconds after spell begins before fish start spawning
const VICTORY_FISH_SPAWN_DURATION   =  1.0;  // ← seconds over which all fish gradually pop in behind King
const VICTORY_FISH_HOLD_DURATION    =  1.0;  // ← seconds fish hold/charge behind King after spawn completes
const VICTORY_FISH_RUSH_DURATION    =  1.0;  // ← seconds fish take to rush from spawn to shark
const VICTORY_SHARK_PUSH_END_X      =  16;   // ← x where shark is fully offscreen right
const VICTORY_SHARK_PUSH_DURATION   =  1.4;  // ← seconds shark takes to slide off after impact
const VICTORY_SHARK_IMPACT_BUMP_X   =  0.6;  // ← how far shark jolts right on swarm impact (world units)
const VICTORY_SHARK_IMPACT_DURATION =  0.18; // ← seconds for the initial impact jolt
// Fish swarm impact target — offset from sharkGroup center to the shark's nose/front.
// The shark faces LEFT so the nose is to the LEFT (negative X) of SHARK_X.
// Tune VICTORY_SHARK_NOSE_OFFSET_X: more negative = further toward nose; less negative = closer to body.
const VICTORY_SHARK_NOSE_OFFSET_X   = -3.4;  // ← left offset to shark nose     ← tune
const VICTORY_SHARK_NOSE_OFFSET_Y   = 1;  // ← vertical nudge to nose height ← tune
const VICTORY_SHARK_NOSE_OFFSET_Z   =  0.0;  // ← depth offset (reserved)       ← tune

// ---- GLB material brightener -----------------------------------------------
// Call after gltf.scene is loaded to lift colours without losing textures.
// Each option has a ← tune comment; pass per-model overrides as the 2nd arg.
//
// ── Options ──────────────────────────────────────────────────────────────────
//   colorBoost        → multiply base colour (1.0 = unchanged, 1.3 = noticeably brighter)
//   emissiveColor     → hex colour added as self-illumination (0x000000 = none)
//   emissiveIntensity → strength of the emissive term (0 = off, 1 = full)
//   metalness         → 0 = matte/toon, 1 = fully metallic
//   roughness         → 0 = mirror, 1 = fully diffuse
// ── Optional toon mode ───────────────────────────────────────────────────────
//   Set USE_TOON_FOR_GLB = true below to convert materials to MeshToonMaterial.
//   Default: false — original material type is preserved.
// ─────────────────────────────────────────────────────────────────────────────
const USE_TOON_FOR_GLB = false; // ← set true for flat cartoon look ← tune

function brightenGLBModel(model, {
  colorBoost        = 1.15,   // ← colour multiplier       ← tune
  emissiveColor     = 0x222222, // ← self-glow tint          ← tune
  emissiveIntensity = 0.25,   // ← self-glow strength      ← tune
  metalness         = 0.05,   // ← reduce for less mirror  ← tune
  roughness         = 0.75,   // ← diffuse surface feel    ← tune
} = {}) {
  model.traverse((child) => {
    if (!child.isMesh || !child.material) return;

    const mats = Array.isArray(child.material)
      ? child.material
      : [child.material];

    for (const mat of mats) {
      if (USE_TOON_FOR_GLB) {
        // Optional: swap to MeshToonMaterial while keeping colour + map.
        // Disabled by default (USE_TOON_FOR_GLB = false above).
        const toon = new THREE.MeshToonMaterial({
          color:   mat.color  ? mat.color.clone() : new THREE.Color(1, 1, 1),
          map:     mat.map    ?? null,
          transparent: mat.transparent,
          opacity: mat.opacity,
        });
        child.material = toon;
        continue;
      }

      // Boost base colour (keeps original hue, just brightens it)
      if (mat.color) mat.color.multiplyScalar(colorBoost);

      // Add subtle self-illumination so models are visible in shadowed areas
      if ('emissive' in mat) {
        mat.emissive.setHex(emissiveColor);
        mat.emissiveIntensity = emissiveIntensity;
      }

      // Reduce mirror-like sheen — GLB exports often have high metalness
      if ('metalness' in mat) mat.metalness = metalness;
      if ('roughness' in mat) mat.roughness = roughness;

      mat.needsUpdate = true;
    }
  });
}

function buildShark() {
  const loader = new GLTFLoader();

  // Shared setup — called whether the primary or fallback GLB loaded.
  function setupSharkModel(gltf) {
    const model = gltf.scene;
    model.scale.setScalar(SHARK_SCALE);
    // Y-rotation is handled on sharkGroup every frame (SHARK_ROT_Y + sway).
    // Only apply model-local Z tilt here to avoid double-rotating the Y axis.
    model.rotation.set(0, 0, SHARK_TILT_Z);
    // Brighten shark materials — tune per-model options below
    brightenGLBModel(model, {
      colorBoost:        1.12,  // ← shark colour multiplier ← tune
      emissiveIntensity: 0.18,  // ← shark self-glow        ← tune
      roughness:         0.80,  // ← shark surface feel     ← tune
    });
    sharkGroup.add(model);
    sharkGroup.position.set(SHARK_X, SHARK_Y, SHARK_Z);

    // Log all embedded animation clips so you can see what the GLB contains.
    console.log('[shark] animations:', gltf.animations.map(a => a.name));

    if (gltf.animations?.length) {
      const clip   = gltf.animations[0];
      _sharkMixer  = new THREE.AnimationMixer(model);
      const action = _sharkMixer.clipAction(clip);
      action.reset();
      action.setLoop(THREE.LoopPingPong, Infinity); // forward → reverse → forward, no snap
      action.clampWhenFinished = false;
      action.enabled           = true;
      action.timeScale         = 1;
      action.play();
      console.log('[shark] playing ping-pong animation:', clip.name);
    } else {
      console.warn('[shark] GLB has no animations — using procedural bob/sway only');
    }

    // Collect eye/pupil meshes for procedural blinking
    model.traverse((child) => {
      if (!child.isMesh) return;
      const n = child.name.toLowerCase();
      if (n.includes('eye') || n.includes('pupil')) {
        sharkEyes.push({ mesh: child, origScaleY: child.scale.y });
      }
    });
    console.log(`[shark] eye meshes found: ${sharkEyes.length}`,
      sharkEyes.map(e => e.mesh.name));

    // If GLB has no named eye/pupil meshes, create fake eyelid planes for blinking.
    // Tune SHARK_EYELID_* constants above to position them over the shark's visible eyes.
    if (sharkEyes.length === 0) {
      const lidMat = new THREE.MeshBasicMaterial({
        color: 0x0a0a16,   // very dark navy — reads as a closed eyelid on any skin colour
        depthWrite: true,
      });
      const mkLid = (lx, ly, lz) => {
        const geo  = new THREE.PlaneGeometry(SHARK_EYELID_SCALE, SHARK_EYELID_SCALE);
        const mesh = new THREE.Mesh(geo, lidMat);
        mesh.position.set(lx, ly, lz);
        mesh.scale.y = 0; // invisible at rest; blink loop scales to 1 at peak
        sharkGroup.add(mesh);
        sharkEyelids.push({ mesh });
      };
      mkLid(SHARK_EYELID_LEFT_X,  SHARK_EYELID_LEFT_Y,  SHARK_EYELID_LEFT_Z);
      mkLid(SHARK_EYELID_RIGHT_X, SHARK_EYELID_RIGHT_Y, SHARK_EYELID_RIGHT_Z);
      console.log('[shark] No GLB eye meshes — fake eyelid planes added. ' +
        'Tune SHARK_EYELID_* constants in main.js to position them over the eyes.');
    }

    // Schedule first blink
    _blinkNextT = performance.now() * 0.001 + SHARK_BLINK_MIN_INTERVAL
      + Math.random() * (SHARK_BLINK_MAX_INTERVAL - SHARK_BLINK_MIN_INTERVAL);
  }

  // Try the new animated shark first; fall back to the original on error.
  loader.load(
    assetUrl('models/Shark_animated.glb'),
    (gltf) => {
      console.log('[shark] Shark_animated.glb loaded');
      setupSharkModel(gltf);
    },
    undefined,
    (err) => {
      console.warn('[shark] Shark_animated.glb failed to load — falling back to Shark_optimized.glb:', err);
      loader.load(
        assetUrl('models/Shark_optimized.glb'),
        (gltf) => {
          console.log('[shark] Shark_optimized.glb loaded (fallback)');
          setupSharkModel(gltf);
        },
        undefined,
        (err2) => console.error('[shark] Shark_optimized.glb fallback also failed:', err2)
      );
    }
  );
}

// ---- Moves bubble 3-D tracking -------------------------------------------
// Projects the shark-head world position to CSS pixels every frame so the
// bubble stays visually attached to the shark regardless of screen size.
const _sharkBubbleEl = document.getElementById('shark-bubble');
const _projV = new THREE.Vector3(); // reused each frame to avoid GC pressure

function updateBubblePosition() {
  if (!_sharkBubbleEl) return;
  // Sample a point above the shark's current (animated) world-Y
  _projV.set(SHARK_X, sharkGroup.position.y + 1.8, SHARK_Z);
  _projV.project(camera); // mutates to NDC [-1..1]
  const cw = renderer.domElement.clientWidth;
  const ch = renderer.domElement.clientHeight;
  _sharkBubbleEl.style.left = ((_projV.x *  0.5 + 0.5) * cw + MOVES_BUBBLE_OFFSET_X) + 'px';
  _sharkBubbleEl.style.top  = ((_projV.y * -0.5 + 0.5) * ch + MOVES_BUBBLE_OFFSET_Y) + 'px';
}

// ---- Emerald King character constants ---------------------------------------
// ── Easy tuning ──────────────────────────────────────────────────────────────
// Camera z=13, FOV=50° → visible half-width ≈ 10.78.  Board left edge ≈ -4.4.
// KING_X = -7.2 places the king clearly left of the board, visible on screen.
const KING_X          = -9;  // ← left/right (-7.2 = beside board, left side)
const KING_Y          =  -1.0;  // ← vertical centre (bob animates around this)
const KING_Z          = -0.4;  // ← depth (slightly behind tiles)
const KING_SCALE      =  2.2;  // ← model scale
const KING_ROT_Y      =  Math.PI / 2;  // ← faces toward board (+X direction)
const KING_BOB_SPEED  =  0.80; // ← idle bob frequency (rad/s)
const KING_BOB_AMOUNT =  0.15; // ← idle bob amplitude (world units)
// ── King air bubble HTML overlay ─────────────────────────────────────────────
// Bubble is centred on the projected king world position each frame via
// updateKingBubblePosition().  CSS uses transform:translate(-50%,-50%) so
// left/top = king screen position → bubble auto-centres on the king.
const KING_BUBBLE_OFFSET_X =   -10;  // ← horizontal screen nudge from king centre (px)
const KING_BUBBLE_OFFSET_Y =   -45;  // ← vertical   screen nudge (positive = lower; 0 = centred)
const KING_BUBBLE_WIDTH    = 450;  // ← bubble width  (px) — widen to cover king shoulders
const KING_BUBBLE_HEIGHT   = 500;  // ← bubble height (px) — raise to cover full king height
const KING_BUBBLE_Z_INDEX  =   5;  // ← CSS z-index (above canvas; below shop=10)
// ─────────────────────────────────────────────────────────────────────────────
// ---- Shark fail → King bubble contact constants (tunable) ------------------
// Trigger fires when the shark's nose crosses the bubble's right edge.
// Increase SHARK_FAIL_FRONT_OFFSET_X or KING_BUBBLE_WORLD_RADIUS_X to trigger earlier.
const KING_BUBBLE_WORLD_RADIUS_X  =  1.8;  // ← bubble half-width in world units    ← tune
const KING_BUBBLE_WORLD_RADIUS_Y  =  2.4;  // ← bubble half-height in world units   ← tune
const SHARK_FAIL_FRONT_OFFSET_X   =  1.6;  // ← shark nose distance ahead of center ← tune
// Contact threshold: shark nose x <= this value means the nose has hit the bubble
const SHARK_FAIL_BUBBLE_TRIGGER_X = KING_X + KING_BUBBLE_WORLD_RADIUS_X; // ≈ −5.4

// ---- King air bubble 3-D tracking -----------------------------------------
// Projects the emeraldKingGroup centre to CSS pixels each frame so the bubble
// surrounds the King regardless of screen size or king animation state.
const _kingBubbleEl = document.getElementById('king-bubble');
// Apply JS-constant dimensions once (so tuning constants actually take effect)
if (_kingBubbleEl) {
  _kingBubbleEl.style.width  = KING_BUBBLE_WIDTH  + 'px';
  _kingBubbleEl.style.height = KING_BUBBLE_HEIGHT + 'px';
  _kingBubbleEl.style.zIndex = String(KING_BUBBLE_Z_INDEX);
}

function updateKingBubblePosition() {
  if (!_kingBubbleEl) return;
  // +1.0 ≈ mid-body of the king (feet at 0, head at ~2 world units)
  _projV.set(KING_X, emeraldKingGroup.position.y + 1.0, KING_Z);
  _projV.project(camera);
  const cw = renderer.domElement.clientWidth;
  const ch = renderer.domElement.clientHeight;
  _kingBubbleEl.style.left = ((_projV.x *  0.5 + 0.5) * cw + KING_BUBBLE_OFFSET_X) + 'px';
  _kingBubbleEl.style.top  = ((_projV.y * -0.5 + 0.5) * ch + KING_BUBBLE_OFFSET_Y) + 'px';
}

// ---- Octopod decorative background character --------------------------------
// ── Easy tuning ──────────────────────────────────────────────────────────────
// Octopod sits on the LEFT side of the board, tucked behind the tile/frame plane.
// Adjust these constants to reposition / resize without touching code:
const OCTOPOD_DECOR_X           = -4;   // ← left/right  (negative = left of board)
const OCTOPOD_DECOR_Y           =  6;   // ← up/down     (positive = higher)
const OCTOPOD_DECOR_Z           = -1.2;   // ← depth       (negative = behind board plane)
const OCTOPOD_DECOR_SCALE       =  0.6;   // ← model scale
const OCTOPOD_DECOR_ROT_Y       =  0.15;  // ← Y-rotation  (positive = faces right/inward toward board)
const OCTOPOD_DECOR_BOB_SPEED   =  0.85;  // ← bob frequency (rad/s)
const OCTOPOD_DECOR_BOB_AMOUNT  =  0.14;  // ← bob amplitude (world units)
const OCTOPOD_DECOR_SWAY_AMOUNT =  0.4;  // ← rotation sway amplitude (radians)
// ─────────────────────────────────────────────────────────────────────────────

function buildOctopodDecor() {
  const loader = new GLTFLoader();
  loader.load(
    assetUrl('models/Octopod_optimized.glb'),
    (gltf) => {
      const model = gltf.scene;
      model.scale.setScalar(OCTOPOD_DECOR_SCALE);
      model.rotation.y = OCTOPOD_DECOR_ROT_Y;
      // Brighten octopod materials — tune per-model options below
      brightenGLBModel(model, {
        colorBoost:        1.20,  // ← colour multiplier ← tune
        emissiveIntensity: 0.28,  // ← self-glow         ← tune
        roughness:         0.75,  // ← surface feel      ← tune
      });
      octopodDecorGroup.add(model);
      model.traverse(n => { if (n.isMesh) _octopodClickTargets.push(n); }); // squeak raycasting
      octopodDecorGroup.position.set(OCTOPOD_DECOR_X, OCTOPOD_DECOR_Y, OCTOPOD_DECOR_Z);
      // Play first embedded animation clip if the GLB has one
      if (gltf.animations?.length) {
        _octopodDecorMixer = new THREE.AnimationMixer(model);
        _octopodDecorMixer.clipAction(gltf.animations[0]).play();
      }
      console.log('[octopodDecor] Octopod_optimized.glb loaded');
    },
    undefined,
    (err) => console.warn('[octopodDecor] Octopod_optimized.glb failed to load:', err)
  );
}

// ---- Emerald King animated character ----------------------------------------

// Sets position/rotation/scale on a king model to the canonical base transform
// so every animation GLB uses the same local-space origin inside emeraldKingGroup.
// Call on every load AND every animation switch to prevent GLB root offsets
// causing positional snaps when swapping between animation models.
function applyKingBaseTransform(model) {
  if (!model) return;
  model.position.set(0, 0, 0);
  model.rotation.set(0, KING_ROT_Y, 0);
  model.scale.setScalar(KING_SCALE);
  model.updateMatrixWorld(true);
}

// Called once when a king GLB finishes loading — brightens materials then
// normalises the root transform.  Brightness must NOT be applied on every
// animation switch (colour-boost would multiply-apply), so keep it here only.
function _initKingModel(model) {
  brightenGLBModel(model, { colorBoost: 1.15, emissiveIntensity: 0.22, roughness: 0.78 });
  applyKingBaseTransform(model);
}

function _setKingVisible(which) {
  if (_kingIdleModel)     _kingIdleModel.visible     = (which === 'idle');
  if (_kingWaveModel)     _kingWaveModel.visible     = (which === 'wave');
  if (_kingConfusedModel) _kingConfusedModel.visible = (which === 'confused');
  if (_kingChargedModel)  _kingChargedModel.visible  = (which === 'charged');
  if (_kingHappyModel)    _kingHappyModel.visible    = (which === 'happy');
  if (_kingFallingModel)  _kingFallingModel.visible  = (which === 'falling');
}

function playKingIdle() {
  if (!_kingIdleModel || !_kingIdleMixer || !_kingIdleClips.length) return;
  applyKingBaseTransform(_kingIdleModel);
  _setKingVisible('idle');
  _kingState = 'idle';
  const action = _kingIdleMixer.clipAction(_kingIdleClips[0]);
  action.reset();
  action.loop = THREE.LoopRepeat;
  action.play();
}

function playKingWaveIntro() {
  if (!_kingWaveModel || !_kingWaveMixer || !_kingWaveClips.length) return;
  playSfx('kingWave');
  applyKingBaseTransform(_kingWaveModel);
  _setKingVisible('wave');
  _kingState = 'wave';
  if (_kingIdleMixer) _kingIdleMixer.stopAllAction();

  const clip   = _kingWaveClips[0];
  const action = _kingWaveMixer.clipAction(clip);
  const gen    = _kingGeneration;

  action.reset();
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.timeScale = 1;
  action.play();

  // Fallback: if 'finished' never fires, switch to idle after clip duration + buffer.
  const fallback = setTimeout(() => {
    _kingWaveMixer.removeEventListener('finished', onWaveDone);
    if (_kingGeneration !== gen) return;
    playKingIdle();
  }, Math.ceil(clip.duration * 1000) + 500);

  function onWaveDone() {
    _kingWaveMixer.removeEventListener('finished', onWaveDone);
    clearTimeout(fallback);
    if (_kingGeneration !== gen) return;
    playKingIdle();
  }
  _kingWaveMixer.addEventListener('finished', onWaveDone);
}

function playKingConfusedScratch() {
  if (!_kingConfusedModel || !_kingConfusedMixer || !_kingConfusedClips.length) return;
  if (over || failAttackPlaying || victorySequencePlaying) return;
  if (_kingState === 'wave' || _kingState === 'confused') return;
  applyKingBaseTransform(_kingConfusedModel);
  _setKingVisible('confused');
  _kingState = 'confused';
  if (_kingIdleMixer) _kingIdleMixer.stopAllAction();
  const action = _kingConfusedMixer.clipAction(_kingConfusedClips[0]);
  action.reset();
  action.loop = THREE.LoopOnce;
  action.clampWhenFinished = true;
  action.play();
  const gen = _kingGeneration;
  _kingConfusedMixer.addEventListener('finished', function onConfusedFinished() {
    _kingConfusedMixer.removeEventListener('finished', onConfusedFinished);
    if (_kingGeneration !== gen) return;
    playKingIdle();
  });
}

function updateEmeraldKing(dt) {
  let activeModel = null;
  if (_kingState === 'idle'     && _kingIdleMixer)     { _kingIdleMixer.update(dt);     activeModel = _kingIdleModel; }
  if (_kingState === 'wave'     && _kingWaveMixer)     { _kingWaveMixer.update(dt);     activeModel = _kingWaveModel; }
  if (_kingState === 'confused' && _kingConfusedMixer) { _kingConfusedMixer.update(dt); activeModel = _kingConfusedModel; }
  if (_kingState === 'charged'  && _kingChargedMixer)  { _kingChargedMixer.update(dt);  activeModel = _kingChargedModel; }
  if (_kingState === 'happy'    && _kingHappyMixer)    { _kingHappyMixer.update(dt);    activeModel = _kingHappyModel; }
  if (_kingState === 'falling'  && _kingFallingMixer)  { _kingFallingMixer.update(dt);  activeModel = _kingFallingModel; }
  // Re-lock root position each frame to neutralise any root-motion drift from the clip
  if (activeModel) activeModel.position.set(0, 0, 0);
  // Gentle bob during idle; keep group still while one-shot clips play
  if (_kingState === 'idle') {
    const t = performance.now() * 0.001;
    emeraldKingGroup.position.y = KING_Y + Math.sin(t * KING_BOB_SPEED) * KING_BOB_AMOUNT;
  } else {
    emeraldKingGroup.position.y = KING_Y;
  }
}

function loadEmeraldKing() {
  emeraldKingGroup.position.set(KING_X, KING_Y, KING_Z);
  const loader = new GLTFLoader();
  const BASE = assetUrl('models/Meshy_AI_Emerald_Crowned_King_biped/');

  function _onOneLoaded() {
    _kingLoaded++;
    if (_kingLoaded < 3) return;
    // All three core models ready — brighten + normalise transforms, then start wave intro
    _initKingModel(_kingIdleModel);
    _initKingModel(_kingWaveModel);
    _initKingModel(_kingConfusedModel);
    _setKingVisible('none'); // hide all; wave intro will reveal wave model
    playKingWaveIntro();
  }

  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_Idle_3_withSkin.glb',
    (gltf) => {
      _kingIdleModel = gltf.scene;
      emeraldKingGroup.add(_kingIdleModel);
      _kingIdleMixer = new THREE.AnimationMixer(_kingIdleModel);
      _kingIdleClips = gltf.animations;
      console.log('[king] idle clips:', _kingIdleClips.map(c => c.name));
      _onOneLoaded();
    },
    undefined,
    (err) => console.warn('[king] Idle GLB failed to load:', err)
  );

  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_Wave_for_Help_2_withSkin.glb',
    (gltf) => {
      _kingWaveModel = gltf.scene;
      emeraldKingGroup.add(_kingWaveModel);
      _kingWaveMixer = new THREE.AnimationMixer(_kingWaveModel);
      _kingWaveClips = gltf.animations;
      console.log('[king] wave clips:', _kingWaveClips.map(c => c.name));
      _onOneLoaded();
    },
    undefined,
    (err) => console.warn('[king] Wave GLB failed to load:', err)
  );

  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_Confused_Scratch_withSkin.glb',
    (gltf) => {
      _kingConfusedModel = gltf.scene;
      emeraldKingGroup.add(_kingConfusedModel);
      _kingConfusedMixer = new THREE.AnimationMixer(_kingConfusedModel);
      _kingConfusedClips = gltf.animations;
      console.log('[king] confused clips:', _kingConfusedClips.map(c => c.name));
      _onOneLoaded();
    },
    undefined,
    (err) => console.warn('[king] Confused GLB failed to load:', err)
  );

  // Victory animations — loaded independently; not tied to _onOneLoaded counter.
  // The king intro plays as soon as idle/wave/confused finish (counter = 3).
  // Charged and Happy only need to be ready by the time the player wins.
  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_Charged_Spell_Cast_1_withSkin.glb',
    (gltf) => {
      _kingChargedModel = gltf.scene;
      _initKingModel(_kingChargedModel);
      _kingChargedModel.visible = false;
      emeraldKingGroup.add(_kingChargedModel);
      _kingChargedMixer = new THREE.AnimationMixer(_kingChargedModel);
      _kingChargedClips = gltf.animations;
      console.log('[king] charged clips:', _kingChargedClips.map(c => c.name));
    },
    undefined,
    (err) => console.warn('[king] Charged Spell GLB failed to load:', err)
  );

  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_happy_jump_m_withSkin.glb',
    (gltf) => {
      _kingHappyModel = gltf.scene;
      _initKingModel(_kingHappyModel);
      _kingHappyModel.visible = false;
      emeraldKingGroup.add(_kingHappyModel);
      _kingHappyMixer = new THREE.AnimationMixer(_kingHappyModel);
      _kingHappyClips = gltf.animations;
      console.log('[king] happy clips:', _kingHappyClips.map(c => c.name));
    },
    undefined,
    (err) => console.warn('[king] Happy Jump GLB failed to load:', err)
  );

  // Falling Down — only needed when the player loses; loaded independently.
  loader.load(
    BASE + 'Meshy_AI_Emerald_Crowned_King_biped_Animation_falling_down_withSkin.glb',
    (gltf) => {
      _kingFallingModel = gltf.scene;
      _initKingModel(_kingFallingModel);
      _kingFallingModel.visible = false;
      emeraldKingGroup.add(_kingFallingModel);
      _kingFallingMixer = new THREE.AnimationMixer(_kingFallingModel);
      _kingFallingClips = gltf.animations;
      console.log('[king] falling clips:', _kingFallingClips.map(c => c.name));
    },
    undefined,
    (err) => console.warn('[king] Falling Down GLB failed to load:', err)
  );
}

// ---- Emerald King victory sequence -----------------------------------------

// Plays a one-shot animation on the given king model/mixer/clips, resolves the
// returned Promise when the 'finished' event fires OR after a fallback timeout.
// Returns true if the animation played, false if assets were missing (so the
// caller can continue the sequence rather than hang).
function _playKingOnce(model, mixer, clips, state, fallbackMs) {
  return new Promise((resolve) => {
    if (!model || !mixer || !clips.length) { resolve(false); return; }
    applyKingBaseTransform(model);
    _setKingVisible(state);
    _kingState = state;
    if (_kingIdleMixer) _kingIdleMixer.stopAllAction();
    const action = mixer.clipAction(clips[0]);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    const gen = _kingGeneration;
    const timer = setTimeout(() => {
      mixer.removeEventListener('finished', onDone);
      resolve(true);
    }, fallbackMs);
    function onDone() {
      mixer.removeEventListener('finished', onDone);
      clearTimeout(timer);
      if (_kingGeneration !== gen) { resolve(false); return; }
      resolve(true);
    }
    mixer.addEventListener('finished', onDone);
  });
}

function playKingChargedSpell() {
  return _playKingOnce(_kingChargedModel, _kingChargedMixer, _kingChargedClips, 'charged', 3500);
}

function playKingHappyJump() {
  return _playKingOnce(_kingHappyModel, _kingHappyMixer, _kingHappyClips, 'happy', 2500);
}

// ---- Victory fish-swarm cinematic helpers -----------------------------------

// Glowing fish sprite used only for the victory swarm — larger than bg fish.
function createVictoryFishSprite(color) {
  const g   = new THREE.Group();
  const col = new THREE.Color(color);
  const mat = new THREE.MeshStandardMaterial({
    color: col, roughness: 0.25, metalness: 0.18,
    emissive: col, emissiveIntensity: 0.55,
  });
  // Larger body (0.18 radius vs 0.13 for background fish)
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.18, 9, 7), mat);
  body.scale.set(1.0, 0.60, 0.44);
  g.add(body);
  // Proportionally larger tail
  const tailGeo = new THREE.ConeGeometry(0.12, 0.24, 4);
  tailGeo.rotateZ(Math.PI / 2);
  const tail = new THREE.Mesh(tailGeo, mat);
  tail.position.x = -0.21;
  g.add(tail);
  // Eye — visible at cinematic distances
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.038, 5, 4), eyeMat);
  eye.position.set(0.14, 0.060, 0.12);
  g.add(eye);
  return g;
}

// Remove all swarm fish from scene and free their GPU resources.
function cleanupVictoryFishSwarm() {
  for (const f of _victorySwarmFish) {
    envGroup.remove(f);
    f.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
  }
  _victorySwarmFish.length = 0;
}

// Phase 1 — gradually spawn fish behind King over VICTORY_FISH_SPAWN_DURATION seconds.
// Each fish pops in with a scale-in effect; rush data is set upfront so the rush can
// read it immediately once this promise resolves.
async function spawnVictoryFishSwarm() {
  const swarmColors  = [0x00ffcc, 0xffee11, 0xff7722, 0xff44aa, 0x44eeff, 0xaaffcc, 0xbb88ff];
  const spawnCenterX = KING_X + VICTORY_FISH_SPAWN_OFFSET_X;
  const spawnCenterY = KING_Y + VICTORY_FISH_SPAWN_OFFSET_Y;
  const endX         = SHARK_X + VICTORY_SHARK_NOSE_OFFSET_X; // target shark nose/front
  const SCALE_IN_DUR = 0.14; // seconds per fish pop-in (easeOutBack gives a cute bounce)

  for (let i = 0; i < VICTORY_FISH_SWARM_COUNT; i++) {
    const sprite   = createVictoryFishSprite(swarmColors[i % swarmColors.length]);
    const spawnX   = spawnCenterX + (Math.random() - 0.5) * VICTORY_FISH_SPAWN_SPREAD_X;
    const yOff     = (Math.random() - 0.5) * VICTORY_FISH_SPAWN_SPREAD_Y;
    const startY   = spawnCenterY + yOff;
    const zPos     = 0.25 + Math.random() * 0.45; // in front of board tiles
    const targetSc = VICTORY_FISH_SWARM_MIN_SIZE
                   + Math.random() * (VICTORY_FISH_SWARM_MAX_SIZE - VICTORY_FISH_SWARM_MIN_SIZE);

    sprite.scale.setScalar(0);   // start invisible-small; scale-in tween will grow it
    sprite.rotation.y = 0;       // face right toward shark
    sprite.position.set(spawnX, startY, zPos);
    sprite.visible = false;

    // Store rush data so rushVictoryFishSwarmToShark() can read it after spawn
    sprite._rushStartX  = spawnX;
    sprite._rushStartY  = startY;
    sprite._rushEndX    = endX;
    sprite._rushEndY    = SHARK_Y + VICTORY_SHARK_NOSE_OFFSET_Y + yOff * 0.30;
    sprite._bobAmpl     = 0.15 + Math.random() * 0.28;
    sprite._bobFreq     = 5.5  + Math.random() * 4.0;
    sprite._bobOff      = Math.random() * Math.PI * 2;
    sprite._targetScale = targetSc;

    envGroup.add(sprite);
    _victorySwarmFish.push(sprite);

    // Stagger each fish's appearance evenly across VICTORY_FISH_SPAWN_DURATION
    const appearDelay = (i / VICTORY_FISH_SWARM_COUNT) * VICTORY_FISH_SPAWN_DURATION;
    (async () => {
      await delay(appearDelay);
      if (!victorySequencePlaying) return; // restart mid-spawn — bail silently
      sprite.visible = true;
      await tween(SCALE_IN_DUR, easeOutBack, (e) => sprite.scale.setScalar(targetSc * e));
      sprite.scale.setScalar(targetSc); // lock to exact final scale
    })();
  }

  // Resolve once the last fish has fully scaled in
  await delay(VICTORY_FISH_SPAWN_DURATION + SCALE_IN_DUR);
}

// Phase 2 — fish rush from King toward shark with fast easeInCubic.
// Returns a Promise that resolves when the last fish has arrived.
function rushVictoryFishSwarmToShark() {
  return new Promise((resolve) => {
    const MAX_STAGGER = 0.30; // tight stagger so rush feels like a single wave

    for (const sprite of _victorySwarmFish) {
      const spawnX  = sprite._rushStartX;
      const startY  = sprite._rushStartY;
      const endX    = sprite._rushEndX;
      const endY    = sprite._rushEndY;
      const bobAmpl = sprite._bobAmpl;
      const bobFreq = sprite._bobFreq;
      const bobOff  = sprite._bobOff;
      const stagger = Math.random() * MAX_STAGGER;

      (async () => {
        await delay(stagger);
        if (!victorySequencePlaying) return; // restart — bail silently
        await tween(VICTORY_FISH_RUSH_DURATION, easeInCubic, (e) => {
          sprite.position.x = spawnX + (endX - spawnX) * e;
          sprite.position.y = startY + (endY - startY) * e
                              + Math.sin(e * bobFreq + bobOff) * bobAmpl * (1 - e * 0.5);
        });
      })();
    }

    // Resolve when the last possible fish has arrived
    delay(VICTORY_FISH_RUSH_DURATION + MAX_STAGGER).then(resolve);
  });
}

// Impact bump + push: two-phase tween that drives the shark off the right edge.
async function pushSharkOffscreenRightWithFishSwarm() {
  victorySharkPushing = true;

  // ── Phase 1: impact jolt ─────────────────────────────────────────────────
  const fromX    = sharkGroup.position.x;
  const fromY    = sharkGroup.position.y;
  const fromRotZ = sharkGroup.rotation.z;
  const fromRotY = sharkGroup.rotation.y;

  await tween(VICTORY_SHARK_IMPACT_DURATION, easeOutQuad, (e) => {
    sharkGroup.position.x = fromX + VICTORY_SHARK_IMPACT_BUMP_X * e;
    sharkGroup.position.y = fromY + Math.sin(e * Math.PI) * 0.30; // bounce up on impact
    sharkGroup.rotation.z = fromRotZ - e * 0.20;                  // quick tilt on contact
  });

  // ── Phase 2: slide fully offscreen ───────────────────────────────────────
  const bumpX    = sharkGroup.position.x;
  const bumpY    = sharkGroup.position.y;
  const bumpRotZ = sharkGroup.rotation.z;
  const bumpRotY = sharkGroup.rotation.y;

  // Snapshot swarm positions right after impact
  const swarmSnap = _victorySwarmFish.map(f => ({ x: f.position.x, y: f.position.y }));

  await tween(VICTORY_SHARK_PUSH_DURATION, easeInQuad, (e) => {
    sharkGroup.position.x = bumpX + (VICTORY_SHARK_PUSH_END_X - bumpX) * e;
    sharkGroup.position.y = bumpY + Math.sin(e * Math.PI * 7) * 0.22;
    sharkGroup.rotation.z = bumpRotZ + e * 0.42;
    sharkGroup.rotation.y = bumpRotY - e * 0.52;

    // Swarm follows behind shark as it exits right
    for (let i = 0; i < _victorySwarmFish.length; i++) {
      const f  = _victorySwarmFish[i];
      const sx = swarmSnap[i].x;
      const sy = swarmSnap[i].y;
      f.position.x = sx + (VICTORY_SHARK_PUSH_END_X - sx) * e * 0.80;
      f.position.y = sy + Math.sin(e * Math.PI * 5 + i * 0.4) * 0.18;
    }
  });

  victorySharkPushing = false;
}

// ---- Victory sequence -------------------------------------------------------
async function playKingVictorySequence() {
  if (victorySequencePlaying) return;
  victorySequencePlaying = true;
  busy = true;
  over = true;
  updateShop();

  console.log('[VICTORY] charged spell + fish spawn');
  playSfx('kingCharge'); // plays once as the King starts the charged spell animation
  playKingChargedSpell(); // fire-and-forget; spell plays during hold

  await delay(VICTORY_FISH_CHARGE_DELAY); // let spell animation visually begin

  await spawnVictoryFishSwarm(); // fish gradually pop in behind King
  console.log('[VICTORY] fish hold start');

  await delay(VICTORY_FISH_HOLD_DURATION); // fish charge up behind King for ~1 s
  console.log('[VICTORY] fish rush start');

  await rushVictoryFishSwarmToShark(); // fish surge across the board
  console.log('[VICTORY] shark impact');

  // Impact + push — Happy Jump starts in parallel when push begins
  playSfx('kingLaugh');
  playKingHappyJump();
  console.log('[VICTORY] shark push start');

  await pushSharkOffscreenRightWithFishSwarm(); // jolt + slide offscreen

  cleanupVictoryFishSwarm();
  console.log('[VICTORY] level complete');

  particles.celebrate();
  setTimeout(() => particles.celebrate(0xbff7ff), 250);
  showOverlay("Level Complete!", `The shark was defeated with ${moves} moves to spare.`, true);
  busy = false;
}

// ---- Render loop ----------------------------------------------------------
let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min((now - last) / 1000, 0.05); last = now;
  updateTweens(now);
  particles.update(dt);
  updateEnvironment(dt, now);
  updateEmeraldKing(dt);
  updateBubblePosition();        // keep moves bubble on shark head
  updateKingBubblePosition();   // keep air bubble centred on king
  // Hint layered animation + auto-trigger timer
  if (_hintObjects.length > 0) {
    const tHint  = (now - _hintStartTime) * 0.001;
    const fadeIn = Math.min(tHint / 0.35, 1.0); // 0→1 over 350 ms
    for (const obj of _hintObjects) {
      const p     = tHint * HINT_PULSE_SPEED + obj.phase;
      const pulse = 0.5 + 0.5 * Math.sin(p);
      if (obj.role === 'glow') {
        obj.mesh.material.opacity = HINT_GLOW_OPACITY * fadeIn * (0.38 + 0.62 * pulse);
        obj.mesh.scale.setScalar(1.0 + HINT_TILE_SCALE_BOOST * pulse);
      } else if (obj.role === 'ring') {
        obj.mesh.material.opacity = 0.58 * fadeIn * (0.45 + 0.55 * Math.sin(p + 1.2));
        obj.mesh.rotation.z += 0.014; // slow clockwise spin
      } else if (obj.role === 'core') {
        obj.mesh.material.opacity = 0.52 * fadeIn * (0.50 + 0.50 * pulse);
        obj.mesh.scale.setScalar(1.0 + HINT_TILE_SCALE_BOOST * 0.55 * Math.sin(p + 0.5));
      } else if (obj.role === 'bubble') {
        const bt          = (tHint + obj.phase * 0.5) % 1.5;
        const upProgress  = bt / 1.5;
        obj.mesh.position.y = obj.baseY + upProgress * 0.55;
        obj.mesh.material.opacity = fadeIn * (upProgress < 0.6 ? upProgress / 0.6 : (1.0 - upProgress) / 0.4) * 0.60;
      } else if (obj.role === 'connector') {
        obj.mesh.material.opacity = HINT_CONNECTOR_OPACITY * fadeIn * (0.38 + 0.62 * Math.abs(Math.sin(p * 0.75)));
      }
    }
  }
  if (hintsEnabled && !busy && !over && !failAttackPlaying && !victorySequencePlaying && !_hintActive) {
    if (performance.now() - _hintLastMatchTime >= HINT_DELAY_MS) showOctopodHint();
  }
  renderer.render(scene, camera);
}

buildBoard();
buildEnvironment();
buildBoardFrame();
buildShark();
buildOctopodDecor();      // loads Octopod_optimized.glb async; decorative background character
loadEmeraldKing();        // loads 3 king GLBs async; wave intro plays when all ready

// ── Per-model local fill lights ───────────────────────────────────────────
// Children of the model groups → travel with them, can't reach the board.
//
//   Shark   x=9.5  → board right edge ≈ x=4.4  (gap ≥ 5.1 units)
//   Octopod x=6.6  → board right edge ≈ x=4.4  (gap ≥ 2.2 units — keep distance ≤ 2.5)
//   distance=2.5 → light is zero beyond 2.5 world-units from the lamp.
//
// Tune: intensity (brightness on model), distance (keep ≤ 2.5), position (local).
const _sharkFill = new THREE.PointLight(0xbbdeff, 2.2, 2.5);
_sharkFill.position.set(0, 0.5, 1.5);   // in front of + slightly above the shark
sharkGroup.add(_sharkFill);

const _octoFill = new THREE.PointLight(0xaaeeff, 2.0, 2.5);
_octoFill.position.set(0, 0.5, 1.5);    // in front of + slightly above the octopod
octopodDecorGroup.add(_octoFill);

const _kingFill = new THREE.PointLight(0xaaffcc, 2.0, 2.5); // emerald-tinted fill
_kingFill.position.set(0, 0.5, 1.5);    // in front of + slightly above the king
emeraldKingGroup.add(_kingFill);

// ── Octopod Hint Machine ─────────────────────────────────────────────────────
// After HINT_DELAY_MS of no successful match, or on H-key / octopod click,
// showOctopodHint() finds a valid swap and highlights both tiles with a gold
// pulsing plane. The hint never moves tiles — it is purely visual.
// ─────────────────────────────────────────────────────────────────────────────

function resetHintTimer() {
  _hintLastMatchTime = performance.now();
}

function clearOctopodHint() {
  if (_hintTimeout !== null) { clearTimeout(_hintTimeout); _hintTimeout = null; }
  for (const m of _hintMeshes) { m.scale.setScalar(1.0); boardGroup.remove(m); }
  _hintMeshes   = [];
  _hintObjects  = [];
  _hintActive   = false;
}

function findHintMove() {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (c + 1 < COLS) {
        swapCells(grid, r, c, r, c + 1);
        const ok = findMatches(grid).length > 0;
        swapCells(grid, r, c, r, c + 1); // always undo
        if (ok) return { a: { r, c }, b: { r, c: c + 1 } };
      }
      if (r + 1 < ROWS) {
        swapCells(grid, r, c, r + 1, c);
        const ok = findMatches(grid).length > 0;
        swapCells(grid, r + 1, c, r, c); // always undo
        if (ok) return { a: { r, c }, b: { r: r + 1, c } };
      }
    }
  }
  return null;
}

function showOctopodHint() {
  if (!hintsEnabled) return;
  if (busy || over || failAttackPlaying || victorySequencePlaying) return;
  clearOctopodHint();
  const move = findHintMove();
  if (!move) { console.warn('[Hint] no valid move found'); resetHintTimer(); return; }

  _hintActive    = true;
  _hintStartTime = performance.now();
  resetHintTimer();
  playSfx('squeak');
  _octopodBounceStart = performance.now() * 0.001;

  const posA = world(move.a.r, move.a.c);
  const posB = world(move.b.r, move.b.c);

  // Burst sparkle particles at both tiles on appear
  particles.burst(new THREE.Vector3(posA.x, posA.y, 0), 0x44eeff, 5);
  particles.burst(new THREE.Vector3(posB.x, posB.y, 0), 0x44eeff, 5);

  // Build layered effect per tile
  for (let i = 0; i < 2; i++) {
    const pos   = i === 0 ? posA : posB;
    const phase = i * Math.PI; // half-cycle offset so tiles pulse in alternation

    // Layer 1 — outer aqua glow circle (z=0.13, behind tile sprite)
    const glowMesh = new THREE.Mesh(
      new THREE.CircleGeometry(TILE_SPACING * 0.60, 32),
      new THREE.MeshBasicMaterial({ color: 0x00ddff, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide })
    );
    glowMesh.position.set(pos.x, pos.y, 0.13);
    boardGroup.add(glowMesh);
    _hintMeshes.push(glowMesh);
    _hintObjects.push({ mesh: glowMesh, role: 'glow', phase, baseY: pos.y });

    // Layer 2 — spinning cyan ring (z=0.16)
    const ringMesh = new THREE.Mesh(
      new THREE.RingGeometry(TILE_SPACING * 0.40, TILE_SPACING * 0.54, 32),
      new THREE.MeshBasicMaterial({ color: 0x44eeff, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide })
    );
    ringMesh.position.set(pos.x, pos.y, 0.16);
    boardGroup.add(ringMesh);
    _hintMeshes.push(ringMesh);
    _hintObjects.push({ mesh: ringMesh, role: 'ring', phase, baseY: pos.y });

    // Layer 3 — gold core square overlay (z=0.19, in front of tile)
    const coreMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(TILE_SPACING * 0.78, TILE_SPACING * 0.78),
      new THREE.MeshBasicMaterial({ color: 0xffe566, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide })
    );
    coreMesh.position.set(pos.x, pos.y, 0.19);
    boardGroup.add(coreMesh);
    _hintMeshes.push(coreMesh);
    _hintObjects.push({ mesh: coreMesh, role: 'core', phase, baseY: pos.y });

    // Layer 4 — two rising bubble circles per tile (z=0.21)
    for (let b = 0; b < 2; b++) {
      const bx = pos.x + (b === 0 ? -0.20 : 0.24);
      const by = pos.y - 0.18;
      const bubbleMesh = new THREE.Mesh(
        new THREE.CircleGeometry(0.055 + b * 0.03, 12),
        new THREE.MeshBasicMaterial({ color: 0xaaeeff, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide })
      );
      bubbleMesh.position.set(bx, by, 0.21);
      boardGroup.add(bubbleMesh);
      _hintMeshes.push(bubbleMesh);
      _hintObjects.push({ mesh: bubbleMesh, role: 'bubble', phase: b * 1.2 + i * 0.7, baseY: by, baseX: bx });
    }
  }

  // Layer 5 — thin connector line between the two tiles (z=0.12)
  {
    const dx    = posB.x - posA.x;
    const dy    = posB.y - posA.y;
    const dist  = Math.sqrt(dx * dx + dy * dy);
    const angle = Math.atan2(dy, dx);
    const connMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(dist * 0.70, TILE_SPACING * 0.07),
      new THREE.MeshBasicMaterial({ color: 0x00ccff, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide })
    );
    connMesh.position.set((posA.x + posB.x) * 0.5, (posA.y + posB.y) * 0.5, 0.12);
    connMesh.rotation.z = angle;
    boardGroup.add(connMesh);
    _hintMeshes.push(connMesh);
    _hintObjects.push({ mesh: connMesh, role: 'connector', phase: 0, baseY: (posA.y + posB.y) * 0.5 });
  }

  _hintTimeout = setTimeout(clearOctopodHint, HINT_DURATION_MS);
}

// ── Sound effects (SFX) ──────────────────────────────────────────────────────
// Preloads each file once; every playSfx() call clones the node so rapid-fire
// sounds (e.g. coin cascades) don't cut each other off.
// Missing files log a warning and are skipped — the game continues normally.
//
//   DEFAULT_SFX_VOLUME → default SFX volume 0..1  ← tune here
//   _sfxVolume         → live value, updated by SFX slider in the volume panel
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_SFX_VOLUME = 0.75; // ← default SFX volume  ← tune here
let _sfxVolume = DEFAULT_SFX_VOLUME; // mutable — updated by SFX slider

// Per-sound volume multipliers — applied on top of _sfxVolume.
// 1.0 = full volume (default); lower values quietly reduce specific sounds.
const SFX_VOLUME_MULTIPLIERS = {
  coin:          0.42,  // ← coin pickup is loud relative to others  ← tune
  bubblePop:     1.30,  // ← king bubble burst — was quiet, raised    ← tune
  kingOhNo:      1.50,  // ← king "oh no!" — raised for audibility    ← tune
  tilesBreaking: 0.60,  // ← shark tile destruction (throttled)       ← tune
  kingCharge:    0.75,  // ← king charged spell cast                  ← tune
  invalidMove:   0.75,  // ← mismatch / no-match swap-back            ← tune
};

const SFX_MAP = {
  coin:       assetUrl('audio/SFX/Cartoony%20Coin%20Collecting%20Sfx,%20Bright%20Shiny%20Coin%20Pickup,%20Soft%20Bubbly%20Pop,%20Tiny....mp3'),
  fish:       assetUrl('audio/SFX/Cute%20Cartoony%20Fish%20Collect%20Sfx,%20Soft%20Bubbly%20Pop,%20Tiny%20Splash,%20Playful%20Watery%20....mp3'),
  diamond:    assetUrl('audio/SFX/Cartoony%20Diamond%20Collect%20Sfx,%20Bright%20Crystal%20Sparkle,%20Shiny%20Magical%20Pling,%20So....mp3'),
  matchA:     assetUrl('audio/SFX/Short%20Cartoon%20Match-3%20Pop%20Sfx,%20Bubbly%20Underwater%20Pop,%20Light%20Sparkle%20Chime,%20Cu....mp3'),
  matchB:     assetUrl('audio/SFX/Short%20Cartoon%20Match-3%20Pop%20Sfx,%20Bubbly%20Underwater%20Pop,%20Light%20Sparkle%20Chime,%20Cu...%20(1).mp3'),
  sharkLaugh: assetUrl('audio/SFX/Cartoony%20Shark%20Laugh%20Sfx,%20Evil%20But%20Funny%20Underwater%20Shark%20Character%20Laughing%20....mp3'),
  sharkDash:  assetUrl('audio/SFX/Cartoon%20Shark%20Dash%20Attack%20Sfx,%20Fast%20Underwater%20Whoosh,%20Powerful%20Water%20Rush,%20S....mp3'),
  sharkBite:  assetUrl('audio/SFX/Cartoon%20Shark%20Bite%20Game%20Over%20Sfx,%20Funny%20Chomp,%20Bubbly%20Impact,%20Soft%20Splash%20Pop....mp3'),
  kingWave:   assetUrl('audio/SFX/Short%20Cartoon%20Hand%20Wave%20Sound%20Effect,%20Soft%20Fabric%20Swish,%20Cute%20Friendly%20Whoosh....mp3'),
  kingLaugh:  assetUrl('audio/SFX/Clean%20Cartoony%20Victory%20Laugh%20Sfx,%20Old%20Friendly%20Sea%20King%20Character,%20Short%20Chee....mp3'),
  squeak:     assetUrl('audio/SFX/Cute%20Cartoony%20Squeak%20Sfx,%20Tiny%20Soft%20Squeaky%20Pop,%20Playful%20Rubbery%20Sound,%20Adora....mp3'),
  luckyWave:  assetUrl('audio/SFX/Cute%20Cartoon%20Lucky%20Wave%20Sfx,%20Fast%20Underwater%20Wave%20Rush,%20Watery%20Sweep%20Across%20O....mp3'),
  bomb:         assetUrl('audio/SFX/Powerful%20But%20Cute%20Cartoon%20Bomb%20Blast%20Sfx,%20Underwater%20Bubble%20Explosion,%203x3%20Ma....mp3'),
  bubblePop:    assetUrl('audio/SFX/Satisfying%20Bubble%20Pop%20Sfx,%20Cute%20Cartoon%20Water%20Bubble%20Burst,%20Soft%20Pop%20With%20Tin....mp3'),
  kingOhNo:     assetUrl('audio/SFX/Cartoony%20Ocean%20King%20oh%20No%20Sfx,%20Old%20Friendly%20King%20Character%20Saying%20oh%20No.mp3'),
  invalidMove:  assetUrl('audio/SFX/Cute%20Cartoony%20Invalid%20Move%20Sfx,%20Soft%20Rubbery%20Bonk,%20Tiny%20Bubble%20Wobble,%20Gentle....mp3'),
  tilesBreaking:assetUrl('audio/SFX/Cartoony%20Tile%20Crushing%20Sfx,%20Chunky%20Puzzle%20Tiles%20Breaking%20Apart,%20Soft%20Crack%20An....mp3'),
  kingCharge:   assetUrl('audio/SFX/Cute%20Cartoon%20King%20Charging%20A%20Special%20Attack%20Sfx,%20Rising%20Magical%20Energy,%20Bubbl....mp3'),
};

// Preload once at module init
const _sfxBank = {};
for (const [key, path] of Object.entries(SFX_MAP)) {
  const audio = new Audio(path);
  audio.preload = 'auto';
  _sfxBank[key] = audio;
  console.log('[SFX] loaded', key, path);
}

// Hoisted function declarations — available everywhere in module scope
function playSfx(key) {
  const src = _sfxBank[key];
  if (!src) { console.warn('[SFX] missing or failed:', key); return; }
  const inst = src.cloneNode();
  inst.volume = Math.min(1.0, _sfxVolume * (SFX_VOLUME_MULTIPLIERS[key] ?? 1.0));
  inst.play().catch(e => console.warn('[SFX] play failed:', key, e));
}

function playMatchSfxRotating() {
  playSfx(_matchSfxIndex % 2 === 0 ? 'matchA' : 'matchB');
  _matchSfxIndex++;
}

function _playTilesBreakingSfxThrottled() {
  const now = performance.now();
  if (now - _lastTilesBreakingSfxTime < TILES_BREAKING_SFX_COOLDOWN_MS) return;
  _lastTilesBreakingSfxTime = now;
  playSfx('tilesBreaking');
}

// ── Boosted bubble-pop via Web Audio GainNode ─────────────────────────────────
// HTML Audio volume is capped at 1.0, so a GainNode (which can go above 1.0)
// is the only way to make a specific sound genuinely louder than the slider max.
// Used exclusively for the King's bubble burst — all other SFX use playSfx().
//
//   BUBBLE_POP_BOOST_GAIN → amplitude multiplier on top of _sfxVolume  ← tune
//   e.g. _sfxVolume=0.75 × gain=8 = 6× amplitude ≈ +15.6 dB
// ─────────────────────────────────────────────────────────────────────────────
const BUBBLE_POP_BOOST_GAIN = 8; // ← Web Audio gain for bubble pop ← tune
let _audioCtx = null; // lazy — created on first use after user interaction

function _getAudioCtx() {
  if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return _audioCtx;
}

function playBubblePopBoosted() {
  const src = _sfxBank['bubblePop'];
  if (!src) { console.warn('[SFX] bubblePop not in bank'); return; }
  try {
    const ctx    = _getAudioCtx();
    const inst   = src.cloneNode();
    const source = ctx.createMediaElementSource(inst);
    const gain   = ctx.createGain();
    gain.gain.value = _sfxVolume * BUBBLE_POP_BOOST_GAIN; // respects SFX Volume slider
    source.connect(gain);
    gain.connect(ctx.destination);
    inst.play().catch(e => console.warn('[SFX] bubblePop boosted play failed:', e));
  } catch (e) {
    console.warn('[SFX] Web Audio boost failed, falling back to normal playSfx:', e);
    playSfx('bubblePop'); // graceful fallback
  }
}

const _sfxRaycaster = new THREE.Raycaster();
function _checkOctopodClick(ev) {
  if (_octopodClickTargets.length === 0) return false;
  const rect = canvas.getBoundingClientRect();
  const nx =  ((ev.clientX - rect.left) / rect.width)  * 2 - 1;
  const ny = -((ev.clientY - rect.top)  / rect.height) * 2 + 1;
  _sfxRaycaster.setFromCamera({ x: nx, y: ny }, camera);
  return _sfxRaycaster.intersectObjects(_octopodClickTargets, false).length > 0;
}

// ── Background music playlist ─────────────────────────────────────────────────
// Two tracks alternate forever. Attempts autoplay immediately on load; falls
// back to first user interaction if the browser blocks it. Restarts, win/lose
// screens, and board resets do not interrupt playback.
//
//   MUSIC_TRACKS  → ordered playlist; wraps back to index 0 after the last
//   MUSIC_VOLUME  → default volume 0..1  ← tune here
// ─────────────────────────────────────────────────────────────────────────────
const MUSIC_TRACKS = [
  assetUrl('audio/music/Ukulele%20Saltwater.mp3'),
  assetUrl('audio/music/Ukulele%20Saltwaterv2.mp3'),
];
// Future SFX base path: /audio/SFX/  (public/audio/SFX/ — folder exists, files TBD)
const MUSIC_VOLUME = 0.45; // ← default volume ← tune here

let _musicIndex   = 0;
let _currentTrack = null;
let _musicStarted = false;
let _musicVolume  = MUSIC_VOLUME; // mutable — updated by volume slider

function _playMusicTrack(index) {
  _musicIndex = ((index % MUSIC_TRACKS.length) + MUSIC_TRACKS.length) % MUSIC_TRACKS.length;

  if (_currentTrack) {
    _currentTrack.pause();
    _currentTrack.src = ''; // release old resource
  }

  const audio = new Audio(MUSIC_TRACKS[_musicIndex]);
  audio.volume = _musicVolume; // use current slider volume, not the static default
  audio.loop   = false;
  _currentTrack = audio;

  audio.addEventListener('ended', () => {
    _playMusicTrack(_musicIndex + 1);
  });

  audio.play().catch((err) => {
    console.warn('[Music] playback blocked or failed:', err);
    // Reset flag so the next user interaction can retry
    _musicStarted = false;
    _currentTrack = null;
  });
}

function _startBackgroundMusic() {
  if (_musicStarted) return;
  _musicStarted = true;
  _playMusicTrack(0);
}

// Try immediate autoplay; if browser blocks it the catch resets _musicStarted
// so the { once: true } fallback listeners below can retry on first interaction.
_startBackgroundMusic();
window.addEventListener('pointerdown', _startBackgroundMusic, { once: true });
window.addEventListener('keydown',     _startBackgroundMusic, { once: true });

// Volume control — toggle button opens/closes panel with Music + SFX sliders
const _musicSlider   = document.getElementById('music-volume');
const _sfxSliderEl   = document.getElementById('sfx-volume');
const _volumeToggle  = document.getElementById('volume-toggle');
const _volumeControl = document.getElementById('volume-control');

function _updateVolumeIcon() {
  if (!_volumeToggle) return;
  _volumeToggle.textContent = (_musicVolume === 0 && _sfxVolume === 0) ? '🔇' : '🔊';
}

// Restore saved volumes from localStorage on load
{
  const savedMusic = localStorage.getItem('fishOfFortuneMusicVolume');
  const savedSfx   = localStorage.getItem('fishOfFortuneSfxVolume');
  if (savedMusic !== null) {
    _musicVolume = parseFloat(savedMusic);
    if (_currentTrack) _currentTrack.volume = _musicVolume;
    if (_musicSlider) _musicSlider.value = _musicVolume;
  }
  if (savedSfx !== null) {
    _sfxVolume = parseFloat(savedSfx);
    if (_sfxSliderEl) _sfxSliderEl.value = _sfxVolume;
  }
  _updateVolumeIcon();
}

if (_musicSlider) {
  _musicSlider.value = _musicVolume;
  _musicSlider.addEventListener('input', () => {
    _musicVolume = parseFloat(_musicSlider.value);
    if (_currentTrack) _currentTrack.volume = _musicVolume;
    localStorage.setItem('fishOfFortuneMusicVolume', _musicVolume);
    _updateVolumeIcon();
  });
}

if (_sfxSliderEl) {
  _sfxSliderEl.value = _sfxVolume;
  _sfxSliderEl.addEventListener('input', () => {
    _sfxVolume = parseFloat(_sfxSliderEl.value);
    localStorage.setItem('fishOfFortuneSfxVolume', _sfxVolume);
    _updateVolumeIcon();
  });
}

if (_volumeToggle && _volumeControl) {
  _volumeToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    playSfx('squeak');
    _volumeControl.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (!_volumeControl.contains(e.target)) {
      _volumeControl.classList.remove('open');
    }
  });
}

// Hint toggle — #hint-toggle button enables/disables the full hint feature
const _hintToggleEl = document.getElementById('hint-toggle');

// Restore saved hint preference from localStorage
{
  const savedHints = localStorage.getItem('fishOfFortuneHintsEnabled');
  if (savedHints !== null) {
    hintsEnabled = savedHints !== 'false';
    if (!hintsEnabled && _hintToggleEl) {
      _hintToggleEl.classList.add('hints-off');
      _hintToggleEl.title = 'Hints Off';
    }
  }
}

if (_hintToggleEl) {
  _hintToggleEl.addEventListener('click', () => {
    playSfx('squeak');
    hintsEnabled = !hintsEnabled;
    if (hintsEnabled) {
      _hintToggleEl.classList.remove('hints-off');
      _hintToggleEl.title = 'Hints On';
      resetHintTimer(); // restart idle timer so 20-s clock is fresh
    } else {
      _hintToggleEl.classList.add('hints-off');
      _hintToggleEl.title = 'Hints Off';
      clearOctopodHint(); // remove any currently visible hint overlay
    }
    localStorage.setItem('fishOfFortuneHintsEnabled', hintsEnabled);
  });
}

// Debug helper — type window.testOhNoSfx() in the browser console to test the sound
console.log('[SFX] kingOhNo path:', SFX_MAP.kingOhNo);
window.testOhNoSfx = () => {
  console.log('[SFX] playing kingOhNo');
  playSfx('kingOhNo');
};

requestAnimationFrame(loop);
