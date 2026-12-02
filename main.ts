// Nonogram solver: exact line propagation (placement automaton), probing,
// and depth-first search. Written fresh in this session from the published
// rules: puzzle.txt holds "<width> <height>", then the row clues top to
// bottom, then the column clues left to right; a clue is its block lengths
// separated by spaces, or "0" for an empty line. Answers are written to
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt, one line a row, '#' filled and '.'
// empty, a newline after each line.
//
// Deterministic: every budget is counted in work units (line solves and
// search nodes), never in wall time, so two runs on the same input write
// the same bytes. Puzzles are taken smallest-first and share one set-wide
// work ledger, with a reserve held back per puzzle still to come, so the
// big grids cannot starve the small ones. Every puzzle gets a format-valid
// answer written, solved or not, so the entry always passes in format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const U = 0;
const F = 1;
const E = 2;

// ---------------------------------------------------------------------------
// One line solved exactly.
//
// States of the placement automaton for a clue of k blocks:
//   gap j (0..k): blocks 0..j-1 are placed and the previous cell is empty
//     (j = 0 is the start, before any block).
//   run (j, r): inside block j with r of its cells filled so far (1..clue[j]).
// A forward pass finds the states reachable under the line's known cells, a
// backward pass finds the states from which the line can still be completed,
// and a cell is then filled in every completion, empty in every completion,
// free, or impossible (no completion at all: a contradiction).
// ---------------------------------------------------------------------------
function solveLine(cells, clue, out, work, cap) {
  const L = cells.length;
  const k = clue.length;
  if (work.n >= cap) return 'budget';
  work.n++;
  // State ids: gap j = j; run (j, r) = (k + 1) + prefix[j] + (r - 1).
  const prefix = new Array(k + 1).fill(0);
  for (let j = 0; j < k; j++) prefix[j + 1] = prefix[j] + clue[j];
  const S = k + 1 + prefix[k];
  const nextF = new Int32Array(S).fill(-1);
  const nextE = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    nextE[j] = j;
    if (j < k) nextF[j] = k + 1 + prefix[j];
  }
  for (let j = 0; j < k; j++) {
    for (let r = 1; r <= clue[j]; r++) {
      const s = k + 1 + prefix[j] + (r - 1);
      if (r < clue[j]) nextF[s] = s + 1;
      else nextE[s] = j + 1;
    }
  }
  const fwd = new Uint8Array((L + 1) * S);
  const bwd = new Uint8Array((L + 1) * S);
  fwd[0] = 1;
  for (let i = 0; i < L; i++) {
    const c = cells[i];
    for (let s = 0; s < S; s++) {
      if (!fwd[i * S + s]) continue;
      if (c !== E) {
        const n = nextF[s];
        if (n >= 0) fwd[(i + 1) * S + n] = 1;
      }
      if (c !== F) {
        const n = nextE[s];
        if (n >= 0) fwd[(i + 1) * S + n] = 1;
      }
    }
  }
  // Accepting states at the end: gap k, or the last block ending flush.
  bwd[L * S + k] = 1;
  if (k > 0) bwd[L * S + (k + prefix[k])] = 1;
  for (let i = L - 1; i >= 0; i--) {
    const c = cells[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (c !== E) {
        const n = nextF[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) ok = true;
      }
      if (!ok && c !== F) {
        const n = nextE[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) ok = true;
      }
      bwd[i * S + s] = ok ? 1 : 0;
    }
  }
  if (!bwd[0]) return 'contra';
  for (let i = 0; i < L; i++) {
    const c = cells[i];
    let canF = false;
    let canE = false;
    for (let s = 0; s < S; s++) {
      if (!fwd[i * S + s] || !bwd[i * S + s]) continue;
      if (!canF && c !== E) {
        const n = nextF[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) canF = true;
      }
      if (!canE && c !== F) {
        const n = nextE[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) canE = true;
      }
      if (canF && canE) break;
    }
    if (!canF && !canE) return 'contra';
    out[i] = canF && canE ? U : canF ? F : E;
  }
  return 'ok';
}

