/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { readFileSync } from 'node:fs';
import { emojiFonts } from '../../fonts/src/emoji.ts';

// Exercise the real resolver with the pinned files, without network access.
export const fixtureEmojiFonts = emojiFonts({
  fetcher: (async (input: RequestInfo | URL) => {
    const file = String(input).split('/').pop()!;
    const bytes = readFileSync(new URL(`../../fonts/test/emoji/${file}`, import.meta.url));
    return new Response(new Uint8Array(bytes));
  }) as typeof fetch,
});
