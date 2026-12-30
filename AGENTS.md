# AGENTS.md

Guidelines and local/CI parity commands for working in `symudo/block-clip`.

## Repository Layout

- Root (`src/`, `package.json`): VS Code extension (`block-clip`), built with TypeScript, `esbuild`, and `@vscode/vsce`, linted/formatted with Biome (`pnpm`).
- `intellij-plugin/`: JetBrains (IntelliJ IDEA / WebStorm) plugin, built with Gradle (`./gradlew`, Kotlin/Java).
- `userscript/`: Companion browser userscript.
- `.github/workflows/ci.yaml`: PR and branch CI checks.
- `.github/workflows/release.yaml`: Tagged (`v*`) release workflow with isolated read-only build jobs and a dedicated `publish` job.

## Local CI Parity Commands

Run these before opening a pull request:

```bash
# VS Code extension & repo checks (matches ci.yaml)
pnpm install --frozen-lockfile
pnpm test
pnpm run build

# IntelliJ plugin checks (when intellij-plugin/ changes)
cd intellij-plugin
./gradlew test
```

## Release Preflight Checklist (Local / CI Parity)

Before pushing a `vX.Y.Z` release tag, run the exact checks performed by `.github/workflows/release.yaml` locally so version mismatches, test failures, or packaging errors are caught before tagging.

### 1. Verify Manifest Versions Match the Target Release Tag

Both `package.json` and `intellij-plugin/build.gradle.kts` must match the release tag (without the leading `v`):

```bash
TAG="v0.5.8"
TAG_VERSION="${TAG#v}"

PKG_VERSION="$(node -p "require('./package.json').version")"
GRADLE_VERSION="$(sed -nE 's/^version[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' intellij-plugin/build.gradle.kts | head -n 1)"

echo "Tag: $TAG_VERSION | package.json: $PKG_VERSION | build.gradle.kts: $GRADLE_VERSION"
test "$TAG_VERSION" = "$PKG_VERSION" && test "$TAG_VERSION" = "$GRADLE_VERSION"
```

### 2. Test and Package the VS Code Extension

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm exec vsce package --no-dependencies
```

### 3. Test and Build the IntelliJ Plugin

```bash
cd intellij-plugin
chmod +x ./gradlew
./gradlew test buildPlugin
cd ..
```

### 4. Generate and Verify Release Checksums

```bash
VSIX_FILE="$(find . -maxdepth 1 -type f -name '*.vsix' | head -n 1)"
ZIP_FILE="$(find intellij-plugin/build/distributions -type f -name '*.zip' | head -n 1)"

{
  (cd "$(dirname "$VSIX_FILE")" && sha256sum "$(basename "$VSIX_FILE")")
  (cd "$(dirname "$ZIP_FILE")" && sha256sum "$(basename "$ZIP_FILE")")
} > SHA256SUMS.txt

cat SHA256SUMS.txt
```

To verify downloaded release assets against `SHA256SUMS.txt` and GitHub SLSA build provenance:

```bash
sha256sum -c SHA256SUMS.txt
gh attestation verify block-clip-<version>.vsix --repo symudo/block-clip
gh attestation verify block-clip-<version>.zip --repo symudo/block-clip
```

### 5. Changelog Formatting

- Add a `## [X.Y.Z] - YYYY-MM-DD` section at the top of `CHANGELOG.md` terminated by a `---` separator line.
- If no matching `## [X.Y.Z]` heading exists, the release workflow leaves `RELEASE_NOTES.md` empty and relies on GitHub's `generate_release_notes: true` instead of dumping the full `CHANGELOG.md`.

## Commit & Workflow Conventions

- Commit messages must follow Conventional Commits (`commitlint.config.js`).
- Keep every `uses:` reference in `.github/workflows/release.yaml` pinned to a full 40-character commit SHA with a `# vX.Y.Z` version comment.
