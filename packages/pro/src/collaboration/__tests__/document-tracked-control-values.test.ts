/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A content control value suggested over a collaboration session: the strike and insertion in
// the control and the control's recorded state replicate, converge with a peer's concurrent
// edits, undo and redo everywhere, and a decision on one peer restores the state on both.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { createDocxEditor, type EditorModule } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('tracked-control-values', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Pick: </w:t></w:r><w:sdt><w:sdtPr>' +
  '<w:dropDownList w:lastValue="1"><w:listItem w:displayText="One" w:value="1"/>' +
  '<w:listItem w:displayText="Two" w:value="2"/><w:listItem w:displayText="Three" w:value="3"/>' +
  '</w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>One</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
  `<w:p><w:r><w:t xml:space="preserve">Done: </w:t></w:r><w:sdt><w:sdtPr><w14:checkbox xmlns:w14="${W14}">` +
  '<w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>' +
  '<w:sdtContent><w:r><w:t>☐</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
  '<w:p><w:r><w:t>other</w:t></w:r></w:p>';

async function peers(body = BODY, extra: readonly EditorModule[] = []) {
  const pair = await harness.pair(zipDocument(body));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session }), ...extra],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  for (const [editor, author] of [
    [alice, 'Alice'],
    [bob, 'Bob'],
  ] as const) {
    editor.surface!.setAuthor(author);
    editor.surface!.setEditingMode('suggest');
  }
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    // A refused journal realigns quietly, so agreement alone does not prove the edit landed.
    expect(pair.alice.room.session.statusSnapshot().failureCount).toBe(0);
    expect(pair.bob.room.session.statusSnapshot().failureCount).toBe(0);
  };
  return { pair, alice, bob, flush, converge };
}

/** The ids of the dropdown and the checkbox, in document order. */
function controls(editor: Editor): [string, string] {
  const ids: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'contentControl') ids.push(node.id);
    for (const child of node.children) visit(child);
  };
  visit(editor.surface!.session.part().root);
  return ids as [string, string];
}

async function xml(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

function caret(editor: Editor, paragraph: number, offset: number) {
  const point = { paragraphId: editor.surface!.session.paragraphIds()[paragraph]!, offset };
  editor.surface!.setSelection({ anchor: point, head: point });
}

test('a suggested value converges with peer typing, and a peer rejection restores the state', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  const [dropdown, checkbox] = controls(alice);
  expect(alice.surface!.contentControls.setValue(dropdown, '2')).toBe(true);
  expect(alice.surface!.contentControls.setValue(checkbox, 'true')).toBe(true);
  caret(bob, 2, 5);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).toContain('<w:delText>One</w:delText>');
    expect(saved).toMatch(/<w:ins [^>]*w:author="Alice"[^>]*><w:r><w:t>Two<\/w:t>/);
    expect(saved).toContain('w:lastValue="2"');
    expect(saved).toContain('<w14:checked w14:val="1"/>');
    expect(saved).toMatch(/<w:ins [^>]*w:author="Bob"[^>]*><w:r><w:t>!<\/w:t>/);
  }
  expect(bob.surface!.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).not.toContain('w:author="Alice"');
    expect(saved).not.toContain('w:author="Bob"');
    expect(saved).toContain('<w:t>One</w:t>');
    expect(saved).toContain('w:lastValue="1"');
    expect(saved).toContain('<w14:checked w14:val="0"/>');
  }
});

