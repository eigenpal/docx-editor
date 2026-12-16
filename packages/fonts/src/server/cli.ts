// `docx-editor-fonts`: the command-line form of `mirrorFonts()`.

import { EMOJI_FACES } from '../emoji-catalog.ts';
import { parseArgs } from 'node:util';
import { mirrorFonts, type MirrorReport } from './node.ts';

const USAGE = `Usage: docx-editor-fonts mirror <directory> [options]

Mirror Google Fonts or save only the emoji fonts and their notices.

Options:
  --emoji-only         Save Twemoji Mozilla, Noto Emoji, and their license notices
  --families <a,b>     Only these families, for example Carlito,Tinos
  --cjk                Include the Chinese, Japanese, and Korean faces (23.6 MB)
  --check              Download nothing; exit 1 when a file is missing or invalid
  --concurrency <n>    Downloads at once, 1 to 16 (default 4)
  -h, --help           Show this help

Run it from a project that depends on @docx-editor.dev/fonts, or name the package:
  npx -p @docx-editor.dev/fonts docx-editor-fonts mirror public/fonts
`;

/** Where the command writes, and its transport. Replaceable in tests. */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly fetch?: typeof fetch;
}

const processIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

/**
 * Run the command with `argv` (without the program name). Resolves to the exit code: 0 when
 * the mirror is complete, 1 when a file is missing, invalid, or failed, 2 for a usage error
 * such as an unknown family.
 */
export async function runCli(argv: readonly string[], io: CliIo = processIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        'emoji-only': { type: 'boolean' },
        families: { type: 'string' },
        cjk: { type: 'boolean' },
        check: { type: 'boolean' },
        concurrency: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.stdout(USAGE);
    return 0;
  }
  const [command, directory, ...extra] = positionals;
  if (command !== 'mirror' || !directory || extra.length > 0) {
    io.stderr(USAGE);
    return 2;
  }
  const concurrency = values.concurrency === undefined ? undefined : Number(values.concurrency);
  if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency > 0)) {
    io.stderr(`--concurrency must be a positive integer\n`);
    return 2;
  }
  if (values['emoji-only'] && (values.families !== undefined || values.cjk)) {
    io.stderr('--emoji-only cannot be combined with --families or --cjk\n');
    return 2;
  }
  const families = values['emoji-only']
    ? EMOJI_FACES.map((face) => face.family)
    : values.families
        ?.split(',')
        .map((family) => family.trim())
        .filter(Boolean);
  if (families && families.length === 0) {
    io.stderr(`--families needs at least one family name\n`);
    return 2;
  }
  let report: MirrorReport;
  try {
    report = await mirrorFonts({
      directory,
      ...(families ? { families } : {}),
      cjk: values.cjk === true,
      check: values.check === true,
      ...(concurrency ? { concurrency } : {}),
      ...(io.fetch ? { fetch: io.fetch } : {}),
    });
  } catch (error) {
    // An unknown family or an invalid option: the message names the value.
    if (error instanceof TypeError || error instanceof RangeError) {
      io.stderr(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
  print(report, values.check === true, directory, io);
  return report.ok ? 0 : 1;
}

function print(report: MirrorReport, check: boolean, directory: string, io: CliIo): void {
  for (const key of report.missing) io.stderr(`missing  ${key}\n`);
  for (const key of check ? report.invalid : []) io.stderr(`invalid  ${key}\n`);
  for (const { key, diagnostic } of report.failed) io.stderr(`failed   ${key}: ${diagnostic}\n`);
  const summary = check
    ? `${report.present} of ${report.total} files valid in ${directory}`
    : `${report.present + report.downloaded.length} of ${report.total} files in ${directory}` +
      ` (${report.downloaded.length} downloaded, ${report.invalid.length} replaced)`;
  (report.ok ? io.stdout : io.stderr)(`${summary}\n`);
}
