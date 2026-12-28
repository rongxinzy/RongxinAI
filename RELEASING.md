# Releasing 知远智能体 (ZhiYuan Agent)

Tag releases and stable promotion form one Velopack build with two channels: a `v*` tag runs `release.yml`, which builds signed Windows and macOS Velopack packages and publishes **beta** under `/v2/velopack/<channel>/`; `promote.yml` promotes that exact beta generation to **stable** without rebuilding or re-signing.

Daily PR/push CI runs lint, parallel `build:tsc`, Vite/runtime allowlist verification, and unit tests (`bun run test:unit`). Packaging PRs also trigger `greenfield-packaging-pr.yml` on `windows-latest` and `macos-latest` to verify deterministic L2 offline seeds, Two-`package.json` L1 staging, Velopack `vpk 1.3.39-g8d2844f` packing, and delta generation. A dependent Windows job builds three real application releases and exercises cold install, standalone Setup upgrade, HTTP delta update, and native uninstall with L2/L3 preservation checks.

Before tagging, run **Release preflight** (`release-preflight.yml`) with **`source-ref` set to the candidate commit** and `include-packaging=true`. The preflight gate uploads a **`release-candidate-attestation`** artifact binding `sourceCommit`, packaging results, and workflow metadata.

**Tag pushes cannot bypass this:** `release.yml` verifies the latest successful `ci-gate` on the tagged SHA, validates the newest matching preflight attestation (`include-packaging=true`), and requires a successful signed rehearsal attestation for the same SHA before platform builds start.

**Release discipline:** one release train contains only one foundation-level refactor (packaging, signing, update, install/upgrade/uninstall, runtime layout, or storage migration). Finish and rehearse that train before merging another foundation-level refactor into the next candidate; ordinary features may continue independently.

Windows Setup replaces the entire install root. Keep local models and managed toolchains under
`%LOCALAPPDATA%\ZhiYuanAgentData` (enterprise: `ZhiYuanAgentEnterpriseData`). The Windows
lifecycle gate must exercise preservation of the former default library during Setup, subsequent
delta update and uninstall. Back up any manually configured library inside the old installation
before reinstalling. Prefer an in-app update for installations with existing models.

## 1. Signed release rehearsal (`release.yml`)

After the candidate preflight passes and before creating a production tag, dispatch `release.yml` on `main`:

```bash
gh workflow run release.yml --ref main \
  -f rehearsal=true \
  -f source-ref=<full-candidate-sha> \
  -f rehearsal-version=2026.12.16-acceptance.1
```

`source-ref` must be the full HEAD SHA of the dispatched branch and the version must end in `-acceptance.N`. Rehearsal uses the same build scripts, Windows signing and clean-runner acceptance, macOS signing and Apple notarization as a tag release. It does **not** create a GitHub Release or touch production channels.

- Publishes to `win-x64-{lite,cuda}-rehearsal-beta` and `osx-{arm64,x64}-lite-rehearsal-beta`.
- Reads every live feed, immutable generation feed, and package through `https://updates.rongxzyai.com`, checking target metadata and exact package byte counts.
- Promotes the same bytes to the corresponding `rehearsal-stable` channels and repeats public verification.
- Removes isolated R2 objects after the attempt and uploads `release-rehearsal-attestation` only after all gates pass.

A failed newer rehearsal for a SHA blocks reuse of an older success. Rerun the complete workflow after fixing the candidate; do not rerun only failed jobs.

## 2. Tag → beta (`release.yml`)

1. Merge fixes/features to `main`.
2. Create and push an annotated tag on `main`: `v<semver>` (no spaces), e.g. `v2026.12.11-build.1`.
   The tag is the **only** version source; CI passes `APP_BUILD_VERSION` to `scripts/packaging/build-app-dir.ts` and `scripts/packaging/pack-velopack.ts`.
3. Push triggers **Release (tag)**:
   - Runs `release-typecheck` and `verify-release-candidate` on the immutable tagged commit.
   - Builds Windows (`build-windows-release.yml`: `lite` + `cuda`, signed in one Certum SimplySign session, verified on a clean runner via exported public `.cer`) and macOS (`build-inference-editions.yml`: `arm64` + `x64`, `lite`) in parallel.
   - When R2 credentials are present, pulls the previous beta channel's `releases.<channel>.json` and latest `*-full.nupkg` via `bun run packaging:publish -- prepare-delta` so `vpk` automatically generates binary `*-delta.nupkg` packages.
   - Uploads immutable `.nupkg` assets first, archives `v2/generations/<version>/<channel>/releases.<channel>.json`, and atomically publishes `v2/velopack/<channel>/releases.<channel>.json` (`no-store`) for all 4 beta channels.
   - Collects verified standalone installers (`Setup.exe` / `.pkg` + `SHA256SUMS.txt`) and creates a GitHub **pre-release**.

