/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Real rooms for the tests of `DocxEditorCollaborationRoot`. They count the reads of `document`.
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { EditorCollaborationSession } from '@docx-editor.dev/core/collaboration';
import type { EditorModule } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration/collaboration-module.ts';
import { createDocumentCollaboration } from '../collaboration/document-session.ts';
import type { CreateDocumentCollaborationOptions } from '../collaboration/document-session-options.ts';
import { zipDocument } from '../collaboration/__tests__/document-peer-support.ts';

export interface CountedRoom {
  readonly document: Uint8Array;
  readonly session: EditorCollaborationSession;
  destroy(): void;
}

const closing: (() => void)[] = [];

export function closeRooms(): void {
  for (const close of closing.splice(0)) close();
}

export function countingRooms() {
  let reads = 0;
  return {
    reads: () => reads,
    options(text: string): CreateDocumentCollaborationOptions {
      const ydoc = new Y.Doc();
      const awareness = new Awareness(ydoc);
      closing.push(() => {
        awareness.destroy();
        ydoc.destroy();
      });
      return {
        ydoc,
        awareness,
        documentId: 'root-room',
        identity: { actorId: 'ada', name: 'Ada' },
        bootstrap: {
          kind: 'create',
          document: zipDocument(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr/>`),
        },
      };
    },
    async create(options: CreateDocumentCollaborationOptions): Promise<CountedRoom> {
      const room = await createDocumentCollaboration(options);
      closing.unshift(() => room.destroy());
      return {
        get document() {
          reads += 1;
          return room.document;
        },
        session: room.session,
        destroy: () => room.destroy(),
      };
    },
    /** The room of a session that supplies no document, as a custom session does. */
    withoutPackage(room: CountedRoom): {
      readonly document: Uint8Array;
      readonly modules: readonly EditorModule[];
      readonly session: EditorCollaborationSession;
    } {
      const session = new Proxy(room.session, {
        get(target, name) {
          if (name === 'openingPackage') return undefined;
          const value = Reflect.get(target, name, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return {
        get document() {
          return room.document;
        },
        modules: [collaborationModule({ session })],
        session,
      };
    },
  };
}
