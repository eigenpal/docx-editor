// Both generated bookmark dialogs use two paragraphs. Report the exact
// shortcut and caller even if the test fails before it can record coverage.
import { observeCaller } from './action-evidence.ts';
import { captureProblems, recordProblem, sourceLocations } from './action-triage.ts';
import { reads } from './read-registry.ts';

export const bookmarkShortcut = 'key:edit:Ctrl+Shift+F5:onRequestBookmark';

export function observeBookmarkRequest(callers: Set<string>) {
  const site = observeCaller('query:bookmarks');
  if (site && callers.size < 4) callers.add(site);
}

export function checkDialogReads(
  adapter: 'react' | 'vue',
  observed: number,
  limit: 0 | 1,
  sites: ReadonlySet<string>,
  emit = recordProblem
) {
  if (observed <= limit) return;
  const state = limit === 0 ? 'closed' : 'open';
  const recorder = captureProblems(emit);
  const owner = reads['editor.bookmarks'].owner;
  const callers = sourceLocations([...sites]);
  recorder.add({
    kind: 'limit',
    action: limit === 0 ? 'selection with bookmark dialog closed' : bookmarkShortcut,
    size: 2,
    unit: 'paragraphs',
    read: 'query:bookmarks',
    owner,
    counter: adapter + ' ' + state + ' requests',
    observed,
    limit,
    callers,
  });
  const extension = adapter === 'react' ? 'tsx' : 'ts';
  const errors = [
    `${adapter} bookmark requests with dialog ${state} = ${observed} (limit ${limit}). See packages/core/src/${owner}.`,
    ...(callers.length ? ['Called from ' + callers.join(', ')] : []),
    `Reproduce with bun test ./packages/${adapter}/test/bookmark-dialog.test.${extension} -t 'bookmark read limits'`,
  ];
  recorder.finish(errors);
  throw new Error(errors.join('\n'));
}
