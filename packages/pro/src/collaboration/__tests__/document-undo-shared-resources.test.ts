/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paste reuses the picture file, the style and the notes part that the document already holds,
// also when another participant's paste brought them. The undo of that first paste must not take
// them from the content that uses them: `a:blip/@r:embed` (CT_Blip, ECMA-376 Part 1 §20.1.8.13),
// `w:style` (CT_Style, §17.7.4.17), `w:footnotes` (CT_Footnotes, §17.11.15). When nothing uses a
// picture or a style, the document holds none, as before the paste.
import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import * as Y from 'yjs';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import type { OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { readCollaborationDocumentKeepingRevisionIds } from '../document-read.ts';
import { BODY, R, REL, W, createPeerHarness, walk, zipDocument } from './document-peer-support.ts';
import type { Peer } from './document-peer-support.ts';

const harness = createPeerHarness('undo-shared-resources-room', { offlineEditing: true });
afterEach(() => harness.cleanup());

const BODY_PART = '/word/document.xml';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const paragraph = (runs: string, properties = '') => `<w:p>${properties}${runs}</w:p>`;
const rels = (entries: string) => `<Relationships xmlns="${REL}">${entries}</Relationships>`;
const relationship = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
const override = (part: string) =>
  `<Override PartName="/word/${part}.xml" ContentType="${WML}${part}+xml"/>`;

const picture = (id: string) =>
  '<w:r><w:drawing>' +
  '<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="190500" cy="190500"/><wp:docPr id="1" name="dot"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** Another picture file: a reader ignores the bytes after the last chunk. */
const OTHER_PNG = Uint8Array.from([...PNG, 0]);
const withPicture = (bytes: Uint8Array, file = PNG) =>
  zipSync({ ...unzipSync(bytes), 'word/media/image1.png': file });
const PNG_DEFAULT = '<Default Extension="png" ContentType="image/png"/>';
const PICTURE_DOCUMENT = zipDocument(paragraph(text('Pic') + picture('rId2')), {
  overrides: PNG_DEFAULT,
  documentRels: rels(relationship('rId2', 'image', 'media/image1.png')),
});
const PICTURE = withPicture(PICTURE_DOCUMENT);
const OTHER_PICTURE = withPicture(PICTURE_DOCUMENT, OTHER_PNG);

const HOST = zipDocument(
  `${paragraph(text('One'))}${paragraph(text('Two'))}${paragraph(text('End'))}<w:sectPr/>`
);

const NORMAL =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>';
const QUOTE =
  '<w:style w:type="paragraph" w:styleId="QuoteBase"><w:name w:val="Quote Base"/>' +
  '<w:basedOn w:val="Normal"/><w:rPr><w:i/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/>' +
  '<w:basedOn w:val="QuoteBase"/></w:style>';
const styled = (body: string, styles: string) =>
  zipDocument(body, {
    overrides: override('styles'),
    documentRels: rels(relationship('rId1', 'styles', 'styles.xml')),
    extraXml: { 'word/styles.xml': `<w:styles xmlns:w="${W}">${styles}</w:styles>` },
  });
const STYLE_HOST = styled(
  `${paragraph(text('One'))}${paragraph(text('Two'))}${paragraph(text('End'))}<w:sectPr/>`,
  NORMAL
);
const QUOTED = styled(
  paragraph(text('Q'), '<w:pPr><w:pStyle w:val="Quote"/></w:pPr>'),
  NORMAL + QUOTE
);

const noteFragment = (kind: 'footnote' | 'endnote', value: string) =>
  zipDocument(paragraph(`${text(value)}<w:r><w:${kind}Reference w:id="1"/></w:r>`), {
    overrides: override(`${kind}s`),
    documentRels: rels(relationship('rId3', `${kind}s`, `${kind}s.xml`)),
    extraXml: {
      [`word/${kind}s.xml`]:
        `<w:${kind}s xmlns:w="${W}">` +
        `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
        `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
        `<w:${kind} w:id="1">${paragraph(text(`${value} note`))}</w:${kind}></w:${kind}s>`,
    },
  });

const LINK = zipDocument(
  paragraph(`<w:hyperlink xmlns:r="${R}" r:id="rId2">${text('link')}</w:hyperlink>`),
  {
    documentRels: rels(
      `<Relationship Id="rId2" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/>`
    ),
  }
);

function paste(peer: Peer, fragmentBytes: Uint8Array, index: number, lastMarkCovered = false) {
  const pasted = peer.store.applyFragmentPaste(BODY, {
    paragraphId: harness.paragraphIdAt(peer, index),
    offset: 0,
    fragmentBytes,
    lastMarkCovered,
  });
  if (!pasted.ok) throw new Error(pasted.detail ?? pasted.reason);
  peer.port.flushPendingJournals();
}

const undo = (peer: Peer) => {
  const undone = peer.room.session.undo();
  peer.port.flushPendingJournals();
  return undone;
};
const redo = (peer: Peer) => {
  const redone = peer.room.session.redo();
  peer.port.flushPendingJournals();
  return redone;
};

/** The values of the `name` attribute on each `element` in `part`, in document order. */
function values(pkg: OoxmlPackage, part: string, element: string, name = 'val'): string[] {
  const found: string[] = [];
  const read = pkg.parts.get(part);
  if (!read) return found;
  walk(read.root, (node) => {
    if (node.kind === 'textValue' || node.localName !== element) return;
    found.push(node.attributes.find((attribute) => attribute.localName === name)?.value ?? '');
  });
  return found;
}

/** The media files with their bytes, and the picture relationships that target them. */
function pictureFiles(pkg: OoxmlPackage) {
  return {
    media: [...pkg.partBytes.keys()].filter((name) => name.includes('/media/')),
    relationships: [...pkg.relationships.values()]
      .flat()
      .filter((entry) => entry.type === `${R}/image`)
      .map((entry) => entry.rawTarget),
  };
}

/** The target of each picture in the body, or null when the package has no such file. */
function pictures(pkg: OoxmlPackage): (string | null)[] {
  return values(pkg, BODY_PART, 'blip', 'embed').map((id) => {
    const entry = pkg.relationships.get(BODY_PART)?.find((candidate) => candidate.id === id);
    return entry && pkg.partBytes.has(`/word/${entry.rawTarget}`) ? entry.rawTarget : null;
  });
}

const reopen = (bytes: Uint8Array): OoxmlPackage => {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
};

/** Every reading of the room: each participant, a saved file, and the seed of a new room. */
function views(...peers: Peer[]): OoxmlPackage[] {
  for (const peer of peers.slice(1)) harness.expectConverged(peers[0]!, peer);
  return [
    ...peers.map((peer) => harness.packageOf(peer)),
    reopen(writeOoxmlPackage(harness.packageOf(peers[0]!))),
    reopen(readCollaborationDocumentKeepingRevisionIds(peers[0]!.ydoc)),
  ];
}

const IMAGE = 'media/image1.png';

function expectPictures(count: number, ...peers: Peer[]): void {
  for (const pkg of views(...peers)) {
    expect(pictures(pkg)).toEqual(Array.from({ length: count }, () => IMAGE));
    expect(pictureFiles(pkg)).toEqual(
      count > 0
        ? { media: [`/word/${IMAGE}`], relationships: [IMAGE] }
        : { media: [], relationships: [] }
    );
  }
}

describe('a picture that two participants paste', () => {
  test('stays for one when the other undoes, redoes, and undoes again', async () => {
    const { alice, bob } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    paste(bob, PICTURE, 1);
    expectPictures(2, alice, bob);
    undo(alice);
    expectPictures(1, alice, bob);
    redo(alice);
    expectPictures(2, alice, bob);
    undo(alice);
    expectPictures(1, alice, bob);
    undo(bob);
    expectPictures(0, alice, bob);
    redo(bob);
    expectPictures(1, alice, bob);
    redo(alice);
    expectPictures(2, alice, bob);
  });

  test('stays when the undo and the other paste happen at once', async () => {
    const { alice, bob, pause, resume } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    pause();
    undo(alice);
    paste(bob, PICTURE, 1);
    resume();
    expectPictures(1, alice, bob);
    redo(alice);
    expectPictures(2, alice, bob);
  });

  test('comes back with the redo after the other participant removed theirs', async () => {
    const { alice, bob } = await harness.pair(STYLE_HOST);
    paste(alice, PICTURE, 0);
    paste(bob, PICTURE, 1);
    undo(alice);
    let drawing: string | undefined;
    walk(harness.packageOf(bob).parts.get(BODY_PART)!.root, (node) => {
      if (node.kind === 'drawing') drawing = node.id;
    });
    const deleted = bob.store.deleteImage(BODY, drawing!);
    if (!deleted.ok) throw new Error(deleted.reason);
    bob.port.flushPendingJournals();
    expectPictures(0, alice, bob);
    redo(alice);
    expectPictures(1, alice, bob);
  });

  test('shows for a participant who joins after the undo', async () => {
    const { alice, bob } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    paste(bob, PICTURE, 1);
    undo(alice);
    const carol = await harness.join(alice, 'carol');
    expectPictures(1, alice, bob, carol);
    undo(bob);
    expectPictures(0, alice, bob, carol);
    const dave = await harness.join(alice, 'dave');
    paste(dave, PICTURE, 2);
    // The hidden file keeps its name, for a redo.
    for (const pkg of views(alice, bob, carol, dave)) {
      expect(pictures(pkg)).toEqual(['media/image2.png']);
      expect(pictureFiles(pkg).media).toEqual(['/word/media/image2.png']);
    }
  });

  test('stays while an editor shows it', async () => {
    const { alice, bob } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    paste(bob, PICTURE, 1);
    bob.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: bob.room.document,
      modules: [collaborationModule({ session: bob.room.session })],
    });
    try {
      undo(alice);
      expect(pictures(editor.surface!.session.currentPackage())).toEqual([IMAGE]);
      redo(alice);
      expect(pictures(editor.surface!.session.currentPackage())).toEqual([IMAGE, IMAGE]);
    } finally {
      editor.destroy();
    }
  });
});

