// Populate the demo mirror from the repository copies. CI builds need no font downloads.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { mirrorFonts } from '@docx-editor.dev/fonts/server/node';

const report = await mirrorFonts({
  directory: fileURLToPath(new URL('../../.cache/pdf/emoji/', import.meta.url)),
  families: ['Twemoji Mozilla', 'Noto Emoji'],
  fetch: async (url) => {
    const file = new URL(url).pathname.split('/').pop();
    return new Response(
      await readFile(new URL(`../../packages/fonts/test/emoji/${file}`, import.meta.url))
    );
  },
});
if (!report.ok) throw new Error(JSON.stringify(report.failed));
