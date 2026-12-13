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
          let domMs;
          const nextText = typed + event.data;
          const textOnPage = () =>
            [...pages.querySelectorAll(spans)].map((el) => el.textContent).join('');
          const observer = new MutationObserver(() => {
            // Ignore unrelated mutations. Exclude the cost of the text check itself.
            const elapsed = performance.now() - start;
            if (textOnPage().includes(nextText)) {
              domMs = elapsed;
              observer.disconnect();
            }
          });
          observer.observe(pages, { subtree: true, childList: true, characterData: true });
          window.__layoutBenchmarkInput = (async () => {
            await frame();
            await frame();
            await new Promise((resolve) => setTimeout(resolve, 0));
            const frameMs = performance.now() - start;
            observer.disconnect();
            if (document.querySelector('[data-docx-layout-pending]')) await ready();
            typed += event.data;
            const expected = original.slice(0, offset) + typed + suffix;
            const head = bench.benchmarkSelection()?.head;
            const visible = textOnPage();
            if (
              domMs === undefined ||
              bench.benchmarkParagraphModelText(paragraphId) !== expected ||
              !visible.includes(typed) ||
              head?.paragraphId !== paragraphId ||
              head.offset !== offset + typed.length
            )
              throw new Error('Model, rendered text, or caret mismatch at key ' + typed.length);
            return { key: event.data, domMs, frameMs };
          })();
        },
        { capture: true }
      );
    },
    { target, tracked }
  );
  const samples = [];
  for (const key of 'XQJYVZKWTPSA'.repeat(3)) {
    await page.keyboard.insertText(key);
    const sample = await page.evaluate(async () => {
      const current = window.__layoutBenchmarkInput;
      window.__layoutBenchmarkInput = null;
      return current;
    });
    if (sample?.key !== key) throw new Error('Missing trusted input');
    samples.push({ domMs: sample.domMs, frameMs: sample.frameMs });
  }
  return samples;
}