// ---------------------------------------------------------------------------
// Whole-puzzle propagation to a fixed point. Returns 'solved' | 'stuck' |
// 'contra' | 'budget'. grid is changed in place. seedRow/seedCol, when
// given, start with only that row and column dirty: a trial copy where one
// cell changed from a grid already at a fixed point, so the trial costs a
// handful of line solves instead of a full pass. Without them every line
// starts dirty (the first propagation of a fresh grid).
// ---------------------------------------------------------------------------
function propagate(pz, grid, work, cap, seedRow, seedCol) {
  const W = pz.width;
  const H = pz.height;
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  const rowDirty = new Uint8Array(H);
  const colDirty = new Uint8Array(W);
  if (seedRow === undefined) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    rowDirty[seedRow] = 1;
    colDirty[seedCol] = 1;
  }
  for (;;) {
    let any = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      any = true;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === U) unknown++;
      }
      if (unknown === 0) continue;
      const st = solveLine(rowBuf.subarray(0, W), pz.rows[y], rowOut.subarray(0, W), work, cap);
      if (st === 'contra') return 'contra';
      if (st === 'budget') return 'budget';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      any = true;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === U) unknown++;
      }
      if (unknown === 0) continue;
      const st = solveLine(colBuf.subarray(0, H), pz.cols[x], colOut.subarray(0, H), work, cap);
      if (st === 'contra') return 'contra';
      if (st === 'budget') return 'budget';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
        }
      }
    }
    if (!any) break;
    let stillUnknown = false;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === U) { stillUnknown = true; break; }
    }
    if (!stillUnknown) return 'solved';
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === U) return 'stuck';
  }
  return 'solved';
}

function countUnknown(grid) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === U) n++;
  return n;
}

// The most constrained unknown cell: the first unknown of the row or column
// with the fewest unknowns (rows first, then columns, lowest index first).
// Branching and probing there is where a single choice forces the most.
// skip is an optional Set of cell indexes to ignore (probing's tried cells).
function pickCell(grid, pz, skip) {
  const W = pz.width;
  const H = pz.height;
  let best = -1;
  let bestUnknown = Infinity;
  for (let y = 0; y < H; y++) {
    let unk = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (grid[i] === U && !(skip && skip.has(i))) {
        unk++;
        if (first < 0) first = i;
      }
    }
    if (unk > 0 && unk < bestUnknown) {
      bestUnknown = unk;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (grid[i] === U && !(skip && skip.has(i))) {
        unk++;
        if (first < 0) first = i;
      }
    }
    if (unk > 0 && unk < bestUnknown) {
      bestUnknown = unk;
      best = first;
    }
  }
  return best;
}

// Probing: try each unknown cell both ways; a contradiction one way proves
// the other. Stronger than that: if both trials agree on a cell — both
// cascades set it the same way — that cell is forced no matter which value
// the probed cell takes, so it is merged into the grid. Returns 'solved' |
// 'stuck' | 'contra' | 'budget'. Sweeps every unknown cell until a full
// sweep deduces nothing, bounded by the work cap; each trial is a seeded
// propagation (only the probed cell's row and column start dirty), so a
// sweep costs a few line solves per cell instead of a full pass per trial.
function probe(pz, grid, work, cap) {
  const st0 = propagate(pz, grid, work, cap);
  if (st0 !== 'stuck') return st0;
  const W = pz.width;
  for (let sweep = 0; sweep < 5; sweep++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== U) continue;
      if (work.n >= cap) return 'stuck';
      const y = (cell / W) | 0;
      const x = cell % W;
      const gA = grid.slice();
      gA[cell] = F;
      const sA = propagate(pz, gA, work, cap, y, x);
      if (sA === 'solved') { grid.set(gA); return 'solved'; }
      if (sA === 'budget') return 'budget';
      const gB = grid.slice();
      gB[cell] = E;
      const sB = propagate(pz, gB, work, cap, y, x);
      if (sB === 'solved' && sA === 'contra') { grid.set(gB); return 'solved'; }
      if (sB === 'budget') return 'budget';
      if (sA === 'contra' && sB === 'contra') return 'contra';
      if (sA === 'contra') { grid.set(gB); moved = true; }
      else if (sB === 'contra') { grid.set(gA); moved = true; }
      else {
        let merged = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === U && gA[i] !== U && gA[i] === gB[i]) {
            grid[i] = gA[i];
            merged = true;
          }
        }
        if (merged) {
          moved = true;
          const st2 = propagate(pz, grid, work, cap);
          if (st2 !== 'stuck') return st2;
        }
      }
    }
    if (!moved) break;
  }
  return 'stuck';
}

