/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The `updateFields` command writes computed REF results (ECMA-376 Part 1, §17.16.5.51) into
// the field result runs (`w:fldChar`, §17.16.18). Two collaborating editors must converge on
// that write through concurrent typing, undo, redo, a concurrent edit of the bookmark target,
// reconnect, and save and reopen. After an undo of a PAGEREF (§17.16.5.45) update, every peer
// paints and saves the result that the undo put back, also a peer that joined after the update
// and a peer that opens the room from storage. A peer that reconnects after a target move, a save,
// and an undo paints and saves what the other peer does.
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { zipDocument } from './document-peer-support.ts';
import {
  type Peer,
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
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { caretAt } from '@docx-editor.dev/core/layout';
afterEach(closePeers);

test('a field update converges through typing, undo, redo, reconnect, and reopen', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);

  caret(a, 1, 5);
  caret(b, 2, 4);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('Old title');
  expect(after).toContain('Body more words');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  expect(undone).toContain('Old title');
  expect(undone).toContain('Body more words');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const redone = await converged(a, b);
  expect(redone).not.toContain('Old title');

  const saved = new Y.Doc();
  Y.applyUpdate(saved, Y.encodeStateAsUpdate(b.ydoc));
  b.destroy();
  const reconnected = await peer('Bob', { ydoc: saved });
  saved.destroy();
  expect(await converged(a, reconnected)).toBe(redone);

  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  expect(await converged(a, reopened)).toBe(redone);
});

test('an update and a concurrent deletion of the field converge', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  caret(a, 1, 5);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  // Bob deletes the whole second paragraph, field included.
  const surface = b.editor.surface!;
  const id = surface.session.paragraphIds()[1]!;
  surface.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: surface.session.paragraphIds()[2]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  const after = await converged(a, b);
  expect(after).not.toContain('Old title');
  expect(after).toContain('Body words');
});

const stalePageReference = zipDocument(
  para(`${run('Page ')}${refField('Target', '99').replace(' REF ', ' PAGEREF ')}`) +
    `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="Target"/>${run('Target')}<w:bookmarkEnd w:id="1"/></w:p>`
);

function painted(peer: Peer) {
  peer.editor.surface!.layout();
  return /Page (\d+)/.exec(peer.container.querySelector('.docx-pages')!.textContent ?? '')![1];
}

test('both peers paint and save the restored PAGEREF result after undo and redo', async () => {
  const a = await peer('Alice', undefined, stalePageReference);
  const b = await peer('Bob', a, stalePageReference);
  const expectBoth = async (value: string) => {
    for (const peer of [a, b]) expect(painted(peer)).toBe(value);
    expect(await converged(a, b)).toContain(
      `<w:t>${value}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>`
    );
    // The saves wrote no other result.
    sync(a, b);
    for (const peer of [a, b]) expect(painted(peer)).toBe(value);
  };
  // The stored 99 is not the computed page 2, so both peers paint 99.
  await expectBoth('99');

  caret(a, 0, 6);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('2');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('99');

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  await expectBoth('2');
});

/** Run `step` on `from` and deliver each update it writes to `to` alone, in order. */
function relayEach(from: Peer, to: Peer, step: () => void, afterFirst: () => void) {
  const updates: Uint8Array[] = [];
  const hear = (update: Uint8Array) => updates.push(update);
  from.ydoc.on('update', hear);
  step();
  from.ydoc.off('update', hear);
  updates.forEach((update, index) => {
    Y.applyUpdate(to.ydoc, update, 'relay');
    if (index === 0) afterFirst();
  });
}

