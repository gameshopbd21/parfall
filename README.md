# Parfall — hunting par on every scramble

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gameshopbd21/parfall/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/gameshopbd21/parfall/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Par is two moves under the scramble, so a first two-phase solution leaves
most of the points behind. Parfall spends a fixed node budget — never the
clock, so runs agree byte for byte — enumerating phase-1 entries into the
`<U,D,R2,F2,L2,B2>` subgroup at ever greater depths, finishing phase 2
under a shrinking bound with a meet-in-the-middle table of subgroup states
near solved, then repeating the hunt on the inverse cube and under the
other up/down axes. Its cubie model is derived
from 3-D geometry at startup: every coordinate and pruning table is
generated, nothing is shipped as a lookup file.

Run: `node main.ts` reads `/input/<id>/cube.txt`, writes
`/output/<id>/solution.txt` (or `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`).
