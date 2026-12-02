# Nonogram Solver — 2 December 2026

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/benniklaus878-glitch/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/benniklaus878-glitch/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Entry for the make.fun bounty [Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202).

## How it works

`main.ts` (Node 22, no dependencies) answers a whole set of 10 puzzles in one run:

1. **Exact line solving.** Each row and column is solved exactly with a placement automaton: a forward pass finds the states reachable under the known cells, a backward pass finds the states from which the line can still be completed, and a cell is filled, emptied, or left free accordingly.
2. **Propagation to a fixed point.** Rows and columns are re-solved until nothing changes.
3. **Probing.** When propagation stalls, every unknown cell is tried both
   ways, cheaply (only its row and column re-solve per trial). A
   contradiction one way proves the other value — and if both trials agree
   on a cell, that cell is forced no matter what, so it is merged in.
   Sweeps repeat until a full sweep deduces nothing.
4. **Depth-first search.** Whatever probing cannot settle is searched, and
   each node probes again while the grid is small enough for probing to
   bite. When a line has few completions (at most 16), the search branches
   on that whole line's placements — each branch fixes many cells at once,
   so contradictions surface fast. Otherwise it branches on the most
   constrained single cell (first unknown of the row or column with the
   fewest unknowns).

## Budgets, not clocks

Every budget is counted in work units (line solves and search nodes), never in wall time, so two runs on the same input write the same bytes. Puzzles are taken smallest-first and share one set-wide ledger of 340,000 line solves, with 30,000 held back per puzzle still to come, so the big 60–70-side grids cannot starve the small ones. Every puzzle gets a format-valid answer written as soon as it is done, solved or not.

## Local test

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

or with the kit: `node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`.

The practice set in the kit has 10 puzzles of mixed sizes (2 of 15–25 a side, 2 of 20–30, 2 of 40–50, 4 of 60–70), drawn so line solving alone cannot finish them — the solver must search, which is what the probing and DFS stages are for.