test('a peer that joined after the update paints and saves the result the undo put back', async () => {
  const author = await peer('Alice', undefined, stalePageReference);
  expect(painted(author)).toBe('99');
  caret(author, 0, 6);
  expect(author.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(painted(author)).toBe('2');
  const beforeUndo = Y.encodeStateAsUpdate(author.ydoc);

  const joiner = await peer('Dave', author);
  expect(painted(joiner)).toBe('2');
  // The undo's first update carries the result and its restore marks, so the joiner paints
  // the stored 99 before any later update arrives.
  relayEach(
    author,
    joiner,
    () => expect(author.editor.exec({ type: 'undo' }).ok).toBe(true),
    () => expect(painted(joiner)).toBe('99')
  );
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['99', '99']);
  // A save by the joiner keeps the stored 99 for everyone.
  expect(await savedXml(joiner)).toContain('<w:t>99</w:t>');
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['99', '99']);
  expect(await converged(author, joiner)).toContain('<w:t>99</w:t>');

  // Redo and a second undo agree too.
  expect(author.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['2', '2']);
  expect(author.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(author, joiner);
  expect([painted(author), painted(joiner)]).toEqual(['99', '99']);

  // A peer that opens the room stored after the undo paints 99.
  const after = await peer('Erin', stored(Y.encodeStateAsUpdate(author.ydoc)));
  expect(painted(after)).toBe('99');
  // A peer that opens the room stored before the undo paints 2, and 99 after it reconnects.
  const before = await peer('Fred', stored(beforeUndo));
  expect(painted(before)).toBe('2');
  sync(author, before);
  expect(painted(before)).toBe('99');
  expect(await savedXml(before)).toContain('<w:t>99</w:t>');
  sync(author, before);
  expect(await converged(author, before)).toContain('<w:t>99</w:t>');
  expect(await converged(author, after)).toContain('<w:t>99</w:t>');
});

const livePageReferences = zipDocument(
  para(`${run('A ')}${refField('Target', '1').replace(' REF ', ' PAGEREF ')}`) +
    para(`${run('B ')}${refField('Target', '1').replace(' REF ', ' PAGEREF ')}`) +
    para(run('Middle')) +
    `<w:p><w:bookmarkStart w:id="1" w:name="Target"/>${run('Target')}<w:bookmarkEnd w:id="1"/></w:p>`
);

function paintedFields(peer: Peer) {
  peer.editor.surface!.layout();
  const text = peer.container.querySelector('.docx-pages')!.textContent ?? '';
  return [/A (\d+)/.exec(text)![1], /B (\d+)/.exec(text)![1]];
}

// A field whose stored result matched its page follows the target as it moves. An undo of its
// update puts the stored result back, and the field shows that result until the next update.
// Another field with the same stored text keeps following the target.
test('an undo of an update of a live field puts its stored result back on every peer', async () => {
  const a = await peer('Alice', undefined, livePageReferences);
  const b = await peer('Bob', a, livePageReferences);
  expect([paintedFields(a), paintedFields(b)]).toEqual([
    ['1', '1'],
    ['1', '1'],
  ]);
  caret(a, 3, 0);
  a.editor.surface!.insertPageBreak();
  sync(a, b);
  expect([paintedFields(a), paintedFields(b)]).toEqual([
    ['2', '2'],
    ['2', '2'],
  ]);
  caret(a, 0, 2);
  expect(a.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  sync(a, b);
  // Dave joins after the update. Field B's stored 1 never matched a page Dave laid out, so
  // Dave shows it, as any peer that opens the room does.
  const joiner = await peer('Dave', a);
  const expectFields = (first: string, second: string) => {
    for (const peer of [a, b]) expect(paintedFields(peer)).toEqual([first, second]);
    expect(paintedFields(joiner)[0]).toBe(first);
  };
  expectFields('2', '2');

  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  sync(a, joiner);
  expectFields('1', '2');
  // The undo took back the update only: the target is still on page 2.
  const xml = await savedXml(b);
  expect(xml).toContain('w:type="page"');
  expect(xml).toMatch(/A <\/w:t>.*?<w:t>1<\/w:t>.*?B <\/w:t>.*?<w:t>2<\/w:t>/s);
  expect(await savedXml(joiner)).toMatch(/A <\/w:t>.*?<w:t>1<\/w:t>/s);
  sync(a, b);
  sync(a, joiner);
  sync(b, joiner);
  expectFields('1', '2');
  expect(await converged(a, b)).toMatch(/A <\/w:t>.*?<w:t>1<\/w:t>/s);
  expect(await converged(a, joiner)).toMatch(/A <\/w:t>.*?<w:t>1<\/w:t>/s);

  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  sync(a, joiner);
  expectFields('2', '2');
  // The redo calibrated the field again, so it follows the target once more.
  caret(a, 2, 0);
  a.editor.surface!.insertPageBreak();
  sync(a, b);
  sync(a, joiner);
  expectFields('3', '3');
});

// A peer that reconnects receives the target move, the save refresh, and the undo in one update,
// so it never lays out the moved page. It must still paint and save what the other peer does.
test('a peer that reconnects after a target move, a save, and an undo agrees', async () => {
  const bytes = zipDocument(
    para(`${run('Page ')}${refField('Target', '1').replace(' REF ', ' PAGEREF ')}`) +
      para(run('Middle')) +
      `<w:p><w:bookmarkStart w:id="1" w:name="Target"/>${run('Target')}<w:bookmarkEnd w:id="1"/></w:p>`
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a, bytes);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);

  // Bob is offline. Alice moves the target to page 2, saves, and undoes the move.
  caret(a, 2, 0);
  a.editor.surface!.insertPageBreak();
  expect(painted(a)).toBe('2');
  const saved = strFromU8(unzipSync(new Uint8Array(await a.editor.save()))['word/document.xml']!);
  expect(saved).toContain('<w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>');
  expect(painted(a)).toBe('2');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(painted(a)).toBe('1');

  // Bob reconnects.
  sync(a, b);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);
  const xml = await converged(a, b);
  expect(xml).toContain('<w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>');
  sync(a, b);
  expect([painted(a), painted(b)]).toEqual(['1', '1']);
});

