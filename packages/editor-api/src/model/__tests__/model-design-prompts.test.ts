/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  formDocument,
  oldPrompt,
  para,
  prompt,
  run,
} from '../../../../core/src/editor/__tests__/form-settings-fixture.ts';
import { serverRuntime } from './support/documents.ts';

for (const [setting, expected] of [
  ['<w:formsDesign/>', 'Harbor'],
  ['', 'Town'],
] as const) {
  test(
    'read a shared prompt on open and after saving with form design ' + (setting ? 'on' : 'off'),
    async () => {
      let bytes = formDocument(
        prompt(10, para(run('Harbor'))) + prompt(11, '', false),
        setting,
        oldPrompt
      );
      for (let pass = 0; pass < 2; pass++) {
        const runtime = await serverRuntime(bytes);
        try {
          const prompts = await runtime.run(async (context) => {
            const controls = context.document.contentControls;
            controls.load('items');
            await context.sync();
            for (const control of controls.items) control.load(['text', 'placeholderShown']);
            await context.sync();
            return controls.items.map((control) => [control.text, control.placeholderShown]);
          });
          expect(prompts).toEqual([
            ['Harbor', true],
            [expected, true],
          ]);
          bytes = new Uint8Array(await runtime.save());
          expect(strFromU8(unzipSync(new Uint8Array(bytes))['word/entries.xml']!)).toContain(
            '>' + expected + '<'
          );
        } finally {
          runtime.dispose();
        }
      }
    }
  );
}