User-facing release text: copy the top section from [`docs/RELEASE_NOTES_TEMPLATE.md`](docs/RELEASE_NOTES_TEMPLATE.md) into the GitHub Release body above the auto-generated PR list. Auto notes are categorized via [`.github/release.yml`](.github/release.yml).

Beta users opt in under **Settings → About → Beta update channel**.

### Edition matrix & channels

All product identities, executable names (`ZhiYuan.exe` / `ZhiYuanEnterprise.exe`), and channel names live in `scripts/packaging/product-identity.ts`:

| Platform | Editions | Velopack beta channels | Release build |
| --- | --- | --- | --- |
| Windows x64 | `lite`, `cuda` | `win-x64-lite-beta`, `win-x64-cuda-beta` | `node scripts/build-windows.cjs --signed` (builds `lite` once, then `--skip-build` for `cuda` in one Certum session) |
| macOS arm64, x64 | `lite` | `osx-arm64-lite-beta`, `osx-x64-lite-beta` | `node scripts/build-macos.cjs --arm64` / `--x64` (`ZHIYUAN_UPDATE_VARIANT=lite`) |

- Standard Linux releases are retired.
- Every platform verifies the pinned Magpie gateway (`magpie:build` + `magpie:verify`) before packaging.
- **Offline seeds & binary deltas**: Heavy toolchains (`python`, `uv`, `skill-python`, and `llamacpp` for `cuda`) are packed into deterministic `.tar.zst` archives (`scripts/packaging/build-offline-seeds.ts`) under read-only L1 `resources/offline-seeds/` and extracted on first launch by `ToolchainManager` into L2 (`%LocalAppData%\ZhiYuanAgentData\toolchains\` or `~/Library/Application Support/ZhiYuanAgent/toolchains/`). Because L1 stays read-only and seed bytes are deterministic, unchanged toolchains produce 0-byte Velopack delta overhead.
- **Full platform rehearsal**: `build-platforms.yml` is manual-only and runs the unsigned Windows + macOS Velopack matrix without publishing.

## 3. Promote → stable (`promote.yml`)

Manual **workflow_dispatch** with inputs:

| Input | Meaning |
| --- | --- |
| `version` | SemVer **without** `v`, must match a completed beta generation in R2 |
| `allow_rollback` | Optional boolean (`false` by default); set `true` to roll stable back to an older SemVer |

`promote.yml` runs `bun run packaging:publish -- promote`, which **does not rebuild or re-sign**:
- Copies immutable `.nupkg` assets and standalone installers (`Setup.exe` / `.pkg`) server-side in R2 from `v2/velopack/<base>-beta/` to `v2/velopack/<base>-stable/`.
- Merges feeds while enforcing monotonic SemVer (unless `allow_rollback=true`), archives `v2/generations/<version>/<base>-stable/releases.<base>-stable.json`, and atomically updates `v2/velopack/<base>-stable/releases.<base>-stable.json` (rolling back all channels if any channel fails).
- Verifies every public stable feed, generation snapshot, target asset metadata, and exact package byte count before marking the GitHub release **latest** (non-prerelease).

## 4. Storage cleanup (`online-update-cleanup.yml`)

Scheduled daily cleanup runs `bun run packaging:publish -- cleanup --keep-releases 5 --grace-days 7`, preserving all active `releases.<channel>.json` feeds, standalone installers, `.nupkg` files referenced by the latest 5 releases per channel, and objects within the 7-day grace window while pruning expired unreferenced `.nupkg` packages.

## Hotfix

1. `fix/*` → PR → `main`
2. Run **Release preflight** (`include-packaging=true`) on the candidate SHA
3. Run the signed release rehearsal on that exact SHA and wait for its attestation
4. Push new patch tag (e.g. `v2026.12.11-build.2`) → wait for `release.yml`
5. Run **Promote** with that version

## Enterprise

Enterprise Windows builds do not use community OTA. Trigger **Build Zhiyuan Enterprise Windows package (manual)** (`enterprise-windows.yml`), which calls `build-windows-release.yml` with `enterprise-extension: true` to produce signed `ZhiYuanAgentEnterprise-win-x64-lite-stable-Setup.exe`, an offline `.msi`, `SHA256SUMS.txt`, and enterprise RC verification evidence.

## Secrets & environments

- **`release` environment**: Cloudflare R2 (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_ACCOUNT_ID`), Certum (`CERTUM_USER_ID`, `CERTUM_OTP_URI`, `CERTUM_CERT_THUMBPRINT`), and optional Apple notarization (`MACOS_CSC_LINK`, `MACOS_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`).
- **GitHub**: `contents: write` on release/promote jobs for GitHub Releases API.
- **CDN**: `updates.rongxzyai.com` serves static Velopack feeds under `/v2/velopack/<channel>/`.
