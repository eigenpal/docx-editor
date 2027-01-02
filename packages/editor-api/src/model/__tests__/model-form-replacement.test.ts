/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../../browser.ts';
import {
  field,
  formDocument,
  para,
  run,
} from '../../../../core/src/editor/__tests__/form-settings-fixture.ts';
import { mainXmlOf, reopen, serverRuntime } from './support/documents.ts';

const forms = '<w:documentProtection w:edit="forms" w:enforcement="1"/>';
const input = (name: string, id: number, text: string, attributes = '') =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>` +
  field(
    '',
    'FORMTEXT',
    `<w:textInput><w:default w:val="${text}"/>${attributes}</w:textInput>`,
    text
  ).replace('Liters', name) +
  `<w:bookmarkEnd w:id="${id}"/>`;
const first = input('Pier', 1, 'NW');
const second = input('Berth', 2, '38');
const body = (last = second) => para(run('Permit ') + first + last);
const result = (xml: string) =>
  [
    ...xml.matchAll(
      /<w:fldChar w:fldCharType="separate"[^>]*>([\s\S]*?)<w:fldChar w:fldCharType="end"/g
    ),
  ].map((m) => [...m[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((v) => v[1]).join(''));

for (const settings of ['', forms]) {
  const mode = settings ? 'protected' : 'ordinary';
  test(mode + ' form replacement stays in the second field and keeps both bookmarks', async () => {
    const rt = await serverRuntime(formDocument(body(), settings));
    try {
      const original = await mainXmlOf(rt);
      await rt.run(async (c) => {
        const written = c.document.body.search('38').getFirst().insertText('29', 'Replace');
        written.load('text');
        await c.sync();
        expect(written.text).toBe('29');
      });
      const after = await mainXmlOf(rt);
      expect(result(after)).toEqual(['NW', '29']);
      expect(after).toBe(original.replace('>38<', '>29<'));
      const saved = await reopen(rt);
      try {
        expect(await mainXmlOf(saved)).toBe(after);
      } finally {
        saved.dispose();
      }
    } finally {
      rt.dispose();
    }
  });
  for (const hit of ['8', '84']) {
    test(mode + ' replacement keeps the first selected run when replacing ' + hit, async () => {
      const field = second.replace(
        run('38'),
        '<w:r><w:rPr><w:b/></w:rPr><w:t>3</w:t></w:r>' +
          '<w:r><w:rPr><w:b/></w:rPr></w:r>' +
          '<w:r><w:rPr><w:i/></w:rPr><w:t>84</w:t></w:r>'
      );
      const rt = await serverRuntime(formDocument(body(field), settings));
      try {
        const before = await mainXmlOf(rt);
        await rt.run(async (c) => {
          c.document.body.search(hit).getFirst().insertText('65', 'Replace');
          await c.sync();
        });
        expect(await mainXmlOf(rt)).toBe(before.replace('>84<', hit === '8' ? '>654<' : '>65<'));
      } finally {
        rt.dispose();
      }
    });
  }
  test(mode + ' replacement across two text forms leaves both definitions unchanged', async () => {
    const rt = await serverRuntime(formDocument(body(), settings));
    try {
      const original = await mainXmlOf(rt);
      for (const hit of ['NW38', 'W3']) {
        await expect(
          rt.run(async (c) => {
            c.document.body.search(hit).getFirst().insertText('4', 'Replace');
            await c.sync();
          })
        ).rejects.toMatchObject({
          code: 'NotSupported',
          debugInfo: { innerError: { code: 'edit.indivisible-content' } },
        });
        expect(await mainXmlOf(rt)).toBe(original);
      }
    } finally {
      rt.dispose();
    }
  });

  test(
    mode + ' form refuses a paragraph break without removing the field or bookmark',
    async () => {
      const rt = await serverRuntime(formDocument(body(), settings));
      try {
        const original = await mainXmlOf(rt);
        for (const [hit, text] of [
          ['38', '\r'],
          ['38', '2\r9'],
          ['8', '\n'],
          ['3', '2\r\n9'],
        ] as const) {
          await expect(
            rt.run(async (c) => {
              c.document.body.search(hit).getFirst().insertText(text, 'Replace');
              await c.sync();
            })
          ).rejects.toMatchObject({
            code: 'NotSupported',
            debugInfo: { innerError: { code: 'edit.indivisible-content' } },
          });
          expect(await mainXmlOf(rt)).toBe(original);
        }
      } finally {
        rt.dispose();
      }
    }
  );

  test(mode + ' form keeps both fields when the value is unchanged', async () => {
    const rt = await serverRuntime(formDocument(body(), settings));
    try {
      const original = await mainXmlOf(rt);
      await rt.run(async (c) => {
        c.document.body.search('38').getFirst().insertText('38', 'Replace');
        await c.sync();
      });
      expect(await mainXmlOf(rt)).toBe(original);
    } finally {
      rt.dispose();
    }
  });
}

test('a form replacement also retains a second bookmark around the same field', async () => {
  const pair = '<w:bookmarkStart w:id="3" w:name="Outer"/>' + second + '<w:bookmarkEnd w:id="3"/>';
  const rt = await serverRuntime(formDocument(body(pair)));
  try {
    const before = await mainXmlOf(rt);
    await rt.run(async (c) => {
      c.document.body.search('38').getFirst().insertText('29', 'Replace');
      await c.sync();
    });
    expect(await mainXmlOf(rt)).toBe(before.replace('>38<', '>29<'));
  } finally {
    rt.dispose();
  }
});

test('the final replacement must fit the selected field, including at a shared edge', async () => {
  const rt = await serverRuntime(
    formDocument(body(input('Berth', 2, '38', '<w:maxLength w:val="3"/>')), forms)
  );
  try {
    const before = await mainXmlOf(rt);
    await expect(
      rt.run(async (c) => {
        c.document.body.search('38').getFirst().insertText('2468', 'Replace');
        await c.sync();
      })
    ).rejects.toMatchObject({
      code: 'InvalidArgument',
      debugInfo: { innerError: { code: 'edit.invalid-argument' } },
    });
    expect(await mainXmlOf(rt)).toBe(before);
    await rt.run(async (c) => {
      c.document.body.search('38').getFirst().insertText('246', 'Replace');
      await c.sync();
    });
    expect(result(await mainXmlOf(rt))).toEqual(['NW', '246']);
  } finally {
    rt.dispose();
  }
});

test('protection keeps a disabled field closed, even beside an enabled field', async () => {
  const bytes = formDocument(body(second.replace('<w:enabled/>', '<w:enabled w:val="0"/>')), forms);
  const rt = await serverRuntime(bytes);
  try {
    const before = await mainXmlOf(rt);
    await expect(
      rt.run(async (c) => {
        c.document.body.search('38').getFirst().insertText('29', 'Replace');
        await c.sync();
      })
    ).rejects.toMatchObject({
      code: 'GeneralException',
      debugInfo: { innerError: { code: 'edit.protected-content' } },
    });
    expect(await mainXmlOf(rt)).toBe(before);
  } finally {
    rt.dispose();
  }
});

test('undo and redo restore the browser form and both matching bookmarks', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const e = createDocxEditor({ container, fonts: [], document: formDocument(body(), forms) });
  const rt = DocxEditor.createBrowser(e);
  const xml = async () =>
    strFromU8(unzipSync(new Uint8Array(await e.save()))['word/document.xml']!);
  try {
    const before = await xml();
    await rt.run(async (c) => {
      c.document.body.search('38').getFirst().insertText('29', 'Replace');
      await c.sync();
    });
    const after = await xml();
    expect(after).toBe(before.replace('>38<', '>29<'));
    expect(e.exec({ type: 'undo' }).ok).toBe(true);
    expect(await xml()).toBe(before);
    expect(e.exec({ type: 'redo' }).ok).toBe(true);
    expect(await xml()).toBe(after);
  } finally {
    rt.dispose();
    e.destroy();
    container.remove();
  }
});

test('an insertion at a shared boundary must not guess which form field to fill', async () => {
  for (const settings of ['', forms]) {
    const rt = await serverRuntime(formDocument(body(), settings));
    try {
      const before = await mainXmlOf(rt);
      for (const action of ['Before', 'After', 'Replace'] as const) {
        await expect(
          rt.run(async (c) => {
            const item = c.document.body.search(action === 'After' ? 'NW' : '38').getFirst();
            if (action === 'Replace') item.getRange('Start').insertText('4', 'Replace');
            else item.insertText('4', action);
            await c.sync();
          })
        ).rejects.toMatchObject({
          code: 'NotSupported',
          debugInfo: { innerError: { code: 'edit.indivisible-content' } },
        });
        expect(await mainXmlOf(rt)).toBe(before);
      }
    } finally {
      rt.dispose();
    }
  }
});

for (const settings of ['', forms]) {
  const mode = settings ? 'an exempt section' : 'an unprotected document';
  test(mode + ' allows edits to a value disabled only for filling', async () => {
    const section = settings ? '<w:sectPr><w:formProt w:val="0"/></w:sectPr>' : '';
    const data = body(second.replace('<w:enabled/>', '<w:enabled w:val="0"/>')) + section;
    const rt = await serverRuntime(formDocument(data, settings));
    try {
      const before = await mainXmlOf(rt);
      await rt.run(async (c) => {
        c.document.body.search('38').getFirst().insertText('29', 'Replace');
        await c.sync();
      });
      expect(await mainXmlOf(rt)).toBe(before.replace('>38<', '>29<'));
    } finally {
      rt.dispose();
    }
  });
}

test('a locked field refuses a replacement without losing its definition', async () => {
  const rt = await serverRuntime(
    formDocument(
      body(second.replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="true"'))
    )
  );
  try {
    const before = await mainXmlOf(rt);
    await expect(
      rt.run(async (c) => {
        c.document.body.search('38').getFirst().insertText('29', 'Replace');
        await c.sync();
      })
    ).rejects.toMatchObject({
      code: 'InvalidArgument',
      debugInfo: { innerError: { code: 'edit.invalid-argument' } },
    });
    expect(await mainXmlOf(rt)).toBe(before);
  } finally {
    rt.dispose();
  }
});