test('undo and redo of a suggested value replicate', async () => {
  const { alice, bob, converge } = await peers();
  const before = await xml(bob);
  const [dropdown] = controls(alice);
  expect(alice.surface!.contentControls.setValue(dropdown, '3')).toBe(true);
  converge();
  expect(await xml(bob)).toContain('w:lastValue="3"');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toContain('w:lastValue="3"');
  expect(alice.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
  converge();
  const accepted = await xml(bob);
  expect(accepted).toContain('<w:t>Three</w:t>');
  expect(accepted).not.toContain('<w:del ');
});

test('two peers suggesting values for one dropdown at once converge', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  expect(alice.surface!.contentControls.setValue(controls(alice)[0], '2')).toBe(true);
  expect(bob.surface!.contentControls.setValue(controls(bob)[0], '3')).toBe(true);
  flush();
  pair.resume();
  converge();
  const saved = await xml(alice);
  expect(saved).toContain('w:author="Alice"');
  expect(saved).toContain('w:author="Bob"');
  expect(alice.surface!.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
  converge();
  const rejected = await xml(bob);
  expect(rejected).not.toContain('<w:ins ');
  expect(rejected).toContain('w:lastValue="1"');
});

test('toggling a suggested checkbox back withdraws the proposal on both peers', async () => {
  const { alice, bob, converge } = await peers();
  const before = await xml(bob);
  const [, checkbox] = controls(alice);
  expect(alice.surface!.contentControls.setValue(checkbox, 'true')).toBe(true);
  converge();
  expect(await xml(bob)).toContain('<w14:checked w14:val="1"/>');
  expect(alice.surface!.contentControls.setValue(checkbox, 'false')).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
});

test('suggested text at the end of a control lands inside it on both peers', async () => {
  const { alice, bob, converge } = await peers();
  const [dropdown] = controls(alice);
  const paragraphId = alice.surface!.session.paragraphIds()[0]!;
  const result = alice.surface!.session.applyTreeOps([
    {
      op: 'insertText',
      paragraphId,
      offset: 'Pick: One'.length,
      text: '!',
      inside: dropdown,
      revision: { author: 'Alice', date: '2026-11-04T00:00:00Z' },
    },
  ]);
  expect(result.committed).toBe(true);
  converge();
  const saved = await xml(bob);
  expect(saved).toMatch(/<w:t>One<\/w:t><\/w:r><w:ins [^>]*w:author="Alice"[^>]*><w:r>.*!<\/w:t>/);
  expect(saved.indexOf('!')).toBeLessThan(saved.indexOf('</w:sdtContent>'));
});

test('a peer deleting the paragraph while a value is suggested in it converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  bob.surface!.setEditingMode('edit');
  pair.pause();
  expect(alice.surface!.contentControls.setValue(controls(alice)[0], '2')).toBe(true);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 0 },
  });
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toContain('other');
});

test('a value a command sets while suggesting is a suggestion on both peers', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  const before = await xml(bob);
  pair.pause();
  caret(alice, 0, 7);
  const command = { type: 'setContentControlValue', value: '2' } as const;
  expect(alice.exec(command)).toEqual({ ok: true, changed: true });
  caret(bob, 2, 5);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).toMatch(/<w:del [^>]*w:author="Alice"[^>]*><w:r><w:delText>One</);
    expect(saved).toMatch(/<w:ins [^>]*w:author="Alice"[^>]*><w:r><w:t>Two</);
    expect(saved).toContain('w:lastValue="2"');
  }
  const suggested = await xml(bob);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).not.toContain('w:author="Alice"');
  expect(await xml(bob)).toContain('w:lastValue="1"');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(suggested);
  expect(bob.surface!.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
  converge();
  expect(await xml(alice)).toBe(before);
});

test('a command and a menu suggesting values for one dropdown at once converge', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caret(alice, 0, 7);
  expect(alice.exec({ type: 'setContentControlValue', value: '2' }).ok).toBe(true);
  expect(bob.surface!.contentControls.setValue(controls(bob)[0], '3')).toBe(true);
  flush();
  pair.resume();
  converge();
  const saved = await xml(alice);
  expect(saved).toMatch(/<w:ins [^>]*w:author="Alice"[^>]*><w:r><w:t>Two</);
  expect(saved).toMatch(/<w:ins [^>]*w:author="Bob"[^>]*><w:r><w:t>Three</);
});

test('a peer deleting the control while a command suggests its value converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  bob.surface!.setEditingMode('edit');
  pair.pause();
  caret(alice, 0, 7);
  expect(alice.exec({ type: 'setContentControlValue', value: '2' }).ok).toBe(true);
  const [dropdown] = controls(bob);
  expect(bob.surface!.contentControls.remove(dropdown)).toBe(true);
  flush();
  pair.resume();
  converge();
});

const PROMPTED =
  '<w:p><w:r><w:t xml:space="preserve">Name: </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/>' +
  '<w:text/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr>' +
  '<w:t>Type here</w:t></w:r></w:sdtContent></w:sdt></w:p><w:p><w:r><w:t>other</w:t></w:r></w:p>';

