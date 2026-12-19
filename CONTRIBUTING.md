# Contributing to docx-editor.dev

This guide covers setup, tests, and pull requests for the monorepo.

## Prerequisites

- [Bun](https://bun.sh/) at the version in `.bun-version`. CI uses the same version.
- [Node.js](https://nodejs.org/) 24, the CI and release workflow version.

These versions apply to repository development. Published packages declare their supported Node.js versions in their `engines` fields.

## Development setup

Clone the repository, install dependencies, and start the development server:

```bash
# Clone the repo
git clone https://github.com/eigenpal/docx-editor.git
cd docx-editor

# Install dependencies
bun install

# Start the dev server
bun run dev
# Open http://localhost:5173
```

Before you work on the engine, run `bun run reference:fetch`. It downloads ECMA-376 Parts 1 to 4 and writes a text copy and a subclause index of each part (`reference/README.md`). Git ignores these files, so run it in each new clone and each new git worktree. It needs Poppler (`pdftotext`). The repository includes reference summaries and XML schemas under `reference/`.

## Demo deployment builds

`bun run build:preview` builds five demos from workspace source and assembles `examples/parity/dist`. It checks assets and routing without a package build. CI runs this command on a clean checkout. Separate build and type checks verify package artifacts.

Vercel runs `bun run build:pdf` and `bun run build:preview` for production and preview deployments. `bun run build` retains the full package-backed demo build for local verification. Vercel runs `bun install --frozen-lockfile` with Git hooks disabled, preserving restored dependencies between deployments.

## Run tests

Run one test file during development:

```bash
bun test path/to/test.ts
```

Before submission, run the checks in [Make changes](#make-changes).

## Code style

[Update Bun](.github/workflows/update-bun.yml) checks stable releases daily. It waits at least seven days after the runtime, preview binary, and matching type packages ship. It opens one pull request per version for `.bun-version`, `@types/bun`, and `bun.lock`. Review the CI results before you approve the update. Closing the pull request skips that version.

Run `bun scripts/ci/update-bun.mjs` to check eligibility with the GitHub CLI. Add `--write` to apply the update locally.

Use `bun run lint` and `bun run format:check`. These scripts use `bun lint` and `bun fmt`. Pre-commit hooks run both checks. The lint configuration is `.oxlintrc.json`, and repository-specific rules live in `scripts/oxlint/docx-rules.mjs`.

```bash
# Manual lint/format
bun run lint:fix
bun run format
```

The pre-commit hook runs `bun fmt --staged` and `bun lint --no-script --staged --fix` with the repository file patterns. If a partially staged file needs a fix, Bun stops. Format or fix the file, then stage the intended changes again.

The hook then runs the full typecheck, parity, license, API, formatting, and lint checks. It prints the duration of each step. The hook and CI use the same formatting and lint commands.

## Contributor license agreement

You must sign the [Contributor License Agreement](CLA.md). The CLA assistant adds signing instructions to your first pull request.

## Make changes

1. Fork the repository and create a branch from `main`.
2. Read the [engine architecture](docs/architecture/production-engine-packages.md).
3. Keep each change focused.
4. Add or update package tests.
5. Verify the change:
   ```bash
   bun run typecheck
   bun run lint
   bun run format:check
   bun run test
   bun run check:parity
   bun run api:check
   bun run i18n:validate
   ```
6. Add a changeset for code changes with `bun changeset`. Documentation, test, and CI-only changes do not need one.
7. Submit a pull request against `main`.

## Architecture overview

The canonical OOXML tree is the only editing state. Layout reads that tree and produces painted pages.

The painted pages are the editable surface. Browser mutations become tree operations instead of document markup.

ProseMirror is a projection inside `packages/core/src/binding/`. It never reconstructs the canonical tree.

See the [engine architecture](docs/architecture/production-engine-packages.md) and [public architecture guide](docs/site/content/core/architecture.mdx).

## Write documentation

Follow the [Google developer documentation style guide](https://developers.google.com/style/highlights) for READMEs, guides, feature descriptions, and release notes.

- Lead with the task or behavior. Use active voice and address the reader as "you."
- Keep sentences to 20 words and paragraphs to six sentences. Give each sentence one idea.
- Use sentence-case headings, descriptive links, and exact identifiers in code formatting.
- State prerequisites, defaults, units, and limits near the relevant example.
- Explain failures and recovery. Link to details instead of repeating them in overviews.
- Keep implementation history in design and review records.

Every package needs a README with a title and purpose paragraph. Public packages also need an installation command. Keep the root package list complete, including conversion packages. Keep private workspace instructions separate from public installation instructions.

Run the documentation checks before submission:

```bash
bun run check:docs
```

The checks cover all package READMEs, package `docs/` guides, example READMEs, and site MDX pages. They check selected prose rules, README structure, documented API exports, and MDX expressions. They do not prove full style compliance or validate every link or example. Review sentence length, heading case, links, and example behavior separately.

For MDX source conventions, see [Site documentation source](docs/site/README.md). Check another authored guide with `bun run check:docs-style path/to/guide.md`.

## Agent instructions

The root [AGENTS.md](AGENTS.md) contains shared instructions and is tracked in Git. Update it when project conventions change.

## Public API surface

Every published package's `@public` exports are locked in `docs/api/<pkg-slug>/<entry>.api.md` snapshots generated by API Extractor. CI runs `bun run api:check` and fails on undocumented drift.

If you change a `@public` symbol — or add a new one — regenerate and commit the snapshot:

```bash
bun run --filter '@docx-editor.dev/<pkg>' build
bun run api:extract
git add docs/api/<pkg-slug>/
```

The CI error names the source file for each changed entry. For more information, see [Public API](AGENTS.md#public-api).

If you add a `DocxEditorProps` field or `DocxEditorRef` method, update `scripts/parity/parity.contract.json`. The contract records shared, Vue-deferred, and Vue-exclusive members. Run `bun run check:parity-contract` to check the change.

If you add a Vue composable, declare a `Use<Name>Return` interface and annotate its return type. This prevents internal engine types from expanding into the public snapshot.

If you add a published package, register it in `scripts/lib/packages.mjs`. Include its name, root, slug, TypeScript configuration, and build hint. Add `api:extract` and `api:check` scripts to the package. Delegate them to `../../scripts/api-extractor.mjs --package <name>`, with `--local` for extraction. Run `bun run api:extract` and `bun run docs:json` to generate the outputs.

### Generate JSON documentation

Run `bun run docs:json` to generate JSON from the public API. It writes one `docs/json/<pkg-slug>/<subpath>.json` file per published subpath and a root index.

Git ignores these files. Documentation sites clone the repository and run the generator during their builds. CI runs the same command to detect generation failures.

## Adapter parity

The editor ships React and Vue adapters. Both use `@docx-editor.dev/core` for document state, input, layout, paint, and serialization.

Put platform-neutral logic in core. Keep adapters limited to framework components, hooks, composables, and lifecycle integration.

Use `bun run check:parity` for adapter contract and surface parity. These checks do not establish browser behavior parity.

## Report bugs

Open a [GitHub issue](https://github.com/eigenpal/docx-editor/issues) with:

- Steps to reproduce.
- Expected and actual behavior.
- A sanitized `.docx` file, when relevant.

Every issue needs a `Bug`, `Feature`, or `Task` type. Maintainers also assign one `area:*` label and one `priority:*` label.

## License

Contributions to `packages/editor-api/`, `packages/pro/`, and `packages/docx-to-pdf/` use the EigenPal Pro License. Other code contributions use [Apache 2.0](LICENSE).

## Collaboration compatibility

After 2.18, changes to shared document behavior need an explicit compatibility assessment. Run `bun run collaboration:change`, then follow the [collaboration compatibility policy](docs/architecture/collaboration-compatibility.md). The policy covers version decisions, published-release tests, migration rehearsal, and release checks. Public document APIs must retain the Office.js contract.