// Count a line's completions, capped at cap. Same placement automaton as
// solveLine, but counting paths instead of intersecting them. A count of 0
// means the line is contradictory; a count of 1 means its placement is
// forced (propagation would already have found it).
function lineCompletionCount(cells, clue, cap) {
  const L = cells.length;
  const k = clue.length;
  const prefix = new Array(k + 1).fill(0);
  for (let j = 0; j < k; j++) prefix[j + 1] = prefix[j] + clue[j];
  const S = k + 1 + prefix[k];
  const nextF = new Int32Array(S).fill(-1);
  const nextE = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    nextE[j] = j;
    if (j < k) nextF[j] = k + 1 + prefix[j];
  }
  for (let j = 0; j < k; j++) {
    for (let r = 1; r <= clue[j]; r++) {
      const s = k + 1 + prefix[j] + (r - 1);
      if (r < clue[j]) nextF[s] = s + 1;
      else nextE[s] = j + 1;
    }
  }
  let cur = new Array(S).fill(0);
  cur[0] = 1;
  for (let i = 0; i < L; i++) {
    const c = cells[i];
    const nxt = new Array(S).fill(0);
    for (let s = 0; s < S; s++) {
      if (!cur[s]) continue;
      if (c !== E) {
        const n = nextF[s];
        if (n >= 0) nxt[n] = Math.min(cap, nxt[n] + cur[s]);
      }
      if (c !== F) {
        const n = nextE[s];
        if (n >= 0) nxt[n] = Math.min(cap, nxt[n] + cur[s]);
      }
    }
    cur = nxt;
  }
  let total = cur[k];
  if (k > 0) total = Math.min(cap, total + cur[k + prefix[k]]);
  return total;
}

// Enumerate a line's completions (up to limit), in deterministic order
// (filled first at each free cell), each as an Int8Array of F/E. Uses the
// same forward/backward reachability as solveLine to prune dead branches.
function linePlacements(cells, clue, limit) {
  const L = cells.length;
  const k = clue.length;
  const prefix = new Array(k + 1).fill(0);
  for (let j = 0; j < k; j++) prefix[j + 1] = prefix[j] + clue[j];
  const S = k + 1 + prefix[k];
  const nextF = new Int32Array(S).fill(-1);
  const nextE = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    nextE[j] = j;
    if (j < k) nextF[j] = k + 1 + prefix[j];
  }
  for (let j = 0; j < k; j++) {
    for (let r = 1; r <= clue[j]; r++) {
      const s = k + 1 + prefix[j] + (r - 1);
      if (r < clue[j]) nextF[s] = s + 1;
      else nextE[s] = j + 1;
    }
  }
  const bwd = new Uint8Array((L + 1) * S);
  bwd[L * S + k] = 1;
  if (k > 0) bwd[L * S + (k + prefix[k])] = 1;
  for (let i = L - 1; i >= 0; i--) {
    const c = cells[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (c !== E) {
        const n = nextF[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) ok = true;
      }
      if (!ok && c !== F) {
        const n = nextE[s];
        if (n >= 0 && bwd[(i + 1) * S + n]) ok = true;
      }
      bwd[i * S + s] = ok ? 1 : 0;
    }
  }
  const out = [];
  const chosen = new Int8Array(L);
  function dfs(i, s) {
    if (out.length >= limit) return;
    if (i === L) {
      if (s === k || (k > 0 && s === k + prefix[k])) out.push(Int8Array.from(chosen));
      return;
    }
    const c = cells[i];
    if (c !== E) {
      const n = nextF[s];
      if (n >= 0 && bwd[(i + 1) * S + n]) {
        chosen[i] = F;
        dfs(i + 1, n);
      }
    }
    if (out.length >= limit) return;
    if (c !== F) {
      const n = nextE[s];
      if (n >= 0 && bwd[(i + 1) * S + n]) {
        chosen[i] = E;
        dfs(i + 1, n);
      }
    }
  }
  dfs(0, 0);
  return out;
}