test('the undo of a paste that nobody else uses leaves no picture', async () => {
  const { alice, bob } = await harness.pair(HOST);
  paste(alice, PICTURE, 0);
  undo(alice);
  expectPictures(0, alice, bob);
  redo(alice);
  expectPictures(1, alice, bob);
});

test('the undo of a paste keeps a picture that the document had before', async () => {
  const host = withPicture(
    zipDocument(`${paragraph(text('One') + picture('rId2'))}${paragraph(text('Two'))}<w:sectPr/>`, {
      overrides: PNG_DEFAULT,
      documentRels: rels(relationship('rId2', 'image', IMAGE)),
    })
  );
  const { alice, bob } = await harness.pair(host);
  paste(alice, PICTURE, 1);
  expectPictures(2, alice, bob);
  undo(alice);
  expectPictures(1, alice, bob);
});

describe('after the undo of a paste, new content', () => {
  /** The length of the file that each picture in the body shows. */
  const shownFiles = (pkg: OoxmlPackage) =>
    pictures(pkg).map((target) => target && pkg.partBytes.get(`/word/${target}`)!.length);
  const expectFiles = (files: Uint8Array[], ...peers: Peer[]) => {
    for (const pkg of views(...peers)) {
      expect(shownFiles(pkg)).toEqual(files.map((file) => file.length));
      expect(pictureFiles(pkg).media).toHaveLength(new Set(files).size);
    }
  };

  test('does not take the file name or the relationship of the picture', async () => {
    const { alice, bob } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    undo(alice);
    paste(bob, OTHER_PICTURE, 1);
    paste(alice, OTHER_PICTURE, 0);
    expectFiles([OTHER_PNG, OTHER_PNG], alice, bob);
    undo(bob);
    expectFiles([OTHER_PNG], alice, bob);
    redo(bob);
    undo(alice);
    expectFiles([OTHER_PNG], alice, bob);
  });

  test('keeps a picture that another participant pasted before the undo arrived', async () => {
    const { alice, bob, pause, resume } = await harness.pair(HOST);
    paste(alice, PICTURE, 0);
    pause();
    paste(bob, PICTURE, 1);
    undo(alice);
    paste(alice, OTHER_PICTURE, 0);
    resume();
    expectFiles([OTHER_PNG, PNG], alice, bob);
  });

  test('does not take the name from the redo when both arrived in one update', async () => {
    const { alice } = await harness.pair(HOST);
    const carol = await harness.joinDetached(alice, 'carol');
    const send = (from: Peer, to: Peer) =>
      Y.applyUpdate(
        to.ydoc,
        Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)),
        'relay'
      );
    paste(alice, PICTURE, 0);
    undo(alice);
    send(alice, carol);
    paste(carol, OTHER_PICTURE, 1);
    send(carol, alice);
    redo(alice);
    send(alice, carol);
    expectFiles([PNG, OTHER_PNG], alice, carol);
  });

  test('does not bring the picture file back', async () => {
    const { alice, bob } = await harness.pair(STYLE_HOST);
    paste(alice, PICTURE, 0);
    undo(alice);
    paste(alice, noteFragment('footnote', 'a'), 0);
    paste(bob, LINK, 1);
    expectFiles([], alice, bob);
  });
});

