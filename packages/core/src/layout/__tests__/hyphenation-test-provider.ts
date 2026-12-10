// A hyphenation provider for engine tests. The engine holds no pattern data, so these tests use a
// small dictionary of break points in place of the patterns that `@docx-editor.dev/pro/hyphenation`
// installs. The points are the ones that the German, Danish, and Norwegian patterns give.
import type { HyphenationProvider, Hyphenator } from '../hyphenation/hyphenation-languages.ts';

const POINTS: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> = {
  de: {
    silbentrennung: [3, 6, 10],
    donaudampfschifffahrtsgesellschaftskapitän: [2, 5, 10, 16, 22, 24, 28, 35, 37, 39],
    rechtschreibung: [5, 11],
    rechtsschutzversicherung: [6, 12, 15, 17, 20],
    urinstinkt: [2],
    bundesverfassungsgerichtsentscheidung: [3, 6, 9, 12, 17, 19, 25, 28, 33],
    donaudampfschifffahrt: [2, 5, 10, 16],
    sowie: [2],
    bentrennung: [3, 7],
    trennung: [4],
    verträge: [3, 6],
  },
  da: {
    forsikringsselskab: [3, 6, 11, 14],
    arbejdsmarkedet: [2, 7, 10, 12],
  },
  no: {
    forsikringsselskap: [3, 6, 11, 14],
    arbeidsmarkedsdepartementet: [2, 7, 10, 14, 16, 19, 21, 24],
  },
};

const SET_OF_LANGUAGE: Readonly<Record<string, string>> = {
  de: 'de',
  da: 'da',
  nb: 'no',
  nn: 'no',
  no: 'no',
};

/** The number of loads that the provider has started, for tests that count them. */
export const testHyphenationLoads = { count: 0 };

export const testHyphenationProvider: HyphenationProvider = {
  patternSetOf(tag) {
    const primary = tag.split(/[-_]/, 1)[0]!.toLowerCase();
    return Object.hasOwn(SET_OF_LANGUAGE, primary) ? SET_OF_LANGUAGE[primary] : undefined;
  },
  async load(patternSet) {
    testHyphenationLoads.count += 1;
    const points = POINTS[patternSet] ?? {};
    const hyphenator: Hyphenator = {
      points: (word) => {
        const lower = word.toLowerCase();
        return Object.hasOwn(points, lower) ? points[lower]! : [];
      },
    };
    return hyphenator;
  },
};
