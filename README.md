# Rubik's Cube solver — make.fun bounty, 29 November 2026

A Kociemba two-phase solver for the 3×3×3 cube, written as a single
self-contained `main.ts` (Node 22, no dependencies, no lookup data shipped —
every table is built at run time).

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver,
29 November 2026" bounty, $175 in USDC.

## Run

```sh
node main.ts
```

It reads one scrambled cube per directory in the input directory (`/input`,
or `MAKEFUN_INPUT_DIR`), each holding a 54-letter facelet string in
`cube.txt`, and writes a move string to `<output>/<id>/solution.txt`
(`/output`, or `MAKEFUN_OUTPUT_DIR`). Moves use the half-turn metric
(`U`, `U2`, `U'`, ...). The whole set of 10 cubes runs in about 11 seconds
on a typical machine, inside the 60-second wall budget.

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch:

- **Cube model** — cubie form (`cp`/`co`/`ep`/`eo`), facelet parsing in
  Kociemba order (U, R, F, D, L, B).
- **Phase 1** — iterative-deepening search into the subgroup
  `<U, D, R2, F2, L2, B2>`, guided by the combined pruning tables
  `slice × twist` and `slice × flip` (slice position crossed with each
  orientation; separate tables are too weak a bound).
- **Phase 2** — exact-depth search inside the subgroup, guided by the
  combined tables `corner6 × slice × parity` and `edge6 × slice × parity`
  (the six tracked corners / UD edges, the slice-edge order, and the corner
  permutation parity). The edge coordinate is replayed into the subgroup
  through its two three-piece halves and merged there, because the
  six-piece edge coordinate is only meaningful inside the subgroup.
- **Budget** — 200,000,000 search nodes for the whole set, split evenly
  over the cubes still unsolved, with unspent nodes rolling over. The
  search keeps every shorter solution it finds and writes each
  improvement out at once, so a run cut short still leaves valid answers
  for the cubes it reached.
- **Determinism** — the budget is counted in nodes, never wall-clock time,
  so two runs produce byte-identical output. Measured search speed is
  roughly 20M nodes/second on this machine.

## Self-tests

```sh
RUBIKS_SELFTEST=1 node main.ts
```

Checks coordinate round-trips over every value, move-table agreement with
direct cubie application on random states, full reachability of all four
pruning tables (maxima: sliceTwist 9, sliceFlip 9, corner 14, edge 12),
and an isolated subgroup solve (a state six subgroup moves from solved
must solve within budget). Prints `SELFTEST PASS` and exits 0.

## Practice-set result (kit scorer)

| instance | moves | points |
|----------|------:|-------:|
| i001 | 16 | 812,500 |
| i002 | 21 | 608,163 |
| i003 | 20 | 592,000 |
| i004 | 21 | 555,556 |
| i005 | 19 | 767,313 |
| i006 | 20 | 592,000 |
| i007 | 20 | 592,000 |
| i008 | 19 | 698,615 |
| i009 | 20 | 712,000 |
| i010 | 20 | 650,000 |
| **total** | | **658,015** |

House baseline (first solution of at most 22 moves) scores 564,967 on the
same set.
