// Typed text beside hidden text stays visible.
//
// Hidden text (`w:vanish`, CT_OnOff, ECMA-376 Part 1, §17.3.2.41) paints nothing, so the user
// cannot see that the caret touches it. An insertion takes the formatting of the run it joins, and
// that run can be hidden by its own `w:rPr` or by its character style (`w:rStyle`, §17.3.2.29).
// An emptied control and a placeholder give new text the `w:rPr` of `w:sdtPr` (CT_SdtPr,
// §17.5.2.38), which can hide it too.
// The surface asks the store to show what the user types, pastes, or composes there.

import { findNode, type OoxmlElement, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { createRunProofingReader } from '../layout/run-proofing.ts';
import { buildStyleCascadeTable } from '../layout/style-cascade.ts';
import { hidingStylesOf } from '../store/package/hiding-styles.ts';
import {
  contentControlPropertiesContainerOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import type { OoxmlParagraphNode, OoxmlPart, OoxmlRunNode } from '../store/package/ooxml-tree.ts';
import { runIsDirectlyHidden } from '../store/package/run-hidden.ts';
import { enclosingContentControls } from '../store/store/tree-op-content-controls.ts';
import { runPropertiesNodeOf } from '../store/store/tree-op-nodes.ts';
import { runsUnder } from '../store/store/tree-op-segments.ts';
import type { ShownOp } from '../store/store/tree-op-shown-insert.ts';
import { partOfNodeId } from './surface-scope.ts';

const INSERTIONS: ReadonlySet<string> = new Set<ShownOp['op']>([
  'insertText',
  'insertTab',
  'insertHardBreak',
  'insertPageBreak',
]);

/** Makes the insertions in `ops` visible when a paragraph that `ops` name holds hidden text. */
export function createShownTyping(
  session: Pick<TreeDocxSessionView, 'currentPackage' | 'part' | 'storyParts' | 'stylesRoot'>
): (ops: readonly TreeDocOp[]) => readonly TreeDocOp[] {
  let reader: ReturnType<typeof createRunProofingReader> | undefined;
  let readerRoot: OoxmlElement | null = null;
  const hiddenByStyle = (root: OoxmlElement | null) => {
    if (!reader || readerRoot !== root)
      reader = createRunProofingReader(root ? buildStyleCascadeTable(root) : undefined);
    readerRoot = root;
    return reader;
  };
  /** The character styles that hide a run of `paragraph`, or null when it has no hidden run. */
  const hidingIn = (part: OoxmlPart, paragraph: OoxmlParagraphNode): readonly string[] | null => {
    const root = session.stylesRoot();
    const { ids } = hidingStylesOf(root);
    const styles = new Set<string>();
    let hidden = false;
    const runs = paragraph.children.flatMap((child) => runsUnder(child));
    for (const run of [...runs, ...valueFacesOf(part, paragraph)]) {
      if (run.kind !== 'run') continue;
      if (runIsDirectlyHidden(run)) hidden = true;
      if (ids.size === 0) continue;
      const id = characterStyleOf(run);
      if (id === undefined || styles.has(id) || !ids.has(id)) continue;
      if (hiddenByStyle(root)(paragraph, run).hidden) styles.add(id);
    }
    return hidden || styles.size > 0 ? [...styles] : null;
  };
  return (ops) => {
    if (!ops.some((op) => INSERTIONS.has(op.op))) return ops;
    const named = new Set<string>();
    for (const op of ops) {
      if ('paragraphId' in op && typeof op.paragraphId === 'string') named.add(op.paragraphId);
      if (op.op === 'joinParagraphs') named.add(op.firstId).add(op.secondId);
    }
    let shown: Set<string> | undefined;
    for (const id of named) {
      const part = partOfNodeId(session, id);
      const paragraph = part && findNode(part, id);
      const styles = part && paragraph?.kind === 'paragraph' ? hidingIn(part, paragraph) : null;
      if (!styles) continue;
      shown ??= new Set();
      for (const style of styles) shown.add(style);
    }
    if (!shown) return ops;
    const list = [...shown];
    return ops.map((op) => (INSERTIONS.has(op.op) ? ({ ...op, shown: list } as ShownOp) : op));
  };
}

/** A run with the formatting that each control in or around `paragraph` names for its value. */
function valueFacesOf(part: OoxmlPart, paragraph: OoxmlParagraphNode): readonly OoxmlRunNode[] {
  const inside = contentControlsIn(paragraph).map(({ node }) => node);
  return [...inside, ...enclosingContentControls(part, paragraph.id)].flatMap((node) =>
    (contentControlPropertiesContainerOf(node)?.children ?? []).flatMap((child) =>
      child.kind !== 'textValue' &&
      child.localName === 'rPr' &&
      child.namespaceUri === WML_NAMESPACE_URI
        ? ({
            ...child,
            kind: 'run',
            children: [{ ...child, kind: 'runProperties' }],
          } as OoxmlRunNode)
        : []
    )
  );
}

/** The id of the run's character style, in lowercase as the style readers compare it. */
function characterStyleOf(run: OoxmlElement): string | undefined {
  const style = runPropertiesNodeOf(run)?.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'rStyle'
  );
  if (!style || style.kind === 'textValue') return undefined;
  return style.attributes.find((item) => item.localName === 'val')?.value.toLowerCase();
}
