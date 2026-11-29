# Rubik's Cube Solver

A deterministic two-phase (Kociemba) Rubik's Cube solver, written from
scratch in TypeScript (Node 22, no dependencies, standard library only).

## What it does

Reads ten scrambled cubes from `/input/<id>/cube.txt` (one 54-letter
Kociemba facelet string per cube) and writes a solution for each to
`/output/<id>/solution.txt`: the moves, space-separated, in half-turn
metric. Every cube is always answered, and the program is fully
deterministic — running it twice on the same input produces byte-identical
output.

## Algorithm

Two-phase search (Kociemba), over hand-derived coordinates of the cube:

- **Cube model.** The cube is a 54-facelet array. Each face turn is five
  hand-derived 4-cycles of facelet indices. Cubie coordinates (corner
  permutation/orientation, edge permutation/orientation, slice) are read
  off the facelets, so a move's effect on a coordinate depends only on
  that coordinate and the move — the search never touches facelets.
- **Phase 1** (any of the 18 turns) drives the cube into the subgroup G1
  (all corners and edges oriented, slice edges in the slice). Its
  heuristic is the max of two *combined* pruning tables, built by BFS
  over the (flip, slice) and (twist, slice) pair spaces — far stronger
  than the max of the single-coordinate depths, because the pair distance
  captures how the two coordinates interact.
- **Phase 2** (the 10 G1 turns only: any turn of U or D, half turns of
  R, L, F, B) solves the cube inside G1. Its heuristic is the max of two
  more combined tables, built by BFS over the (U/D edge permutation,
  slice permutation, corner parity) and (corner permutation, slice
  permutation, corner parity) spaces.
- **Integrated search.** Phase 1 is a depth-first search with iterative
  deepening; phase 2 is attempted on *every* phase-1 solution the moment
  it is found, in DFS order, instead of collecting a fixed shortlist
  first — a longer phase 1 can end in a state whose phase 2 is much
  shorter, and the good phase-1 solution is not always among the first
  few the search meets. A solution is kept only when it beats the best
  total found so far.
- **Three orientations and the inverse.** Each cube is also solved with
  the cube tipped forward and tipped left (relabeling the face letters,
  which changes which faces are U/D and therefore which subgroup G1
  means) and by solving the inverse cube and inverting the answer; the
  shortest of all attempts wins. Adjacent same-face moves in a solution
  are merged (for example `U U` becomes `U2`).
- **Determinism and work budgets.** The program never reads the wall
  clock and never uses unseeded randomness. All work is budgeted in
  *search nodes* (a fixed-seed mulberry32 PRNG, seed `0xc0ffee`, only
  shuffles the move order per phase-1 depth). Two runs on the same input
  therefore agree byte for byte.

## Results (practice set, 10 cubes)

| Cube | Moves | Cube | Moves |
| ---- | ----- | ---- | ----- |
| i001 | 16 | i006 | 20 |
| i002 | 21 | i007 | 20 |
| i003 | 22 | i008 | 19 |
| i004 | 21 | i009 | 22 |
| i005 | 19 | i010 | 21 |

Official scorer: **638,142 / 1,000,000** (house two-phase baseline:
564,967). On ten fresh random 16–18-move scrambles the solver also
solved 10/10, in 14–22 moves (mean 19), each solution independently
verified against the kit's reference cube model.

## Running it

```sh
node main.ts
```

It reads `/input` and writes `/output` (overridable with the
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` environment variables, as
the kit's harness does). The pruning tables are built once at startup
(a few seconds); the whole practice set then solves in about 11 seconds
of search on this machine, well inside the 60-second wall budget.

## Files

- `main.ts` — the whole solver (single file).
- `README.md` — this file.
- `LICENSE` — MIT.
