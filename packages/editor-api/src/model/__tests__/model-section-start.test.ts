/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `PageSetup.sectionStart`: how a section starts relative to the one before it. It is the
// section's own `w:type` (ECMA-376 §17.6.22, `ST_SectionMark` §17.18.77), so it describes the
// section break BEFORE the section, and an absent element reads as a new page.

import { describe, expect, test } from 'bun:test';
import { createServer } from '../../runtime/server.ts';
import { SectionStart } from '../../index.ts';
import { docx, mainXmlOf, p } from './support/documents.ts';

const TWO_SECTIONS = (secondType = '') =>
  docx(
    `${p('First')}<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>End</w:t></w:r></w:p>` +
      `${p('Second')}<w:sectPr>${secondType}<w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`
  );

describe('PageSetup.sectionStart', () => {
  test('reads each section start in the Office.js spelling', async () => {
    for (const [type, expected] of [
      ['', 'NewPage'],
      ['<w:type w:val="continuous"/>', 'Continuous'],
      ['<w:type w:val="evenPage"/>', 'EvenPage'],
      ['<w:type w:val="oddPage"/>', 'OddPage'],
      ['<w:type w:val="nextColumn"/>', 'NewColumn'],
    ] as const) {
      const runtime = await createServer(TWO_SECTIONS(type));
      try {
        const starts = await runtime.run(async (context) => {
          const first = context.document.sections.getFirst();
          const second = first.getNext();
          first.pageSetup.load('sectionStart');
          second.pageSetup.load('sectionStart');
          await context.sync();
          return [first.pageSetup.sectionStart, second.pageSetup.sectionStart];
        });
        expect(starts).toEqual(['NewPage', expected]);
      } finally {
        runtime.dispose();
      }
    }
  });

  test('writes Continuous and NewPage as the section w:type', async () => {
    const runtime = await createServer(TWO_SECTIONS());
    try {
      await runtime.run(async (context) => {
        const second = context.document.sections.getFirst().getNext();
        second.pageSetup.sectionStart = SectionStart.continuous;
        await context.sync();
      });
      expect(await mainXmlOf(runtime)).toContain('<w:sectPr><w:type w:val="continuous"/>');
      await runtime.run(async (context) => {
        const second = context.document.sections.getFirst().getNext();
        second.pageSetup.sectionStart = 'NewPage';
        await context.sync();
      });
      // An absent `w:type` already means a new page, so the write removes it.
      expect(await mainXmlOf(runtime)).not.toContain('<w:type');
    } finally {
      runtime.dispose();
    }
  });

  test('refuses the kinds layout cannot paginate, and unknown values', async () => {
    const runtime = await createServer(TWO_SECTIONS());
    try {
      for (const [value, code] of [
        ['EvenPage', 'NotSupported'],
        ['OddPage', 'NotSupported'],
        ['NewColumn', 'NotSupported'],
        ['Sideways', 'InvalidArgument'],
      ] as const) {
        await runtime.run(async (context) => {
          const setup = context.document.sections.getFirst().pageSetup;
          expect(() => {
            setup.sectionStart = value as 'NewPage';
          }).toThrow(expect.objectContaining({ code }));
        });
      }
      expect(await mainXmlOf(runtime)).not.toContain('<w:type');
    } finally {
      runtime.dispose();
    }
  });

  test('refuses under change tracking, as every page setup write does', async () => {
    const runtime = await createServer(TWO_SECTIONS(), { author: 'Writer' });
    try {
      await runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        context.document.sections.getFirst().getNext().pageSetup.sectionStart = 'Continuous';
        await expect(context.sync()).rejects.toMatchObject({ code: 'NotSupported' });
      });
      expect(await mainXmlOf(runtime)).not.toContain('<w:type');
    } finally {
      runtime.dispose();
    }
  });
});
