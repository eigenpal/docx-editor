/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A collaborator removes a section break whose following section inherits its header and
// footer. The removed `w:sectPr` (ECMA-376 Part 1 §17.6.18) hands its `w:headerReference`
// (§17.10.5) and `w:footerReference` (§17.10.2) to the body's `w:sectPr` (§17.6.17), which had
// none of its own. Peers receive the moved references as ordinary node changes, so both replicas
// keep the header and footer, including while the other participant edits that header.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('section-break-inherited-furniture-peers', {
  offlineEditing: true,
});
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const story = (root: 'hdr' | 'ftr', text: string) =>
  `<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`;
const PAGE =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" ' +
  'w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

/**
 * Two sections: the first names header1.xml and footer1.xml, the second inherits both. The body's
 * own `w:sectPr` is optional (`CT_Body`); pass an empty string to leave it out.
 */
async function pair(bodySection = `<w:sectPr>${PAGE}</w:sectPr>`, firstPage = PAGE) {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/>' +
        `<w:footerReference w:type="default" r:id="rId8"/>${firstPage}</w:sectPr></w:pPr>` +
        '<w:r><w:t>one</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>two</w:t></w:r></w:p>' +
        bodySection,
      {
        documentRels:
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
          `<Relationship Id="rId8" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
        overrides:
          `<Override PartName="/word/header1.xml" ContentType="${WML_CT}.header+xml"/>` +
          `<Override PartName="/word/footer1.xml" ContentType="${WML_CT}.footer+xml"/>`,
        extraXml: {
          'word/header1.xml': story('hdr', 'Head'),
          'word/footer1.xml': story('ftr', 'Foot'),
        },
      }
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  };
  return { alice, bob, sync, pause: peers.pause, resume: peers.resume };
}

/** Alice removes the break at the end of "one" from the body. */
function removeBreak(editor: Editor): void {
  expect(editor.surface!.setActiveScope({ kind: 'body' })).toBe(true);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const end = { paragraphId, offset: 'one'.length };
  editor.surface!.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
}

/** Bob types at the end of the header text. */
function typeInHeader(editor: Editor, text: string): void {
  expect(editor.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rId7' })).toBe(true);
  const match = editor.findMatches('Head')[0]!;
  const end = { paragraphId: match.blockId, offset: match.start + match.length };
  editor.surface!.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'insertText', text })).toMatchObject({ ok: true, changed: true });
}

/** Each saved section's references as `kind:text`, read from the saved bytes. */
async function savedSections(editor: Editor): Promise<string[]> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const documentXml = strFromU8(files['word/document.xml']!);
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const textOf = (id: string): string => {
    const record = new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*>`).exec(rels)?.[0] ?? '';
    const target = /Target="([^"]+)"/.exec(record)?.[1];
    const xml = target ? files[`word/${target}`] : undefined;
    return xml
      ? [...strFromU8(xml).matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map(([, text]) => text).join('')
      : 'missing';
  };
  return [...documentXml.matchAll(/<w:sectPr\b[^>]*>([\s\S]*?)<\/w:sectPr>/g)].map(([, inner]) =>
    [...inner!.matchAll(/<w:(header|footer)Reference\b([^>]*)>/g)]
      .map(([, kind, attributes]) => `${kind}:${textOf(/r:id="([^"]+)"/.exec(attributes!)![1]!)}`)
      .join(' ')
  );
}

const converged = (alice: Editor, bob: Editor) =>
  expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );

