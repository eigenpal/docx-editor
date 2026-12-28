/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Paragraphs as the editor names their nodes, while edits of the editor wait.
 *
 * Shared text names some nodes by rule: a run that shows in parts has a suffix on the second
 * part. An edit can change these names, as a deletion does that puts the parts together. The
 * editor takes the new names when no edit waits (`document-journal-intake.ts`). An edit that
 * waits still uses the old ones, so it is replayed on the tree the edit before it left.
 */
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { idOf, type LogicalId } from './identity.ts';
import { tokensOfParagraph, tokensOfText } from './paragraph-text-diff.ts';
import type { InlinePlan } from './paragraph-text-writer.ts';
import type { DocumentRegistry } from './registry.ts';

interface EditorParagraph {
  /** The paragraph with the IDs the editor has. */
  readonly named: OoxmlElement;
  /** The same content with the IDs shared text stores. */
  readonly stored: OoxmlElement;
}

export class QueuedEditTrees {
  private readonly paragraphs = new Map<LogicalId, EditorParagraph>();
  private readonly owners = new Map<LogicalId, LogicalId>();

  constructor(private readonly registry: DocumentRegistry) {}

  get empty(): boolean {
    return this.paragraphs.size === 0;
  }

  /** The editor and shared state use the same names. */
  clear(): void {
    this.paragraphs.clear();
    this.owners.clear();
  }

  /** Keep what the editor shows after an edit that shared state has now. */
  keep(plan: InlinePlan | null): void {
    for (const { id, after, named } of plan?.paragraphs ?? []) {
      const tree = named();
      this.paragraphs.set(id, { named: tree, stored: after });
      this.own(tree, id);
    }
  }

  private own(node: OoxmlNode, paragraph: LogicalId): void {
    this.owners.set(idOf(node), paragraph);
    if (node.kind !== 'textValue') for (const child of node.children) this.own(child, paragraph);
  }

  /** The paragraph that shows a node in the editor. */
  paragraphOf(id: LogicalId): LogicalId | null {
    return this.owners.get(id) ?? null;
  }

  /**
   * The paragraph as the editor names it, or null when shared state shows other content. A
   * replay on that would write the difference as an edit of this author.
   */
  namedParagraph(id: LogicalId): OoxmlElement | null {
    const paragraph = this.paragraphs.get(id);
    const text = this.registry.inline.textOf(id);
    if (!paragraph || !text) return null;
    const { limits } = this.registry;
    const { hidden } = this.registry.inline.viewOf(id).shown(text);
    const shown = tokensOfText(text, hidden, { limits, paragraphId: id });
    const edited = tokensOfParagraph(paragraph.stored, limits);
    const same =
      shown.length === edited.length &&
      shown.every((token, index) => token.key === edited[index]!.key);
    return same ? paragraph.named : null;
  }
}
