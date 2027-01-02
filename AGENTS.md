# AGENTS.md

Repository guidance and local verification commands for contributors and coding agents.

## Repository Layout

- Root (`src/`, `package.json`, `esbuild.config.js`): VS Code extension (`block-clip`).
- `intellij-plugin/`: IntelliJ Platform plugin (Kotlin/Gradle).
- `userscript/`: Companion browser userscripts (single-file standalone scripts).
- `.github/workflows/ci.yaml`: Parallel CI jobs (`vscode` and `intellij`) with commitlint and strict Biome checks.
- `.github/workflows/release.yaml`: Tagged (`v*`) release workflow with isolated read-only build jobs, manifest version verification, `SHA256SUMS.txt`, and SLSA build provenance.

## Local Verification Commands

```bash
# Install dependencies (simple-git-hooks auto-skips when CI is set)
pnpm install --frozen-lockfile

# Strict Biome lint & format check (fails on errors and warnings)
pnpm run check

# TypeScript checkJs type-check for standalone userscripts
pnpm run typecheck:userscript

# TypeScript compilation, userscript type-check, Biome check, and Node unit tests
pnpm test

# Bundle and package the VS Code extension (.vsix)
pnpm exec vsce package --no-dependencies

# Validate commit messages against Conventional Commits
pnpm exec commitlint --from HEAD~1 --to HEAD

# Run IntelliJ JUnit tests and build plugin ZIP
cd intellij-plugin && ./gradlew test buildPlugin
```

## Release Preflight

Before pushing a `vX.Y.Z` tag, verify that `package.json` (`version`) and `intellij-plugin/build.gradle.kts` (`version`) both match `X.Y.Z`, and that `pnpm run typecheck:userscript`, `pnpm test`, `pnpm exec vsce package --no-dependencies`, and `./gradlew test buildPlugin` all succeed.

## Conventions

- **Formatting & Linting**: Biome runs with `"recommended": true` and `--error-on-warnings`. Run `pnpm run format` to auto-format and fix underlying diagnostics instead of disabling recommended rules.
- **Commit Messages**: Conventional Commits are enforced locally (`commit-msg` hook) and in CI (`commitlint`).
- **CI Checks**: Pull requests run two parallel jobs (`vscode` and `intellij`). The `intellij` job skips Gradle cleanly when neither `intellij-plugin/` nor `.github/workflows/ci.yaml` changed.
- **Pull Request Triage**: When handling PRs, categorize and act as follows:
  - **Valuable to merge**: Summarize the findings and report to the maintainer; wait for explicit confirmation before merging.
  - **Objections / changes needed**: Request changes directly with concrete feedback so the author can revise.
  - **No merge value**: Close directly with a brief rationale.