const formattedRefs = zipDocument(
  para(run('See ') + refField('TARGET \\*Upper \\h', 'stale title')) +
    para(run('Page ') + refField('target \\* roman', 'stale page').replace(' REF ', ' PAGEREF ')) +
    '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="Target"/>' +
    run('Blue port') +
    '<w:bookmarkEnd w:id="1"/></w:p>' +
    para(run('Body words')) +
    para(refField('Target \\p', 'prior label')) +
    para(refField('Target \\p', 'prior page label').replace(' REF ', ' PAGEREF '))
);

test('a remote selection follows the width of a formatted reference through update and undo', async () => {
  const bytes = zipDocument(
    para(run('See ') + refField('Target \\* Upper', 'x') + run(' here')) +
      para(
        '<w:bookmarkStart w:id="1" w:name="Target"/>' +
          run('outer harbor') +
          '<w:bookmarkEnd w:id="1"/>'
      )
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  const surface = b.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset: 4 }, head: { paragraphId, offset: 5 } });
  applyAwarenessUpdate(
    a.awareness,
    encodeAwarenessUpdate(b.awareness, [b.awareness.clientID]),
    'relay'
  );
  const remoteWidth = () => {
    const [range] = a.session.remoteSelections();
    expect(range).toMatchObject({ actorId: 'Bob', anchor: { offset: 4 }, head: { offset: 5 } });
    const layout = a.editor.surface!.layout();
    const start = caretAt(layout, {
      paragraphId: range!.anchor.nodeId,
      offset: range!.anchor.offset,
    });
    const end = caretAt(layout, { paragraphId: range!.head.nodeId, offset: range!.head.offset });
    return end!.x - start!.x;
  };
  const before = remoteWidth();
  expect(before).toBeGreaterThan(0);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  sync(a, b);
  const after = remoteWidth();
  expect(after).toBeGreaterThan(before);
  expect(surface.state().selection).toMatchObject({ anchor: { offset: 4 }, head: { offset: 5 } });
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(remoteWidth()).toBe(before);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(remoteWidth()).toBe(after);
});

test('formatted references converge on update, undo, redo, reconnect and reopen', async () => {
  const a = await peer('Alice', undefined, formattedRefs);
  const b = await peer('Bob', a);
  caret(a, 0, 5);
  caret(b, 3, 4);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const updated = await converged(a, b);
  expect(updated).toContain('BLUE PORT');
  expect(updated).toContain('>ii<');
  expect(updated).toContain('>above<');
  expect(updated).toContain('Body more words');
  const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  sync(a, late);
  const previous = await converged(b, late);
  expect(previous).toContain('stale page');
  expect(previous).toContain('prior label');
  expect(previous).toContain('prior page label');
  expect(await converged(a, b)).toContain('stale title');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toContain('>ii<');
  const reopened = await peer('Dave', undefined, new Uint8Array(await a.editor.save()));
  const saved = await converged(a, reopened);
  expect(saved).toContain('BLUE PORT');
  expect(saved.match(/>above</g)).toHaveLength(2);
});

