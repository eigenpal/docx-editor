/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Parts that no edit writes stay one shared value each: the theme (ECMA-376 Part 1 §14.2.7),
// the font table (§11.3.5), the web settings (§11.3.13), and the styles part with effects.
// The room holds no node records for them, every replica reads the same tree with the same IDs,
// and saved files keep their content through edits, a reconnect, and save and reopen.
import { afterAll, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import {
  collectThemeColorScheme,
  packageThemeRoot,
} from '../../../../core/src/store/package/theme-color-resolution.ts';
import { collaborationModule } from '../../index';
import {
  DocumentRegistry,
  MemoryBlobStore,
  PackageMaterializer,
  seedPackage,
} from '../document/index.ts';
import { asLogicalId } from '../document/identity.ts';
import { DEFAULT_DOCUMENT_LIMITS } from '../document/limits.ts';
import {
  OPAQUE_PART_CONTENT_TYPES,
  opaqueNodeCount,
  totalNodeCount,
} from '../document/opaque-parts.ts';
import { applyPrimitiveJournal } from '../document/journal.ts';
import { projectJournalToShared } from '../document/projected-journal.ts';
import { limitFailure } from '../resource-pressure.ts';
import { resourceUsageOf } from '../resource-usage.ts';
import { SHARED_BLOBS_KEY, SharedBlobStore } from '../shared-blob-store.ts';
import { createPeerHarness, type Peer } from './document-peer-support';
import {
  destroyReplica,
  joinReplica,
  loadPackage,
  packageOf,
  seedReplica,
  walk,
} from './document-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const FIXTURE = join(import.meta.dir, '../../../../../e2e/fixtures/example-with-image.docx');
const STYLES_WITH_EFFECTS = 'application/vnd.ms-word.stylesWithEffects+xml';
const OPAQUE = [
  '/word/theme/theme1.xml',
  '/word/fontTable.xml',
  '/word/webSettings.xml',
  '/word/stylesWithEffects.xml',
];

/** The fixture with a styles part with effects beside its styles part, as some files carry. */
function documentBytes(): Uint8Array {
  const files = unzipSync(new Uint8Array(readFileSync(FIXTURE)));
  files['word/stylesWithEffects.xml'] = files['word/styles.xml']!;
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      `<Override PartName="/word/stylesWithEffects.xml" ContentType="${STYLES_WITH_EFFECTS}"/></Types>`
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(files['word/_rels/document.xml.rels']!).replace(
      '</Relationships>',
      '<Relationship Id="rId99" Type="http://schemas.microsoft.com/office/2007/relationships/stylesWithEffects" Target="stylesWithEffects.xml"/></Relationships>'
    )
  );
  return zipSync(files);
}

function nodesIn(pkg: OoxmlPackage, names: readonly string[]): number {
  let count = 0;
  for (const name of names) walk(pkg.parts.get(name)!.root, () => (count += 1));
  return count;
}

function themeColors(pkg: OoxmlPackage) {
  return collectThemeColorScheme(packageThemeRoot(pkg));
}

