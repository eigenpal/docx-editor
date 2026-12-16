/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { R, REL, W, zipDocument } from './document-peer-support.ts';
import {
  closePeers,
  caret,
  converged,
  instruction,
  para,
  peer,
  refField,
  run,
  savedXml,
  scalar,
  stored,
  sync,
  updateDocument,
} from './document-field-peers.ts';
afterEach(closePeers);

// Table references (§17.16.3.5) read a participant's own input snapshot.
// The field result, not a recalculation request, travels to the other peer.
test('a remote table edit keeps the shared total stable until the next update', async () => {
  const cell = (s: string) => '<w:tc>' + para(s) + '</w:tc>';
  const bytes = zipDocument(
    '<w:tbl><w:tblPr/><w:tblGrid>' +
      '<w:gridCol w:w="1700"/>'.repeat(3) +
      '</w:tblGrid>' +
      '<w:tr>' +
      cell(run('2')) +
      cell(run('12')) +
      cell(scalar('= A1 * B1', 'old subtotal')) +
      '</w:tr>' +
      '<w:tr>' +
      cell(run('3')) +
      cell(run('7')) +
      cell(scalar('= A2 * B2', 'old subtotal')) +
      '</w:tr>' +
      '<w:tr>' +
      cell(run('Total')) +
      cell(run('')) +
      cell(scalar('= SUM(ABOVE)', 'old total')) +
      '</w:tr></w:tbl>' +
      para(run('End'))
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  caret(a, 8, 0);
  caret(b, 0, 0);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: '1' }).ok).toBe(true);
  sync(a, b);
  const selected = await converged(a, b);
  expect(selected).toContain('>45<');
  expect(selected.match(/>old subtotal</g)).toHaveLength(2);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  sync(a, b);
  const all = await converged(a, b);
  expect(all).toContain('>144<');
  expect(all).toContain('>21<');
  expect(all).toContain('>165<');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(selected);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(all);
  const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(await converged(a, late)).toBe(all);
  const fresh = await peer('Dee', undefined, new Uint8Array(await late.editor.save()));
  expect(fresh.editor.exec(updateDocument).ok).toBe(true);
  expect(await savedXml(fresh)).toBe(all);
});
const repeatedDigits = () =>
  zipDocument(
    para(scalar('= 144', '45') + run(' - ') + scalar('= 165', '144')) +
      para(refField('Price', '165') + run(' - ') + scalar('= 45', '165')) +
      para('<w:bookmarkStart w:id="1" w:name="Price"/>' + run('7') + '<w:bookmarkEnd w:id="1"/>')
  );
