/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { sha256FontBytes, type FontSource } from '@docx-editor.dev/core/layout';
import {
  boldFaceBytes,
  regularFaceBytes,
} from '../../../../core/src/layout/__tests__/fixtures/layout-shaping.ts';
import { checkPeers } from './document-form-peer-support.ts';

function source(family: string, bytes: Uint8Array): FontSource {
  return {
    request: { family, weight: 400, style: 'normal' },
    bytes,
    id: family,
    hash: sha256FontBytes(bytes),
    faceIndex: 0,
  };
}

test('two editors keep a missing display face aligned with its base family', async () => {
  const label = (family: string, text = 'Waves') =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    label('Example Display') +
    label('Example') +
    label('Body') +
    label('Example Display', 'Edit') +
    '</w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(form, 15, [['Edit']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [source('Example', regularFaceBytes()), source('Body', boldFaceBytes())],
      defaultFont: { family: 'Body', sizeHalfPoints: 24 },
    },
    checkTable(table) {
      const widths = table.rows[0]!.cells[0]!.blocks.slice(0, 3).map((block) => {
        if (block.kind !== 'paragraph') throw Error('Expected paragraph');
        return block.lines[0]!.spans[0]!.box.width;
      });
      expect(widths[0]).toBeCloseTo(widths[1]!, 5);
      expect(widths[0]).not.toBeCloseTo(widths[2]!, 5);
    },
  });
});
