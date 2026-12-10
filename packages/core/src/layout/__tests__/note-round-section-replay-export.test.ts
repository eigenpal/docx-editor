// A byte export replays a section's result between the rounds of one footnote reserve walk.
// The replay key leaves out whether a pass is provisional: a round cut at a block limit
// finalizes page fields again in a later pass. So a section kept in a cut round can replay in
// the complete round after it. Each `w:sectPr` (CT_SectPr, ECMA-376 Part 1, 17.6.18) has a
// local body layout, and page-count fields finalize after the sections are combined. The
// replayed pages must equal the pages of a walk without replays, and a NUMPAGES field must
// show the final page count.

import { describe, expect, mock, test } from 'bun:test';
import * as replay from '../note-round-section-replay.ts';
import type { SectionRoundInputs } from '../note-round-section-replay.ts';

// Captured before mocking: the namespace bindings are live and would point at the wrappers.
const original = { ...replay };
let replaysOff = false;
/** The inputs of a round cut at a block limit, as the multi-section pass sees it. */
const cutRounds = new WeakSet<SectionRoundInputs>();
/** Whether the result each section session keeps came from a cut round. */
const keptFromCutRound = new WeakMap<object, boolean>();
let crossings = 0;
mock.module('../note-round-section-replay.ts', () => ({
  ...original,
  sectionRoundInputs: (...args: Parameters<typeof original.sectionRoundInputs>) => {
    const inputs = original.sectionRoundInputs(...args);
    const options = args[0] as { noteRoundBlockLimit?: number; bodyBlockLimit?: number };
    if (
      inputs &&
      (options.noteRoundBlockLimit !== undefined || options.bodyBlockLimit !== undefined)
    ) {
      cutRounds.add(inputs);
    }
    return inputs;
  },
  replayedSectionRound: (inputs: SectionRoundInputs) => {
    if (replaysOff) return undefined;
    const result = original.replayedSectionRound(inputs);
    if (result && !cutRounds.has(inputs) && keptFromCutRound.get(inputs.session)) crossings += 1;
    return result;
  },
  rememberSectionRound: (inputs: SectionRoundInputs, result: { readonly pages: unknown[] }) => {
    keptFromCutRound.set(inputs.session, cutRounds.has(inputs));
    original.rememberSectionRound(inputs, result);
  },
}));

const { openDocumentForExport } = await import('../../export/export-session.ts');
const { createFootnoteDocx, sectPr, seeded, SENTENCE } =
  await import('../../export/__tests__/footnote-export-docx-fixture.ts');
const { paragraphFragmentsOf } = await import('../semantic-record-queries.ts');
import type { SemanticLayout } from '../semantic-records.ts';

/** Sections on new pages that each open with "Section n of NUMPAGES" and cite footnotes. */
function sectionsDocx(sections: number, perSection: number, seed: number): Uint8Array {
  const rnd = seeded(seed);
  const docx = createFootnoteDocx();
  const body: string[] = [];
  for (let section = 0; section < sections; section += 1) {
    body.push(
      docx.paragraph(`Section ${section} of `, { after: '<w:fldSimple w:instr=" NUMPAGES "/>' })
    );
    for (let index = 1; index < perSection; index += 1) {
      const after = rnd() < 0.3 ? docx.noteReference(1 + Math.floor(rnd() * 3)) : '';
      const last = index === perSection - 1 && section < sections - 1;
      const properties = sectPr({
        type: 'nextPage',
        ...(section % 2 === 1 ? { pageStart: 1 } : {}),
      });
      body.push(
        docx.paragraph(SENTENCE.repeat(1 + Math.floor(rnd() * 4)), {
          after,
          ...(last ? { pPr: properties } : {}),
        })
      );
    }
  }
  return docx.bytes(body.join(''));
}

async function exportLayout(bytes: Uint8Array): Promise<SemanticLayout> {
  const opened = openDocumentForExport(bytes);
  if (!opened.ok) throw new Error(String(opened.reason));
  try {
    return await opened.session.layout();
  } finally {
    opened.session.dispose();
  }
}

function pageCountTexts(layout: SemanticLayout): string[] {
  const texts: string[] = [];
  for (const page of layout.pages) {
    for (const fragment of paragraphFragmentsOf(page)) {
      for (const line of fragment.lines) {
        for (const span of line.spans) {
          if (span.fieldAtom?.pageField?.kind === 'NUMPAGES') texts.push(span.text);
        }
      }
    }
  }
  return texts;
}

describe('section replay across a provisional round of a byte export', () => {
  test('replayed sections give the pages and page count of a walk without replays', async () => {
    const bytes = sectionsDocx(6, 40, 3);
    crossings = 0;
    const replayed = await exportLayout(bytes);
    // A section kept in a round cut at a block limit replayed in a complete round.
    expect(crossings).toBeGreaterThan(0);

    replaysOff = true;
    let fresh: SemanticLayout;
    try {
      fresh = await exportLayout(bytes);
    } finally {
      replaysOff = false;
    }

    expect(replayed.pages.length).toBe(fresh.pages.length);
    expect(replayed.pages.length).toBeGreaterThan(12);
    for (let index = 0; index < fresh.pages.length; index += 1) {
      expect(JSON.stringify(replayed.pages[index])).toBe(JSON.stringify(fresh.pages[index]));
    }
    const counts = pageCountTexts(replayed);
    expect(counts).toHaveLength(6);
    expect(new Set(counts)).toEqual(new Set([String(replayed.pages.length)]));
  });
});
