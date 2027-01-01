/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import {
  tableTemplate,
  captions,
  tableStyle,
} from '../../../../core/src/editor/__tests__/new-table-fixture.ts';
import { createServer } from '../../runtime/server.ts';
import { mainXmlOf, reopen } from './support/documents.ts';

test('range, paragraph and body insertions resolve document settings before writing cell values', async () => {
  const runtime = await createServer(tableTemplate());
  try {
    await runtime.run(async (context) => {
      const body = context.document.body;
      const first = body.paragraphs.getFirst().insertTable(1, 1, 'After', [['Bank']]);
      await context.sync();
      first.load('style,values');
      await context.sync();
      expect(first.style).toBe('Blue grid');
      expect(first.values).toEqual([['Bank']]);
      first.style = 'Plain grid';
      await context.sync();
      body
        .search('Summary')
        .getFirst()
        .insertTable(1, 1, 'Before', [['Channel']]);
      await context.sync();
      body.insertTable(1, 1, 'End', [['Spring']]);
      await context.sync();
    });
    const saved = await reopen(runtime);
    try {
      const doc = await mainXmlOf(saved);
      expect(doc.match(/w:tblStyle w:val="Ocean"/g)).toHaveLength(2);
      expect(doc.match(/w:tblStyle w:val="Plain"/g)).toHaveLength(1);
      expect(doc.match(/ SEQ Table /g)).toHaveLength(3);
      expect(doc.match(/ STYLEREF 1 /g)).toHaveLength(3);
      for (const [i, name] of ['Bank', 'Channel', 'Spring'].entries()) {
        const part = doc.split('<w:tbl>')[i + 1]!;
        expect(part.split('</w:tbl>')[0]).toContain('>' + name + '<');
        const caption = part.split('</w:tbl>')[1]!.split('</w:p>')[0]!;
        expect(caption.split('SEQ Table')[1]).toContain('>' + (i + 1) + '<');
      }
    } finally {
      saved.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

for (const pos of ['above', 'below']) {
  test('review a tracked insertion and the caption ' + pos + ' it after saving', async () => {
    const input = tableTemplate(tableStyle + captions('w:pos="' + pos + '"'));
    const runtime = await createServer(input, { author: 'Reviewer' });
    try {
      await runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        context.document.body
          .search('Summary')
          .getFirst()
          .insertTable(1, 1, 'Before', [['Spring']]);
        await context.sync();
      });
      const proposed = await mainXmlOf(runtime);
      expect(proposed).toContain(' SEQ Table ');
      expect(proposed).toContain('w:author="Reviewer"');
      expect(proposed.indexOf('SEQ Table') < proposed.indexOf('<w:tbl>')).toBe(pos === 'above');
      for (const accept of [false, true]) {
        const saved = await reopen(runtime);
        try {
          await saved.run(async (context) => {
            const revisions = context.document.body.revisions;
            if (accept) revisions.acceptAll();
            else revisions.rejectAll();
            await context.sync();
          });
          const xml = await mainXmlOf(saved);
          expect(xml).not.toContain('<w:ins ');
          expect(xml).toContain('>Survey<');
          expect(xml).toContain('>Summary<');
          expect(xml.match(/<w:p[ >]/g)).toHaveLength(accept ? 4 : 2);
          for (const marker of [
            '>Spring<',
            '<w:tbl>',
            ' SEQ Table ',
            'w:val="Caption"',
            'w:val="Ocean"',
          ]) {
            expect(xml.includes(marker)).toBe(accept);
          }
        } finally {
          saved.dispose();
        }
      }
    } finally {
      runtime.dispose();
    }
  });
}
