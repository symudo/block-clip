# AGENTS.md

Repository guidance and local verification commands for contributors and coding agents.

## Repository Layout

- Root (`src/`, `package.json`, `esbuild.config.js`): VS Code extension (`block-clip`).
- `intellij-plugin/`: IntelliJ Platform plugin (Kotlin/Gradle).
- `userscript/`: Browser userscript.
- `.github/workflows/ci.yaml`: Parallel CI jobs (`vscode` and `intellij`).

## Local Verification Commands

Run these commands to reproduce the exact checks executed in `.github/workflows/ci.yaml`.

### VS Code Extension

Install dependencies:

```bash
pnpm install --frozen-lockfile
```

Lint and format check (Biome):

```bash
pnpm run check
```

Type check (`tsc -p ./`), lint (Biome), and Node unit tests:

```bash
pnpm test
```

Production bundle (`vscode:prepublish` / `esbuild.config.js --production`) and VSIX packaging:

```bash
pnpm exec vsce package --no-dependencies
```

### IntelliJ Plugin

Run JUnit tests and build the release plugin ZIP (`intellij-plugin/build/distributions/*.zip`):

```bash
cd intellij-plugin && ./gradlew test buildPlugin
```

## Conventions

- **Formatting & Linting**: Enforced via Biome (`biome.json`). Run `pnpm run format` to auto-format if needed, and verify with `pnpm run check`.
- **Commit Messages**: Conventional Commits are enforced via `commitlint` (`commitlint.config.js`), e.g. `feat:`, `fix:`, `ci:`, `chore:`, `docs:`.
- **CI Checks**: Pull requests run two parallel jobs (`vscode` and `intellij`). The `intellij` job detects changes under `intellij-plugin/` or `.github/workflows/ci.yaml` and skips Gradle execution cleanly when neither path changed.
