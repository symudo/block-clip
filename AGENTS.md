# AGENTS.md

Guidelines for contributors and coding agents working in this repository.

## Local Verification Commands

Run the same checks that CI enforces before committing or opening a pull request:

```bash
# Strict Biome lint & format check (fails on errors and warnings)
pnpm run check

# TypeScript compilation, Biome check, and unit tests
pnpm test

# Bundle the VS Code extension with esbuild
pnpm run build

# Validate commit messages against Conventional Commits (commitlint)
pnpm exec commitlint --from HEAD~1 --to HEAD
```

To auto-format files with Biome:

```bash
pnpm run format
```

When modifying `intellij-plugin/` or `.github/workflows/ci.yaml`, also run the IntelliJ plugin tests if a JDK 21 environment is available:

```bash
cd intellij-plugin && ./gradlew test
```

## Conventions

- **Commit messages**: Follow [Conventional Commits](https://www.conventionalcommits.org/) (`@commitlint/config-conventional`). Both the local `commit-msg` git hook and CI validate commit messages with `pnpm exec commitlint`.
- **Linting & formatting**: Biome runs with `"recommended": true` and `--error-on-warnings`. Do not disable recommended rules to silence diagnostics; fix the underlying code issues instead.
- **Git hooks**: `simple-git-hooks` is configured locally via `pnpm install` (`prepare` script) and skipped automatically when `CI` is set.
