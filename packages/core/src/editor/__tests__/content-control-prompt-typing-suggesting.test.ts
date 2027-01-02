// Typing over a control's prompt in suggesting mode.
//
// A control that shows its prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) holds no
// value yet. Typed text is that value, so the suggestion belongs INSIDE the control: the prompt
// is struck (`w:del`, §17.13.5.14) and the text is inserted (`w:ins`, §17.13.5.18) after it.
// Accept leaves the text in the control, and Reject brings the prompt back.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';
import { STORY_KINDS } from './story-parity-contract.ts';
import { storyParityDocx } from './story-parity-fixture.ts';
import { openStory, PART_OF_STORY, savedParts, scopeOf } from './story-parity-harness.ts';

const PROMPT = 'Type here';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const prompt = (text = PROMPT) =>
  `<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>${text}</w:t></w:r>`;
const control = (content: string, type = '<w:text/>') =>
  `<w:sdt><w:sdtPr><w:showingPlcHdr/>${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const filled = (content: string) => control(content).replace('<w:showingPlcHdr/>', '');
const inline = (type?: string) => `<w:p>${run('A ')}${control(prompt(), type)}${run(' Z')}</w:p>`;
const block = control(`<w:p>${prompt()}</w:p>`, '<w:richText/>');

/** The sign each tag gives in a shape; every other tag gives none. */
const SIGNS: [RegExp, string][] = [
  [/^<w:sdt>$/, '['],
  [/^<\/w:sdt>$/, ']'],
  [/^<w:showingPlcHdr\/>$/, 'prompt:'],
  [/^<w:rStyle w:val="PlaceholderText"\/>$/, '~'],
  [/^<\/?w:del[ >]/, '-'],
  [/^<\/?w:ins[ >]/, '+'],
];

/** The shape of some markup: a control in brackets, `-x-` struck, `+x+` inserted. */
const shapeOf = (markup: string): string =>
  (markup.match(/<[^>]*>|[^<]+/g) ?? [])
    .map((part) =>
      part.startsWith('<') ? (SIGNS.find(([tag]) => tag.test(part))?.[1] ?? '') : part
    )
    .join('');

/** The shape of the document before its last paragraph. */
function shape(xml: string): string {
  const body = xml.slice(xml.indexOf('<w:body>') + 8, xml.indexOf('>end<'));
  return shapeOf(body.slice(0, body.lastIndexOf('<w:p')));
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(body: string, from: number, to = from) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body + paragraph('end')),
    author: 'Ada',
    fonts: [],
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  editor.setEditingMode('suggesting');
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
  const typeEach = (text: string) => [...text].forEach((key) => surface.type(key));
  const saved = async () =>
    shape(strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!));
  const decide = async (op: 'acceptAllRevisions' | 'rejectAllRevisions') => {
    surface.session.applyTreeOps([{ op }]);
    const result = await saved();
    surface.undo();
    return result;
  };
  return { container, editor, surface, typeEach, saved, decide };
}

describe('typing over a prompt in suggesting mode', () => {
  const places: readonly [string, number, number][] = [
    ['all of the prompt', 0, 9],
    ['a caret at its start', 0, 0],
    ['a caret in its middle', 4, 4],
    ['a part of it', 2, 6],
    ['a caret at its end', 9, 9],
  ];
  const types = ['<w:text/>', '<w:richText/>', '', '<w:comboBox/>', '<w:date/>'];
  for (const [name, from, to] of places) {
    test(`${name}: the text is a proposed value inside an inline control`, async () => {
      for (const type of types) {
        const { surface, saved, decide } = open(inline(type), 2 + from, 2 + to);
        surface.type('A');
        surface.type('nn');
        expect(await saved()).toBe('A [-~Type here-+Ann+] Z');
        expect(await decide('acceptAllRevisions')).toBe('A [Ann] Z');
        expect(await decide('rejectAllRevisions')).toBe('A [prompt:~Type here] Z');
      }
    });

    test(`${name}: the text is a proposed value inside a block control`, async () => {
      const { surface, saved, decide } = open(block, from, to);
      surface.type('Ann');
      expect(await saved()).toBe('[-~Type here-+Ann+]');
      expect(await decide('acceptAllRevisions')).toBe('[Ann]');
      expect(await decide('rejectAllRevisions')).toBe('[prompt:~Type here]');
    });
  }

  test('one undo brings the prompt back', async () => {
    const { surface, saved } = open(inline(), 2, 11);
    surface.type('Ann');
    surface.undo();
    expect(await saved()).toBe('A [prompt:~Type here] Z');
  });

  test('the caret follows the text, and Backspace removes it', async () => {
    const { surface, saved } = open(inline(), 2, 11);
    surface.type('Ann');
    expect(surface.state().selection.head.offset).toBe(14);
    surface.deleteBackward();
    expect(await saved()).toBe('A [-~Type here-+An+] Z');
  });

  test('text typed again after a full delete does not take the prompt style', async () => {
    const { surface, saved, decide } = open(inline(), 2, 11);
    surface.type('Ann');
    for (let i = 0; i < 3; i++) surface.deleteBackward();
    surface.type('Bob');
    expect(await saved()).toBe('A [-~Type here-+Bob+] Z');
    expect(await decide('acceptAllRevisions')).toBe('A [Bob] Z');
  });

  test('one pasted line is a proposed value', async () => {
    for (const [from, to] of [
      [2, 11],
      [6, 6],
    ] as const) {
      const { surface, saved } = open(inline(), from, to);
      surface.insertPlainText('Ann');
      expect(await saved()).toBe('A [-~Type here-+Ann+] Z');
    }
  });
});

const by = (author: string) => `w:id="90" w:author="${author}" w:date="2020-01-01T00:00:00Z"`;
const inserted = (content: string, author = 'Ada') => `<w:ins ${by(author)}>${content}</w:ins>`;
const struck = (text: string) =>
  `<w:del ${by('Bob')}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;