test('the undo removes a style that the document named and did not define', async () => {
  const quoted = paragraph(text('One'), '<w:pPr><w:pStyle w:val="Quote"/></w:pPr>');
  const host = styled(`${quoted}${paragraph(text('Two'))}<w:sectPr/>`, NORMAL);
  const { alice, bob } = await harness.pair(host);
  const expectStyles = (...listed: string[]) => {
    for (const pkg of views(alice, bob))
      expect(values(pkg, '/word/styles.xml', 'style', 'styleId').sort()).toEqual(listed);
  };
  for (let turn = 0; turn < 2; turn += 1) {
    if (turn === 0) paste(alice, QUOTED, 1, true);
    else redo(alice);
    expectStyles('Normal', 'Quote', 'QuoteBase');
    undo(alice);
    expectStyles('Normal');
  }
});

describe('a style that two participants paste', () => {
  const expectStyles = (used: number, ...peers: Peer[]) => {
    for (const pkg of views(...peers)) {
      expect(values(pkg, BODY_PART, 'pStyle')).toEqual(Array.from({ length: used }, () => 'Quote'));
      expect(values(pkg, '/word/styles.xml', 'style', 'styleId').sort()).toEqual(
        used > 0 ? ['Normal', 'Quote', 'QuoteBase'] : ['Normal']
      );
    }
  };

  test('stays with the style it builds on when one participant undoes', async () => {
    const { alice, bob } = await harness.pair(STYLE_HOST);
    paste(alice, QUOTED, 0, true);
    paste(bob, QUOTED, 2, true);
    expectStyles(2, alice, bob);
    undo(alice);
    expectStyles(1, alice, bob);
    redo(alice);
    expectStyles(2, alice, bob);
    undo(alice);
    undo(bob);
    expectStyles(0, alice, bob);
    redo(bob);
    expectStyles(1, alice, bob);
  });

  test('stays when the undo and the other paste happen at once', async () => {
    const { alice, bob, pause, resume } = await harness.pair(STYLE_HOST);
    paste(alice, QUOTED, 0, true);
    pause();
    undo(alice);
    paste(bob, QUOTED, 2, true);
    resume();
    expectStyles(1, alice, bob);
    const carol = await harness.join(bob, 'carol');
    expectStyles(1, alice, bob, carol);
  });
});

