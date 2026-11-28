# Prompt Optimizer

Standalone Orca / PMStudio plugin (`lklbescooperation.prompt-optimizer`) providing in-place prompt refinement with streaming preview, a quick mode picker popover, custom system prompts, reusable variables, and multi-provider model routing.

## Directory Structure

```text
PromptOptimizer/
├── .github/workflows/ci.yml           # CI validation & unit tests
├── scripts/validate-plugin.mjs        # Zero-dependency manifest & tree hash check
├── tests/                             # Core engine & manifest contract unit tests
├── ui/                                # Popover & full-page settings UI
├── worker/                            # Zero-dependency trusted-worker ESM modules
├── orca-plugin.json                   # Orca v2 plugin manifest (repository root)
├── package.json
└── pnpm-lock.yaml
```

## Local Development & Verification

Requires Node.js >= 24 and pnpm 12:

```bash
pnpm install --ignore-scripts
pnpm run check
```

- `pnpm run validate`: Validates `orca-plugin.json`, version parity with `package.json`, declared entry files, and computes `orca-plugin-tree-v1` SHA-256 content hashes.
- `pnpm run test`: Runs Vitest unit tests (`tests/*.test.mjs`).

## Release & PMStudio Integration

1. Update `version` in both `orca-plugin.json` and `package.json`, commit to `main`, and push a version tag:
   ```bash
   git tag vX.Y.Z
   git push origin main --tags
   ```
2. In `PMStudio`, sync the bundled runtime projection and update `bundled-plugins.json` + `config/bundled-plugin-sources.json`:
   ```bash
   pnpm run sync:prompt-optimizer -- --ref vX.Y.Z
   pnpm run verify:bundled-plugins
   ```

## Direct Git URL Installation

Because `orca-plugin.json` lives at the repository root with zero external runtime dependencies, users can also install or upgrade directly in PMStudio / Orca via Git URL:

```text
https://github.com/lklBESCooperation/PromptOptimizer.git
```