// Depth-first search over the remaining unknowns. Returns true when solved.
// Each node first probes while the grid is still small enough for probing
// to bite (at most 4900 unknowns — the biggest practice grid is 4830
// cells), plain propagation deeper in the tree. Branching: if some line
// has few completions (at most 16), branch on that whole line's placements
// — each branch fixes many cells at once, so contradictions surface fast.
// Otherwise branch on the most constrained single cell. Every counted
// completion and every enumerated placement is one work unit against the
// same cap, so the run stays deterministic.
function search(pz, grid, work, cap) {
  const st = countUnknown(grid) <= 4900 ? probe(pz, grid, work, cap) : propagate(pz, grid, work, cap);
  if (st === 'solved') return true;
  if (st !== 'stuck') return false;
  if (work.n >= cap) return false;
  const W = pz.width;
  const H = pz.height;
  // Candidate lines: the six with the fewest unknowns, cheapest to count.
  const cands = [];
  const rowBuf = new Int8Array(W);
  const colBuf = new Int8Array(H);
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === U) unk++;
    if (unk > 0) cands.push({ isRow: true, idx: y, unk });
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === U) unk++;
    if (unk > 0) cands.push({ isRow: false, idx: x, unk });
  }
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  let best = null;
  for (const cand of cands.slice(0, 6)) {
    if (cand.isRow) {
      for (let x = 0; x < W; x++) rowBuf[x] = grid[cand.idx * W + x];
      work.n++;
      const cnt = lineCompletionCount(rowBuf.subarray(0, W), pz.rows[cand.idx], 17);
      if (cnt === 0) return false;
      if (cnt > 1 && (!best || cnt < best.count)) best = { isRow: true, idx: cand.idx, count: cnt };
    } else {
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + cand.idx];
      work.n++;
      const cnt = lineCompletionCount(colBuf.subarray(0, H), pz.cols[cand.idx], 17);
      if (cnt === 0) return false;
      if (cnt > 1 && (!best || cnt < best.count)) best = { isRow: false, idx: cand.idx, count: cnt };
    }
    if (best && best.count === 2) break;
  }
  if (best && best.count <= 16) {
    let cells;
    let clue;
    if (best.isRow) {
      for (let x = 0; x < W; x++) rowBuf[x] = grid[best.idx * W + x];
      cells = rowBuf.subarray(0, W);
      clue = pz.rows[best.idx];
    } else {
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + best.idx];
      cells = colBuf.subarray(0, H);
      clue = pz.cols[best.idx];
    }
    const placements = linePlacements(cells, clue, 16);
    work.n += placements.length;
    for (const pl of placements) {
      const trial = grid.slice();
      if (best.isRow) {
        for (let x = 0; x < W; x++) trial[best.idx * W + x] = pl[x];
      } else {
        for (let y = 0; y < H; y++) trial[y * W + best.idx] = pl[y];
      }
      work.n++;
      if (work.n >= cap) return false;
      if (search(pz, trial, work, cap)) {
        grid.set(trial);
        return true;
      }
      if (work.n >= cap) return false;
    }
    return false;
  }
  const cell = pickCell(grid, pz, null);
  if (cell < 0) return true;
  for (const val of [F, E]) {
    const trial = grid.slice();
    trial[cell] = val;
    work.n++;
    if (work.n >= cap) return false;
    if (search(pz, trial, work, cap)) {
      grid.set(trial);
      return true;
    }
    if (work.n >= cap) return false;
  }
  return false;
}

function solvePuzzle(pz, work, cap) {
  const grid = new Int8Array(pz.width * pz.height).fill(U);
  let st = propagate(pz, grid, work, cap);
  if (st === 'solved') return { grid, solved: true };
  if (st === 'stuck') {
    st = probe(pz, grid, work, cap);
    if (st === 'solved') return { grid, solved: true };
    if (st === 'contra' || st === 'budget') return { grid, solved: false };
  }
  if (st === 'stuck') {
    if (search(pz, grid, work, cap)) return { grid, solved: true };
  }
  return { grid, solved: false };
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  const parts = lines[0].trim().split(/\s+/).map(Number);
  const width = parts[0];
  const height = parts[1];
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) {
    const s = (lines[1 + y] || '0').trim();
    rows.push(s === '0' ? [] : s.split(/\s+/).map(Number));
  }
  for (let x = 0; x < width; x++) {
    const s = (lines[1 + height + x] || '0').trim();
    cols.push(s === '0' ? [] : s.split(/\s+/).map(Number));
  }
  return { width, height, rows, cols };
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR || '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const ids = readdirSync(I).sort();
  const puzzles = [];
  for (const id of ids) {
    let text;
    try {
      text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
    } catch (e) {
      continue;
    }
    const pz = parsePuzzle(text);
    pz.id = id;
    puzzles.push(pz);
  }
  // Smallest first, so the tractable puzzles are banked before the big ones.
  puzzles.sort((a, b) => a.width * a.height - b.width * b.height || (a.id < b.id ? -1 : 1));
  const work = { n: 0 };
  const totalBudget = 340000;
  const reserveEach = 30000;
  for (let pi = 0; pi < puzzles.length; pi++) {
    const pz = puzzles[pi];
    const remaining = puzzles.length - pi;
    const reserve = (remaining - 1) * reserveEach;
    let allowance = totalBudget - work.n - reserve;
    if (allowance < 5000) allowance = 5000;
    const cap = work.n + allowance;
    const result = solvePuzzle(pz, work, cap);
    const lines = [];
    for (let y = 0; y < pz.height; y++) {
      let row = '';
      for (let x = 0; x < pz.width; x++) {
        const v = result.grid[y * pz.width + x];
        row += v === F ? '#' : '.';
      }
      lines.push(row);
    }
    mkdirSync(join(O, pz.id), { recursive: true });
    writeFileSync(join(O, pz.id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();
