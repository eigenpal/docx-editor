/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.insertText(text, 'Replace')` over the start or end of a hyperlink (`w:hyperlink`,
// `CT_Hyperlink`, ECMA-376 Part 1 §17.16.22) or an inline content control (`w:sdt`,
// `CT_SdtRun`, §17.5.2.31) keeps the new text in that container, untracked and with
// `TrackMineOnly`. The browser editor keeps typed text there in the same way.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { docx } from './support/docx.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const CONTAINERS = [
  ['hyperlink', `<w:hyperlink w:anchor="t">${run('see teh')}</w:hyperlink>`, 'w:hyperlink'],
  [
    'content control',
    `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${run('see teh')}</w:sdtContent></w:sdt>`,
    'w:sdtContent',
  ],
] as const;

describe.each(CONTAINERS)('replacing text at the edge of a %s', (_, container, tag) => {
  for (const mode of ['Off', 'TrackMineOnly'] as const) {
    for (const [word, replacement, expected] of [
      ['teh', 'the', 'see the'],
      ['see', 'saw', 'saw teh'],
    ] as const) {
      test(`"${word}" replaced, ${mode}: the new text stays inside`, async () => {
        const runtime = await DocxEditor.createServer(
          docx(`<w:p>${run('Head ')}${container}${run(' cat')}</w:p>`),
          { author: 'Ada' }
        );
        try {
          await runtime.run(async (context) => {
            context.document.changeTrackingMode = mode;
            context.document.body.search(word).getFirst().insertText(replacement, 'Replace');
            await context.sync();
          });
          const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
          const inner = new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, 's').exec(xml)?.[1] ?? '';
          const shown = [...inner.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
            .map((run) => run[1])
            .join('');
          expect(shown).toBe(expected);
        } finally {
          runtime.dispose();
        }
      });
    }
  }
});
