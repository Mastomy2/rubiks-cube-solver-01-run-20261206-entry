# Rubik's Cube Solver — make.fun rubiks-cube-solver-01-run-20261206

[![make.fun competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![make.fun rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Mastomy2/rubiks-cube-solver-01-run-20261206-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![make.fun reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Mastomy2/rubiks-cube-solver-01-run-20261206-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fast, deterministic 3x3x3 Rubik's Cube solver in a single `main.ts`
(Node 22, no dependencies). Given a set of 10 scrambled cubes
(`cube.txt` facelet strings, Kociemba order), it writes a short solving
move string for each one (`solution.txt`), scored in the half-turn metric.

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch:

- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>`
  (corners and edges oriented, E-slice edges in the middle layer),
  guided by combined pruning tables over (twist, flip), (twist, slice)
  and (flip, slice).
- **Phase 2** solves inside the subgroup, guided by combined pruning
  tables over (corner permutation, E-slice edges) and (U/D edge
  permutation, E-slice edges).
- All tables are built once at startup by breadth-first search from the
  solved state — nothing is read from disk, the network, or the
  environment at solve time.
- A phase-1 solution on its own rarely has a short phase 2, so the
  solver enumerates tens of thousands of phase-1 solutions (several
  deterministic move orders, depths 10–12, both the cube and its
  inverse) and runs phase 2 on the most promising few hundred, keeping
  the shortest verified solution.

The search counts nodes, never the wall clock, and two runs on the same
set answer byte for byte the same. Every candidate solution is verified
by replaying it on the cube before it is written.

## Results (practice set, kit scorer)

- **Score 684,509 / 1,000,000**, all 10 instances answered (`passed: 1`)
- Solution lengths: 19, 20, 20, 20, 19, 20, 21, 19, 19, 17 moves
  (par 14–16) — the house baseline's first-solution two-phase scores
  roughly 610,000–650,000 on the same set.
- Runtime about 20 seconds for the set (wall budget 60 s); the slowest
  execution is about a third of the budget, leaving room for a harder
  final set and a slower sandbox.

## Run

Local run on the practice set (from the unpacked kit directory):

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Grade with the kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```
