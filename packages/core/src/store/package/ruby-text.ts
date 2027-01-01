// A phonetic guide is one opaque run child. Its runs belong to two independent
// strings, never to the editable runs of the enclosing paragraph.
import { WML_NAMESPACE_URI as W, type OoxmlElement, type OoxmlNode } from './ooxml-tree.ts';
import { settingsChildNamed as child, settingsOnOff } from './settings-onoff.ts';

/** w:ruby (CT_Ruby, ECMA-376 Part 1 §17.3.3.25). */
export function isRubyElement(
  node: OoxmlNode
): node is OoxmlElement & { readonly kind: 'generic'; readonly localName: 'ruby' } {
  return node.kind === 'generic' && node.localName === 'ruby' && node.namespaceUri === W;
}

interface RubyRun {
  readonly text: string;
  readonly properties: OoxmlElement | null;
}

// w:rt and w:rubyBase (CT_RubyContent, §§17.3.3.24, 17.3.3.27).
// Read direct w:r/w:t children only (CT_R, §17.3.2.25, CT_Text,
// §17.3.3.31). Descendant text could include deleted or hidden content,
// another guide, or a field result with no preceding instruction here.
function rubyRuns(root: OoxmlElement | null): readonly RubyRun[] {
  if (!root || root.children.length > 512) return [];
  const runs: RubyRun[] = [];
  let remaining = 4096;
  let length = 0;
  for (const run of root.children) {
    if (run.kind === 'textValue' || run.namespaceUri !== W || run.localName !== 'r') continue;
    remaining -= run.children.length;
    if (remaining < 0 || runs.length >= 128) return [];
    const properties = child(run, 'rPr');
    if (properties) {
      remaining -= properties.children.length;
      if (remaining < 0) return [];
      // Only w:vanish hides the run in page view. w:specVanish is for
      // paragraph marks and w:webHidden is for web view (CT_OnOff,
      // §§17.3.2.41, 17.3.2.36, 17.3.2.44).
      if (settingsOnOff(properties, 'vanish')) continue;
    }
    let text = '';
    for (const item of run.children) {
      if (item.kind === 'textValue' || item.namespaceUri !== W) continue;
      if (item.localName === 'fldChar' || item.localName === 'instrText') return [];
      if (item.localName !== 't') continue;
      remaining -= item.children.length;
      if (remaining < 0) return [];
      for (const value of item.children) {
        if (value.kind !== 'textValue') continue;
        length += value.value.length;
        if (length > 4096) return [];
        text += value.value;
      }
    }
    if (text) runs.push({ text, properties });
  }
  return runs;
}

export function rubyBaseRuns(node: OoxmlElement) {
  return rubyRuns(child(node, 'rubyBase'));
}

export function rubyGuideRuns(node: OoxmlElement) {
  return rubyRuns(child(node, 'rt'));
}

export function rubyBaseText(node: OoxmlElement): string {
  return rubyBaseRuns(node)
    .map((run) => run.text)
    .join('');
}
