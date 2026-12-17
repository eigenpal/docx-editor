/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { ProofingHost } from '@docx-editor.dev/core/editor';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
} from '../../../../core/src/editor/paginated-surface.ts';
import { bindBrowserProofing } from '../../proofing/surface-browser-proofing.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// ECMA-376 Part 1 §17.3.1.22 w:p (CT_P), §17.3.2.25 w:r (CT_R),
// and §17.3.3.31 w:t (CT_Text). Each word has its own paragraph.
const bytes = zipDocument(
  '<w:p><w:r><w:t>recieve</w:t></w:r></w:p><w:p><w:r><w:t>note</w:t></w:r></w:p>'
);

// The first four cases start with a verified selection. The remaining cases
// change the browser selection before the editor receives selectionchange.
for (const [write, peer, prior, afterComposition] of [
  ['in place', 'other', false],
  ['in place', 'same', false],
  ['outside', 'other', false],
  ['outside', 'same', false],
  ['outside', 'none', true],
  ['outside', 'same', true],
  ['beforeinput', 'none', true],
  ['beforeinput', 'same', true],
  ['beforeinput', 'other', true],
  ['replacement', 'none', true],
  ['replacement', 'same', true],
  ['replacement', 'other', true],
  ['paste', 'none', true],
  ['paste', 'same', true],
  ['paste', 'other', true],
  ['module', 'none', true],
  ['module', 'same', true],
  ['module', 'other', true],
  ['legacy module', 'same', true],
  ['legacy module', 'other', true],
  ['unprevented', 'same', true],
  ['Delete', 'same', true],
  ['Backspace', 'same', true],
  ['navigate', 'same', true],
  ['escape', 'same', true],
  ['select all', 'same', true],
  ['modifier', 'same', true],
  ['history', 'same', true],
  ['browser reload', 'same', true],
  ['F5', 'same', true],
  ['find', 'same', true],
  ['bold', 'same', true],
  ['copy', 'same', true],
  ['copy', 'none', true],
  ['cut', 'same', true],
  ['cut', 'none', true],
  ['copy shortcut', 'same', true],
  ['paste shortcut', 'same', true],
  ['cut shortcut', 'same', true],
  ['composition', 'same', true],
  ['unchanged', 'none', true],
  ['replacement', 'none', true, true],
  ['beforeinput', 'same', true, true],
  ['legacy module', 'same', true, true],
  ['Backspace', 'none', true, true],
  ['paste', 'same', true, true],
] as const) {
  const priorText = afterComposition
    ? 'a composition'
    : prior
      ? 'another word'
      : 'the corrected word';
  test(`proofing ${write} with ${priorText} selected and peer edit ${peer}`, async () => {
    const harness = createPeerHarness('proofing-before-paint');
    const active: { container: HTMLElement; surface: PaginatedSurface }[] = [];
    const refusals: string[] = [];
    const hosts: ProofingHost[] = [];
    function open(source: Uint8Array, peer?: Peer) {
      peer?.detach();
      const container = document.createElement('div');
      document.body.append(container);
      const options = {
        measurer: createFixedMeasurer(6, 14),
        proofing: {
          bind(host: ProofingHost) {
            hosts.push(host);
            return bindBrowserProofing(host);
          },
        },
        onInputRefusal: (reason: string) => refusals.push(reason),
        ...(peer ? { collaborationModel: { session: peer.room.session } } : {}),
      };
      const result = mountPaginatedSurface(container, source, options);
      if (!result.ok) throw new Error(result.reason);
      active.push({ container, surface: result.surface });
      return result.surface;
    }
    try {
      const peers = await harness.pair(bytes);
      const alice = open(peers.alice.room.document, peers.alice);
      const bob = open(peers.bob.room.document, peers.bob);
      const [first, second] = alice.session.paragraphIds();
      const pages = active[0]!.container.querySelector<HTMLElement>('.docx-pages')!;
      const caret = { paragraphId: peer === 'same' ? first! : second!, offset: 0 };
      bob.setSelection({ anchor: caret, head: caret });
      pages.focus();
      const word = pages.querySelector('span[data-start="0"]')!.firstChild!;
      expect(word.textContent).toBe('recieve');
      const selected = prior ? second! : first!;
      alice.setSelection({
        anchor: { paragraphId: selected, offset: afterComposition ? 4 : 0 },
        head: { paragraphId: selected, offset: prior ? 4 : 7 },
      });
      if (afterComposition) {
        // The last w:t (CT_Text, §17.3.3.31) is visible before its queued
        // composition commits. A different target must never replace it.
        const note = [...pages.querySelectorAll('span[data-start]')].find(
          (span) => span.textContent === 'note'
        )!.firstChild!;
        document.getSelection()!.collapse(note, 4);
        pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        note.nodeValue = 'noteX';
        document.getSelection()!.collapse(note, 5);
        pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'X' }));
      }
      document.getSelection()!.setBaseAndExtent(word, 0, word, 7);
      if (peer !== 'none') {
        bob.type('B');
        bob.flushPendingInput();
        peers.bob.room.session.flushPendingJournals();
      }
      // The update reached the model. The scheduled paint has not run in this task.
      const before =
        peer === 'same' ? 'Brecieve\nnote' : peer === 'other' ? 'recieve\nBnote' : 'recieve\nnote';
      const paintedBefore = before.replaceAll('\n', '');
      expect(alice.session.bodyText()).toBe(before);
      expect(word.isConnected).toBe(true);
      // Firefox can remove the selected w:r (CT_R) and leave its replacement
      // directly under the pages. WebKit announces the edit before it changes the page.
      let replacement: Text | undefined;
      if (write === 'outside') {
        const span = word.parentElement!;
        span.removeChild(word);
        span.remove();
        replacement = document.createTextNode('receive');
        pages.prepend(replacement);
        document.getSelection()!.collapse(replacement, 7);
      } else if (write === 'in place') {
        word.textContent = 'receive';
        document.getSelection()!.collapse(word, 7);
      }
      const init = { cancelable: true, bubbles: true };
      const paste = () => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', 'receive');
        pages.dispatchEvent(new ClipboardEvent('paste', { ...init, clipboardData }));
      };
      const navigate =
        write === 'navigate' ||
        write === 'escape' ||
        write === 'select all' ||
        write === 'modifier' ||
        write === 'history' ||
        write === 'browser reload' ||
        write === 'F5' ||
        write === 'find';
      const clipboard =
        write === 'copy shortcut' || write === 'paste shortcut' || write === 'cut shortcut';
      if (navigate) {
        const key = {
          navigate: 'ArrowRight',
          escape: 'Escape',
          'select all': 'a',
          modifier: 'Control',
          history: 'z',
          'browser reload': 'r',
          F5: 'F5',
          find: 'f',
        }[write];
        const event = new KeyboardEvent('keydown', {
          ...init,
          key,
          ctrlKey:
            write === 'find' ||
            write === 'select all' ||
            write === 'history' ||
            write === 'modifier',
          metaKey: write === 'browser reload',
        });
        pages.dispatchEvent(event);
        if (
          write === 'find' ||
          write === 'escape' ||
          write === 'modifier' ||
          write === 'F5' ||
          write === 'browser reload'
        )
          expect(event.defaultPrevented).toBe(false);
        if (write === 'navigate') {
          const end = { paragraphId: second!, offset: 4 };
          expect(alice.state().selection).toMatchObject({ anchor: end, head: end });
        }
        if (write === 'select all')
          expect(alice.state().selection?.anchor.paragraphId).toBe(first!);
      } else if (write === 'bold') {
        const keydown = new KeyboardEvent('keydown', { ...init, key: 'b', ctrlKey: true });
        pages.dispatchEvent(keydown);
        expect(keydown.defaultPrevented).toBe(true);
      } else if (clipboard || write === 'copy' || write === 'cut') {
        if (clipboard) {
          const key = { 'copy shortcut': 'c', 'cut shortcut': 'x', 'paste shortcut': 'v' }[write];
          const keydown = new KeyboardEvent('keydown', { ...init, key, ctrlKey: true });
          pages.dispatchEvent(keydown);
          expect(keydown.defaultPrevented).toBe(false);
          expect(refusals).toEqual([]);
        }
        if (write === 'paste shortcut') paste();
        else {
          const clipboardData = new DataTransfer();
          const type = write === 'copy' || write === 'copy shortcut' ? 'copy' : 'cut';
          const event = new ClipboardEvent(type, { ...init, clipboardData });
          pages.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(clipboardData.getData('text/plain')).toBe(peer === 'same' ? '' : 'recieve');
        }
      } else if (write === 'legacy module') {
        // An older module adopts the browser selection and submits the edit separately.
        const host = hosts[0]!;
        host.adoptPendingSelection();
        host.type('receive');
        if (peer === 'same') host.deleteSelection();
      } else if (write === 'Delete' || write === 'Backspace') {
        pages.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: write, code: write }));
      } else if (write === 'unprevented') {
        // A noncancelable event lets the browser change w:t after the stale edit was refused.
        const edit = { bubbles: true, inputType: 'insertReplacementText', data: 'receive' };
        pages.dispatchEvent(new InputEvent('beforeinput', edit));
        const firstSpan = pages.querySelector('span[data-start="0"]')!;
        firstSpan.textContent = 'receive';
        document.getSelection()!.collapse(firstSpan.firstChild!, 7);
        pages.dispatchEvent(new InputEvent('input', edit));
      } else if (write === 'composition') {
        pages.dispatchEvent(new CompositionEvent('compositionstart', init));
        const target = document.getSelection()!.anchorNode!;
        expect(target.nodeType).toBe(3);
        target.textContent = '試';
        document.getSelection()!.collapse(target, 1);
        pages.dispatchEvent(new CompositionEvent('compositionend', { ...init, data: '試' }));
      } else if (write === 'unchanged') {
        // No change in this w:p proves a correction of a word in another paragraph.
        document.getSelection()!.collapse(word, 7);
        pages.dispatchEvent(
          new InputEvent('input', { ...init, inputType: 'insertText', data: 'receive' })
        );
      } else if (write === 'module') {
        const host = hosts[0]!;
        host.adoptPendingSelection(() => host.type('receive'));
      } else if (write === 'paste') {
        paste();
      } else {
        const announced = write === 'beforeinput' || write === 'replacement';
        pages.dispatchEvent(
          new InputEvent(announced ? 'beforeinput' : 'input', {
            ...init,
            inputType: write === 'beforeinput' ? 'insertText' : 'insertReplacementText',
            data: 'receive',
          })
        );
      }
      const check = (expected: string) => {
        alice.flushPendingInput();
        peers.alice.room.session.flushPendingJournals();
        expect(alice.session.bodyText()).toBe(expected);
        expect(bob.session.bodyText()).toBe(expected);
      };
      if (navigate) {
        expect(refusals).toEqual([]);
        if (write === 'modifier') {
          // A modifier must leave the range in place for the paste that follows.
          paste();
          expect(refusals).toEqual(['the proofing selection changed']);
        }
        check(before);
      } else if ((write === 'copy' || write === 'cut') && peer === 'none') {
        expect(refusals).toEqual([]);
        check(write === 'copy' ? before : '\nnote');
        if (write === 'cut') {
          alice.undo();
          check(before);
          alice.redo();
          check('\nnote');
        }
      } else if (afterComposition) {
        expect(refusals).toEqual(['the proofing selection changed']);
        check(before + 'X');
        expect(pages.textContent).toBe(paintedBefore + 'X');
        alice.undo();
        check(before);
        alice.redo();
        check(before + 'X');
      } else if (write === 'unchanged') {
        expect(refusals).toEqual(['the proofing selection changed']);
        check(before);
        expect(pages.textContent).toBe('recievenote');
      } else if (peer === 'same') {
        // A refusal must refresh the painted range before the next flush.
        expect(pages.textContent).toBe(paintedBefore);
        check(before);
        expect(pages.textContent).toBe(paintedBefore);
        expect(refusals).toEqual(['the proofing selection changed']);
        expect(alice.refusalSince(0)).toBe(refusals[0]!);
        if (
          write === 'unprevented' ||
          write === 'paste' ||
          write === 'legacy module' ||
          write === 'module' ||
          write === 'replacement' ||
          write === 'beforeinput'
        ) {
          // A replacement that the browser wrote despite the refusal can
          // produce a queued caret change. A later selection of the word must
          // survive selectionchange before the extension retries the edit.
          if (write === 'unprevented') await Promise.resolve();
          const refreshed = [...pages.querySelectorAll('span[data-start]')].find((span) =>
            span.textContent?.includes('recieve')
          )!.firstChild!;
          const from = refreshed.textContent!.indexOf('recieve');
          if (write === 'unprevented') {
            document.getSelection()!.collapse(refreshed, from + 7);
            document.dispatchEvent(new Event('selectionchange'));
            expect(document.getSelection()!.toString()).toBe('note');
            await Promise.resolve();
          }
          document.getSelection()!.setBaseAndExtent(refreshed, from, refreshed, from + 7);
          if (write === 'unprevented') {
            document.dispatchEvent(new Event('selectionchange'));
            expect(document.getSelection()!.toString()).toBe('recieve');
          }
          if (write === 'paste') paste();
          else if (write === 'legacy module') {
            hosts[0]!.adoptPendingSelection();
            hosts[0]!.type('receive');
          } else if (write === 'module') {
            hosts[0]!.adoptPendingSelection(() => hosts[0]!.type('receive'));
          } else {
            pages.dispatchEvent(
              new InputEvent('beforeinput', {
                ...init,
                inputType: write === 'beforeinput' ? 'insertText' : 'insertReplacementText',
                data: 'receive',
              })
            );
          }
          check('Breceive\nnote');
          expect(refusals).toHaveLength(1);
          alice.undo();
          check(before);
          alice.redo();
          check('Breceive\nnote');
        }
      } else {
        expect(refusals).toEqual([]);
        const corrected = before.replace('recieve', 'receive');
        check(corrected);
        expect(pages.textContent).toBe(corrected.replaceAll('\n', ''));
        alice.undo();
        check(before);
        alice.redo();
        check(corrected);
      }
      if (replacement) expect(replacement.isConnected).toBe(false);
      expect(open(bob.save()).session.bodyText()).toBe(alice.session.bodyText());
    } finally {
      document.getSelection()?.removeAllRanges();
      for (const { container, surface } of active) {
        surface.destroy();
        container.remove();
      }
      harness.cleanup();
    }
  });
}
