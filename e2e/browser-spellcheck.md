# Browser spellcheck and proofing extensions

The `browserSpellcheckModule()` from `@docx-editor.dev/pro` lets the browser's spellchecker and proofing extensions check the painted pages. This page describes how to test it.

## Run the automated tests

```bash
bunx playwright test --config e2e/browser-spellcheck.config.ts
```

The tests run in Chromium, Firefox, and WebKit. They check that:

- A press focuses the pages and the caret lands at the press.
- Shift+right-click keeps the browser's menu, which holds the spelling suggestions.
- A fix that a proofing extension applies becomes one edit that undo reverts.
- A fix of a word across two runs, such as a word that is part bold, replaces the word once.
- A spelling suggestion replaces the range that the event targets, also with the caret inside the word.

A page cannot read the browser's own spelling marks, so the tests do not check them. Check the marks by hand. The WebKit build that Playwright installs has no spellchecker, so test Safari by hand or through `safaridriver`.

### Test Safari

Safari checks a word when the selection leaves it in one task and is somewhere else in a later task. The editor writes the caret back in the same task as each edit, so after typing stops, it moves the browser's selection to the paragraph start for one task (`packages/pro/src/proofing/surface-proofing-recheck.ts`). Only WebKit binds this lane. To drive real Safari, turn on Settings > Advanced > "Show features for web developers", then Developer > "Allow remote automation", and run `safaridriver --enable` once. Then start `safaridriver -p 4444` and use the WebDriver API. Take a screenshot to check the spelling marks.

The collaboration tests check that a fix reaches the other participant, converges with concurrent edits, undoes, and saves:

```bash
bunx playwright test --config e2e/collaboration.config.ts collaboration.proofing
```

### Test with a real extension

`e2e/browser-spellcheck.harper.spec.ts` drives [Harper](https://writewithharper.com), an open-source grammar checker that checks text on the device. The test runs only when `HARPER_EXTENSION_DIR` names an unpacked copy of the extension:

```bash
mkdir -p /tmp/harper && cd /tmp/harper
curl -L -o harper.crx "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx3&x=id%3Dlodbfhdipoipcjmlebjbgmmgekckhpfb%26uc"
unzip -q harper.crx
cd -
HARPER_EXTENSION_DIR=/tmp/harper bunx playwright test --config e2e/browser-spellcheck.config.ts --project=chromium e2e/browser-spellcheck.harper.spec.ts
```

`unzip` warns about the extension header and still extracts the files. Extensions load only in Chromium.

`e2e/browser-spellcheck.languagetool.spec.ts` drives [LanguageTool](https://languagetool.org). It runs only when `LANGUAGETOOL_EXTENSION_DIR` names an unpacked copy of the extension. When you set the variable, you accept the LanguageTool privacy policy: the test accepts it in a new browser profile, and LanguageTool sends the fixture text to its server.

```bash
mkdir -p /tmp/languagetool && cd /tmp/languagetool
curl -L -o languagetool.crx "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx3&x=id%3Doldceeleldhonbafppcapldpdifcinji%26uc"
unzip -q languagetool.crx
cd -
LANGUAGETOOL_EXTENSION_DIR=/tmp/languagetool bunx playwright test --config e2e/browser-spellcheck.config.ts --project=chromium e2e/browser-spellcheck.languagetool.spec.ts
```

## Simulate a proofing extension

`examples/shared/proofing-extension-simulator.ts` reads the editable text, underlines words from a fixed list, and applies a fix through one of these paths:

| Strategy                  | What it does                                               |
| ------------------------- | ---------------------------------------------------------- |
| `insert-text-command`     | Selects the word, then calls `execCommand('insertText')`.  |
| `replacement-input-event` | Selects the word, then dispatches `insertReplacementText`. |
| `synthetic-paste`         | Selects the word, then dispatches a `paste` event.         |
| `text-node-write`         | Writes the text node, then dispatches a bare `input`.      |

Each path also runs with the fix in the same task as the selection change, before the page receives `selectionchange`.

Firefox drops `clipboardData` from a synthetic paste event, so no page can read that fix.

These paths come from the extensions themselves. Harper writes the text node and dispatches an `input` with no `inputType`. Grammarly and LanguageTool use `execCommand('insertText')`, `insertReplacementText`, and synthetic paste events.

## Test by hand

1. Run `bun run dev`.
2. Open `http://localhost:5173/?e2e=1&spellcheck=1`.
3. Click in the document and type misspelled words, such as `teh recieve`.
4. Look for the browser's spelling marks. Shift+right-click a marked word to open the browser's menu, then select a suggestion.
5. Undo the fix, and check that the word comes back.

To try the simulator, add `&proofingSim=insert-text-command` or another strategy to the URL. Click a green underline to apply its fix.

Repeat the steps in each browser and with each proofing tool that you test:

| Browser              | Built-in spellcheck                | Extensions to try               |
| -------------------- | ---------------------------------- | ------------------------------- |
| Chrome               | Settings > Languages > Spell check | Grammarly, LanguageTool, Harper |
| Other Chromium-based | Language settings                  | Grammarly, LanguageTool, Harper |
| Firefox              | Right-click > Check Spelling       | Grammarly, LanguageTool, Harper |
| Safari               | Edit > Spelling and Grammar        | Grammarly, LanguageTool         |

Grammarly checks text only after you sign in. LanguageTool checks text only after you accept its privacy policy, and it sends the text to its server.
