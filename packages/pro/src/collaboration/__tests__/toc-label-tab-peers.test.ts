/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Refresh from the label tab of a generated table of contents (TOC field; ECMA-376 Part 1,
// 17.16.5.68) while another participant has a caret in its rows. The press runs the same
// refresh as the context menu, so both participants converge, and one undo restores the rows.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The two participants did not converge');
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Before')}</w:p>` +
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj>' +
  '</w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-3" </w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Entry one')}</w:p>` +
  `<w:p>${run('Entry two')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>' +
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run('Heading')}</w:p>` +
  `<w:p>${run('After')}</w:p>`;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STYLES = {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml':
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1">` +
      '<w:name w:val="heading 1"/></w:style></w:styles>',
  },
};

function press(target: Element): void {
  const init = { bubbles: true, cancelable: true, button: 0 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1 }));
  target.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('click', init));
}

type View = { editor: DocxEditorInstance; container: HTMLElement };
function customize(root: HTMLElement, value: string) {
  press(root.querySelector('.docx-toc-tab__customize')!);
  const after = root.querySelector<HTMLInputElement>('dialog [name=after]')!;
  after.value = value;
  after.dispatchEvent(new Event('input', { bubbles: true }));
  return root.querySelector<HTMLButtonElement>('dialog [type=submit]')!;
}

async function withEditors(
  name: string,
  run: (context: {
    left: View;
    right: View;
    views: View[];
    flush: () => void;
    pause: () => void;
    resume: () => void;
    styles: () => Promise<string[]>;
    moveRight: (index: number) => boolean;
  }) => Promise<void>,
  bytes = zipDocument(BODY, STYLES)
) {
  const harness = createPeerHarness('toc-label-tab-' + name);
  const views: View[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const view = { editor, container };
    views.push(view);
    return view;
  };
  try {
    const pair = await harness.pair(bytes);
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface));
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const caretIn = (editor: DocxEditorInstance, peer: Peer, index: number) => {
      const paragraphId = harness.paragraphIdAt(peer, index);
      return editor.exec({
        type: 'setSelection',
        range: { anchor: { paragraphId, offset: 2 }, head: { paragraphId, offset: 2 } },
      }).ok;
    };
    expect(caretIn(left.editor, pair.alice, 1)).toBe(true);
    expect(caretIn(right.editor, pair.bob, 2)).toBe(true);

    const styles = async () =>
      Promise.all(
        views.map(async (view) =>
          strFromU8(unzipSync(new Uint8Array(await view.editor.save()))['word/styles.xml']!)
        )
      );

    await run({
      left,
      right,
      views,
      flush,
      styles,
      pause: () => pair.pause(),
      resume: () => pair.resume(),
      moveRight: (index) => caretIn(right.editor, pair.bob, index),
    });
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
}

test('a shared document without styles lets keyboard users dismiss the unavailable message', () =>
  withEditors(
    'no-styles',
    async ({ views }) => {
      for (const { container, editor } of views) {
        const before = editor.surface!.state().selection;
        const trigger = container.querySelector<HTMLButtonElement>('.docx-toc-tab__customize')!;
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const alert = container.querySelector<HTMLElement>('[data-toc-popup][role=alert]')!;
        expect(alert).not.toBeNull();
        expect(document.activeElement === alert).toBe(true);
        alert.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(alert.isConnected).toBe(false);
        expect(editor.surface!.state().selection).toEqual(before);
      }
    },
    zipDocument(BODY)
  ));

