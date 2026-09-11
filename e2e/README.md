# Slate multi-agent harness

Three conductors, three headless Chromium pages, one Vite server. Exercises
concurrent Excalidraw editing over Syn.

## Run

    npm install                             # once
    npx -w e2e playwright install chromium  # once, downloads the browser
    npm run build:happ                      # once, or after zome changes

    npm run test:e2e                        # build the happ, then all scenarios

    cd e2e                                  # or drive playwright directly
    nix develop -c npx playwright test      # all scenarios
    nix develop -c npx playwright test specs/same-element.spec.ts
    SOAK_ROUNDS=300 nix develop -c npx playwright test specs/soak.spec.ts

Playwright starts the Vite server itself with `npm run start -w ui`, whose
`prestart` copies Excalidraw's font assets into `ui/public`; running `vite`
directly would skip that and the fonts would 404.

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

### The soak JSON report

`params`, `samples` (one row per agent per sample tick) and `latencies` (one
row per tracked edit) are raw; `summary` holds:

| field | meaning |
| --- | --- |
| `rounds`, `agents` | the run's parameters |
| `edits` | edits whose propagation was tracked (`latencies` + still `pending`) |
| `unpropagated` | tracked edits that never reached both peers; asserted to be 0 |
| `latency.p50` / `p95` / `max` | ms from the local edit until the last peer's document carries that element version. `max` is `null` if nothing was tracked |
| `liveRects` | non-deleted rectangles in the converged document |
| `totalElements` | elements in the converged document, deleted ones included |
| `docBytes` | last sampled `Automerge.save()` size per agent |
| `commits` | **lower bound** on commits per agent: the number of distinct session tips seen at sample times, so commits made and superseded between two samples are invisible. Raise `SOAK_SAMPLE_MS` resolution to tighten it |
| `longTaskMaxMs` | longest main-thread long task observed on any agent; `null` if none |

## Known app bug: a scene stale at equal version and nonce

Signature: all three documents agree, but one agent's *scene* does not match its
own document — and the element in question carries the document's exact `version`
and `versionNonce`. It happens when two peers edit the same element at the same
version: automerge merges the two changes property by property, so the merged
document holds content neither peer's scene has, under a version/nonce pair one
of them already has. A doc-to-scene check that compares only id/version/nonce
then decides there is nothing to apply and the canvas stays behind for good.

The scenarios that can hit it (`same-element`, `freehand`, `soak`) call
`convergeOrDiagnose`, and on exactly this signature (`docsAgree &&
!scenesMatchDocs`) mark the test with `test.fail(true, ...)`. The marker is
conditional: it is only reached after a divergence, so a fixed app simply passes
and nothing flips red. A genuine divergence — documents disagreeing — is not
covered by the marker and fails as usual. The full per-agent state is printed as
`[same-element] <label> divergence:` whenever it triggers.

`ui/src/elementSync.ts` addresses this with `sceneNeedsUpdate`, which compares
content wherever reconciliation chose the remote copy instead of trusting the
version pair.

## How it works

`ui/src/testHook.ts` installs `window.__slate` in dev / `VITE_E2E=1` builds.
`lib/scene.ts` edits through Excalidraw's own `newElementWith` and
`convertToExcalidrawElements` so versions bump like real edits, or through the
real mouse and keyboard. `lib/converge.ts` treats "converged" as: all docs
identical, every scene equal to its own doc, stable for 3 s. The document side of
that oracle reads `window.__slate.docSnapshot()`, a fresh `Automerge.toJS`
materialisation, rather than `board.state()`, which would hand back the same
object graph the live scene holds.
