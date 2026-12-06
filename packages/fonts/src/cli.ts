#!/usr/bin/env node
// The `docx-editor-fonts` executable. See `server/cli.ts`.
import { runCli } from './server/cli.ts';

void runCli(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
);