test('a concurrent deletion removes the formatted field without losing the other result', async () => {
  const a = await peer('Alice', undefined, formattedRefs);
  const b = await peer('Bob', a);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  const surface = b.editor.surface!;
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  const result = await converged(a, b);
  expect(result).not.toContain('BLUE PORT');
  expect(result).not.toContain('stale title');
  expect(result).toContain('>ii<');
});

test('caption updates in a shared body support one undo, redo, and a late join', async () => {
  const caption = (code: string, result: string) =>
    para(refField(code, result).replace(' REF ', ' SEQ '));
  const bytes = zipDocument(
    caption('Figure', 'old1') +
      caption('Figure \\r 5', 'old2') +
      caption('Figure \\* ROMAN', 'old3') +
      para(run('Body words'))
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  caret(b, 3, 4);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: ' more' }).ok).toBe(true);
  sync(a, b);
  const result = await converged(a, b);
  expect(result).toContain('>VI<');
  expect(result).toContain('Body more words');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toContain('old3');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  const joiner = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(await converged(b, joiner)).toContain('>VI<');
});

// fldLock (ST_OnOff §22.9.2.7) on fldChar (CT_FldChar §17.16.18) and
// fldSimple (CT_SimpleField §17.16.19) freezes the result, even when a peer
// changes a bookmark after the first layout found matching text.
test('a field update after a remote bookmark edit preserves locked results for both editors', async () => {
  const locked = refField('Target', 'port').replace(
    'w:fldCharType="begin"',
    'w:fldCharType="begin" w:fldLock="true"'
  );
  const bytes = zipDocument(
    para(`<w:bookmarkStart w:id="1" w:name="Target"/>${run('port')}<w:bookmarkEnd w:id="1"/>`) +
      para(run('Fixed ') + locked) +
      para(
        run('Simple ') +
          '<w:fldSimple w:instr="REF Target" w:fldLock="1">' +
          run('port') +
          '</w:fldSimple>'
      ) +
      para(run('Live ') + refField('Target', 'port'))
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  caret(b, 0, 1);
  expect(b.editor.exec({ type: 'insertText', text: 'assp' }).ok).toBe(true);
  sync(a, b);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  sync(a, b);
  const check = (client: Peer) => {
    client.editor.surface!.layout();
    const text = client.container.querySelector('.docx-pages')!.textContent!;
    expect(text).toContain('Fixed port');
    expect(text).toContain('Simple port');
    expect(text).toContain('Live passport');
  };
  check(a);
  check(b);
  const xml = await converged(a, b);
  expect(xml.match(/>port</g)).toHaveLength(2);
  const reopened = await peer('Carol', undefined, new Uint8Array(await a.editor.save()));
  check(reopened);
});

// The open request is local, even when both editors share the updated field result.
test('undo and redo of a shared update restore only the acting editor’s notice', async () => {
  const bytes = zipDocument(
    para(`<w:bookmarkStart w:id="1" w:name="Target"/>${run('Bookmark')}<w:bookmarkEnd w:id="1"/>`) +
      para(
        refField('Target', 'saved').replace(
          'w:fldCharType="begin"',
          'w:fldCharType="begin" w:dirty="1"'
        )
      )
  );
  const a = await peer('Alice', undefined, bytes);
  const b = await peer('Bob', a);
  const requests = () => [a, b].map(({ editor }) => editor.snapshot().fieldUpdate?.requested);
  expect(requests()).toEqual([true, true]);
  expect(a.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  sync(a, b);
  expect(requests()).toEqual([false, true]);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toContain('>saved<');
  expect(requests()).toEqual([true, true]);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).not.toContain('>saved<');
  expect(requests()).toEqual([false, true]);
});
// Nested operands (fldChar, CT_FldChar §17.16.18 and instrText, CT_Text
// §17.16.23) have no independent offset in a collaboration selection.
const nestedTotal =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  instruction('= ') +
  refField('Price', 'stored price') +
  instruction(' * ') +
  scalar('DOCVARIABLE Qty', 'stored qty') +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run('?') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const variableDocument = () => {
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const chapter = para('<w:pPr><w:outlineLvl w:val="0"/></w:pPr>' + run('Shipping'));
  const caption = para(scalar('SEQ Part \\s 1', 'old caption'));
  return zipDocument(
    para('<w:bookmarkStart w:id="1" w:name="Price"/>' + run('12') + '<w:bookmarkEnd w:id="1"/>') +
      para(run('Pay ') + nestedTotal + run(' now')) +
      para(run('Following paragraph')) +
      para(scalar('DATE', 'old date')) +
      para(scalar('TIME', 'old time')) +
      para(scalar('IF Price &gt; 50 &quot;large&quot; &quot;small&quot;', 'old status')) +
      para(
        refField('Price \\p', 'old position').replace(
          '<w:r><w:instrText',
          '<w:r><w:rPr><w:lang w:val="fr-FR"/></w:rPr><w:instrText'
        )
      ) +
      chapter +
      caption +
      caption +
      chapter +
      caption +
      para(scalar('NUMWORDS', 'old size')) +
      para(scalar('TITLE', 'old title')),
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="' +
        rel +
        '/settings" Target="settings.xml"/></Relationships>',
      extraXml: {
        'word/settings.xml':
          '<w:settings xmlns:w="' +
          word +
          '"><w:docVars><w:docVar w:name="Qty" w:val="7"/></w:docVars></w:settings>',
        'docProps/core.xml':
          '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Harbor</dc:title></cp:coreProperties>',
      },
    }
  );
};
test('nested fields share the initiating clock and results across a source edit, undo, redo, and reconnect', async () => {
  const a = await peer('Alice', undefined, variableDocument(), new Date(2026, 1, 14, 9, 10, 11));
  const b = await peer('Bob', a);
  caret(b, 0, 1);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: '0' }).ok).toBe(true);
  sync(a, b);
  const one = await converged(a, b);
  for (const value of [
    '102',
    '84',
    '2026-02-14',
    '09:10:11',
    'small',
    'ci-dessus',
    'Harbor',
    'stored price',
    'stored qty',
  ]) {
    expect(one).toContain('>' + value + '<');
  }
  expect(one).not.toContain('old size');
  expect(one.match(/>1<\/w:t>/g)).toHaveLength(2);
  expect(one).toContain('>2<');
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const undone = await converged(a, b);
  for (const saved of [
    '102',
    '?',
    'old date',
    'old time',
    'old status',
    'old caption',
    'old size',
    'old title',
  ])
    expect(undone).toContain('>' + saved + '<');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toContain('>84<');
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  sync(a, b);
  const two = await converged(a, b);
  expect(two).toContain('>714<');
  expect(two).toContain('>large<');
  const c = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(await converged(b, c)).toContain('>714<');
  const bytes = new Uint8Array(await c.editor.save());
  const fresh = await peer('Dee', undefined, bytes);
  expect(await savedXml(fresh)).toContain('>714<');
  caret(fresh, 1, 4);
  expect(fresh.editor.exec({ type: 'updateFields' }).ok).toBe(true);
  expect(await savedXml(fresh)).toContain('>714<');
});

