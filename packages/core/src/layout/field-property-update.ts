// Read-only sources for an explicit result update. ECMA-376 Part 1, AUTHOR §17.16.5.4,
// COMMENTS §17.16.5.9, KEYWORDS §17.16.5.30, LASTSAVEDBY §17.16.5.31,
// SUBJECT §17.16.5.60, TITLE §17.16.5.66, REVNUM §17.16.5.52, EDITTIME §17.16.5.16,
// NUMCHARS §17.16.5.41, NUMWORDS §17.16.5.43, DOCPROPERTY §17.16.5.14,
// DOCVARIABLE §17.16.5.15. Never interpret a field argument as a metadata write.
import { MAX_FIELD_INSTRUCTION_CHARS } from '../store/package/field-nodes.ts';
import { storedDate, type documentFieldData } from './field-document-data.ts';
import { parseDateFieldInstruction, formatDateInLanguage } from './field-date.ts';
import { formattedValue, valueFormat } from './field-value-format.ts';

type Data = ReturnType<typeof documentFieldData>;
const direct = new Map([
  ['TITLE', 'TITLE'],
  ['AUTHOR', 'AUTHOR'],
  ['SUBJECT', 'SUBJECT'],
  ['COMMENTS', 'COMMENTS'],
  ['KEYWORDS', 'KEYWORDS'],
  ['LASTSAVEDBY', 'LASTSAVEDBY'],
  ['REVNUM', 'REVISIONNUMBER'],
  ['EDITTIME', 'TOTALEDITINGTIME'],
  ['NUMCHARS', 'CHARACTERS'],
  ['NUMWORDS', 'WORDS'],
  ['CREATEDATE', 'CREATETIME'],
  ['SAVEDATE', 'LASTSAVEDTIME'],
  ['PRINTDATE', 'LASTPRINTED'],
  ['DATE', 'DATE'],
  ['TIME', 'TIME'],
]);
const moments = new Map([
  ['CREATETIME', 'CREATED'],
  ['LASTSAVEDTIME', 'MODIFIED'],
  ['LASTPRINTED', 'LASTPRINTED'],
]);
export const PROPERTY_INSTRUCTION =
  /^\s*(?:TITLE|AUTHOR|SUBJECT|COMMENTS|KEYWORDS|LASTSAVEDBY|REVNUM|EDITTIME|NUMCHARS|NUMWORDS|CREATEDATE|SAVEDATE|PRINTDATE|DATE|TIME|DOCPROPERTY|DOCVARIABLE)(?=\s|$)/i;
type Read = (data: Data, now: Date | undefined, language: string) => string | null;

function property(data: Data, name: string): string | null | undefined {
  const { props, extra } = data;
  switch (name) {
    case 'TITLE':
      return props.title;
    case 'AUTHOR':
      return props.creator;
    case 'SUBJECT':
      return props.subject;
    case 'COMMENTS':
      return props.description;
    case 'KEYWORDS':
      return props.keywords;
    case 'LASTSAVEDBY':
      return props.lastModifiedBy;
    case 'MANAGER':
      return props.manager;
    case 'COMPANY':
      return props.company;
    case 'REVISIONNUMBER':
      return extra.get('REVISION');
    case 'TOTALEDITINGTIME':
      return extra.get('TOTALTIME');
    case 'CATEGORY':
      return extra.get(name);
    case 'WORDS':
    case 'CHARACTERS':
    case 'CHARACTERSWITHSPACES':
    case 'LINES':
    case 'PARAGRAPHS':
    case 'PAGES':
      return data.statistic?.(name) ?? extra.get(name);
    default:
      return data.custom.get(name);
  }
}

// DATE §17.16.5.13 and TIME §17.16.5.65 share a single host moment per action.
// CREATEDATE §17.16.5.11, SAVEDATE §17.16.5.53 and PRINTDATE §17.16.5.47
// come from the file. Default pictures (§17.16.4.1) are unambiguous and numeric.
export function parsePropertyUpdate(code: string): Read | null {
  if (code.length > MAX_FIELD_INSTRUCTION_CHARS || !PROPERTY_INSTRUCTION.test(code)) return null;
  const raw = code.trim();
  const keyword = raw.split(/\s/, 1)[0]!.toUpperCase();
  let suffix = raw.slice(keyword.length).trim();
  let name = direct.get(keyword);
  const variable = keyword === 'DOCVARIABLE';
  if (variable || keyword === 'DOCPROPERTY') {
    const arg = /^(?:"([^"\\]{1,256})"|([^\s"\\]{1,256}))(?=\s|$)/.exec(suffix);
    if (!arg) return null;
    name = (arg[1] ?? arg[2]!).toUpperCase();
    suffix = suffix.slice(arg[0].length).trim();
  }
  if (!name) return null;
  const source = moments.get(name);
  const clock = keyword === 'DATE' || keyword === 'TIME';
  if (!variable && (clock || source || suffix.startsWith('\\@'))) {
    const picture = parseDateFieldInstruction((keyword === 'TIME' ? 'TIME ' : 'DATE ') + suffix);
    if (!picture) return null;
    return (data, now, language) => {
      const rawValue = source ? data.extra.get(source) : data.custom.get(name);
      const date = clock ? now : rawValue ? storedDate(rawValue) : null;
      return date ? formatDateInLanguage(picture, date, language) : null;
    };
  }
  const format = valueFormat(suffix);
  if (!format) return null;
  return (data) => {
    const value = variable ? data.vars.get(name) : property(data, name);
    return value == null ? null : formattedValue(value, format);
  };
}
