// logic.js
// ---------------------------------------------------------------------------
// Pure, renderer-agnostic match-3 rules. No Three.js in here.
// The grid is a 2D array: grid[row][col] -> tile type id (0..TYPES-1) or null.
// Row 0 is the TOP row. Tiles fall toward higher row indices (gravity = +row).
// This same file is shared (copied) between both versions so the rules match.
// ---------------------------------------------------------------------------

import { ROWS, COLS, NORMAL_TYPES, STAR_BOMB_3X3 } from "./config.js";

// Small seedable RNG so a board can be reproduced if needed. Mulberry32.
export function makeRng(seed = (Math.random() * 1e9) | 0) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Only spawns normal tile types — bombs are never part of random refill.
const randType = (rng) => Math.floor(rng() * NORMAL_TYPES);

// Build a fresh board that has NO matches already on screen and at least one
// possible move available to the player.
export function makeGrid(rng) {
  let grid;
  do {
    grid = [];
    for (let r = 0; r < ROWS; r++) {
      const row = [];
      for (let c = 0; c < COLS; c++) row.push(randType(rng));
      grid.push(row);
    }
    // Re-roll any cell that completes a starting match until the board is clean.
    let guard = 0;
    let matches = findMatches(grid);
    while (matches.length && guard++ < 5000) {
      for (const [r, c] of matches) grid[r][c] = randType(rng);
      matches = findMatches(grid);
    }
  } while (!hasAnyMove(grid));
  return grid;
}

// Return a de-duplicated list of [row, col] cells that are part of any
// horizontal or vertical run of 3+ identical tiles.
export function findMatches(grid) {
  const hit = new Set();

  // Horizontal runs
  for (let r = 0; r < ROWS; r++) {
    let runStart = 0;
    for (let c = 1; c <= COLS; c++) {
      const same =
        c < COLS && grid[r][c] !== null && grid[r][c] === grid[r][runStart];
      if (!same) {
        if (c - runStart >= 3) for (let k = runStart; k < c; k++) hit.add(r * COLS + k);
        runStart = c;
      }
    }
  }
  // Vertical runs
  for (let c = 0; c < COLS; c++) {
    let runStart = 0;
    for (let r = 1; r <= ROWS; r++) {
      const same =
        r < ROWS && grid[r][c] !== null && grid[r][c] === grid[runStart][c];
      if (!same) {
        if (r - runStart >= 3) for (let k = runStart; k < r; k++) hit.add(k * COLS + c);
        runStart = r;
      }
    }
  }

  return [...hit].map((idx) => [Math.floor(idx / COLS), idx % COLS]);
}

export function isAdjacent(r1, c1, r2, c2) {
  return Math.abs(r1 - r2) + Math.abs(c1 - c2) === 1;
}

// Does swapping these two cells produce at least one match? (non-destructive)
export function wouldMatch(grid, r1, c1, r2, c2) {
  swapCells(grid, r1, c1, r2, c2);
  const matched = findMatches(grid).some(
    ([r, c]) => (r === r1 && c === c1) || (r === r2 && c === c2)
  );
  swapCells(grid, r1, c1, r2, c2); // swap back, board unchanged
  return matched;
}

export function swapCells(grid, r1, c1, r2, c2) {
  const t = grid[r1][c1];
  grid[r1][c1] = grid[r2][c2];
  grid[r2][c2] = t;
}

// Is there ANY legal swap left on the board?
export function hasAnyMove(grid) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (c + 1 < COLS && wouldMatch(grid, r, c, r, c + 1)) return true;
      if (r + 1 < ROWS && wouldMatch(grid, r, c, r + 1, c)) return true;
    }
  }
  return false;
}

// Pull existing tiles down into empty (null) cells. Mutates the grid and
// returns the list of moves so the renderer can animate the same shifts.
// Each move: { col, fromRow, toRow }.
export function applyGravity(grid) {
  const moves = [];
  for (let c = 0; c < COLS; c++) {
    let writeRow = ROWS - 1;
    for (let r = ROWS - 1; r >= 0; r--) {
      if (grid[r][c] !== null) {
        if (r !== writeRow) {
          grid[writeRow][c] = grid[r][c];
          grid[r][c] = null;
          moves.push({ col: c, fromRow: r, toRow: writeRow });
        }
        writeRow--;
      }
    }
  }
  return moves;
}

// Fill the now-empty top cells with fresh random tiles. Mutates the grid and
// returns spawn descriptors so the renderer can drop new tiles in from above.
// stackIndex tells the renderer how high above the board to start the tile so
// a falling column reads naturally (top-most cell starts highest).
export function refill(grid, rng) {
  const spawns = [];
  for (let c = 0; c < COLS; c++) {
    let empties = 0;
    for (let r = 0; r < ROWS; r++) {
      if (grid[r][c] === null) empties++;
      else break; // gravity guarantees empties are contiguous at the top
    }
    for (let r = 0; r < empties; r++) {
      const type = randType(rng);
      grid[r][c] = type;
      spawns.push({ col: c, row: r, type, stackIndex: empties - 1 - r });
    }
  }
  return spawns;
}

// ---- Special tile helpers --------------------------------------------------

export function isBomb(type) {
  return type === STAR_BOMB_3X3;
}

// ---- Match-run detection ---------------------------------------------------
// Returns an array of run objects: { type, cells[[r,c],...], length, orientation }
// Bombs and nulls are excluded from runs.
export function findMatchRuns(grid) {
  const runs = [];
  // Horizontal
  for (let r = 0; r < ROWS; r++) {
    let s = 0;
    for (let c = 1; c <= COLS; c++) {
      const same = c < COLS && grid[r][c] !== null && !isBomb(grid[r][c])
        && grid[r][c] === grid[r][s];
      if (!same) {
        if (c - s >= 3 && grid[r][s] !== null && !isBomb(grid[r][s])) {
          const cells = [];
          for (let k = s; k < c; k++) cells.push([r, k]);
          runs.push({ type: grid[r][s], cells, length: c - s, orientation: 'h' });
        }
        s = c;
      }
    }
  }
  // Vertical
  for (let c = 0; c < COLS; c++) {
    let s = 0;
    for (let r = 1; r <= ROWS; r++) {
      const same = r < ROWS && grid[r][c] !== null && !isBomb(grid[r][c])
        && grid[r][c] === grid[s][c];
      if (!same) {
        if (r - s >= 3 && grid[s][c] !== null && !isBomb(grid[s][c])) {
          const cells = [];
          for (let k = s; k < r; k++) cells.push([k, c]);
          runs.push({ type: grid[s][c], cells, length: r - s, orientation: 'v' });
        }
        s = r;
      }
    }
  }
  return runs;
}