test('a concurrent calculation and a deleted field paragraph keep the next paragraph and the other updates', async () => {
  const a = await peer('Alice', undefined, variableDocument());
  const b = await peer('Bob', a);
  const surface = b.editor.surface!;
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 0 },
    head: { paragraphId: ids[2]!, offset: 0 },
  });
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  sync(a, b);
  const xml = await converged(a, b);
  expect(xml).not.toContain('stored price');
  expect(xml).not.toContain('>84<');
  expect(xml).toContain('Following paragraph');
  expect(xml).toContain('>small<');
});
// STYLEREF (§17.16.5.59) reads a pStyle (CT_String, §17.3.1.27) per page.
// A repeated hdr (CT_HdrFtr, §17.10.4) has only one stored result.
function chapterDocument() {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const style = 'STYLEREF 1 \\* Upper';
  return zipDocument(
    para('<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + run('north')) +
      para(scalar(style, 'body cache')) +
      para(run('Notes')) +
      '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>',
    {
      overrides: ['styles', 'header']
        .map(
          (name) =>
            '<Override PartName="/word/' +
            name +
            '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' +
            name +
            '+xml"/>'
        )
        .join(''),
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        ['styles', 'header']
          .map(
            (name) =>
              '<Relationship Id="' +
              name +
              '" Type="' +
              rel +
              '/' +
              name +
              '" Target="' +
              name +
              '.xml"/>'
          )
          .join('') +
        '</Relationships>',
      extraXml: {
        'word/styles.xml':
          '<w:styles xmlns:w="' +
          w +
          '"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style></w:styles>',
        'word/header.xml':
          '<w:hdr xmlns:w="' + w + '">' + para(scalar(style, 'header cache')) + '</w:hdr>',
      },
    }
  );
}

test('running headings track both peers while only the body result persists after an update', async () => {
  const a = await peer('Alice', undefined, chapterDocument());
  const b = await peer('Bob', a);
  const header = (p: Peer) => {
    p.editor.surface!.layout();
    return p.container.querySelector('[data-docx-hf]')?.textContent;
  };
  const shared = async (label: string, cached: string) => {
    sync(a, b);
    for (const p of [a, b]) expect(header(p)).toBe(label);
    expect(await converged(a, b)).toContain('>' + cached + '<');
  };
  await shared('NORTH', 'body cache');
  caret(b, 0, 0);
  expect(b.editor.exec({ type: 'insertText', text: 'far ' }).ok).toBe(true);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  await shared('FAR NORTH', 'NORTH');
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  await shared('FAR NORTH', 'FAR NORTH');
  expect(b.editor.exec({ type: 'undo' }).ok).toBe(true);
  await shared('NORTH', 'FAR NORTH');
  expect(b.editor.exec({ type: 'redo' }).ok).toBe(true);
  await shared('FAR NORTH', 'FAR NORTH');
  const late = await peer('Cara', stored(Y.encodeStateAsUpdate(a.ydoc)));
  expect(header(late)).toBe('FAR NORTH');
  const bytes = new Uint8Array(await late.editor.save());
  expect(strFromU8(unzipSync(bytes)['word/header.xml']!)).toContain('>header cache<');
  const fresh = await peer('Dee', undefined, bytes);
  expect(header(fresh)).toBe('FAR NORTH');
  const surface = b.editor.surface!;
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 0 },
  });
  expect(b.editor.exec({ type: 'deleteText' }).ok).toBe(true);
  await shared('header cache', 'FAR NORTH');
});
// Empty fldSimple (CT_SimpleField, §17.16.19) and a missing separator in
// a complex field (§17.16.2) both need a first result run on explicit update.
test('new result runs survive a concurrent edit and undo without duplicate separators', async () => {
  const empty = zipDocument(
    para('<w:fldSimple w:instr="= 4 + 2"/>') +
      para(
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
          instruction('= 7 + 4') +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
      ) +
      para(run('Note'))
  );
  const a = await peer('Alice', undefined, empty);
  const b = await peer('Bob', a);
  caret(b, 2, 4);
  expect(a.editor.exec(updateDocument).ok).toBe(true);
  expect(b.editor.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  sync(a, b);
  const first = await converged(a, b);
  expect(first).toContain('>Notes<');
  expect(first).toContain('>6<');
  expect(first).toContain('>11<');
  expect(first.match(/w:fldCharType="separate"/g)).toHaveLength(1);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  sync(a, b);
  const original = await converged(a, b);
  expect(original).toContain('>Notes<');
  expect(original).not.toContain('>6<');
  expect(original).not.toContain('w:fldCharType="separate"');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  sync(a, b);
  expect(await converged(a, b)).toBe(first);
  const reopened = await peer('Cara', undefined, new Uint8Array(await b.editor.save()));
  expect(reopened.editor.exec(updateDocument).ok).toBe(true);
  expect(await savedXml(reopened)).toBe(first);
});
