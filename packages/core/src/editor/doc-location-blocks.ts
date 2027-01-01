// Both text commands and content control commands resolve the same DocLocation path.
import {
  contentControlContentChildren,
  isContentControl,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/index.ts';
import { tableContentChildren } from '../store/package/content-control-nodes.ts';
import {
  blockStoryContainerChildren,
  MAX_STORY_SDT_NESTING,
} from '../store/package/story-blocks.ts';
import { isTableWrapper } from '../store/store/revision-table-children.ts';

// A block control has a path level of its own. Block w:customXml
// (CT_CustomXmlBlock, §17.5.1.6) contributes its contents in place.
function appendBlocks(children: readonly OoxmlNode[], blocks: OoxmlElement[], depth = 0): boolean {
  for (const child of children) {
    if (child.kind === 'paragraph' || child.kind === 'table' || isContentControl(child)) {
      blocks.push(child);
      continue;
    }
    const nested = blockStoryContainerChildren(child);
    if (nested && (depth >= MAX_STORY_SDT_NESTING || !appendBlocks(nested, blocks, depth + 1))) {
      return false;
    }
  }
  return true;
}

export function directFlowBlocks(children: readonly OoxmlNode[]): OoxmlElement[] {
  const blocks: OoxmlElement[] = [];
  return appendBlocks(children, blocks) ? blocks : [];
}

// A table path counts cell blocks in reading order. An unexpanded group at
// the nesting limit makes later positions uncertain. Never shift the edit.
export function nestedBlocks(node: OoxmlElement): OoxmlElement[] {
  if (isContentControl(node)) return directFlowBlocks(contentControlContentChildren(node));
  if (node.kind !== 'table') return [];
  const blocks: OoxmlElement[] = [];
  for (const row of tableContentChildren(node.children)) {
    if (row.kind !== 'tableRow') {
      if (isTableWrapper(row)) return [];
      continue;
    }
    for (const cell of tableContentChildren(row.children)) {
      if (cell.kind === 'tableCell') {
        if (!appendBlocks(cell.children, blocks)) return [];
      } else if (isTableWrapper(cell)) return [];
    }
  }
  return blocks;
}
