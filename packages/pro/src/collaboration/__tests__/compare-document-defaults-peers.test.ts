/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A compare output records changed document defaults (§17.7.5.1) and a default paragraph style
// under another id in the default paragraph style (§17.7.4.17), as `w:rPrChange` (§17.13.5.31)
// and `w:pPrChange` (§17.13.5.29). Two peers load that output; a decision on one peer must reach the other,
// converge, and undo and redo as one unit.
import { afterEach, expect, test } from 'bun:test';
import { planRevisionBatch, serializeOoxmlPart, stylesPartOf } from '@docx-editor.dev/core/store';
import { commitSessionTreeOpsAtomic } from '../../../../core/src/binding/tree-session-apply.ts';
import { createPeerHarness, zipDocument, W, R, REL } from './document-peer-support.ts';
import { compareDocuments } from '../../compare/index.ts';

const peers = createPeerHarness('compare-document-defaults');
afterEach(() => peers.cleanup());

/** A document with run defaults of `size` half-points and a default style `id`. */
const docx = (size: string, id: string, style = '') =>
  zipDocument('<w:p><w:r><w:t>body</w:t></w:r></w:p>', {
    overrides:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    extraXml: {
      'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${size}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="${id}"><w:name w:val="${id}"/>${style}</w:style></w:styles>`,
    },
  });

const CASES = [
  {
    name: 'document defaults in the default style',
    base: docx('22', 'Normal'),
    revised: docx('28', 'Normal', '<w:pPr><w:keepLines w:val="0"/></w:pPr>'),
  },
  {
    name: 'document defaults and a default style under another id',
    base: docx('22', 'Normal', '<w:rPr><w:color w:val="00FF00"/></w:rPr>'),
    revised: docx('28', 'Standard', '<w:rPr><w:b/></w:rPr>'),
  },
];

for (const { name, base, revised } of CASES)
  for (const action of ['accept', 'reject'] as const)
    test(`${action}: compare records of ${name} sync, converge, and undo`, async () => {
      const result = compareDocuments(base, revised, {
        authorName: 'Reviewer',
        detectFormatChanges: true,
      });
      if (!result.ok) throw new Error(result.message);
      const { alice, bob } = await peers.pair(result.bytes);
      const styles = stylesPartOf(alice.store.currentPackage())!;
      const before = serializeOoxmlPart(styles);
      expect(before).toContain('rPrChange');
      peers.expectConverged(alice, bob);
      const plan = planRevisionBatch(styles, action);
      expect(
        commitSessionTreeOpsAtomic(alice.store, [], {
          partOps: [{ partName: styles.name, ops: plan.ops }],
        }).committed
      ).toBe(true);
      alice.port.flushPendingJournals();
      peers.expectConverged(alice, bob);
      const after = serializeOoxmlPart(stylesPartOf(bob.store.currentPackage())!);
      expect(after).not.toContain('PrChange');
      // The original's document defaults stay; the default style shows the decided look.
      expect(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/.exec(after)![0]).toContain('w:val="22"');
      const normal = /<w:style\b[^>]*w:styleId="Normal"[\s\S]*?<\/w:style>/.exec(after)![0];
      expect(normal.includes('w:val="28"')).toBe(action === 'accept');
      if (name !== 'document defaults in the default style') {
        // The original's default style keeps its id.
        expect(normal.includes('<w:b/>')).toBe(action === 'accept');
        expect(normal.includes('00FF00')).toBe(action === 'reject');
      }
      expect(alice.room.session.undo()).toBe(true);
      peers.expectConverged(alice, bob);
      expect(serializeOoxmlPart(stylesPartOf(bob.store.currentPackage())!)).toBe(before);
      expect(alice.room.session.redo()).toBe(true);
      peers.expectConverged(alice, bob);
      expect(serializeOoxmlPart(stylesPartOf(bob.store.currentPackage())!)).toBe(after);
    });
