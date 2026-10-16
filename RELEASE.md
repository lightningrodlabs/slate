# Releasing Slate

Slate is distributed as a `.webhapp` referenced by the
[weave-tool-curation](https://github.com/lightningrodlabs/weave-tool-curation)
list. A release is **UI-only**: it bundles the current UI with the *exact same*
frozen happ as every previous release on the same line, so all installs stay on
the same DNA / network and existing users' data is preserved.

## The 0.7 line is a new network

This branch targets Holochain 0.7, which has no data migration path from 0.6:
the DNA hash changed, 0.6 and 0.7 conductors cannot read each other's databases,
and 0.6 and 0.7 agents form disjoint networks. Boards created on the 0.6 line do
not carry over, and a group has to move across together — a 0.7 agent cannot see
0.6 peers at all. Use the About dialog's **Export All Boards** on the 0.6 line and
**Import Boards** on the 0.7 line to carry board contents over
(`ui/src/export.ts`, `ui/src/AboutDialog.svelte`).

| line | Holochain | `versionBranch` | UI versions |
|---|---|---|---|
| old | 0.6 | `0.4.x` | up to `0.4.5` (tag `v0.4.5`) |
| 0.7.0 | 0.7.0 | `0.5.x` | `0.5.x` (happ `happ-v0.5.0`) |
| current | 0.7.1 | `0.6.x` | from `0.6.0` |

### Slate 0.6.0: a new Holochain 0.7.1 network

Slate 0.6.0 (DNA version 0.6.0) uses Holochain 0.7.1, syn 0.701.1, profiles
0.702.0 and file-storage 0.701.0. It is a new network again. Holochain 0.7.1
changed the capability-grant format, so these zomes cannot start on a 0.7.0
conductor. Slate 0.6.0 needs Moss 0.16.0-rc.1 or later. The 0.5.x line
(`happ-v0.5.0`) cannot see the 0.6.0 network, and boards from 0.5.x do not carry
over. A group must upgrade together. To move board contents, use **Export All
Boards** in the About dialog on 0.5.x and **Import Boards** on 0.6.0.

`dnaVersion` in `ui/package.json` is `0.6.0`, so the canonical happ release tag is
`happ-v0.6.0`. **Before cutting anything, check the tag namespace is free**
(`git ls-remote --tags origin`): no `v0.6.*` or `happ-v0.6.*` tag may exist yet.

## Why the happ is frozen (never rebuilt)

The zome wasm embeds the builder's absolute paths (`~/.cargo/...` and source
paths via the HDK macros). That makes the happ **non-reproducible** on a
different machine/user or in CI — a rebuild produces a different DNA hash, i.e. a
different network. The happ is built once and those exact bytes are reused
forever.

The canonical bytes live as the `happ-v<dnaVersion>` GitHub release (tag in
`.happ-version`); their sha256 is recorded in `.happ-sha256` and checked by both
`scripts/release-happ.sh` and the release workflow.

> ⚠️ Do **not** release by uploading the output of `npm run package`. That
> rebuilds the happ locally (your paths → wrong DNA → a forked network).
> Releases must go through the tag-triggered workflow below.

## One-time per DNA version: publish the canonical happ

```bash
nix develop --command bash -c "npm run build:happ:release"
nix develop --command bash scripts/release-happ.sh
```

`build:happ:release` is the canonical build: it runs `scripts/wasm-opt-zomes.mjs`
over every zome named in `dnas/slate/workdir/dna.yaml` (`wasm-opt -Oz
--strip-debug --strip-producers`) before packing. Plain `build:happ` skips that
and therefore produces a **different DNA hash** — a different network. That is
intentional: dev builds must never join the canonical network. Only
`build:happ:release` output may be published.

The script verifies `workdir/slate.happ` against `.happ-sha256` and
creates/updates the `happ-v<dnaVersion>` release. It also accepts the URL of an
already-published `.webhapp` as its first argument, to recover the exact bytes of
a line that is already live.

This must be done **before the first 0.7 webhapp release**. If the local build
does not match `.happ-sha256` (a different machine, a `cargo clean`, a dependency
bump), the script refuses and tells you what to do: that mismatch is the tripwire
that stops a silent network fork. Deliberately starting a new DNA line means
bumping `dnaVersion` in `ui/package.json`, updating `.happ-version`, and writing
the new sha into `.happ-sha256`.

## Each release: cut a webhapp

1. Bump `version` in `ui/package.json` (must be higher than the installed
   version for Moss to offer it as an upgrade).
2. Commit, then:

   ```bash
   npm run release:webhapp        # tags v<version> and pushes
   ```

3. The [`release-webhapp`](.github/workflows/release-webhapp.yaml) workflow then:
   - downloads the frozen happ from `happ-v<dnaVersion>` and checks its sha256
     against `.happ-sha256`,
   - builds the UI and packs `slate.webhapp` (no `--recursive`, so the happ
     is embedded verbatim — never rebuilt),
   - re-verifies the embedded happ still equals the frozen DNA,
   - prints the three curation hashes to the run summary,
   - publishes a **prerelease** GitHub release with `slate.webhapp` attached.
      It is deliberately not a draft: draft assets are not served at the public
      `releases/download/<tag>/...` URL Moss fetches, so they 404.
4. Nothing is live yet — updating the curation list below is the go-live gate.

## Update the curation list

The workflow run summary (and the release body) contains:

```json
"hashes": {
  "happSha256": "<frozen>",         // always the frozen DNA, from .happ-sha256
  "webhappSha256": "<new>",
  "uiSha256": "<new>"
}
```

Add a new `versions[]` entry for `slate` in the 0.16 curation list with the
new `version`, the release's `slate.webhapp` `url`, and these hashes. Because
`happSha256` is unchanged, Moss treats it as an in-place upgrade on the same
network. To get the hashes for an artifact locally: `npm run weave-hash`.

## What the `hdi` / `hdk` pins do, and what actually freezes the DNA

The `=0.8.1` / `=0.7.1` pins in the root `Cargo.toml` `[workspace.dependencies]`
are load-bearing for this repo's own crates: `dnas/slate/zomes/integrity/file_storage`
writes `hdi = { workspace = true }` and `dnas/slate/zomes/coordinator/file_storage`
writes `hdk = { workspace = true }`. The syn and profiles wrapper zomes take theirs
transitively from the git tags instead.

But the pins are documentation, not the mechanism. What actually reproduces the
canonical wasm is the committed `Cargo.lock` plus the three git **tags**
(`holochain-apps/syn` `v0.701.1`, `holochain-open-dev/profiles` `v0.702.0`,
`holochain-open-dev/file-storage` `v0.701.0`) — and, in the end, the fact that the
happ is never rebuilt at all. Do not bump `hdi`/`hdk` or these tags on a released
line: that is a new DNA hash and a new network, which needs a new `dnaVersion`.
