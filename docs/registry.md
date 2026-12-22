# Can both builds use `code-runner`?

**Yes for version selection, not reliably for discovery.** Both versions are live under `code-runner`. IPM selected `0.1.1` for Inkdrop 6.4.0 and `0.2.0` for 6.5.1. The v2 search response lists only the latest version, so an older desktop can hide Code Runner in Preferences → Install. Use the [manual pinning instructions](../README.md#choose-the-package-for-your-desktop) if it is missing.

## Live release checks, 2026-12-22

Published the two staged directories with `@inkdropapp/ipm-cli` 1.5.0 and `@inkdropapp/ipm` 1.2.0 on Node 24.24.0. After the legacy upload, v2 detail and search returned 0.1.1 for both 6.4.0 and 6.5.1. An unpinned 6.4.0 installation matched all 37 files before the modern upload. No Git tag, push or server-side build was required.

After both uploads, [v2 detail](https://api.inkdrop.app/v2/packages/code-runner) returned all three versions, `metadata.version` and `releases.latest` both 0.2.0, with client headers 5.8.0, 6.4.0, 6.5.0 and 6.5.1. [Search](https://api.inkdrop.app/v2/packages/search?q=code-runner) returned only 0.2.0 metadata for all four headers. The v1 endpoint returned 0.1.0 and 0.1.1 for 5.8.0, and all three versions for 6.0.0, 6.4.0 and 6.5.1.

The following calls used the actual IPM 1.2.0 client, live registry and disposable installation directories. Host numbers are IPM inputs; the [desktop tests](verification.md) are separate. All 37 legacy and 40 modern installed files matched the staged files by path and SHA-256.

| IPM input | Operation | Observed outcome |
| --- | --- | --- |
| 5.8.0, 6.4.0 | Fresh install, no pin | 0.1.1 |
| 6.5.1 | Fresh install, no pin | 0.2.0 |
| 6.4.0 | Outdated check and update from the original 0.1.0 manifest | 0.1.1 offered and installed |
| 6.5.0 | Outdated check and update from installed 0.1.1 | 0.2.0 offered and installed |
| 6.4.0 | Return with 0.2.0 installed | No downgrade offered; direct update installed 0.1.1 |
| 6.4.0, 6.5.1 | Explicit install | Matching pins installed; opposite pins rejected |
| 5.7.9, 7.0.0 | Unpinned install | No compatible version; no install |

## Pre-release registry observations (2026-12-22)

These were unauthenticated GETs. The links are live, not immutable snapshots.

- [v2 detail](https://api.inkdrop.app/v2/packages/code-runner), [version](https://api.inkdrop.app/v2/packages/code-runner/versions/0.1.0), [search](https://api.inkdrop.app/v2/packages/search?q=code-runner) and [v1 detail](https://api.inkdrop.app/v1/packages/code-runner) agreed on `0.1.0`, `>=5.8.0 <7.0.0`, `./lib/index.js`. Detail had `repository: DieterReinert/inkdrop-code-runner`, `compatibleMajors: [5,6]`, `releases.latest: 0.1.0`, `metadata` and `versions["0.1.0"]`; the version's `dist.tarball` points to `/v2/packages/code-runner/versions/0.1.0/tarball`. The original manifest declares `pyodide: ^0.29.3`. A broad historical engine declaration does **not** demonstrate that old code runs on a new host.
- A real split-range comparison: [math detail](https://api.inkdrop.app/v2/packages/math) returned 27 versions, including `1.7.3` (`>=5.6.0 <7.0.0`), `1.8.0` (`6.x`) and `1.9.0` (`^6.5.0`). With `X-CLIENT-VERSION: 5.8.0`, `6.3.0` and `6.5.0`, both `metadata.version` and `releases.latest` were `1.9.0`. [Search](https://api.inkdrop.app/v2/packages/search?q=math) returned that latest metadata **without** `versions`; [the recency list](https://api.inkdrop.app/v2/packages/?sort=recency&page=0&theme=) also returned `^6.5.0` entries for 6.3. The real 1.2.0 resolver on the math detail selected `1.7.3`, `1.8.0` and `1.9.0` respectively.
- [v1 math](https://api.inkdrop.app/v1/packages/math) without the header or with `5.8.0` returned 12 versions, latest `1.7.3`; with `6.3.0` or `6.5.0` it returned all 27, latest `1.9.0`. Don't assume v1 and v2 expose identical history. A v2 Code Runner detail request with `7.0.0` still returned HTTP 200 in this sample. Neither HTTP success nor `compatibleMajors` is a minor-version compatibility check.

## Current CLI and resolver

The `ipm` binary in [@inkdropapp/ipm-cli 1.5.0](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/package.json#L19-L60) requires Node ≥24 and depends on `@inkdropapp/ipm ^1.2.0`. [Install and update](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/src/index.ts#L229-L283) authenticate, parse `name@version` or `--version`, then pass a name and optional exact version to IPM. [Outdated](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/src/index.ts#L202-L226) is a separate operation. This CLI does **not** detect the installed desktop version: [getIPM](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/src/ipm.ts#L10-L16) uses `INKDROP_VERSION` or a [hard-coded `6.0.0`](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/src/consts.ts#L1). In a disposable CLI home, `ipm install code-runner` installed 0.1.1 with `INKDROP_VERSION=6.0.0` and 0.2.0 with `INKDROP_VERSION=6.5.1`.

Set `INKDROP_VERSION` to the **actual** host version for each CLI operation. For example, on 6.5.0 use `$env:INKDROP_VERSION='6.5.0'` in a fresh PowerShell session, then `ipm install code-runner@0.2.0`; on 6.3.0 set it to `6.3.0` and use `ipm install code-runner@0.1.1`. Close that shell afterwards. Do not use a fabricated version to force an incompatible build.

Line references below are to the published [@inkdropapp/ipm 1.2.0 `lib/index.js`](https://cdn.jsdelivr.net/npm/@inkdropapp/ipm@1.2.0/lib/index.js) ([npm archive](https://registry.npmjs.org/@inkdropapp/ipm/-/ipm-1.2.0.tgz)), not the older [standalone Git repository](https://github.com/inkdropapp/ipm/blob/31fb4b079c81d2e8dcf34763acfd2641b8f9601a/src/utils.ts#L28-L52).

| Lines | Observed behavior |
| --- | --- |
| 43–61, 896–918, 976–988 | IPM strips `-…` from the host, sends `X-CLIENT-VERSION` to `/v2/packages`, and picks the greatest valid version key whose valid engine range matches **either** the normalized host **or 4.7.0**. Missing engines mean `*`. No host means `releases.latest`. None of these three Code Runner ranges includes 4.7.0. |
| 138–149, 178–182 | Install requires a truthy `releases.latest` and a compatible candidate. A pin then looks up that exact key and checks the host itself, with no 4.7 fallback. It is not a semver request range. |
| 80–105, 816–844 | Outdated reports only strictly greater compatible versions. Direct update installs if missing, does nothing on equality, otherwise delegates to install, **including downgrades**. An explicit update to the installed version returns before validating its engine. |
| 150–207, 223–280, 932–936 | Install fetches the selected version's tarball, removes the old directory, extracts with `strip: 1` and fetches declared dependencies recursively from npm. It does not run an npm plugin install/build lifecycle. Replacement is not atomic; keep known-good snapshots. |

## Local replay, not a live installation

The fixture combines the observed `0.1.0` with both build manifests. It assumes v2 returns both releases and advertises modern as latest. The outcomes below come from IPM commands with in-memory registry and installed-manifest reads; the final write step returns the selected version instead. Only the checks in the live release section above used the actual service.

| Host / installed state | Unpinned install or reinstall | Outdated → direct update |
| --- | --- | --- |
| 5.8.0 through 6.4.x / `0.1.0` | `0.1.1` | `0.1.1` → `0.1.1` |
| 5.8.0 through 6.4.x / `0.1.1` | `0.1.1` | none → no-op |
| 6.5.0 through 6.x / `0.1.0` or `0.1.1` | `0.2.0` | `0.2.0` → `0.2.0` |
| 6.5.0 through 6.x / `0.2.0` | `0.2.0` | none → no-op |
| Host rolled back to 6.4.x / `0.2.0` | `0.1.1` | none → downgrade to `0.1.1` |
| 5.7.9 or 7.0.0 / any | no compatible version | none → no compatible version |

An app upgrade alone does not constitute a plugin update. After moving to 6.5, explicitly update or reinstall; after rolling the app back, reinstall the matching legacy build rather than waiting for a downgrade offer. A pin is not a persistent channel. `0.1.1` fails on 6.5 and `0.2.0` fails on 6.4; unknown `0.3.0` fails too. The broad original `0.1.0` still passes explicit checks on both sides, so it is **not** a safe modern fallback. `6.5.0-beta.1` resolves like `6.5.0`, and `7.0.0-beta.1` like `7.0.0`; this is IPM normalization, not proof of prerelease runtime support.

### Reproduce

With the project's dev dependencies installed, `node test/registry.mjs` checks ranges, overlap, the historical version and the 6.3 listing condition offline. It reads both `dist` packages when present, otherwise reports planned fixtures only. Build both before release verification.

For the **real** resolver and command checks, cache the exact public JS bundle once. Without it the script explicitly reports semver checks only. Only the download needs a network connection; no global IPM, application, credentials or additional npm dependency is required. You can also pass an explicit bundle path as the first argument to require a replay and fail if the file is missing.

```powershell
New-Item -ItemType Directory -Force .amp\in\registry | Out-Null
curl.exe -q -fsSL https://cdn.jsdelivr.net/npm/@inkdropapp/ipm@1.2.0/lib/index.js -o .amp\in\registry\ipm-1.2.0.js
node test/registry.mjs
```

The harness verifies SHA-256 `3f8f8aa95d3917cfdd76fc18be3b67ea64b51403602c06fa4097f78e14811db6` against the npm bundle before compiling just lines 43–291, 352–491, 631–650 and 816–844. It checks 13 host versions × four installed states, five requests each for install and update, plus outdated. In a separate simulated backport where `releases.latest` becomes `0.1.2`, the resolver picks `0.1.2` on 6.4 and `0.2.0` on 6.5.

With `dist` present, a second pass runs the published IPM filter, tarball creation, install, extraction and update code against real directories using `tar` 8.1.12. Only registry metadata and download are local substitutes. Fresh install, replacement of a synthetic `0.1.0` manifest with a stale file, host upgrade, pin, rollback and legacy pin all produced exactly the staged file lists and hashes. The fixture's settings file was unchanged. This does not establish what a future server will return, or how it processes an upload.

## Desktop 6.3.0: why the two screens differ

Evidence: Windows `C:\Program Files\Inkdrop\resources\app.asar`, version from its `package.json`. Locations are zero-based JavaScript string offsets in the decoded archive members, not byte offsets into the ASAR. The main bundle SHA-256 is `fc75107fcad6c2f418df47ea1b255df9f78dfb41189734f594b6a22a51e2f4f6`.

- `main/index.js` at 1272109 constructs IPM with `app.getVersion()`; `Hy` at 546493 still honors `INKDROP_VERSION`. `hy`/`gy` at 528953–529297 are the normalizer and resolver. Running only these isolated functions with semver 7 and the same 13 host fixtures agreed with the table. `Ay` at 531318, `jy` at 532361 and `zy` at 543536 are outdated, install and update. `oK` at 1236112 wires the IPC handlers.
- `renderer/assets/app-BlUxK58t.js` at 600867, 977441, 978997 and 980534 normalizes the host and gates main-module loading on `SF(engines)` using `semver.satisfies`. `SF` is exported as `p` at 1577050. `renderer/assets/preferences-layout-_L2k48qb.js` imports it as `De` at 1575. Its **Install** list at 68505 filters `De(e.metadata.engines)` before rendering. It does not resolve older `versions`. Rows use `latestVersion || version` at 64592; buttons pass that exact version at 58991. If latest metadata is modern, the 6.3 list therefore hides Code Runner, despite the legacy release still being resolvable.
- **Updates** uses `getOutdated()` (`app-BlUxK58t.js` at 1074574), not that list. Preferences maps the compatible `latestVersion` at 70807 and permits actions for outdated rows even if the installed version is incompatible (`s&&!o` at 60481). The renderer forwards install/update at 1076602/1077008, via `renderer/assets/use-dispatch-BcRJtZeF.js` at 198870–198979. These paths were read, not clicked. Recheck Install and Updates on each supported client before making distribution promises.

## Packaging and Git snapshots

1. From a clean source revision, build both artifacts. For each release, stage **only the contents** of the corresponding `dist/legacy` or `dist/modern` folder at the root of a separate clean release tree. Require `name: code-runner`, matching version and engine, `main: ./lib/index.js`, the correct module format, repository URL, styles, all runtime assets, README and licenses. No build hooks or runtime npm installation should be necessary. The [original checkout](https://github.com/DieterReinert/inkdrop-code-runner/blob/48d67c6b8c56816be43f4a7e2de72230d41345ed/.gitignore#L1-L4) ignores `lib`; tagging that source tree alone does not capture the built plugin.
2. Verify the **tracked** tree and an archive extracted into an empty directory, including the entry point, workers and assets. Compare its file hashes with the staged output. Record source revision, lockfile, build tooling and artifact hashes. Only with separate release approval, preserve each complete tree as a distinct immutable Git snapshot, e.g. `v0.1.1` and `v0.2.0`. One Git root cannot represent two manifests simultaneously. Keep old snapshots available for rollback. Do not rely on `npm pack`, a source branch, or lifecycle hooks to populate a Git archive: [npm script order](https://docs.npmjs.com/cli/v11/using-npm/scripts/#life-cycle-operation-order) and [Git dependency builds](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#git-urls-as-dependencies) are separate mechanisms.
3. The [current publisher](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/tools/ipm-cli/src/index.ts#L411-L431) takes a **directory**, not a Git tag. IPM 1.2.0 lines 577–649 read its manifest, validate name/version/repository, explicitly run `prepublishOnly` if defined, then gzip the directory with its own `files` filter (352–491; mandatory root manifest/readme/license and main, exclusions including root `node_modules` and `.git`). Limit: 31,457,280 compressed bytes per package. Lines 651–674 look up existing packages with `compat=any` and POST the tarball to the package versions endpoint. **Even `--dry-run` uploads** with a form flag. The [upstream workflow](https://github.com/inkdropapp/plugins/blob/3dcb3412503258c9fe593ac7da2a7ff426f93f7b/.github/workflows/publish-plugins.yml#L34-L71) uses a tag to check identity and then publishes a directory; Git is not the v2 upload transport.
4. Before any approved rollout, verify the real archives and install/load/update/reinstall/rollback in isolated profiles on both sides of 6.5. After each separately approved release, recheck `versions`, `metadata`, `releases.latest` and search with both host headers. Keep legacy fixes below `0.2.0`; do not assume what a later legacy backport will do to the service's latest listing. Never reuse a version or remove the original to force selection.

### Older `ipm` is different

Despite its higher version number, [inkdrop-package-manager 2.6.6](https://registry.npmjs.org/inkdrop-package-manager/-/inkdrop-package-manager-2.6.6.tgz) is the older, unscoped tool. Its [apm.js](https://cdn.jsdelivr.net/npm/inkdrop-package-manager@2.6.6/lib/apm.js) lines 142–153 use v1. [command.js](https://cdn.jsdelivr.net/npm/inkdrop-package-manager@2.6.6/lib/command.js) lines 113–141 read the installed app metadata.

[install.js](https://cdn.jsdelivr.net/npm/inkdrop-package-manager@2.6.6/lib/install.js) lines 384–438 and 752–795 select the highest compatible version for a known host, else latest; explicit pins go straight to the returned version's tarball **without** the modern engine check. [upgrade.js](https://cdn.jsdelivr.net/npm/inkdrop-package-manager@2.6.6/lib/upgrade.js) lines 158–226 report only higher versions for packages with a repository. A separate one-off replay of those methods with all three versions and stubbed I/O confirmed the split, no downgrade offer, and both pins reaching tarball selection even on incompatible hosts. A real v1 response may omit a requested version.

That tool invokes npm for registry installs (`install.js` 126–206); its Git path clones, installs dependencies, records the source SHA and copies the checkout (801–881, 937–941). Git upgrades check SHA rather than registry semver (`upgrade.js` 269–285). Its [publish.js](https://cdn.jsdelivr.net/npm/inkdrop-package-manager@2.6.6/lib/publish.js) lines 50–62, 263–288 and 549–585 send a Git tag and can push HEAD and a new tag when bumping. This is why a future tag-based consumer needs a complete root snapshot. Neither legacy publishing nor server-side Git packaging was tested or is recommended for this rollout.