describe.each(['footnote', 'endnote'] as const)('a %s that two participants paste', (kind) => {
  const expectNotes = (count: number, ...peers: Peer[]) => {
    for (const pkg of views(...peers)) {
      const used = values(pkg, BODY_PART, `${kind}Reference`, 'id');
      expect(used).toHaveLength(count);
      const listed = values(pkg, `/word/${kind}s.xml`, kind, 'id');
      expect(listed.filter((id) => Number(id) > 0).sort()).toEqual([...used].sort());
      if (count > 0) expect(listed.slice(0, 2)).toEqual(['-1', '0']);
    }
  };

  test('stays when the participant who pasted first undoes', async () => {
    const { alice, bob } = await harness.pair(HOST);
    paste(alice, noteFragment(kind, 'a'), 0);
    paste(bob, noteFragment(kind, 'b'), 1);
    undo(alice);
    expectNotes(1, alice, bob);
    redo(alice);
    expectNotes(2, alice, bob);
    undo(bob);
    expectNotes(1, alice, bob);
  });

  test('stays when the undo and the other paste happen at once', async () => {
    const { alice, bob, pause, resume } = await harness.pair(HOST);
    paste(alice, noteFragment(kind, 'a'), 0);
    pause();
    undo(alice);
    paste(bob, noteFragment(kind, 'b'), 1);
    resume();
    expectNotes(1, alice, bob);
  });
});