describe('parts no edit writes', () => {
  test('are one directory value each, with no node records', async () => {
    const pkg = loadPackage(documentBytes());
    for (const name of OPAQUE) {
      expect(OPAQUE_PART_CONTENT_TYPES.has(pkg.parts.get(name)!.contentType)).toBe(true);
    }
    const replica = await seedReplica(pkg);
    try {
      const all = nodesIn(pkg, [...pkg.parts.keys()]);
      const opaque = nodesIn(pkg, OPAQUE);
      for (const name of OPAQUE) {
        const entry = replica.registry.schema.parts.get(name)!;
        expect(typeof entry.get('xml')).toBe('string');
        expect(entry.get('rootId')).toBeUndefined();
        const ids = new Set<string>();
        walk(pkg.parts.get(name)!.root, (node) => ids.add(node.id));
        for (const id of ids) expect(replica.registry.schema.nodes.has(id)).toBe(false);
      }
      expect(canonicalOoxmlFingerprint(packageOf(replica).parts.get(OPAQUE[0]!)!)).toBe(
        canonicalOoxmlFingerprint(pkg.parts.get(OPAQUE[0]!)!)
      );
      console.warn(
        `[opaque parts] canonical nodes ${all}, in these parts ${opaque}, ` +
          `room records ${replica.registry.nodeCount()}, ` +
          `state ${Y.encodeStateAsUpdate(replica.doc).byteLength} bytes`
      );
    } finally {
      destroyReplica(replica);
    }
  });

  test('read back with the same content and the same node IDs on every replica', async () => {
    const pkg = loadPackage(documentBytes());
    const seeded = await seedReplica(pkg);
    const joined = joinReplica(seeded);
    try {
      for (const name of OPAQUE) {
        const left = packageOf(seeded).parts.get(name)!;
        const right = packageOf(joined).parts.get(name)!;
        expect(canonicalOoxmlFingerprint(left)).toBe(
          canonicalOoxmlFingerprint(pkg.parts.get(name)!)
        );
        expect(canonicalOoxmlFingerprint(right)).toBe(canonicalOoxmlFingerprint(left));
        const ids = (root: typeof left.root) => {
          const out: string[] = [];
          walk(root, (node) => out.push(node.id));
          return out;
        };
        expect(ids(right.root)).toEqual(ids(left.root));
        expect(right.contentType).toBe(left.contentType);
      }
      expect(themeColors(packageOf(joined))).toEqual(themeColors(pkg));
      // A rebuild that changed no part keeps the part object, so the editor's caches hold.
      const before = packageOf(joined).parts.get(OPAQUE[0]!);
      joined.materializer.rebuildFull();
      expect(packageOf(joined).parts.get(OPAQUE[0]!)).toBe(before!);
    } finally {
      destroyReplica(joined);
      destroyReplica(seeded);
    }
  });

  test('a part longer than one shared value stays records', async () => {
    const pkg = loadPackage(documentBytes());
    const registry = new DocumentRegistry(new Y.Doc(), {
      ...DEFAULT_DOCUMENT_LIMITS,
      maxTextLength: 256,
    });
    const seeded = await seedPackage(registry, pkg, new MemoryBlobStore());
    expect(seeded).toEqual({ ok: true });
    for (const name of OPAQUE) {
      const entry = registry.schema.parts.get(name)!;
      expect(entry.get('xml')).toBeUndefined();
      expect(entry.get('rootId')).toBeDefined();
    }
  });

  test('a peer value that does not read is reported as dropped content, not shown', async () => {
    const seeded = await seedReplica(loadPackage(documentBytes()));
    try {
      const entries = seeded.registry.schema.parts;
      seeded.doc.transact(() => entries.get('/word/fontTable.xml')!.set('xml', '<w:fonts'));
      const broken = seeded.materializer.rebuild();
      expect(broken.ok).toBe(true);
      if (!broken.ok) return;
      expect(broken.package.parts.has('/word/fontTable.xml')).toBe(false);
      expect(broken.issues).toContainEqual({
        code: 'unreadable-part',
        logicalId: asLogicalId('/word/fontTable.xml'),
      });
      // Another content type, or a value past the bound, is not read either.
      seeded.doc.transact(() => {
        entries
          .get('/word/fontTable.xml')!
          .set(
            'xml',
            '<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'
          );
        entries.get('/word/webSettings.xml')!.set('contentType', 'application/xml');
      });
      const refused = seeded.materializer.rebuild();
      expect(refused.ok && refused.issues).toContainEqual({
        code: 'unreadable-part',
        logicalId: asLogicalId('/word/webSettings.xml'),
      });
      expect(refused.ok && refused.package.parts.has('/word/fontTable.xml')).toBe(true);
    } finally {
      destroyReplica(seeded);
    }
  });

  test('nodes a peer value makes count against the node budget', async () => {
    const pkg = loadPackage(documentBytes());
    const doc = new Y.Doc();
    const counting = new DocumentRegistry(doc);
    expect(await seedPackage(counting, pkg, new MemoryBlobStore())).toEqual({ ok: true });
    const records = counting.nodeCount();
    const limits = { ...DEFAULT_DOCUMENT_LIMITS, maxNodes: records + 2_000 };
    const registry = new DocumentRegistry(new Y.Doc(), limits);
    const blobs = new MemoryBlobStore();
    expect(await seedPackage(registry, pkg, blobs)).toEqual({ ok: true });
    const materializer = new PackageMaterializer(registry, blobs);
    try {
      expect(materializer.rebuild().ok).toBe(true);
      const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const fonts = (count: number) =>
        `<w:fonts xmlns:w="${W_NS}">${'<w:font w:name="x"/>'.repeat(count)}</w:fonts>`;
      const fontTable = registry.schema.parts.get('/word/fontTable.xml')!;
      registry.doc.transact(() => fontTable.set('xml', fonts(5_000)));
      expect(materializer.rebuild()).toMatchObject({ ok: false, code: 'too-many-nodes' });
      registry.doc.transact(() => fontTable.set('xml', fonts(10)));
      expect(materializer.rebuild().ok).toBe(true);
    } finally {
      materializer.destroy();
    }
  });
});

