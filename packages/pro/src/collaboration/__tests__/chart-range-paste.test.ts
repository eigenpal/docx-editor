/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Select All with a chart (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) and with
// positional tabs (`w:ptab`, CT_PTab, §17.3.3.23), in two collaborating editors: a paste
// reaches the peer with the chart part and its workbook, two pastes at once keep their parts
// apart, and a deletion leaves no tab in either editor.
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import {
  chartexDocx,
  classicBarChartSpace,
} from '../../../../core/src/store/__tests__/chartex-fixture.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';

const WORKBOOK = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4, 5]);
const PTAB = '<w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/>';

/** `Before`, a dotted entry, a paragraph with a chart and its workbook, and `After`. */
function fixture(): Uint8Array {
  const files = unzipSync(
    chartexDocx(
      classicBarChartSpace().replace(
        '</c:chartSpace>',
        '<c:externalData r:id="rId9"/></c:chartSpace>'
      ),
      { classic: true }
    )
  );
  const edit = (name: string, from: string, to: string) => {
    files[name] = strToU8(strFromU8(files[name]!).replace(from, to));
  };
  const line = (inner: string) => `<w:p><w:r>${inner}</w:r></w:p>`;
  edit(
    'word/document.xml',
    '<w:p><w:r>',
    `${line('<w:t>Before</w:t>')}${line(`<w:t>Entry</w:t>${PTAB}<w:t>7</w:t>`)}<w:p><w:r>`
  );
  edit('word/document.xml', '<w:sectPr/>', `${line('<w:t>After</w:t>')}<w:sectPr/>`);
  edit(
    '[Content_Types].xml',
    '<Override',
    '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Override'
  );
  edit(
    'word/charts/_rels/chart1.xml.rels',
    '</Relationships>',
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/package" Target="../embeddings/Book1.xlsx"/></Relationships>'
  );
  files['word/embeddings/Book1.xlsx'] = WORKBOOK;
  return zipSync(files);
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function peer(name: string, host?: { ydoc: Y.Doc }, bytes?: Uint8Array) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'chart-range-paste',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: bytes ?? fixture() },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    modules: [collaborationModule({ session: room.session })],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
    room.destroy();
    awareness.destroy();
    ydoc.destroy();
  });
  return { ydoc, editor, surface: editor.surface!, container };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer): void {
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
}

function walk(node: OoxmlNode, visit: (node: OoxmlNode) => void): void {
  visit(node);
  if (node.kind !== 'textValue') for (const child of node.children) walk(child, visit);
}

/** What a saved copy holds: its text, its tabs, and the parts behind each chart drawing. */
async function saved(client: Peer) {
  const read = readOoxmlPackage(new Uint8Array(await client.editor.save()));
  if (!read.ok) throw new Error(read.reason);
  const pkg: OoxmlPackage = read.package;
  const main = pkg.parts.get(pkg.mainDocumentPart)!;
  const target = (owner: string, id: string) =>
    pkg.relationships.get(owner)?.find((record) => record.id === id)?.rawTarget;
  let text = '';
  let tabs = 0;
  const charts: string[] = [];
  walk(main.root, (node) => {
    if (node.kind === 'textValue') {
      text += node.value;
      return;
    }
    if (node.localName === 'ptab') tabs += 1;
    if (node.localName !== 'chart') return;
    const id = node.attributes.find((attribute) => attribute.localName === 'id')!.value;
    const part = `/word/${target(pkg.mainDocumentPart, id)}`;
    walk(pkg.parts.get(part)!.root, (inner) => {
      if (inner.kind === 'textValue' || inner.localName !== 'externalData') return;
      const book = `/word/charts/${target(part, inner.attributes[0]!.value)}`;
      const name = book.replace('/charts/..', '');
      expect(pkg.partBytes.get(name)).toEqual(WORKBOOK);
      charts.push(`${part} ${name}`);
    });
  });
  return { text, tabs, charts, fingerprint: canonicalOoxmlFingerprint(main) };
}