// The value and its properties used to reach the room twice, and the second write removed the
// property after `w:showingPlcHdr`: the control lost its type (`w:text`, §17.5.2.44).
const PROMPTED_BLOCK = PROMPTED.replace(
  /^.*?<w:sdt>(.*?)<w:sdtContent>(.*?)<\/w:sdtContent><\/w:sdt><\/w:p>/,
  '<w:sdt>$1<w:sdtContent><w:p>$2</w:p></w:sdtContent></w:sdt>'
);

/** Suggest a value at the caret, with the command or by typing over the prompt. */
function suggest(editor: Editor, value: string, how: 'command' | 'typing') {
  if (how === 'typing') editor.surface!.type(value);
  else expect(editor.exec({ type: 'setContentControlValue', value }).ok).toBe(true);
}

test.each([
  ['inline', 'command', PROMPTED, 8],
  ['block', 'command', PROMPTED_BLOCK, 1],
  ['inline', 'typing', PROMPTED, 8],
  ['block', 'typing', PROMPTED_BLOCK, 1],
] as const)('a value over an %s prompt by %s keeps the control', async (_, how, body, offset) => {
  for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
    const { pair, alice, bob, flush, converge } = await peers(body);
    const before = await xml(bob);
    pair.pause();
    caret(alice, 0, offset);
    suggest(alice, 'Ann', how);
    caret(bob, 1, 5);
    bob.surface!.type('!');
    flush();
    pair.resume();
    converge();
    const suggested = await xml(bob);
    expect(suggested).toMatch(/<w:sdtContent>.*<w:del [^>]*w:author="Alice".*Type here/);
    expect(suggested).toContain('<w:sdtPr><w:text/></w:sdtPr>');
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(await xml(bob)).toContain('<w:showingPlcHdr/>');
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(await xml(bob)).toBe(suggested);
    expect(bob.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
    converge();
    const decided = await xml(alice);
    if (op === 'rejectAllRevisions') expect(decided).toBe(before);
    else {
      expect(decided).toMatch(/<w:text\/><\/w:sdtPr><w:sdtContent>.*Ann.*<\/w:sdtContent>/);
      expect(decided).not.toContain('Type here');
    }
  }
});

test.each(['command', 'typing'] as const)(
  'two values over one prompt at once by %s converge and keep the control',
  async (how) => {
    const { pair, alice, bob, flush, converge } = await peers(PROMPTED);
    pair.pause();
    for (const [editor, value] of [
      [alice, 'Ann'],
      [bob, 'Ben'],
    ] as const) {
      caret(editor, 0, 8);
      suggest(editor, value, how);
    }
    flush();
    pair.resume();
    converge();
    expect(alice.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(
      true
    );
    converge();
    const accepted = await xml(bob);
    expect(accepted).toMatch(/<w:sdtContent>.*(Ann|Ben).*<\/w:sdtContent>/);
    expect(accepted).not.toContain('Type here');
  }
);

test('two values suggested in one commented control at once keep the comment once', async () => {
  const body = PROMPTED.replace('<w:showingPlcHdr/>', '').replace(
    /<w:sdtContent>.*<\/w:sdtContent>/,
    '<w:sdtContent><w:commentRangeStart w:id="3"/><w:r><w:t>Old</w:t></w:r>' +
      '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:sdtContent>'
  );
  for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
    const { pair, alice, bob, flush, converge } = await peers(body);
    const before = await xml(bob);
    pair.pause();
    for (const [editor, value] of [
      [alice, 'Ann'],
      [bob, 'Ben'],
    ] as const) {
      caret(editor, 0, 8);
      expect(editor.exec({ type: 'setContentControlValue', value }).ok).toBe(true);
    }
    flush();
    pair.resume();
    converge();
    const suggested = await xml(alice);
    expect(alice.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
    converge();
    const decided = await xml(bob);
    // `w:commentReference` (§17.13.4.5) names its comment once.
    for (const saved of [suggested, decided])
      expect(saved.split('<w:commentReference ')).toHaveLength(2);
    if (op === 'rejectAllRevisions') expect(decided).toBe(before);
    else expect(decided).toMatch(/<w:sdtContent>.*(Ann|Ben).*<\/w:sdtContent>/);
  }
});

test.each(['First one', 'First', 'st o'])(
  "a peer's comment on '%s' of a suggested value covers the value that replaces it",
  async (words) => {
    const { alice, bob, converge } = await peers(PROMPTED_BLOCK, [reviewModule()]);
    caret(alice, 0, 1);
    const set = (value: string) => alice.exec({ type: 'setContentControlValue', value });
    expect(set('First one').ok).toBe(true);
    converge();
    const paragraphId = bob.surface!.session.paragraphIds()[0]!;
    const from = 'Type here'.length + 'First one'.indexOf(words);
    bob.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: from + words.length },
    });
    expect(bob.exec({ type: 'addComment', text: 'Check this.', author: 'Bob' }).ok).toBe(true);
    converge();
    const covered = async (editor: typeof alice) =>
      (await xml(editor)).match(/<w:commentRangeStart [^>]*>(.*)<w:commentRangeEnd /s)![1];
    expect(await covered(alice)).toContain(words);
    caret(alice, 0, 1);
    expect(set('Second').ok).toBe(true);
    converge();
    for (const editor of [alice, bob]) expect(await covered(editor)).toContain('Second');
    expect(bob.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
    converge();
    expect(await covered(alice)).toContain('Second');
  }
);