describe('the node budget counts the nodes of parts kept as one value', () => {
  async function seeded(maxNodes?: number) {
    const doc = new Y.Doc();
    const registry = new DocumentRegistry(
      doc,
      maxNodes === undefined ? DEFAULT_DOCUMENT_LIMITS : { ...DEFAULT_DOCUMENT_LIMITS, maxNodes }
    );
    const blobs = new SharedBlobStore(doc.getMap<Uint8Array>(SHARED_BLOBS_KEY));
    const result = await seedPackage(registry, loadPackage(documentBytes()), blobs);
    return { registry, blobs, result };
  }

  test('when seeding, in the limits and their pressure readings, and at journal admission', async () => {
    const full = await seeded();
    expect(full.result).toEqual({ ok: true });
    const opaque = opaqueNodeCount(full.registry);
    const total = full.registry.nodeCount() + opaque;
    expect(opaque).toBeGreaterThan(0);
    expect(totalNodeCount(full.registry)).toBe(total);
    expect(resourceUsageOf(full.registry, full.blobs).nodes).toBe(total);

    // One node short: the seed refuses, as it does for records.
    expect((await seeded(total - 1)).result).toEqual({ ok: false, code: 'too-many-nodes' });

    // At the limit: the seed and the limits pass, and the view reads.
    const tight = await seeded(total);
    expect(tight.result).toEqual({ ok: true });
    expect(limitFailure(tight.registry, tight.blobs)).toBeNull();
    const materializer = new PackageMaterializer(tight.registry, tight.blobs);
    try {
      expect(materializer.rebuild().ok).toBe(true);
    } finally {
      materializer.destroy();
    }
    const pressure = resourceUsageOf(tight.registry, tight.blobs);
    expect(pressure.nodes / pressure.maxNodes).toBe(1);

    // A journal that makes one more node is refused at admission, before anything is written.
    const journal = {
      effects: [
        {
          kind: 'putNode' as const,
          descriptor: { logicalId: 'extra', kind: 'textValue' as const },
        },
      ],
    };
    expect(projectJournalToShared(tight.registry, journal)).toMatchObject({
      ok: false,
      code: 'too-many-nodes',
    });
    expect(applyPrimitiveJournal(tight.registry, journal)).toMatchObject({
      ok: false,
      code: 'too-many-nodes',
    });
    expect(tight.registry.nodeCount()).toBe(total - opaque);
  });
});

