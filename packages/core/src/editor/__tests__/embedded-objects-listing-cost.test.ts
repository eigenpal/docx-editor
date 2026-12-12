// Listing embedded objects in suggesting mode stays cheap on a long document (issue 2249).
// Each object's `replaceable` flag comes from a dry run of the tracked swap (`w:del` and `w:ins`,
// ECMA-376 Part 1, 17.13.5.14 and 17.13.5.18). The dry run runs on the paragraph's scope and
// is cached per paragraph node, so an edit reruns it only for the paragraphs it changed. The
// test counts dry runs instead of timing them.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import {
  trackedSwapDryRunCount,
  trackedSwapFieldWalkCount,
} from '../../store/store/tree-package-embedded-objects.ts';
import {
  MAX_SWAP_PARAGRAPH_OBJECTS,
  crowdedParagraph,
} from '../../store/store/tracked-swap-scope.ts';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { partNameIndexBuildCount } from '../../store/package/embedded-object-package.ts';
import { CROWDED_PARAGRAPH_REASON } from '../image-byte-command-gates.ts';
import { R, docx, open, replacement, vmlObject } from './embedded-object-fixtures.ts';

const OBJECTS = 500;

test('500 objects on 5000 paragraphs, listed in suggesting mode around an edit', () => {
  const paragraphs = Array.from({ length: 5000 }, (_, i) =>
    i % 10 === 0
      ? `<w:p><w:r>${vmlObject()}</w:r></w:p>`
      : `<w:p><w:r><w:t>Paragraph ${i}</w:t></w:r></w:p>`
  ).join('');
  const editor = open(docx([], { paragraphs }));
  try {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const start = trackedSwapDryRunCount();
    const listed = editor.query({ type: 'embeddedObjects' });
    expect(listed.length).toBe(OBJECTS);
    expect(listed.every((object) => object.replaceable)).toBe(true);
    expect(trackedSwapDryRunCount() - start).toBe(OBJECTS);
    // A render that lists again, and the command checks, run no dry run.
    for (let i = 0; i < 5; i += 1) editor.query({ type: 'embeddedObjects' });
    const command = replacement({ drawingNodeId: listed[0]!.drawingNodeId });
    for (let i = 0; i < 5; i += 1) expect(editor.canExecuteImageCommand(command).ok).toBe(true);
    expect(trackedSwapDryRunCount() - start).toBe(OBJECTS);
    // An edit in the first paragraph, which holds no object, leaves every answer cached.
    for (let i = 0; i < 3; i += 1) {
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' }).length).toBe(OBJECTS);
    }
    expect(trackedSwapDryRunCount() - start).toBe(OBJECTS);
  } finally {
    editor.destroy();
  }
  // Opening and laying out 5000 paragraphs, and three edits, take a few seconds on a busy
  // machine; the assertions count dry runs, so the bound is only for the fixture.
}, 60_000);

test('one paragraph with many objects: cached up to the limit, refused above it', () => {
  const paragraph = (count: number) => `<w:p>${`<w:r>${vmlObject()}</w:r>`.repeat(count)}</w:p>`;
  const editor = open(
    docx([], {
      paragraphs: paragraph(MAX_SWAP_PARAGRAPH_OBJECTS) + paragraph(MAX_SWAP_PARAGRAPH_OBJECTS + 1),
    })
  );
  try {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const start = trackedSwapDryRunCount();
    const walks = trackedSwapFieldWalkCount();
    const listed = editor.query({ type: 'embeddedObjects' });
    expect(listed).toHaveLength(2 * MAX_SWAP_PARAGRAPH_OBJECTS + 1);
    // The cached count comes first: the crowded paragraph takes no field walk per object.
    expect(trackedSwapFieldWalkCount() - walks).toBe(MAX_SWAP_PARAGRAPH_OBJECTS);
    const full = listed.slice(0, MAX_SWAP_PARAGRAPH_OBJECTS);
    const crowded = listed.slice(MAX_SWAP_PARAGRAPH_OBJECTS);
    expect(full.every((object) => object.replaceable)).toBe(true);
    expect(crowded.every((object) => object.reasonDetail === 'crowded')).toBe(true);
    // The crowded paragraph runs no dry run; the other runs one per object, once.
    expect(trackedSwapDryRunCount() - start).toBe(MAX_SWAP_PARAGRAPH_OBJECTS);
    editor.query({ type: 'embeddedObjects' });
    expect(trackedSwapDryRunCount() - start).toBe(MAX_SWAP_PARAGRAPH_OBJECTS);
    const command = replacement({ drawingNodeId: crowded[0]!.drawingNodeId });
    expect(editor.canExecuteImageCommand(command)).toEqual({
      ok: false,
      code: 'unsupported',
      reason: CROWDED_PARAGRAPH_REASON,
    });
  } finally {
    editor.destroy();
  }
}, 60_000);

test('the part-name index is built once per package, however many relationships objects name', () => {
  // Each extra relationship that an object names is checked for a part in suggesting mode. The
  // check reads a part-name index built once per package version, not a scan of every part.
  const ids = Array.from({ length: 60 }, (_, i) => `rExtra${i}`);
  const extra = ids.map((id, i) => `r:id${i}="${id}"`).join(' ');
  const ole =
    `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>` +
    ids
      .map((id) => `<Relationship Id="${id}" Type="${R}/image" Target="media/image1.png"/>`)
      .join('');
  const object = vmlObject().replace('<v:shape ', `<v:shape ${extra} `);
  const paragraphs = Array.from({ length: 100 }, () => `<w:p><w:r>${object}</w:r></w:p>`).join('');
  const start = partNameIndexBuildCount();
  const editor = open(docx([], { paragraphs, ole }));
  try {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const listed = editor.query({ type: 'embeddedObjects' });
    expect(listed).toHaveLength(100);
    editor.query({ type: 'embeddedObjects' });
    // One index for the stored bytes and one for the parsed parts, for all 6000 checks.
    expect(listed.every((object) => object.replaceable)).toBe(true);
    const builds = partNameIndexBuildCount() - start;
    expect(builds).toBeGreaterThan(0);
    expect(builds).toBeLessThanOrEqual(2);
  } finally {
    editor.destroy();
  }
}, 60_000);

test('a long paragraph with a few objects is crowded by its size', () => {
  // The store check alone: no layout, so the fixture stays cheap on a busy machine.
  const paragraph = (runs: number, objects: number) =>
    `<w:p>${'<w:r><w:t>w</w:t></w:r>'.repeat(runs)}${`<w:r>${vmlObject()}</w:r>`.repeat(objects)}</w:p>`;
  const loaded = readOoxmlPackage(
    docx([], { paragraphs: paragraph(30_000, 40) + paragraph(1_000, 40) })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  const root = loaded.package.parts.get('/word/document.xml')!.root;
  const body = root.children.find((c) => c.kind !== 'textValue' && c.localName === 'body')!;
  const paragraphs = body.children.filter((c) => c.kind === 'paragraph') as OoxmlElement[];
  const [long, short] = paragraphs.slice(-2);
  // 40 objects times about 90,000 nodes passes the bound; 40 times about 3,000 does not.
  expect(crowdedParagraph(long!)).toBe(true);
  expect(crowdedParagraph(short!)).toBe(false);
});