const NOTE_START = '<w:commentRangeStart w:id="3"/>';
const NOTE_END = '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>';
const RUN = '<w:r><w:t>linked</w:t></w:r>';
const COMMENTED = {
  text: NOTE_START + RUN + NOTE_END,
  link: `<w:hyperlink w:anchor="x">${NOTE_START}${RUN}${NOTE_END}</w:hyperlink>`,
  'part of a link':
    `<w:hyperlink w:anchor="x">${NOTE_START}<w:r><w:t>link</w:t></w:r>${NOTE_END}` +
    '<w:r><w:t>ed</w:t></w:r></w:hyperlink>',
} as const;

// Text outside the comment range leaves an accepted range empty, which removes the comment
// (`w:commentRangeStart`, §17.13.4.4).
test.each([
  ['text', 'typing'],
  ['link', 'typing'],
  ['text', 'command'],
  ['link', 'command'],
  ['part of a link', 'command'],
] as const)('a value over a commented %s by %s keeps the comment', async (name, how) => {
  for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const)
    for (const peerEdit of ['beside', 'inside'] as const) {
      const body = PROMPTED.replace('<w:showingPlcHdr/><w:text/>', '<w:richText/>').replace(
        /<w:sdtContent>.*<\/w:sdtContent>/,
        `<w:sdtContent>${COMMENTED[name]}</w:sdtContent>`
      );
      const { pair, alice, bob, flush, converge } = await peers(body);
      pair.pause();
      caret(alice, 0, 8);
      if (how === 'typing') {
        const paragraphId = alice.surface!.session.paragraphIds()[0]!;
        alice.surface!.setSelection({
          anchor: { paragraphId, offset: 6 },
          head: { paragraphId, offset: 12 },
        });
      }
      suggest(alice, 'New', how);
      if (peerEdit === 'beside') caret(bob, 1, 5);
      else caret(bob, 0, 8);
      bob.surface!.type('!');
      flush();
      pair.resume();
      converge();
      const suggested = await xml(bob);
      expect(suggested).toMatch(
        /<w:commentRangeStart .*<w:ins [^>]*w:author="Alice".*New.*<w:commentRangeEnd /
      );
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(await xml(bob)).not.toContain('w:author="Alice"');
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge();
      expect(await xml(bob)).toBe(suggested);
      expect(bob.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
      converge();
      const decided = await xml(alice);
      for (const marker of ['commentRangeStart ', 'commentRangeEnd ', 'commentReference '])
        expect(decided.split(`<w:${marker}`)).toHaveLength(2);
      const text = [...decided.matchAll(/<w:t(?: [^>]*)?>([^<]*)/g)]
        .map((found) => found[1])
        .join('');
      expect(text).toContain(op === 'acceptAllRevisions' ? 'New' : 'linked');
      // An accepted value replaces the link, except for what the peer typed in it.
      const linked = op === 'rejectAllRevisions' || how === 'typing' || peerEdit === 'inside';
      expect(decided.includes('<w:hyperlink ')).toBe(name !== 'text' && linked);
      expect(text.includes('!')).toBe(op === 'acceptAllRevisions');
    }
});
