// Reply order: a comment's replies list in comments part order (ECMA-376 §17.13.4.6,
// `CT_Comments`), whether a thread entry or a shared range links each one to its parent.

import { describe, expect, test } from 'bun:test';
import { REL_TYPES, richDocx } from './support/furniture.ts';
import { comment, commentsOf, commentsPart } from './support/review-comments.ts';
import { handleAt, handlesAt, open, roots, textAt } from './support/protocol.ts';
import type { AutomationHandle, AutomationHost } from '../protocol.ts';

/** Comment 1 and comment 2 on the same words, with no thread part: 2 replies to 1 by range. */
function coincidentReply(): AutomationHost {
  return open(
    richDocx({
      body:
        `<w:p><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>` +
        `<w:r><w:t>same words</w:t></w:r><w:commentRangeEnd w:id="2"/>` +
        `<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>` +
        `<w:r><w:commentReference w:id="2"/></w:r></w:p>`,
      rels: [{ id: 'rId5', type: REL_TYPES.comments, target: 'comments.xml' }],
      parts: [
        commentsPart(
          comment('1', 'Ada', '11111111', 'the remark') +
            comment('2', 'Grace', '22222222', 'old reply')
        ),
      ],
    })
  );
}

function replyTexts(host: AutomationHost, root: AutomationHandle): string[] {
  const replies = handlesAt(
    host.execute({ operations: [{ op: 'getCommentReplies', comment: root }] }),
    0
  );
  return replies.map((reply) =>
    textAt(host.execute({ operations: [{ op: 'getCommentText', comment: reply }] }), 0)
  );
}

describe('reply order', () => {
  test('a new reply lists after a reply that only a shared range links', () => {
    const host = coincidentReply();
    const { body } = roots(host);
    const [root] = commentsOf(host, body) as [AutomationHandle];
    expect(replyTexts(host, root)).toEqual(['old reply']);
    // The new reply gets a thread entry; the old reply still has none.
    const added = host.execute({
      operations: [{ op: 'replyToComment', comment: root, text: 'new reply', author: 'Linus' }],
    });
    expect(added.ok).toBe(true);
    handleAt(added, 0);
    expect(replyTexts(host, root)).toEqual(['old reply', 'new reply']);
  });
});