async function converged(a: Peer, b: Peer) {
  sync(a, b);
  const [left, right] = [await saved(a), await saved(b)];
  expect(right).toEqual(left);
  return left;
}

function caretAt(client: Peer, paragraph: number, offset: number): void {
  const paragraphId = client.surface.session.paragraphIds().at(paragraph)!;
  client.surface.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

function pasteAllAtEnd(client: Peer): void {
  expect(client.editor.exec({ type: 'selectAll' }).ok).toBe(true);
  const { text, html, reason } = client.surface.copyFlavours();
  expect(reason).toBeUndefined();
  caretAt(client, -1, 5);
  expect(client.surface.pasteRich(text, html)).toBe(true);
}

test('a pasted range with a chart reaches the peer, and undo and redo follow', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  pasteAllAtEnd(a);
  caretAt(b, 0, 6);
  expect(b.editor.exec({ type: 'insertText', text: ' Bob' }).ok).toBe(true);
  const pasted = await converged(a, b);
  expect(pasted.text).toContain('Before Bob');
  expect(new Set(pasted.charts).size).toBe(2);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await converged(a, b);
  expect(undone.charts).toHaveLength(1);
  expect(undone.text).toContain('Before Bob');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  expect((await converged(a, b)).charts).toEqual(pasted.charts);
});

test('two pastes at once keep their chart parts apart', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  pasteAllAtEnd(a);
  pasteAllAtEnd(b);
  const { charts } = await converged(a, b);
  expect(charts).toHaveLength(3);
  expect(new Set(charts.flatMap((names) => names.split(' '))).size).toBe(6);
});

test('Select All and Delete removes the tabs in both editors, and keeps typed text', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  expect(a.editor.exec({ type: 'selectAll' }).ok).toBe(true);
  a.surface.deleteBackward();
  caretAt(b, -1, 5);
  expect(b.editor.exec({ type: 'insertText', text: ' Bob' }).ok).toBe(true);
  const deleted = await converged(a, b);
  expect(deleted).toMatchObject({ text: ' Bob', tabs: 0, charts: [] });
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await converged(a, b);
  expect(undone.tabs).toBe(1);
  expect(undone.charts).toHaveLength(1);
  expect(undone.text).toContain('Entry7');
});

// w:del (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) can survive the
// paragraph join when the selection includes a section break.
test('a cut beside a chart keeps one copy of a retained deletion on both peers', async () => {
  const files = unzipSync(fixture());
  const xml = strFromU8(files['word/document.xml']!)
    .replace('<w:p>', '<w:p><w:pPr><w:sectPr/></w:pPr>')
    .replace(
      '<w:t>7</w:t></w:r>',
      '<w:t>7</w:t></w:r><w:del w:id="3" w:author="Reviewer"><w:r><w:delText>Old</w:delText></w:r></w:del>'
    );
  files['word/document.xml'] = strToU8(xml);
  const a = await peer('Alice', undefined, zipSync(files));
  const b = await peer('Bob', a);
  const pages = a.container.querySelector('.docx-pages')!;
  const data = new Map<string, string>();
  function transfer(type: 'cut' | 'paste') {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        setData: (kind: string, value: string) => data.set(kind, value),
        getData: (kind: string) => data.get(kind) ?? '',
        get types() {
          return [...data.keys()];
        },
        items: [],
      },
    });
    pages.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  expect(a.editor.exec({ type: 'selectAll' }).ok).toBe(true);
  transfer('cut');
  expect((await converged(a, b)).text).toBe('Old');
  transfer('paste');
  const pasted = await converged(a, b);
  expect(pasted.text.match(/Old/g)).toHaveLength(1);
  expect(pasted.charts).toHaveLength(1);
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect((await converged(a, b)).text).toBe('Old');
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  expect((await converged(a, b)).text).toBe(pasted.text);
});
