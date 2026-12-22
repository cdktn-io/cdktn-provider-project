# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a Projen (https://projen.io) project template for creating CDKTF (CDK for Terraform) pre-built provider binding repositories. This is a fork maintained by CDK Terrain (cdktn.io) after HashiCorp's sunset announcement on December 10, 2025.

**Purpose**: This repository generates the structure and workflows for individual provider repositories. Changes made here propagate to all downstream provider repos (managed at cdktn-io/cdktn-repository-manager).

## Key Concepts

- **Provider Projects**: This template is used to bootstrap provider repos (e.g., `cdktn-provider-aws`, `cdktn-provider-google`) that contain pre-built TypeScript, Python, Java, C#, and Go bindings for Terraform providers
- **Projen-based**: Everything is code-generated from `.projenrc.ts` - never manually edit generated files
- **Downstream Impact**: Changes here affect hundreds of provider repositories when they upgrade to newer versions of `@cdktn/provider-project`

## Common Commands

### Development
```bash
npx projen                    # Regenerate all project files from .projenrc.ts
pnpm run build                # Compile TypeScript and run all build steps
pnpm run compile              # Compile TypeScript only
pnpm test                     # Run Jest tests
pnpm run eslint               # Lint TypeScript files
pnpm run eslint:fix           # Fix auto-fixable linting issues
pnpm run validate-workflows   # Validate GitHub Actions workflow YAML files
```

### Testing Changes
```bash
pnpm link --global            # Create a local link for testing in provider repos
# In a provider repo:
pnpm link --global @cdktn/provider-project
npx projen                    # Apply the linked version
```

## Architecture

### Core Components

**`src/index.ts` - CdktnProviderProject Class**
The main export. Creates a Jsii project with:
- Multi-language package publishing (npm, PyPI, Maven, NuGet, Go)
- GitHub Actions workflows for build, release, and provider upgrades
- Automated dependency management and version bumping
- Provider-specific configuration (namespace, version constraints)
- Custom runners for memory-intensive builds (configurable via `useCustomGithubRunner`)

**Configuration Files Generated for Provider Repos:**

**NOTE**: For Legacy support these MUST not be renamed

- `cdktf.json` - Tells `cdktf get` which provider to fetch
- `src/version.json` - Tracks the actual provider version after fetch
- Custom GitHub workflows for provider upgrades, auto-merge, and releases

### Component Modules

Each file in `src/` adds specific functionality to generated provider projects:

- **`cdktf-config.ts`**: Sets up CDKTF dependencies, creates fetch task (`cdktf get`), configures build scripts
- **`provider-upgrade.ts`**: Daily cron workflow that checks for new provider versions and creates auto-merge PRs
- **`readme.ts`**: Generates comprehensive README with package installation instructions for all languages
- **`auto-approve.ts` / `automerge.ts`**: GitHub workflows for automated PR approval/merging
- **`copyright-headers.ts`**: Adds HashiCorp copyright headers using the `copywrite` tool
- **`lock-issues.ts`**: Auto-locks resolved issues after 90 days
- **`github-issues.ts`**: Issue templates and bot configurations

### Scripts (Generated for Provider Repos)

**`src/scripts/check-for-upgrades.ts`**
Compares current provider version against Terraform Registry to detect new releases.

**`src/scripts/should-release.ts`**
Determines if a release is needed by comparing `version.json` against the last git tag.

### Key Workflow Patterns

**Provider Update Flow:**
1. `provider-upgrade` workflow runs daily (randomized cron between 3-4am)
2. Checks Terraform Registry for new provider version
3. If available, runs `pnpm run fetch` (which executes `cdktn get`)
4. Adds copyright headers back (they get nuked by fetch)
5. Creates PR with appropriate semantic commit message (`feat:` for minor, `fix:` for patch)
6. Auto-approve and auto-merge labels trigger automated merge

**Release Flow:**
1. Build workflow runs on every push
2. `should-release.js` compares `src/version.json` against git tags
3. If changes detected, release workflow publishes to all package registries
4. Custom `unconditional-bump` task sets version in package.json for Go docs

**Self-Mutation Flow (projen >=0.104.29):**
1. `build` fails on purpose when the build changed files, and uploads `repo.patch`
2. A separate `self-mutation.yml` workflow, triggered by `workflow_run` on build
   completion, checks out the build's `head_sha`, applies the patch with
   `scripts/apply-self-mutation-patch.js` (chunked, so it gets past `git apply`'s
   ~1GiB limit) and pushes with `--force-with-lease`. It has secrets and handles an
   unreviewed commit, so nothing from the PR may run in it: the script is fetched
   from the default branch, and the App token is minted last and only given to the
   push. `src/self-mutation-patch-step.ts` reworks projen's job to guarantee this
3. The push triggers a fresh build; only `build` and `package-*` are required checks
- `workflow_run` workflows run from the **default branch**, so a PR cannot
  self-mutate until `self-mutation.yml` is on that repo's `main`

**Memory Management:**
- Default GitHub runners: 7GB (heap limit 6656 MiB, ~6.5GB)
- Custom runners: 32GB advertised, but only **~24GB usable** -- Depot reserves 8GB
  of `depot-ubuntu-24.04-8` for the in-memory disk accelerator (a RAM disk), and
  the workspace itself lives on it. Size the heap against 24GB, not 32GB.