describe('a prompt with pending changes', () => {
  const template = `<w:p>${inserted(
    `${run('Name ')}${control(prompt())}${run(', date ')}${control(prompt('Pick'))}`
  )}${run(' tail')}</w:p>`;

  test("the author's own pending prompt is removed, and each key follows the last one", async () => {
    for (const [from, to] of [
      [5, 14],
      [9, 9],
    ] as const) {
      const { surface, typeEach, saved, decide } = open(template, from, to);
      typeEach('Alice');
      expect(await saved()).toBe('+Name [+Alice+], date [prompt:~Pick]+ tail');
      expect(surface.state().selection.head.offset).toBe(10);
      expect(await decide('acceptAllRevisions')).toBe('Name [Alice], date [prompt:~Pick] tail');
    }
  });

  test('the caret follows a line pasted over it', async () => {
    const { surface, typeEach, saved } = open(template, 5, 14);
    surface.insertPlainText('Ali');
    expect(surface.state().selection.head.offset).toBe(8);
    typeEach('ce');
    expect(await saved()).toBe('+Name [+Alice+], date [prompt:~Pick]+ tail');
  });

  test("the prompt in another author's insertion is struck", async () => {
    const body = `<w:p>${inserted(run('Name ') + control(prompt()), 'Bob')}${run(' tail')}</w:p>`;
    const { typeEach, saved, decide } = open(body, 5, 14);
    typeEach('Ann');
    expect(await saved()).toBe('+Name [-~Type here-+Ann+]+ tail');
    expect(await decide('acceptAllRevisions')).toBe('Name [Ann] tail');
  });

  test('pending text beside the prompt is kept', async () => {
    const texts: readonly [string, number][] = [
      [prompt() + inserted(run('Alice')), 15],
      [prompt() + inserted(run('Alice')), 16],
      [struck('Type here') + inserted(run('Alice')), 16],
      [prompt('Type') + struck(' here'), 4],
    ];
    for (const [content, caret] of texts) {
      const body = `<w:p>${run('A ')}${control(content)}${run(' Z')}</w:p>`;
      const { typeEach, saved } = open(body, caret);
      const letters = (text: string) => text.replace(/[^A-Za-z]/g, '').length;
      const before = await saved();
      typeEach('Bee');
      expect(letters(await saved())).toBe(letters(before) + 3);
    }
  });
});

describe('a prompt in a prompt', () => {
  const same = `<w:p>${run('A ')}${control(control(prompt()), '<w:richText/>')}${run(' Z')}</w:p>`;
  const labeled = `<w:p>${run('Name ')}${control(prompt())}</w:p>`;

  test('both controls keep the text when they show the same prompt', async () => {
    for (const [from, to] of [
      [2, 11],
      [6, 6],
    ] as const) {
      const { typeEach, saved, decide } = open(same, from, to);
      typeEach('Ann');
      expect(await saved()).toBe('A [prompt:[-~Type here-+Ann+]] Z');
      expect(await decide('acceptAllRevisions')).toBe('A [[Ann]] Z');
      expect(await decide('rejectAllRevisions')).toBe('A [prompt:[prompt:~Type here]] Z');
    }
  });

  test('a value that a command sets is kept too', async () => {
    const { editor, saved, decide } = open(same, 6);
    expect(editor.exec({ type: 'setContentControlValue', value: 'Ann' }).ok).toBe(true);
    expect(await saved()).toBe('A [prompt:[-~Type here-+Ann+]] Z');
    expect(await decide('acceptAllRevisions')).toBe('A [[Ann]] Z');
  });

  test('the text replaces only the inner prompt when the outer control holds more', async () => {
    for (const [from, to] of [
      [5, 14],
      [9, 9],
    ] as const) {
      const { typeEach, saved, decide } = open(control(labeled, '<w:richText/>'), from, to);
      typeEach('Ann');
      expect(await saved()).toBe('[prompt:Name [-~Type here-+Ann+]]');
      expect(await decide('acceptAllRevisions')).toBe('[prompt:Name [Ann]]');
      expect(await decide('rejectAllRevisions')).toBe('[prompt:Name [prompt:~Type here]]');
    }
  });
});

