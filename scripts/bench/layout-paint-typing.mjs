// Set the selection once, then send consecutive trusted inputs to the loaded editor.
// Leave the text and its identifiers in the browser. The caller closes the tab.
export async function typeInDocument(page, target, tracked) {
  await page.evaluate(
    async ({ target, tracked }) => {
      if (tracked) {
        // revisionDateNow() uses new Date(). Fix only that constructor in this
        // disposable tab. Keep the native page clock, frame callbacks, and timers.
        const timestamp = Date.UTC(2026, 0, 1);
        window.Date = new Proxy(Date, {
          construct(target, args, receiver) {
            return Reflect.construct(target, args.length ? args : [timestamp], receiver);
          },
        });
      }
      const bench = window.__DOCX_EDITOR_E2E__;
      const editor = bench.getEditor();
      const surface = editor.surface;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const pages = document.querySelector('.docx-pages');
      if (!pages) throw new Error('No editor pages');
      async function ready() {
        let count = 0;
        for (let i = 0; i < 600; i++) {
          await frame();
          count = document.querySelector('[data-docx-layout-pending],[data-docx-opening-preview]')
            ? 0
            : count + 1;
          if (count === 2) return;
        }
        throw new Error('Edit did not settle');
      }
      async function prepare() {
        // Respect document protection and the host's author and review settings.
        // The benchmark selection helper also sets the underlying surface mode.
        const mode = tracked ? 'suggesting' : 'editing';
        const result = editor.setEditingMode(mode);
        if (!result.ok)
          throw new Error(`Cannot enter ${mode} mode (${result.code}). ${result.reason}`);
        if (target === 'body') {
          return bench.prepareEditBenchmark(0.5, tracked ? 'suggest' : 'edit');
        }
        if (target === 'enter') {
          // Match settle-bench's middle paragraph. The harness multiplies by
          // (count - 1) and rounds down. Aim inside the chosen interval.
          const count = surface.session.paragraphIds().length;
          const fraction = count > 1 ? (Math.floor(count / 2) + 0.5) / (count - 1) : 0;
          return bench.prepareEditBenchmark(fraction, 'edit');
        }
        const layout = surface.layout();
        const first = target === 'start' || target === 'first-cell';
        const index = first ? 0 : Math.floor((layout.pages.length - 1) / 2);
        surface.revealPage(index, { block: 'start', behavior: 'instant' });
        await ready();
        const candidates = [];
        const sheet = pages.querySelectorAll('.docx-page')[index];
        if (first) {
          const text = '[data-paragraph-id][data-start]';
          const query = target === 'first-cell' ? '[data-cell-id] ' + text : text;
          for (const el of sheet.querySelectorAll(query)) {
            if (
              el.closest('[data-docx-hf], .layout-revision-del, .docx-revision-delete') ||
              !el.textContent.trim()
            )
              continue;
            candidates.push({
              paragraphId: el.dataset.paragraphId,
              offset: Number(el.dataset.start),
            });
            break;
          }
        } else if (target === 'cell') {
          const scroller = document
            .querySelector('.docx-editor__scroll-container')
            .getBoundingClientRect();
          for (const el of sheet.querySelectorAll(
            '[data-cell-id] [data-paragraph-id][data-start]'
          )) {
            const box = el.getBoundingClientRect();
            if (
              !el.closest('[data-docx-hf], .layout-revision-del, .docx-revision-delete') &&
              box.top > scroller.top + 70 &&
              box.bottom < scroller.bottom - 80 &&
              el.textContent.trim().length >= 2
            )
              candidates.push({
                paragraphId: el.dataset.paragraphId,
                offset: Number(el.dataset.start),
              });
          }
        } else {
          // Text w:sdt (CT_SdtBlock or CT_SdtRun, ECMA-376 Part 1 §§17.5.2.29,
          // 17.5.2.31) or FORMTEXT (§17.16.5.22). Let the editor check permission.
          const ids = surface.session.paragraphIds();
          const known = new Set(ids);
          // Nested controls can start at the same offset. The innermost control
          // determines whether this keystroke replaces a prompt.
          const controls = new Map();
          for (const control of layout.contentControls ?? []) {
            if (!/text/i.test(control.controlType) || control.bound) continue;
            const id =
              control.range?.paragraphId ?? ids.find((id) => id.startsWith(control.id + '.'));
            if (!id || !known.has(id)) continue;
            const offset = control.range?.start ?? 0;
            const key = id + ':' + offset;
            if (controls.get(key)?.depth >= control.nestingDepth) continue;
            controls.set(key, {
              paragraphId: id,
              offset,
              depth: control.nestingDepth,
              placeholder: control.placeholder,
              end: control.range?.end,
            });
          }
          for (const candidate of controls.values()) candidates.push(candidate);
          for (const el of pages.querySelectorAll(
            '[data-field-atom="form"][data-start][data-paragraph-id]'
          )) {
            if (known.has(el.dataset.paragraphId) && !el.closest('[data-docx-hf]')) {
              candidates.push({
                paragraphId: el.dataset.paragraphId,
                offset: Number(el.dataset.start),
              });
            }
          }
        }
        for (let i = 0; i < Math.min(candidates.length, 128); i++) {
          const item = candidates[(Math.floor(candidates.length / 2) + i) % candidates.length];
          const point = { paragraphId: item.paragraphId, offset: item.offset };
          surface.setSelection({ anchor: point, head: point });
          if (!editor.can({ type: 'insertText', text: 'X' }).ok) continue;
          const head = bench.benchmarkSelection()?.head;
          if (head?.paragraphId !== point.paragraphId || head.offset !== point.offset) continue;
          surface.revealPosition(point, { block: 'center' });
          pages.focus({ preventScroll: true });
          return item;
        }
        throw new Error('No editable target for --type ' + target);
      }
      const position = await prepare();
      await ready();
      if (!position || !editor.can({ type: 'insertText', text: 'X' }).ok)
        throw new Error('No editable paragraph at the target');
      const { paragraphId, offset, placeholder } = position;
      const original = bench.benchmarkParagraphModelText(paragraphId);
      if (typeof original !== 'string') throw new Error('Missing paragraph');
      async function measure(start, updated) {
        let domMs;
        let completeMs;
        let completion;
        const observer = new MutationObserver(() => {
          // Ignore unrelated mutations. Exclude the cost of the check itself.
          const elapsed = performance.now() - start;
          if (updated()) {
            domMs = elapsed;
            observer.disconnect();
            if (target !== 'enter') return;
            // A visible split can precede the last offscreen page number.
            const pending = pages.closest('[data-docx-layout-pending]');
            if (!pending) {
              completeMs = elapsed;
              return;
            }
            completion = new MutationObserver(() => {
              if (!pending.hasAttribute('data-docx-layout-pending')) {
                completeMs = performance.now() - start;
                completion.disconnect();
              }
            });
            completion.observe(pending, { attributeFilter: ['data-docx-layout-pending'] });
          }
        });
        observer.observe(pages, { subtree: true, childList: true, characterData: true });
        await frame();
        await frame();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const frameMs = performance.now() - start;
        observer.disconnect();
        if (document.querySelector('[data-docx-layout-pending]')) await ready();
        completion?.disconnect();
        if (domMs === undefined) throw new Error('Expected edit did not appear on the page');
        if (target === 'enter') {
          if (completeMs === undefined) throw new Error('Page updates did not finish');
          return { domMs, frameMs, completeMs };
        }
        return { domMs, frameMs };
      }
      if (target === 'enter') {
        // Split a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) at offset zero.
        // The text must move intact to the next paragraph on every key.
        let previous = paragraphId;
        let count = surface.session.paragraphIds().length;
        async function split(start) {
          const pagesBefore = surface.state().pageCount;
          const timing = await measure(start, () => {
            const id = bench.benchmarkSelection()?.head?.paragraphId;
            return (
              id &&
              id !== previous &&
              pages.querySelector('[data-paragraph-id="' + CSS.escape(id) + '"]')
            );
          });
          const head = bench.benchmarkSelection()?.head;
          const ids = surface.session.paragraphIds();
          const index = ids.indexOf(previous);
          if (
            !head ||
            head.offset !== 0 ||
            ids.length !== count + 1 ||
            index < 0 ||
            ids[index + 1] !== head.paragraphId ||
            bench.benchmarkParagraphModelText(previous) !== '' ||
            bench.benchmarkParagraphModelText(head.paragraphId) !== original
          )
            throw new Error('Paragraph split or caret mismatch');
          count = ids.length;
          previous = head.paragraphId;
          return { key: 'Enter', ...timing, pagesBefore, pagesAfter: surface.state().pageCount };
        }
        document.addEventListener(
          'keydown',
          (event) => {
            if (event.isTrusted && event.key === 'Enter')
              window.__layoutBenchmarkInput = split(performance.now());
          },
          { capture: true }
        );
        return;
      }
      // A tracked w:ins (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18) keeps
      // the prompt. Regular typing replaces w:showingPlcHdr content (CT_OnOff, §17.5.2.39).
      const suffix = original.slice(
        placeholder && !tracked ? (position.end ?? original.length) : offset
      );
      const spans = '[data-paragraph-id="' + CSS.escape(paragraphId) + '"][data-start]';
      let typed = '';
      document.addEventListener(
        'beforeinput',
        (event) => {
          if (!event.isTrusted || !event.data) return;
          const start = performance.now();
          const nextText = typed + event.data;
          const textOnPage = () =>
            [...pages.querySelectorAll(spans)].map((el) => el.textContent).join('');
          window.__layoutBenchmarkInput = (async () => {
            const timing = await measure(start, () => textOnPage().includes(nextText));
            typed += event.data;
            const expected = original.slice(0, offset) + typed + suffix;
            const head = bench.benchmarkSelection()?.head;
            const visible = textOnPage();
            if (
              bench.benchmarkParagraphModelText(paragraphId) !== expected ||
              !visible.includes(typed) ||
              head?.paragraphId !== paragraphId ||
              head.offset !== offset + typed.length
            )
              throw new Error('Model, rendered text, or caret mismatch at key ' + typed.length);
            return { key: event.data, ...timing };
          })();
        },
        { capture: true }
      );
    },
    { target, tracked }
  );
  const samples = [];
  const keys = target === 'enter' ? Array(45).fill('Enter') : 'XQJYVZKWTPSA'.repeat(3);
  for (const key of keys) {
    if (key === 'Enter') await page.keyboard.press(key);
    else await page.keyboard.insertText(key);
    const sample = await page.evaluate(async () => {
      const current = window.__layoutBenchmarkInput;
      window.__layoutBenchmarkInput = null;
      return current;
    });
    if (sample?.key !== key) throw new Error('Missing trusted input');
    const { key: _key, ...timing } = sample;
    samples.push(timing);
  }
  return samples;
}
