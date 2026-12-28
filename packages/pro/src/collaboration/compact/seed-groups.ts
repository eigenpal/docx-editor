/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Divides a seed into the groups a compact room adds to shared state one at a time.
 *
 * The first edit in a block adds the whole group that holds it, so a group is small: whole
 * blocks next to each other, up to a share of the document. A container too large for one
 * group, such as the body or a long table, has its own record in a group without its blocks.
 */
import * as Y from 'yjs';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { isOpaquePartType } from '../document/opaque-parts.ts';
import type { DocumentRegistry } from '../document/registry.ts';
import { internNamespace } from '../document/schema.ts';
import { SeedLayout, drawBaselineIds, type SeedRun } from './layout.ts';

/**
 * How many groups of whole blocks a document has at most: a longer one has larger groups. Each
 * container too large for a group adds one of its own.
 */
const MOST_GROUPS = 4_000;
/** Records in a group of a short document: about one paragraph with its runs. */
const SMALLEST_GROUP = 32;
/** The group of the part list, relationships, content types and namespaces. */
const PACKAGE_GROUP = 0;

/** Documents of a compact room, and the layout of the seed each one last completed. */
const seeds = new WeakMap<Y.Doc, SeedLayout | null>();

/** Divide the seed that `document` receives. */
export function expectSeed(document: Y.Doc): void {
  seeds.set(document, null);
}

/** The layout of a completed seed, once. */
export function takeSeed(document: Y.Doc): SeedLayout | null {
  const layout = seeds.get(document) ?? null;
  if (layout) seeds.set(document, null);
  return layout;
}

export class SeedGroups {
  /** Null for a document that is not a compact room's. */
  static of(registry: DocumentRegistry, pkg: OoxmlPackage): SeedGroups | null {
    return seeds.has(registry.doc) ? new SeedGroups(registry, pkg) : null;
  }

  private readonly seed = drawBaselineIds();
  private readonly session: number;
  /** The most records a shared group holds. */
  private readonly share: number;
  private readonly sizes = new Map<string, number>();
  private readonly runs: SeedRun[] = [];
  private current = PACKAGE_GROUP;
  private next = PACKAGE_GROUP + 1;
  /** The group that takes the next small block, and the records it holds. */
  private open: number | null = null;
  private filled = 0;
  private inBlock = false;

  private constructor(
    private readonly registry: DocumentRegistry,
    pkg: OoxmlPackage
  ) {
    // The seed's items need IDs that no session writes with.
    this.session = registry.doc.clientID;
    registry.doc.clientID = this.seed;
    this.start(PACKAGE_GROUP);
    let records = 0;
    for (const part of pkg.parts.values()) {
      if (!isOpaquePartType(part.contentType)) records += this.measure(part.root);
    }
    this.share = Math.max(SMALLEST_GROUP, Math.ceil(records / MOST_GROUPS));
  }

  /** Count the records of each block, and write the namespaces, which every group names. */
  private measure(node: OoxmlNode): number {
    let size = 1;
    if (node.kind !== 'textValue') {
      const { schema, limits } = this.registry;
      const intern = (uri: string): unknown =>
        internNamespace(schema.namespaces, uri, limits.maxStringLength);
      intern(node.namespaceUri);
      for (const attribute of node.attributes) intern(attribute.namespaceUri);
      for (const binding of node.namespaceBindings) intern(binding.namespaceUri);
      for (const child of node.children) size += this.measure(child);
    }
    this.sizes.set(node.id, size);
    return size;
  }

  private clock(): number {
    return Y.getState(this.registry.doc.store, this.seed);
  }

  private start(group: number): void {
    const start = this.clock();
    this.current = group;
    if (this.runs.at(-1)?.start === start) this.runs.pop();
    if (this.runs.at(-1)?.group !== group) this.runs.push({ start, group });
  }

  private writeIn<Result>(group: number, write: () => Result): Result {
    const before = this.current;
    this.start(group);
    try {
      return write();
    } finally {
      this.start(before);
    }
  }

  /** Write a node's records: a small block with its neighbours, a large container apart. */
  block<Result>(node: OoxmlNode, write: () => Result): Result {
    if (this.inBlock) return write();
    const size = this.sizes.get(node.id) ?? 1;
    if (size > this.share && node.kind !== 'paragraph') return this.apart(write);
    this.open ??= this.next++;
    this.inBlock = true;
    try {
      return this.writeIn(this.open, write);
    } finally {
      this.inBlock = false;
      this.filled += size;
      if (this.filled >= this.share) {
        this.open = null;
        this.filled = 0;
      }
    }
  }

  /** Write records in a group of their own. */
  apart<Result>(write: () => Result): Result {
    return this.writeIn(this.next++, write);
  }

  /** End the seed. What the session writes next stays in shared state, for a server to read. */
  complete(): void {
    this.close();
    if (this.runs.at(-1)?.start === this.clock()) this.runs.pop();
    seeds.set(this.registry.doc, new SeedLayout(this.seed, this.runs, this.clock()));
  }

  /** Write as the session again, also after a seed that stopped early. */
  close(): void {
    this.registry.doc.clientID = this.session;
  }
}
