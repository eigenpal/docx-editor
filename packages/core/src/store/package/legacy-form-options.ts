// Literal options of w:ffData (CT_FFData, ECMA-376 Part 1 §17.16.17).
// Read only direct children of the begin marker. Never resolve references
// to macros, external content, or glossary entries while filling a form.
import { fldCharType } from './field-nodes.ts';
import { settingsAttributeValue as attr, settingsChildNamed as child } from './settings-onoff.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

function literal(data: OoxmlElement, key: 'helpText' | 'statusText'): string | undefined {
  const node = child(data, key);
  // w:helpText (CT_FFHelpText, §17.16.21) and w:statusText
  // (CT_FFStatusText, §17.16.31) default to text (ST_InfoTextType,
  // §17.18.43). An autoText value names another entry.
  if (!node || (attr(node, 'type') ?? 'text') !== 'text') return;
  const value = attr(node, 'val');
  // ST_FFHelpTextVal (§17.18.25) and ST_FFStatusTextVal (§17.18.27)
  // count characters, including those outside the basic multilingual plane.
  const limit = key === 'helpText' ? 256 : 140;
  if (!value || value.length > limit * 2 || Array.from(value).length > limit) return;
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim() || undefined;
}

export function legacyFormOptions(begin: OoxmlNode | undefined) {
  if (
    !begin ||
    begin.kind === 'textValue' ||
    fldCharType(begin) !== 'begin' ||
    begin.children.length > 256
  )
    return;
  const data = child(begin, 'ffData');
  if (!data || data.children.length > 256) return;
  // w:calcOnExit (CT_OnOff, §17.16.6) is off when omitted.
  const calc = child(data, 'calcOnExit');
  return {
    recalculate: !!calc && ['true', '1', 'on'].includes(attr(calc, 'val') ?? '1'),
    help: literal(data, 'helpText'),
    status: literal(data, 'statusText'),
  };
}
