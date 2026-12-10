// Keeps this package in step with core's font substitution table
// (`packages/core/src/layout/font-substitution-table.ts`), the one list of substitutes:
//
//   - `src/font-substitution-table.generated.ts` is a copy of that file. The package imports
//     the copy, so it needs no other package at run time and its build stays inside it.
//   - The substitute tables in the docs are written from it, so the docs never list a
//     substitute that the code does not use.
//
// Run: `bun run substitutions:sync` in packages/fonts. `--check` fails when the copy or a doc
// is out of date; `src/__tests__/substitution-table.test.ts` runs the same check in CI.

import { readFileSync, writeFileSync } from 'node:fs';
import {
  FONT_SUBSTITUTIONS,
  type FontSubstitute,
  type FontSubstituteMatch,
} from '../../core/src/layout/font-substitution-table.ts';

const ROOT = new URL('../../../', import.meta.url);

const TABLE_SOURCE = 'packages/core/src/layout/font-substitution-table.ts';
const TABLE_COPY = 'packages/fonts/src/font-substitution-table.generated.ts';

/** The package's copy of core's table, as the sync writes it. */
export function tableCopy(): string {
  return (
    `// GENERATED from ${TABLE_SOURCE} by scripts/substitution-sync.ts — do not edit.\n` +
    '// Edit the table in core, then run `bun run substitutions:sync` in packages/fonts.\n\n' +
    readFileSync(new URL(TABLE_SOURCE, ROOT), 'utf8')
  );
}

/** Each doc that carries the table, with the comment syntax of its format. */
export const SUBSTITUTION_DOCS: readonly { readonly path: string; readonly mdx: boolean }[] = [
  { path: 'packages/fonts/README.md', mdx: false },
  { path: 'docs/site/content/guides/font-resolution.mdx', mdx: true },
  { path: 'docs/site/content/recipes/configure-fonts.mdx', mdx: true },
];

const MATCH_TEXT: Readonly<Record<FontSubstituteMatch, string>> = {
  metric: 'Same widths',
  'near-metric': 'Widths within 1%',
  similar: 'Similar widths',
  coverage: 'Different widths',
};

const cell = (substitute: FontSubstitute | undefined): string =>
  substitute ? `${substitute.family} (${MATCH_TEXT[substitute.match].toLowerCase()})` : '—';

/**
 * The Markdown table: every family with a substitute, apart from the East Asian families,
 * which have their own guide. `packagedFonts()` serves a packaged substitute, or else the
 * fallback face; `googleFonts()` serves a Google substitute, or else the packaged one.
 */
export function substitutionTable(): string {
  const rows = FONT_SUBSTITUTIONS.filter(
    (row) =>
      row.substitutes.length > 0 &&
      !row.substitutes.some(
        (one) => one.family === 'Noto Sans CJK JP' || /^Noto Sans (JP|SC|TC|KR)$/.test(one.family)
      )
  );
  const header = ['Document font', '`packagedFonts()`', '`googleFonts()`'];
  const body = rows.map((row) => {
    const own = row.substitutes.find((one) => one.source === 'packaged');
    const named = row.substitutes.find((one) => one.source === 'fallback');
    const google = row.substitutes.find((one) => one.source === 'google');
    return [
      [row.family, ...(row.aliases ?? [])].join(', '),
      cell(own ?? named),
      // `googleFonts()` serves a family with no Google substitute from the package.
      google ? cell(google) : own ? 'Packaged face' : '—',
    ];
  });
  // Padded as the formatter pads a Markdown table, so a formatted doc stays current.
  const widths = header.map((title, column) =>
    Math.max(title.length, ...body.map((cells) => cells[column]!.length))
  );
  const line = (cells: readonly string[]) =>
    `| ${cells.map((text, column) => text.padEnd(widths[column]!)).join(' | ')} |`;
  return [
    line(header),
    `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`,
    ...body.map(line),
  ].join('\n');
}

const markers = (mdx: boolean): readonly [string, string] =>
  mdx
    ? [
        '{/* font-substitutions:start — generated, edit packages/core/src/layout/font-substitution-table.ts */}',
        '{/* font-substitutions:end */}',
      ]
    : [
        '<!-- font-substitutions:start — generated, edit packages/core/src/layout/font-substitution-table.ts -->',
        '<!-- font-substitutions:end -->',
      ];

/** The doc text with its generated block replaced. */
export function withTable(text: string, mdx: boolean, path: string): string {
  const [start, end] = markers(mdx);
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from < 0 || to < from) throw new Error(`${path}: no font-substitutions markers`);
  return `${text.slice(0, from + start.length)}\n\n${substitutionTable()}\n\n${text.slice(to)}`;
}

/** The generated files that are out of date: the table copy and the docs. */
export function staleSubstitutionFiles(): readonly string[] {
  const stale = SUBSTITUTION_DOCS.filter(({ path, mdx }) => {
    const text = readFileSync(new URL(path, ROOT), 'utf8');
    return withTable(text, mdx, path) !== text;
  }).map(({ path }) => path);
  const copy = new URL(TABLE_COPY, ROOT);
  let current = '';
  try {
    current = readFileSync(copy, 'utf8');
  } catch {
    // A missing copy is out of date.
  }
  return current === tableCopy() ? stale : [TABLE_COPY, ...stale];
}

if (import.meta.main) {
  if (process.argv.includes('--check')) {
    const stale = staleSubstitutionFiles();
    if (stale.length > 0) {
      console.error(`Out of date: ${stale.join(', ')}. Run bun run substitutions:sync.`);
      process.exit(1);
    }
  } else {
    writeFileSync(new URL(TABLE_COPY, ROOT), tableCopy());
    for (const { path, mdx } of SUBSTITUTION_DOCS) {
      const url = new URL(path, ROOT);
      writeFileSync(url, withTable(readFileSync(url, 'utf8'), mdx, path));
    }
  }
}
