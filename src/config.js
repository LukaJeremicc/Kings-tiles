// config.js (Fish of Fortune version)
// ---------------------------------------------------------------------------
// SAME tuned gameplay + feel values as the primitive version — only the theme
// differs. Keeping these identical means both builds play exactly the same.
// ---------------------------------------------------------------------------

export const ROWS = 8;
export const COLS = 8;
export const TYPES = 6;
export const NORMAL_TYPES = 6; // random refill only spawns 0..NORMAL_TYPES-1

// Type 0 = FISH and type 1 = COIN are the goal tiles.
export const FISH = 0;
export const COIN = 1;
export const STARFISH = 4;
export const GEM = 5;

// Special tile — never spawned randomly, only created by 4+ starfish matches.
export const STAR_BOMB_3X3 = 6;

// Treasure Charge meter: filled by green gem matches, triggers Lucky Wave at max.
export const TREASURE_CHARGE_MAX = 3;

// Spendable coin wallet — fills when coin tiles are destroyed, spent in the shop.
export const MAX_SPENDABLE_COINS = 15;
export const SHOP_MOVE_COST  = 5;
export const SHOP_BOMB_COST  = 10;
export const SHOP_WAVE_COST  = 15;

// Sea / fortune themed symbol names, indexed by tile type.
export const SYMBOLS = [
  "fish", "coin", "pearl", "shell", "starfish", "gem",
  "starBomb3x3",
];

export const START_MOVES = 20;
export const GOAL_FISH = 18;
export const GOAL_COIN = 12;

export const TILE_SPACING = 1.1;

export const CAMERA_POS = [0, 0, 13];
export const CAMERA_FOV = 50;

export const SWAP_DURATION = 0.15;
export const FALL_DURATION = 0.22;
export const POP_DURATION = 0.15;
export const CASCADE_DELAY = 0.12;

// Palette (gold + turquoise).
export const COL_TURQUOISE = 0x1fb6b6;
export const COL_TURQUOISE_DEEP = 0x0e7c8a;
export const COL_GOLD = 0xffd34e;