for (const action of ['update', 'customize'] as const)
  test(`${action} from the label tab while the other participant has a caret in a row`, () =>
    withEditors(action, async ({ left, right, views, flush, styles, pause, resume, moveRight }) => {
      // While the relay is paused, Alice updates the table. Bob types after the table, and then
      // puts his caret back in a row that the refresh removes.
      pause();
      const root = left.container;
      if (action === 'update') {
        press(root.querySelector('.docx-toc-tab__refresh')!);
        root.querySelector<HTMLButtonElement>('[data-toc-update=entire]')!.click();
      } else {
        const submit = customize(root, '12');
        expect(root.querySelector<HTMLSelectElement>('dialog [name=level]')!.value).toBe('all');
        root.querySelector<HTMLInputElement>('dialog [name=italic]')!.click();
        const leader = root.querySelector<HTMLSelectElement>('dialog [name=leader]')!;
        leader.value = 'hyphen';
        leader.dispatchEvent(new Event('change', { bubbles: true }));
        submit.click();
      }
      expect(left.editor.surface!.session.bodyText()).not.toContain('Entry one');
      expect(moveRight(5)).toBe(true);
      expect(right.editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
      expect(moveRight(2)).toBe(true);
      flush();
      resume();
      flush();
      await until(() =>
        views.every((view) => {
          const text = view.editor.surface!.session.bodyText();
          return !text.includes('Entry one') && text.includes('!');
        })
      );
      // The new row names the heading. Bob's caret was in a removed row: his next keystroke
      // lands after the field end, outside the generated rows, and reaches Alice.
      for (const view of views)
        expect(view.editor.surface!.session.bodyText().match(/Heading/g)).toHaveLength(2);
      expect(right.editor.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
      flush();
      await until(() =>
        views.every((view) => view.editor.surface!.session.bodyText().includes('?'))
      );

      if (action === 'customize') {
        const [alice, bob] = await styles();
        expect(alice).toContain('w:after="240"');
        expect(alice!.match(/w:leader="hyphen"/g)).toHaveLength(3);
        expect(alice!.match(/<w:i w:val="1"/g)).toHaveLength(3);
        expect(bob).toBe(alice);
      }
      // One undo by Alice brings the old rows back on both sides; Bob's text stays.
      expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
      flush();
      await until(() =>
        views.every((view) => view.editor.surface!.session.bodyText().includes('Entry one'))
      );
      for (const view of views) expect(view.editor.surface!.session.bodyText()).toContain('!');
      const saved = await Promise.all(
        views.map(async (view) => {
          const parts = unzipSync(new Uint8Array(await view.editor.save()));
          return strFromU8(parts['word/document.xml']!);
        })
      );
      expect(saved[0]).toBe(saved[1]);
      if (action === 'customize') {
        for (const xml of await styles()) {
          expect(xml).not.toContain('w:after="240"');
          expect(xml).not.toContain('w:leader="hyphen"');
        }
        expect(left.editor.exec({ type: 'redo' }).ok).toBe(true);
        flush();
        await until(() =>
          views.every((view) => !view.editor.surface!.session.bodyText().includes('Entry one'))
        );
        for (const xml of await styles()) {
          expect(xml).toContain('w:after="240"');
          expect(xml.match(/w:leader="hyphen"/g)).toHaveLength(3);
          expect(xml.match(/<w:i w:val="1"/g)).toHaveLength(3);
        }
        const container = document.createElement('div');
        document.body.append(container);
        const reopened = createDocxEditor({ container, document: await right.editor.save() });
        try {
          expect(reopened.exec({ type: 'refreshToc' }).ok).toBe(true);
          const xml = strFromU8(
            unzipSync(new Uint8Array(await reopened.save()))['word/styles.xml']!
          );
          expect(xml).toContain('w:after="240"');
          expect(xml.match(/w:leader="hyphen"/g)).toHaveLength(3);
          expect(xml.match(/<w:i w:val="1"/g)).toHaveLength(3);
        } finally {
          reopened.destroy();
          container.remove();
        }
      }
    }));

test('both participants keep a nested exception to a shared level style', () => {
  const body = BODY.replace(
    '<w:p>' + run('After'),
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>' +
      run('Details') +
      '</w:p><w:p>' +
      run('After')
  );
  const bytes = zipDocument(body, {
    ...STYLES,
    extraXml: {
      'word/styles.xml': STYLES.extraXml['word/styles.xml'].replace(
        '</w:styles>',
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>' +
          '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>' +
          '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
          '<w:basedOn w:val="TOC1"/></w:style></w:styles>'
      ),
    },
  });
  return withEditors(
    'inherited',
    async ({ left, right, views, flush, styles, pause, resume }) => {
      pause();
      const submit = customize(left.container, '8');
      const italic = left.container.querySelector<HTMLInputElement>('dialog [name=italic]')!;
      const level = left.container.querySelector<HTMLSelectElement>('dialog [name=level]')!;
      italic.click();
      level.value = '1';
      level.dispatchEvent(new Event('change', { bubbles: true }));
      italic.click();
      submit.click();
      flush();
      resume();
      const updated = () =>
        views.every(
          ({ editor }) => editor.surface!.session.bodyText().split('Details').length === 3
        );
      await until(updated);
      const [saved, remote] = await styles();
      expect(remote).toBe(saved);
      expect(remote).toContain('<w:basedOn w:val="TOC1"/>');
      expect(remote!.match(/<w:i w:val="0"/g)).toHaveLength(1);
      expect(remote!.match(/<w:i w:val="1"/g)).toHaveLength(2);
      expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
      flush();
      await until(() => right.editor.surface!.session.bodyText().includes('Entry two'));
      for (const xml of await styles()) expect(xml).not.toContain('<w:i ');
      expect(left.editor.exec({ type: 'redo' }).ok).toBe(true);
      flush();
      await until(updated);
      expect(await styles()).toEqual([saved, saved]);
    },
    bytes
  );
});

for (const action of ['remove', 'restyle'] as const) {
  test(`an open customization cannot overwrite a peer's ${action} action`, () =>
    withEditors('stale-' + action, async ({ left, right, flush, styles }) => {
      const submit = customize(left.container, '18');
      if (action === 'remove') {
        expect(right.editor.exec({ type: 'removeToc' }).ok).toBe(true);
      } else {
        customize(right.container, '8').click();
      }
      flush();
      await until(() => !left.editor.surface!.session.bodyText().includes('Entry one'));
      const before = await styles();
      expect(before[0]).toBe(before[1]);
      submit.click();
      flush();
      expect(await styles()).toEqual(before);
      const text = left.editor.surface!.session.bodyText();
      expect(text).toBe(right.editor.surface!.session.bodyText());
      expect(text.match(/Heading/g)).toHaveLength(action === 'remove' ? 1 : 2);
      if (submit.isConnected)
        expect(left.container.querySelector('dialog [role=alert]')?.hasAttribute('hidden')).toBe(
          false
        );
    }));
}