describe('a collaborator removes a break whose next section inherits the furniture', () => {
  test('both replicas keep the header and footer, and the saved file reopens with them', async () => {
    const { alice, bob, sync } = await pair();
    removeBreak(alice);
    sync();
    converged(alice, bob);
    expect(await savedSections(bob)).toEqual(['header:Head footer:Foot']);
    const reopened = createDocxEditor({
      container: document.body.appendChild(document.createElement('div')),
      document: new Uint8Array(await bob.save()),
    });
    editors.push(reopened);
    expect(await savedSections(reopened)).toEqual(['header:Head footer:Foot']);
  });

  test('a header edit made at the same time survives on both replicas', async () => {
    const { alice, bob, sync, pause, resume } = await pair();
    pause();
    removeBreak(alice);
    typeInHeader(bob, '!');
    resume();
    sync();
    converged(alice, bob);
    expect(await savedSections(alice)).toEqual(['header:Head! footer:Foot']);
    expect(await savedSections(bob)).toEqual(['header:Head! footer:Foot']);
  });

  test('undo and redo of the removal converge, and the header stays editable', async () => {
    const { alice, bob, sync } = await pair();
    removeBreak(alice);
    sync();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    sync();
    converged(alice, bob);
    expect(await savedSections(bob)).toEqual(['header:Head footer:Foot', '']);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    sync();
    converged(alice, bob);
    expect(await savedSections(bob)).toEqual(['header:Head footer:Foot']);
    typeInHeader(bob, '?');
    sync();
    converged(alice, bob);
    expect(await savedSections(alice)).toEqual(['header:Head? footer:Foot']);
  });

  test('typing in the next section while the break goes converges', async () => {
    const { alice, bob, sync, pause, resume } = await pair();
    pause();
    removeBreak(alice);
    const second = bob.surface!.session.paragraphIds()[1]!;
    const at = { paragraphId: second, offset: 0 };
    bob.surface!.setSelection({ anchor: at, head: at });
    expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    resume();
    sync();
    converged(alice, bob);
    expect(alice.surface!.session.bodyText()).toBe('oneXtwo');
    expect(await savedSections(alice)).toEqual(['header:Head footer:Foot']);
  });

  test('both participants removing the same break at once leave one set of references', async () => {
    const { alice, bob, sync, pause, resume } = await pair();
    pause();
    removeBreak(alice);
    removeBreak(bob);
    resume();
    sync();
    converged(alice, bob);
    expect(alice.surface!.session.bodyText()).toBe('onetwo');
    expect(await savedSections(alice)).toEqual(['header:Head footer:Foot']);
  });

  // The race leaves two default header references on the joined section: the unlinked copy and
  // the moved one. Readers apply the first reference of a type (§17.10.5), and both replicas hold
  // the same order, so they converge and paint the same header. The footer still comes along.
  test('a concurrent unlink of the next section header converges with header and footer', async () => {
    const { alice, bob, sync, pause, resume } = await pair();
    pause();
    removeBreak(alice);
    expect(
      bob.exec({
        type: 'unlinkHeaderFooterFromPrevious',
        position: 'header',
        variant: 'default',
        sectionIndex: 1,
      }).ok
    ).toBe(true);
    resume();
    sync();
    converged(alice, bob);
    const [sections] = await savedSections(alice);
    expect(sections).toMatch(/^header:Head .*footer:Foot$/);
    expect(await savedSections(bob)).toEqual([sections!]);
  });

  // Each participant adds the body's own `w:sectPr`, and the replicas keep both inserts, as any
  // two concurrent writes to a missing body `w:sectPr` do (#2573). The references survive once.
  test('both participants removing the break of a body with no section properties converge', async () => {
    const { alice, bob, sync, pause, resume } = await pair('');
    pause();
    removeBreak(alice);
    removeBreak(bob);
    resume();
    sync();
    converged(alice, bob);
    const sections = async (editor: Editor) => {
      const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
      return xml.match(/<w:sectPr\b(?:[^>]*\/>|[\s\S]*?<\/w:sectPr>)/g) ?? [];
    };
    const own = await sections(alice);
    expect(await sections(bob)).toEqual(own);
    expect(own.filter((section) => section.includes('Reference'))).toHaveLength(1);
    expect(await savedSections(alice)).toContain('header:Head footer:Foot');
  });

  test('the section properties made for a body without them hold only the references', async () => {
    const landscape =
      '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="777" ' +
      'w:right="777" w:bottom="777" w:left="777" w:header="720" w:footer="720" w:gutter="0"/>';
    const { alice, bob, sync } = await pair('', landscape);
    removeBreak(alice);
    const bodySection = async (editor: Editor) => {
      const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
      return [...xml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map(([found]) => found);
    };
    const own = await bodySection(alice);
    expect(own).toHaveLength(1);
    expect(own[0]).not.toContain('landscape');
    expect(own[0]).not.toContain('777');
    sync();
    converged(alice, bob);
    expect(await bodySection(bob)).toEqual(own);
    expect(await savedSections(bob)).toEqual(['header:Head footer:Foot']);
  });
});
