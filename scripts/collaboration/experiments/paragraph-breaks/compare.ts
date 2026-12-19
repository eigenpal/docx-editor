// Run from the checkout under test. Uses two real editors, their local history,
// a cold participant, and reopened DOCX paragraphs. This is a comparison, not a gate.
import assert from 'node:assert/strict';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint } from '@docx-editor.dev/core/store';
import { escapeXml } from '@docx-editor.dev/core/store/package/sinks.ts';
import { collaborationModule, reviewModule } from '@docx-editor.dev/pro';
import {
  createPeerHarness,
  zipDocument,
  type Peer,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import {
  collectKind,
  loadPackage,
  nodeText,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-support.ts';
import { scenarios, orders, type Scenario, type Edit } from './cases.ts';
import { replay } from './sequence.ts';

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    author,
    document: peer.room.document,
    fonts: [],
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  return {
    editor,
    close() {
      editor.destroy();
      container.remove();
    },
  };
}

function apply(editor: DocxEditorInstance, action: Edit) {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[action[1]]!;
  assert(paragraphId);
  const position = { paragraphId, offset: action[0] === 'join' ? 0 : action[2] };
  surface.setSelection({ anchor: position, head: position });
  if (action[0] === 'type') assert(editor.exec({ type: 'insertText', text: action[3] }).ok);
  else if (action[0] === 'split') assert(editor.exec({ type: 'splitParagraph' }).ok);
  else {
    const before = surface.session.bodyText();
    surface.deleteBackward();
    assert.notEqual(surface.session.bodyText(), before);
  }
}

async function editorReplay(scenario: Scenario, ids: { alice: number; bob: number }) {
  // w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), w:r (CT_R, §17.3.2.25),
  // and w:t (CT_Text, §17.3.3.31). Only the rich editor produces a DOCX.
  const xml = scenario.seed
    .map((s) =>
      s ? '<w:p><w:r><w:t xml:space="preserve">' + escapeXml(s) + '</w:t></w:r></w:p>' : '<w:p/>'
    )
    .join('');
  const harness = createPeerHarness('paragraph-breaks', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(xml));
  const a = mount(pair.alice, 'Alice');
  const b = mount(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
  const checkpoint = async (label: string) => {
    flush();
    const expected = lines(a.editor);
    const fresh = mount(await harness.joinDetached(pair.alice, label), label);
    try {
      assert.deepEqual(lines(b.editor), expected, 'Live readers differ');
      assert.deepEqual(lines(fresh.editor), expected, 'Fresh reader differs');
      const saved = async (editor: DocxEditorInstance) => {
        const pkg = loadPackage(new Uint8Array(await editor.save()));
        assert.deepEqual(collectKind(pkg, 'paragraph').map(nodeText), expected, 'Reopen differs');
        return canonicalOoxmlFingerprint(pkg.parts.get(pkg.mainDocumentPart)!);
      };
      assert.equal(await saved(a.editor), await saved(b.editor), 'DOCX content differs');
      return expected;
    } finally {
      fresh.close();
    }
  };
  try {
    pair.pause();
    for (const action of scenario.alice) {
      apply(a.editor, action);
      flush();
    }
    for (const action of scenario.bob) {
      apply(b.editor, action);
      flush();
    }
    pair.resume();
    const joined = await checkpoint('joined');
    assert(b.editor.exec({ type: 'undo' }).ok);
    const undone = await checkpoint('undone');
    assert(b.editor.exec({ type: 'redo' }).ok);
    const redone = await checkpoint('redone');
    return { joined, undone, redone };
  } finally {
    a.close();
    b.close();
    harness.cleanup();
  }
}

function report(...parts: unknown[]) {
  process.stdout.write(parts.join(' ') + '\n');
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    list: { type: 'boolean' },
    case: { type: 'string' },
    json: { type: 'boolean' },
    'verify-editor': { type: 'boolean' },
  },
});
const selected = scenarios.filter((s) => values.case === undefined || s.name === values.case);
assert(selected.length, 'Unknown case. Use --list.');
if (values.list) {
  for (const s of selected) report(s.name);
} else {
  const ownDom = !GlobalRegistrator.isRegistered;
  if (ownDom) GlobalRegistrator.register();
  try {
    for (const mode of ['editor', 'erase', 'retain'] as const) {
      const details = [];
      let passed = 0;
      for (const s of selected)
        for (const ids of orders) {
          const expected = { joined: s.joined, undone: s.undone, redone: s.joined };
          const key = { case: s.name, first: ids.alice === 1 ? 'Alice' : 'Bob' };
          try {
            const actual =
              mode === 'editor' ? await editorReplay(s, ids) : replay(s, ids, mode, 'normal');
            if (isDeepStrictEqual(actual, expected)) passed++;
            else {
              const firstDifference = (['joined', 'undone', 'redone'] as const).find(
                (step) => !isDeepStrictEqual(actual[step], expected[step])
              )!;
              details.push({ ...key, firstDifference, actual, expected });
            }
          } catch (error) {
            details.push({ ...key, error: String(error) });
            process.exitCode = 1;
          }
        }
      const total = orders.length * selected.length;
      assert.equal(passed + details.length, total);
      if (mode === 'editor' && values['verify-editor'] && passed !== total) process.exitCode = 1;
      if (values.json) report(JSON.stringify({ mode, passed, total, details }));
      else {
        const title = {
          editor: 'Editor with DOCX',
          erase: 'Text with break deletion',
          retain: 'Text with retained breaks',
        }[mode];
        report(`${title} — ${passed}/${total} matched`);
        for (const d of details.slice(0, 4)) {
          const label = `  ${d.case} (${d.first} first)`;
          if ('error' in d) report(label, d.error);
          else
            report(
              label,
              d.firstDifference,
              JSON.stringify(d.actual[d.firstDifference]),
              'expected',
              JSON.stringify(d.expected[d.firstDifference])
            );
        }
        if (details.length > 4)
          report(`  ${details.length - 4} more differences. Use --json for all results.`);
      }
    }
  } finally {
    if (ownDom) await GlobalRegistrator.unregister();
  }
}