- Custom-runner heap limit: 20480 MiB (20GB)
- Set via `NODE_OPTIONS` environment variable: `--max-old-space-size`
- Override per provider with the `nodeHeapSizeMb` option (positive integer,
  MiB). Only do this for a provider that has demonstrably OOMed on the default.
- The ceiling must sit below *usable* RAM or V8 never collects and the kernel
  OOM-kills the job. The signature is a step stuck `in_progress` with a null
  `completedAt`, no step reporting failure, and a job burning ~12-13m instead of
  ~4m. See #34.
- Two earlier values got this wrong by measuring against the advertised 32GB:
  31744 MiB (~97%) until #38, then 28672 MiB (~90%). Both sat above the ~24GB
  real ceiling, so the first reduction changed nothing -- datadog died at 12m21s
  on 31744 and again at 12m23s/12m40s on 28672. datadog's `package:go` was
  verified passing at 16384 (`Create go artifact` 3m01s, run 30824787291); 20480
  is the shipped default.

## Important Configuration Details

### GitHub Actions Pinning
All GitHub Actions use pinned commit SHAs (not version tags) for security. Update both:
1. `.projenrc.ts` (this repo)
2. `src/index.ts` (for generated provider repos)

### JSII and TypeScript Versions
**CRITICAL**: JSII and TypeScript must use the same major/minor version range.
- Example: `jsiiVersion: "~5.8.0"` requires `typescriptVersion: "~5.8.0"`
- This constraint exists in both `.projenrc.ts` and provider project options

### Package Naming Convention
Generated packages follow this pattern:
- **npm**: `@{namespace}/provider-{providerName}`
- **Python**: `{namespace}-provider-{providerName}`
- **Go**: `github.com/{githubNamespace}/cdktn-provider-{providerName}-go`
- **NuGet**: `{NuGetOrg}.Providers.{ProviderName}`
- **Maven**: `{mavenOrg}.providers.{providerName}`

Special cases: `null` and `random` providers get `_provider` suffix in Maven to avoid keyword conflicts.

## Deprecation Workflow

When `isDeprecated: true`:
- Disables dependency upgrades
- Skips provider upgrade workflow
- Adds deprecation notice to README
- Go packages get a `// Deprecated:` comment prepended to `go.mod` during the Go publish job
- npm, PyPI, Maven and NuGet deprecation is a manual maintainer step (see the README runbook); the automated `deprecate` job was removed because provider repos hold no `NPM_TOKEN` (npm publishes via OIDC, which cannot authorize `npm deprecate`)

## Testing Strategy

Tests use snapshot testing via `synthSnapshot()` helper:
- Generates a full Projen project in memory
- Captures all generated files
- Compares against committed snapshots
- Update snapshots: `pnpm test -u`
- jest 30 runs with `NODE_OPTIONS=--experimental-vm-modules` (set on the projen
  `test` task): projen >=0.105 bundles ESM-only `dax`, which every suite that
  imports projen loads. Running `npx jest` directly needs the same variable,
  and **Node >= 24.9** (jest only supports `require(esm)` there; on 22.x it fails
  with "Must use import to load ES Module"). CI runs `workflowNodeVersion` 24.18.0.

Key test scenarios:
- Minimal configuration
- Custom GitHub runners
- Deprecated providers
- Various version range syntaxes
- Maven/NuGet org overrides

## Making Changes

1. **Modify `.projenrc.ts` or `src/` files** - Never edit generated files directly
2. **Run `npx projen`** - Regenerates all project files
3. **Run tests** - `npm test`
4. **Validate workflows** - Happens automatically in post-compile, checks YAML against schemas
5. **Test in a provider repo** - Use `pnpm link --global` for local testing
6. **Commit and release** - Auto-release on main branch (if not paths-ignored)

## Fork-Specific Context

This fork (cdktn.io) continues development after HashiCorp's sunset. With a Phased approach.
- Generated provider repos depend on the `cdktn` and `cdktn-cli` packages (see `src/cdktf-config.ts`). Some *filenames* still say `cdktf` (`src/cdktf-config.ts`, and `cdktf.json`, which is deliberately NOT renamed for legacy support) — treat any remaining `cdktf` mention in prose as stale and verify against the source.
- Default `githubNamespace` updated to "cdktn-io" due to Hashicorp maintaining copyright over original cdtkf/cdk.tf/terraform-cdk orgs, repositories and package names.
- Maintain support custom namespaces for organizations wanting to publish their own provider bindings

## Common Gotchas

- **Don't manually edit workflow YAML files** - Modify the Projen components in `src/` instead
- **Provider repos need secrets** - MAVEN_*, NUGET_USERNAME, GH_TOKEN and the GitHub App credentials for publishing; npm, PyPI and NuGet publish via OIDC trusted publishing, so NPM_TOKEN / TWINE_* exist only when `npmTrustedPublishing` / `pypiTrustedPublishing` are off, and NUGET_API_KEY is gone -- NuGet.org expired those keys on 2026-11-01, so `release_nuget` mints a short-lived one per run via `NuGet/login` and NUGET_USERNAME carries the nuget.org username of whoever *created* the repo's trust policy (all managed by a separate project called the "cdktn-repository-manager")
- **Fetch nukes src/ directory** - Copyright headers must be re-added after `cdktf get`
- **version.json has exactly one entry** - Multi-provider projects are not supported
- **Release task is conditional** - Controlled by `should-release.js`, use `unconditional-release` to force