describe('in a room of two participants', () => {
  async function saved(peer: Peer, mounted: ReturnType<typeof createDocxEditor>) {
    const loaded = readOoxmlPackage(new Uint8Array(await mounted.save()));
    if (!loaded.ok) throw new Error(loaded.reason);
    void peer;
    return loaded.package;
  }

  test('edits of the body converge and save the parts unchanged, after a reconnect too', async () => {
    const bytes = documentBytes();
    const original = loadPackage(bytes);
    const harness = createPeerHarness('opaque-parts', { offlineEditing: true });
    try {
      const pair = await harness.pair(bytes);
      const mount = (peer: Peer) => {
        peer.detach();
        const container = document.createElement('div');
        document.body.appendChild(container);
        return createDocxEditor({
          container,
          document: peer.room.document,
          modules: [collaborationModule({ session: peer.room.session })],
        });
      };
      const alice = mount(pair.alice);
      let bob = mount(pair.bob);
      expect(alice.surface!.session.documentThemeColors()).toEqual(
        bob.surface!.session.documentThemeColors()
      );
      expect(alice.surface!.session.documentThemeColors().length).toBe(10);
      pair.pause();
      alice.surface!.type('Alice ');
      bob.surface!.type('Bob ');
      for (const peer of [pair.alice, pair.bob]) peer.room.session.flushPendingJournals();
      bob.destroy();
      const remounted = await harness.remount(pair.bob);
      bob = mount(remounted);
      pair.resume();
      for (const peer of [pair.alice, remounted]) peer.room.session.flushPendingJournals();
      for (const peer of [pair.alice, remounted]) {
        expect(peer.room.session.statusSnapshot().status).toBe('ready');
      }
      const left = await saved(pair.alice, alice);
      const right = await saved(remounted, bob);
      expect(canonicalOoxmlFingerprint(left.parts.get(left.mainDocumentPart)!)).toBe(
        canonicalOoxmlFingerprint(right.parts.get(right.mainDocumentPart)!)
      );
      for (const pkg of [left, right]) {
        for (const name of OPAQUE) {
          expect(canonicalOoxmlFingerprint(pkg.parts.get(name)!)).toBe(
            canonicalOoxmlFingerprint(original.parts.get(name)!)
          );
        }
        expect(themeColors(pkg)).toEqual(themeColors(original));
      }
      const body = alice.surface!.session.bodyText();
      expect(body).toContain('Alice ');
      expect(body).toContain('Bob ');
      alice.destroy();
      bob.destroy();
    } finally {
      harness.cleanup();
    }
  });
});

