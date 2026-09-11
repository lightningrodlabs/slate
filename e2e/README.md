# Slate multi-agent harness

Three conductors, three headless Chromium pages, one Vite server. Exercises
concurrent Excalidraw editing over Syn.

## Run

    npm run build:happ                      # once, or after zome changes
    cd e2e
    nix develop -c npx playwright test      # all scenarios
    nix develop -c npx playwright test specs/same-element.spec.ts
    SOAK_ROUNDS=300 nix develop -c npx playwright test specs/soak.spec.ts

Not runnable inside the Claude Code bash sandbox (Chromium needs a unix socket).
Ports default to 45000+ (`E2E_PORT_BASE`), Vite on 5599 (`E2E_UI_PORT`).
`--headed` shows the three windows; `--trace on` records everything.

The profile prompt (first run on a fresh conductor) is a Shoelace `sl-input`
for the nickname, confirmed with a button labeled "Create Profile".

## Limitations

Only one run of the harness can be active per checkout at a time: a new run
kills any stale conductors left over from a previous run of this checkout
(the launcher self-cleans on startup), so a second concurrent run will tear
down the first.

## Scenarios

- `smoke`: three agents join one canvas.
- `disjoint-edits`: each agent draws and moves its own elements at the same
  time. Asserts nothing is lost and all three docs and scenes are identical.
- `same-element`: two agents edit one element at once (drag, text, different
  properties, undo). Convergence is asserted; which edit won is printed as
  `[same-element] ... outcome:`.
- `freehand`: real pencil strokes of 300 pointer moves, alone and from all
  three agents at once. Prints `[freehand] ... B/point`, the automerge growth
  per stroke point, and asserts it stays under 60. Measured about 16 bytes
  per point in the last run.
- `soak`: continuous random editing. Writes `__results__/soak-<time>.json`
  with per-edit propagation latency, automerge doc size, commit tips, heap and
  long tasks per agent. Env: `SOAK_ROUNDS`, `SOAK_INTERVAL_MS`,
  `SOAK_SAMPLE_MS`, `SOAK_MAX_P95_LATENCY_MS`, `SOAK_SEED`.

## How it works

`ui/src/testHook.ts` installs `window.__slate` in dev / `VITE_E2E=1` builds.
`lib/scene.ts` edits through Excalidraw's own `newElementWith` and
`convertToExcalidrawElements` so versions bump like real edits, or through the
real mouse and keyboard. `lib/converge.ts` treats "converged" as: all docs
identical, every scene equal to its own doc, stable for 3 s.
