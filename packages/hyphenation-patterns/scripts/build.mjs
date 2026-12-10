// Build `dist/`: one ES module and one declaration file for each language of `vendor/sources.json`.
import { writePatternModules } from '../../../scripts/hyphenation/pattern-build.mjs';

const modules = writePatternModules();
console.log(`hyphenation-patterns: wrote ${modules.map((name) => `dist/${name}.js`).join(', ')}`);