describe('a whole-document replacement in a room', () => {
  type Files = Record<string, Uint8Array>;
  const edit =
    (change: (files: Files) => void) =>
    (bytes: Uint8Array): Uint8Array => {
      const files = unzipSync(bytes);
      change(files);
      return zipSync(files);
    };
  const replaceIn = (files: Files, name: string, from: string | RegExp, to: string) => {
    const text = strFromU8(files[name]!);
    const next = text.replace(from, to);
    if (next === text) throw new Error(`no ${String(from)} in ${name}`);
    files[name] = strToU8(next);
  };
  const ACCENT = '<a:accent1><a:srgbClr val="4472C4"/>';
  const recolored = edit((files) =>
    replaceIn(files, 'word/theme/theme1.xml', ACCENT, '<a:accent1><a:srgbClr val="C00000"/>')
  );
  const retitled = edit((files) =>
    replaceIn(files, 'word/document.xml', /<w:t([ >])/, '<w:t$1Replaced ')
  );
  const refonted = edit((files) =>
    replaceIn(files, 'word/fontTable.xml', '</w:fonts>', '<w:font w:name="Added Face"/></w:fonts>')
  );
  /** Without the styles part with effects, its override, and its relationship. */
  const withoutEffects = edit((files) => {
    delete files['word/stylesWithEffects.xml'];
    replaceIn(
      files,
      '[Content_Types].xml',
      /<Override PartName="\/word\/stylesWithEffects\.xml"[^>]*\/>/,
      ''
    );
    replaceIn(files, 'word/_rels/document.xml.rels', /<Relationship Id="rId99"[^>]*\/>/, '');
  });
  /** The theme encoded as UTF-16 with a byte order mark. */
  const utf16Theme = edit((files) => {
    const text = strFromU8(files['word/theme/theme1.xml']!).replace(
      'encoding="UTF-8"',
      'encoding="UTF-16"'
    );
    const out = new Uint8Array(2 + text.length * 2);
    out[0] = 0xff;
    out[1] = 0xfe;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      out[2 + index * 2] = code & 0xff;
      out[3 + index * 2] = code >> 8;
    }
    files['word/theme/theme1.xml'] = out;
  });
  /** A font the font table embeds, through the font table's own relationship. */
  const embeddedFont = edit((files) => {
    files['word/fonts/font1.odttf'] = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    files['word/_rels/fontTable.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font1.odttf"/></Relationships>'
    );
    replaceIn(
      files,
      '[Content_Types].xml',
      '<Default Extension="png"',
      '<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/><Default Extension="png"'
    );
    replaceIn(
      files,
      'word/fontTable.xml',
      '<w:font w:name="Symbol">',
      '<w:font w:name="Symbol"><w:embedRegular r:id="rIdF1" w:fontKey="{00000000-0000-0000-0000-000000000001}"/>'
    );
  });

  async function room(name: string, bytes: Uint8Array) {
    const harness = createPeerHarness(`opaque-parts-${name}`, { offlineEditing: true });
    const pair = await harness.pair(bytes);
    const mount = (peer: Peer) => {
      peer.detach();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const editor = createDocxEditor({
        container,
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      return { editor, container };
    };
    const editors = [mount(pair.alice), mount(pair.bob)];
    const sync = () => {
      for (const peer of [pair.alice, pair.bob]) peer.room.session.flushPendingJournals();
    };
    return {
      pair,
      sync,
      alice: editors[0]!.editor,
      bob: editors[1]!.editor,
      /** Both peers are ready and save the same parts; answers Alice's saved package. */
      async converged(): Promise<OoxmlPackage> {
        sync();
        for (const peer of [pair.alice, pair.bob]) {
          expect(peer.room.session.statusSnapshot().status).toBe('ready');
        }
        const saved = await Promise.all(
          editors.map(async ({ editor }) => {
            const loaded = readOoxmlPackage(new Uint8Array(await editor.save()));
            if (!loaded.ok) throw new Error(loaded.reason);
            return loaded.package;
          })
        );
        const [left, right] = saved as [OoxmlPackage, OoxmlPackage];
        expect([...right.parts.keys()].sort()).toEqual([...left.parts.keys()].sort());
        for (const [name, part] of left.parts) {
          expect(`${name} ${canonicalOoxmlFingerprint(right.parts.get(name)!)}`).toBe(
            `${name} ${canonicalOoxmlFingerprint(part)}`
          );
        }
        return left;
      },
      close() {
        for (const { editor, container } of editors) {
          editor.destroy();
          container.remove();
        }
        harness.cleanup();
      },
    };
  }

  /** The canonical fingerprint of each part kept as one value that a package holds. */
  const opaqueParts = (pkg: OoxmlPackage) =>
    Object.fromEntries(
      [...pkg.parts]
        .filter(([, part]) => OPAQUE_PART_CONTENT_TYPES.has(part.contentType))
        .map(([name, part]) => [name, canonicalOoxmlFingerprint(part)])
    );

  const CASES = {
    'changes the theme': { from: documentBytes, to: () => recolored(documentBytes()) },
    'changes the font table and the body': {
      from: documentBytes,
      to: () => retitled(refonted(documentBytes())),
    },
    'adds a styles part with effects': {
      from: () => withoutEffects(documentBytes()),
      to: documentBytes,
    },
    'deletes the styles part with effects': {
      from: documentBytes,
      to: () => withoutEffects(documentBytes()),
    },
    'keeps a UTF-16 theme': {
      from: () => utf16Theme(documentBytes()),
      to: () => utf16Theme(documentBytes()),
    },
  } as const;

  for (const [name, { from, to }] of Object.entries(CASES))
    test(`that ${name} applies, converges, and undoes and redoes`, async () => {
      const r = await room(name.replaceAll(' ', '-'), from());
      try {
        const before = opaqueParts(await r.converged());
        const result = r.alice.exec({ type: 'replaceDocument', docx: to() });
        expect(result.ok).toBe(true);
        const replaced = await r.converged();
        expect(opaqueParts(replaced)).toEqual(opaqueParts(loadPackage(to())));
        expect(themeColors(replaced)).toEqual(themeColors(loadPackage(to())));
        // The same file changes nothing, so there is no step to undo.
        if (!result.replaceDocument?.ok || !result.replaceDocument.changed) return;
        expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
        expect(opaqueParts(await r.converged())).toEqual(before);
        expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
        expect(opaqueParts(await r.converged())).toEqual(opaqueParts(replaced));
      } finally {
        r.close();
      }
    });

  test('a font embedded through the font table survives the room and its save', async () => {
    const bytes = embeddedFont(documentBytes());
    const r = await room('embedded-font', bytes);
    try {
      const saved = await r.converged();
      expect(saved.relationships.get('/word/fontTable.xml')?.map((rel) => rel.id)).toEqual([
        'rIdF1',
      ]);
      expect([...(saved.partBytes.get('/word/fonts/font1.odttf') ?? [])]).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ]);
      expect(opaqueParts(saved)).toEqual(opaqueParts(loadPackage(bytes)));
      // A replacement with the same file sees no difference.
      expect(r.alice.exec({ type: 'replaceDocument', docx: bytes }).ok).toBe(true);
      expect(opaqueParts(await r.converged())).toEqual(opaqueParts(loadPackage(bytes)));
    } finally {
      r.close();
    }
  });

  test('two queued replacements each keep their own part in their undo step', async () => {
    const r = await room('queued', documentBytes());
    try {
      const second = edit((files) =>
        replaceIn(files, 'word/theme/theme1.xml', ACCENT, '<a:accent1><a:srgbClr val="00B050"/>')
      );
      const original = themeColors(await r.converged());
      // Both journals stay queued until the flush, so the second is in the store at publication.
      expect(r.alice.exec({ type: 'replaceDocument', docx: recolored(documentBytes()) }).ok).toBe(
        true
      );
      expect(r.alice.exec({ type: 'replaceDocument', docx: second(documentBytes()) }).ok).toBe(
        true
      );
      expect(themeColors(await r.converged())).toEqual(
        themeColors(loadPackage(second(documentBytes())))
      );
      expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(themeColors(await r.converged())).toEqual(
        themeColors(loadPackage(recolored(documentBytes())))
      );
      expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(themeColors(await r.converged())).toEqual(original);
    } finally {
      r.close();
    }
  });

  test('a replacement of the theme while the other participant types keeps both', async () => {
    const r = await room('concurrent', documentBytes());
    try {
      r.pair.pause();
      expect(r.alice.exec({ type: 'replaceDocument', docx: recolored(documentBytes()) }).ok).toBe(
        true
      );
      r.bob.surface!.type('Bob ');
      r.sync();
      r.pair.resume();
      const saved = await r.converged();
      expect(themeColors(saved)).toEqual(themeColors(loadPackage(recolored(documentBytes()))));
      expect(r.alice.surface!.session.bodyText()).toContain('Bob ');
      expect(r.bob.surface!.session.documentThemeColors()).toEqual(
        r.alice.surface!.session.documentThemeColors()
      );
    } finally {
      r.close();
    }
  });
});