describe('text before a prompt', () => {
  const label = `<w:p>${run('Full Name')}${control(prompt())}${run(' Z')}</w:p>`;
  const value = `<w:p>${filled(run('Old'))}${control(prompt())}</w:p>`;
  const ownLabel = `<w:p>${inserted(run('Name'))}${control(prompt())}</w:p>`;

  test('a replaced label stays outside the prompt that follows it', async () => {
    const expected = 'Full -Name-+Bob+[prompt:~Type here] Z';
    const typed = open(label, 5, 9);
    typed.typeEach('Bob');
    expect(await typed.saved()).toBe(expected);
    const pasted = open(label, 5, 9);
    pasted.surface.insertPlainText('B');
    pasted.typeEach('ob');
    expect(await pasted.saved()).toBe(expected);
  });

  test('a range that reaches into a filled control keeps the letters together', async () => {
    const body = `<w:p>${run('Name')}${filled(run('Old'))}${control(prompt())}</w:p>`;
    const { typeEach, saved } = open(body, 2, 7);
    typeEach('Bob');
    expect(await saved()).toBe('Na-me-[-Old-]+Bob+[prompt:~Type here]');
  });

  test("the author's own replaced label stays outside too", async () => {
    const { typeEach, saved } = open(ownLabel, 0, 4);
    typeEach('Bob');
    expect(await saved()).toBe('+Bob+[prompt:~Type here]');
  });

  test('a replaced value stays in its own control', async () => {
    for (const [mode, expected] of [
      ['editing', '[Bob][prompt:~Type here]'],
      ['suggesting', '[-Old-+Bob+][prompt:~Type here]'],
    ] as const) {
      const { editor, typeEach, saved } = open(value, 0, 3);
      editor.setEditingMode(mode);
      typeEach('Bob');
      expect(await saved()).toBe(expected);
    }
  });
});

/** Composes `text` over the selection, as an IME writes it into the painted page. */
function compose(container: HTMLElement, text: string): void {
  const pages = container.querySelector('.docx-pages')!;
  const send = (type: string) => {
    const event = new CompositionEvent(type, { bubbles: true });
    // The DOM shim drops `data` from the event options, which every browser sets.
    Object.defineProperty(event, 'data', { value: text });
    pages.dispatchEvent(event);
  };
  send('compositionstart');
  const range = document.getSelection()!.getRangeAt(0);
  const node = range.startContainer as Text;
  const at = range.startOffset;
  node.data = node.data.slice(0, at) + text + node.data.slice(range.endOffset);
  document.getSelection()!.collapse(node, at + text.length);
  send('compositionend');
}

describe('a new value typed again', () => {
  /** Selects the last `count` letters before the caret. */
  const selectBack = (surface: ReturnType<typeof open>['surface'], count: number) => {
    const { head } = surface.state().selection;
    surface.setSelection({ anchor: { ...head, offset: head.offset - count }, head });
  };

  test('the text that replaces the new value stays in the control', async () => {
    for (const again of ['type', 'paste'] as const) {
      const { surface, typeEach, saved, decide } = open(inline(), 2, 11);
      typeEach('New');
      selectBack(surface, 3);
      if (again === 'type') typeEach('Bob');
      else surface.insertPlainText('Bob');
      expect(await saved()).toBe('A [-~Type here-+Bob+] Z');
      expect(surface.state().selection.head.offset).toBe(14);
      expect(await decide('acceptAllRevisions')).toBe('A [Bob] Z');
      expect(await decide('rejectAllRevisions')).toBe('A [prompt:~Type here] Z');
    }
  });

  test('it stays in the control when another prompt follows', async () => {
    const body = `<w:p>${control(prompt('One'))}${control(prompt('Two'))}</w:p>`;
    const { surface, typeEach, saved } = open(body, 0, 3);
    typeEach('New');
    selectBack(surface, 3);
    typeEach('Bob');
    expect(await saved()).toBe('[-~One-+Bob+][prompt:~Two]');
  });

  test('text composed over it stays in the control', async () => {
    for (const [next, after] of [
      ['', ''],
      [control(prompt('Two')), '[prompt:~Two]'],
    ] as const) {
      const body = `<w:p>${control(prompt('One'))}${next}${run(' Z')}</w:p>`;
      const { container, surface, typeEach, saved } = open(body, 0, 3);
      typeEach('New');
      selectBack(surface, 3);
      compose(container, '한');
      typeEach('x');
      expect(await saved()).toBe(`[-~One-+한x+]${after} Z`);
    }
  });

  test('a selection that also holds struck text keeps the control', async () => {
    const struck = (author: string) =>
      `<w:del w:id="9" w:author="${author}" w:date="2020-01-01T00:00:00Z"><w:r><w:delText>er</w:delText></w:r></w:del>`;
    const value = `<w:p>${filled(run('First Old'))}${control(prompt())}</w:p>`;
    const { surface, typeEach, saved } = open(value, 6, 9);
    typeEach('New');
    selectBack(surface, 6);
    typeEach('Bob');
    expect(await saved()).toBe('[First -Old-+Bob+][prompt:~Type here]');

    for (const author of ['Ada', 'Bob']) {
      const body = `<w:p>${filled(run('Old') + struck(author))}${control(prompt())}</w:p>`;
      const other = open(body, 3, 5);
      other.typeEach('Bob');
      expect(await other.saved()).toBe('[Old-er-+Bob+][prompt:~Type here]');
    }
  });
});