test('equal digits in adjacent simple and complex fields stay with each result during updates and undo', async () => {
  const a = await peer('Alice', undefined, repeatedDigits());
  const b = await peer('Bob', a);
  const old = await converged(a, b);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  sync(a, b);
  const next = await converged(a, b);
  expect(next.match(/<w:fldSimple /g)).toHaveLength(3);
  expect(next.match(/<w:t[^>]*>\d+</g)?.map((s) => s.slice(s.indexOf('>') + 1, -1))).toEqual([
    '144',
    '165',
    '7',
    '45',
    '7',
  ]);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(old);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(next);
});
for (const firstUndo of ['first', 'second']) {
  test(
    'two peers update the same calculation, undoing the ' + firstUndo + ' writer first',
    async () => {
      const bytes = zipDocument(
        para(scalar('= 7 * 12', 'old') + scalar('= 12 * 10', '12')) +
          para(scalar('= 120', '20')) +
          para(scalar('= 42', 'old') + run(' ') + scalar('= 140', '4')) +
          para('<w:fldSimple w:instr="= 7 * 12"/>') +
          para(
            '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
              instruction('= 6 * 7') +
              '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
          ) +
          para(run('84') + run('84')) +
          para(
            refField('Price', 'stale').replace(
              run('stale'),
              run('st') + '<w:r><w:rPr><w:i/></w:rPr><w:t>ale</w:t></w:r>'
            )
          ) +
          para(
            '<w:bookmarkStart w:id="1" w:name="Price"/>' + run('84') + '<w:bookmarkEnd w:id="1"/>'
          )
      );
      const a = await peer('Alice', undefined, bytes);
      const b = await peer('Bob', a);
      const old = await converged(a, b);
      expect(a.editor.exec(updateDocument).ok).toBe(true);
      expect(b.editor.exec(updateDocument).ok).toBe(true);
      const one = await converged(a, b);
      const agree = async (expected: string) => {
        // Relay both the original edits and their shared deletion records.
        sync(a, b);
        sync(b, a);
        expect(await converged(a, b)).toBe(expected);
      };
      await agree(one);
      expect(one.match(/>84</g)).toHaveLength(6);
      expect(one.match(/>120</g)).toHaveLength(2);
      expect(one.match(/>42</g)).toHaveLength(2);
      expect(one.match(/w:fldCharType="separate"/g)).toHaveLength(2);
      const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
      expect(await converged(a, late)).toBe(one);
      const aIsFirst = a.ydoc.clientID < b.ydoc.clientID;
      const [first, second] = aIsFirst === (firstUndo === 'first') ? [a, b] : [b, a];
      expect(first.editor.exec({ type: 'undo' }).ok).toBe(true);
      await agree(one);
      expect(second.editor.exec({ type: 'undo' }).ok).toBe(true);
      await agree(old);
      expect(first.editor.exec({ type: 'redo' }).ok).toBe(true);
      await agree(one);
      expect(second.editor.exec({ type: 'redo' }).ok).toBe(true);
      await agree(one);
      sync(a, late);
      expect(await converged(a, late)).toBe(one);
      const fresh = await peer('Dee', undefined, new Uint8Array(await late.editor.save()));
      expect(await converged(a, fresh)).toBe(one);
    }
  );
}
test('simultaneous TIME updates keep one complete clock value through independent undo and redo', async () => {
  const bytes = zipDocument(
    para(scalar('TIME', 'old')) + para(refField('Price', 'old').replace(' REF Price ', ' TIME '))
  );
  const a = await peer('Alice', undefined, bytes, new Date(2026, 1, 1, 17, 23, 56));
  const b = await peer('Bob', a, undefined, new Date(2026, 1, 1, 20, 48, 54));
  const old = await converged(a, b);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  expect(b.editor.exec(updateDocument).ok).toBe(true);
  const x = await savedXml(a),
    y = await savedXml(b);
  expect(x).toContain('>17:23:56<');
  expect(y).toContain('>20:48:54<');
  const current = async () => {
    sync(a, b);
    sync(b, a);
    return converged(a, b);
  };
  const shared = await current();
  expect([x, y]).toContain(shared);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await current()).toBe(y);
  expect(b.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await current()).toBe(old);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await current()).toBe(x);
  expect(b.editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await current()).toBe(shared);
});
test('three editors keep one copy through late delivery, independent undo, and a second update', async () => {
  const values = zipDocument(para(scalar('= 7 * 12', 'old')) + para(run('Rest')));
  const a = await peer('Alice', undefined, values);
  const group = [a, await peer('Bob', a), await peer('Cara', a)];
  const old = await converged(group[0]!, group[1]!);
  for (const p of group) expect(p.editor.exec(updateDocument).ok).toBe(true);
  const one = await converged(group[0]!, group[1]!);
  const [first, second, third] = group.sort((x, y) => x.ydoc.clientID - y.ydoc.clientID) as [
    typeof a,
    typeof a,
    typeof a,
  ];
  const agree = async (expected: string) => {
    sync(second, third);
    sync(first, second);
    sync(third, first);
    sync(third, second);
    expect(await converged(first, second)).toBe(expected);
    expect(await converged(first, third)).toBe(expected);
  };
  await agree(one);
  for (const p of [first, second, third]) {
    expect(p.editor.exec({ type: 'undo' }).ok).toBe(true);
    await agree(p === third ? old : one);
  }
  expect(third.editor.exec(updateDocument).ok).toBe(true);
  await agree(one);
});
// Two participants use separate snapshots of the same invoice (§17.16.3.5).
test('concurrent calculations keep a complete result until the next update reads both edits', async () => {
  const cell = (s: string) => '<w:tc>' + para(s) + '</w:tc>';
  const bytes = zipDocument(
    '<w:tbl><w:tblPr/><w:tblGrid>' +
      '<w:gridCol w:w="1700"/>'.repeat(3) +
      '</w:tblGrid><w:tr>' +
      cell(run('12')) +
      cell(run('2')) +
      cell(scalar('= A1 * B1', 'old')) +
      '</w:tr></w:tbl>' +
      para(run('End'))
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  for (const [participant, input] of [
    [a, 0],
    [b, 1],
  ] as const) {
    caret(participant, input, 0);
    expect(participant.editor.exec({ type: 'insertText', text: '1' }).ok).toBe(true);
    expect(participant.editor.exec(updateDocument).ok).toBe(true);
  }
  expect(await savedXml(a)).toContain('>224<');
  expect(await savedXml(b)).toContain('>144<');
  const current = async () => {
    sync(a, b);
    sync(b, a);
    return converged(a, b);
  };
  const shared = await current();
  expect(shared).toContain('>112<');
  expect(shared).toContain('>12<');
  const answer = shared.match(/<w:fldSimple.*?<\/w:fldSimple>/)?.[0];
  expect(answer?.match(/<w:t\b[^>]*>(.*?)<\/w:t>/g)).toHaveLength(1);
  expect(answer).toMatch(/>(224|144)</);
  const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(await converged(a, late)).toBe(shared);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  const refreshed = await current();
  expect(refreshed).toContain('>1344<');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await current()).toBe(shared);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await current()).toBe(refreshed);
});
// Form protection (documentProtection, CT_DocProtect §17.15.1.29) lets people
// fill FORMTEXT (§17.16.5.22). Each edit can supply a fresh w:t (CT_Text
// §17.3.3.31). Those edits must still merge one character at a time.
test('participants edit different letters inside one protected text input', async () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:enabled/><w:textInput/></w:ffData></w:fldChar></w:r>' +
    instruction(' FORMTEXT ') +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run('Alpha') +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const bytes = zipDocument(para(field), {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels:
      '<Relationships xmlns="' +
      REL +
      '"><Relationship Id="settings" Type="' +
      R +
      '/settings" Target="settings.xml"/></Relationships>',
    extraXml: {
      'word/settings.xml':
        '<w:settings xmlns:w="' +
        W +
        '"><w:documentProtection w:edit="forms" w:enforcement="true"/></w:settings>',
    },
  });
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  const content = async () => {
    sync(a, b);
    sync(b, a);
    return Array.from(
      (await converged(a, b)).matchAll(/<w:t\b[^>]*>(.*?)<\/w:t>/g),
      (m) => m[1]
    ).join('');
  };
  expect(await content()).toBe('Alpha');
  caret(a, 0, 1);
  caret(b, 0, 4);
  expect(a.editor.exec({ type: 'insertText', text: '1' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: '2' }).ok).toBe(true);
  expect(await content()).toBe('A1lph2a');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await content()).toBe('Alph2a');
  expect(b.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(await content()).toBe('Alpha');
});