test('three participants who each paste a first footnote read the notes in one order', async () => {
  const { alice } = await harness.pair(HOST);
  const others = [
    await harness.joinDetached(alice, 'carol'),
    await harness.joinDetached(alice, 'dave'),
  ];
  const peers = [alice, ...others];
  peers.forEach((peer, index) => paste(peer, noteFragment('footnote', `n${index}`), index));
  undo(alice);
  const updates = peers.map((peer) => Y.encodeStateAsUpdate(peer.ydoc));
  peers.forEach((peer, index) => {
    // Each participant receives the others in another order.
    for (let step = 1; step < peers.length; step += 1) {
      Y.applyUpdate(peer.ydoc, updates[(index + step) % peers.length]!, 'relay');
    }
  });
  for (const pkg of views(...peers)) {
    const used = values(pkg, BODY_PART, 'footnoteReference', 'id');
    expect(used).toHaveLength(2);
    expect(values(pkg, '/word/footnotes.xml', 'footnote', 'id').slice(0, 2)).toEqual(['-1', '0']);
  }
});

describe.each([
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
])('the first notes of two participants at once, client ids $alice and $bob', (clientIds) => {
  const ordered = createPeerHarness('first-notes-room', { offlineEditing: true }, clientIds);
  afterEach(() => ordered.cleanup());

  // Each participant creates the separators with the first note (`ST_FtnEdn`, 17.18.33).
  test('share one set of separators, also after an undo', async () => {
    const { alice, bob, pause, resume } = await ordered.pair(HOST);
    const note = (peer: Peer, index: number) => {
      const op = {
        op: 'insertNote',
        noteKind: 'footnote',
        paragraphId: ordered.paragraphIdAt(peer, index),
        offset: 1,
      } as const;
      const { actorId } = peer.room.session.identity;
      expect(peer.store.applyLifecycleOp(op, { actorId }).ok).toBe(true);
      peer.port.flushPendingJournals();
    };
    const expectNotes = (count: number) => {
      ordered.expectConverged(alice, bob);
      for (const peer of [alice, bob]) {
        const ids = values(ordered.packageOf(peer), '/word/footnotes.xml', 'footnote', 'id');
        expect(ids.slice(0, 2)).toEqual(['-1', '0']);
        expect(ids).toHaveLength(2 + count);
      }
    };
    pause();
    note(alice, 0);
    note(bob, 2);
    resume();
    expectNotes(2);
    undo(bob);
    expectNotes(1);
    redo(bob);
    expectNotes(2);
    undo(alice);
    expectNotes(1);
    note(alice, 1);
    expectNotes(2);
  });
});

test('a picture in a header stays when the paste of the same picture there is undone', async () => {
  const entries = unzipSync(
    zipDocument(
      `${paragraph(text('One'))}<w:sectPr><w:headerReference w:type="default" r:id="rId5"/></w:sectPr>`,
      {
        overrides: PNG_DEFAULT + override('header'),
        documentRels: rels(relationship('rId5', 'header', 'header.xml')),
      }
    )
  );
  const host = zipSync({
    ...entries,
    'word/header.xml': strToU8(
      `<w:hdr xmlns:w="${W}" xmlns:r="${R}">${paragraph(text('Head'))}${paragraph(text('Foot'))}</w:hdr>`
    ),
  });
  const { alice, bob } = await harness.pair(host);
  const scope = { kind: 'headerFooter', rId: 'rId5' } as const;
  const pasteThere = (peer: Peer, index: number) => {
    const pasted = peer.store.applyFragmentPaste(scope, {
      paragraphId: harness.paragraphIdAt(peer, index, scope),
      offset: 0,
      fragmentBytes: PICTURE,
      lastMarkCovered: false,
    });
    if (!pasted.ok) throw new Error(pasted.detail ?? pasted.reason);
    peer.port.flushPendingJournals();
  };
  pasteThere(alice, 0);
  pasteThere(bob, 1);
  undo(alice);
  for (const pkg of views(alice, bob)) {
    const used = values(pkg, '/word/header.xml', 'blip', 'embed');
    expect(used).toHaveLength(1);
    const entry = pkg.relationships.get('/word/header.xml')?.find(({ id }) => id === used[0]);
    expect(pkg.partBytes.has(`/word/${entry?.rawTarget}`)).toBe(true);
  }
});