describe('neighbors in each story', () => {
  const pair = `${run('A ')}${control(prompt('One'))}${control(prompt('Two'))}${run(' Z')}`;
  /** Two adjacent prompts at the start of the story, with the range `from..to` selected. */
  const openPair = (kind: (typeof STORY_KINDS)[number], from: number, to: number) => {
    const parts = unzipSync(storyParityDocx());
    const name = PART_OF_STORY[kind];
    const xml = strFromU8(parts[name]!);
    const start = {
      body: /<w:body>/,
      header: /<w:hdr[^>]*>/,
      footer: /<w:ftr[^>]*>/,
      footnote: /<w:footnote w:id="1">/,
      endnote: /<w:endnote w:id="1">/,
    }[kind];
    parts[name] = strToU8(xml.replace(start, (tag) => `${tag}<w:p>${pair}</w:p>`));
    const story = openStory(kind, zipSync(parts));
    cleanups.push(() => story.destroy());
    const paragraphId = story.surface.session.paragraphIdsIn(scopeOf(kind))[0]!;
    const select = () =>
      story.surface.setSelection({
        anchor: { paragraphId, offset: from },
        head: { paragraphId, offset: to },
      });
    const saved = async () => {
      const part = (await savedParts(story)).get(name)!;
      const at = part.indexOf('>A </w:t>');
      const start = Math.max(part.lastIndexOf('<w:p>', at), part.lastIndexOf('<w:p ', at));
      return shapeOf(part.slice(start, part.indexOf('</w:p>', at)));
    };
    return { story, select, saved };
  };

  for (const kind of STORY_KINDS) {
    test(`${kind}: the text goes into the selected prompt`, async () => {
      for (const [from, to, value, suggestion] of [
        [2, 5, 'A [New][prompt:~Two] Z', 'A [-~One-+New+][prompt:~Two] Z'],
        [5, 8, 'A [prompt:~One][New] Z', 'A [prompt:~One][-~Two-+New+] Z'],
      ] as const) {
        for (const mode of ['edit', 'suggest'] as const) {
          const { story, select, saved } = openPair(kind, from, to);
          story.surface.setEditingMode(mode);
          select();
          for (const key of 'New') story.surface.type(key);
          expect(await saved()).toBe(mode === 'edit' ? value : suggestion);
        }
      }
    });
  }
});

describe('neighbors and locks', () => {
  const two = `<w:p>${run('A ')}${control(prompt())}${control(prompt('Second'))}</w:p>`;

  test('a selected prompt takes the text when another prompt touches it', async () => {
    const first = open(two, 2, 11);
    first.surface.type('Ann');
    expect(await first.saved()).toBe('A [-~Type here-+Ann+][prompt:~Second]');
    const second = open(two, 11, 17);
    second.surface.type('Ann');
    expect(await second.saved()).toBe('A [prompt:~Type here][-~Second-+Ann+]');
  });

  test('a selection that reaches outside the prompt keeps the control as it was', async () => {
    const { surface, saved, decide } = open(inline(), 0, 11);
    surface.type('Ann');
    expect(await saved()).toBe('-A [prompt:~Type here]-+Ann+ Z');
    expect(await decide('rejectAllRevisions')).toBe('A [prompt:~Type here] Z');
  });

  test('a content lock still refuses text in the prompt', async () => {
    const { surface, saved } = open(inline('<w:lock w:val="contentLocked"/><w:text/>'), 6);
    surface.type('Ann');
    expect(await saved()).toBe('A [prompt:~Type here] Z');
  });
});
