// Synthetic w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) and w:t (CT_Text,
// §17.3.3.31) fixtures. These expectations never consult either reader.
export type Edit =
  | readonly ['type', paragraph: number, offset: number, text: string]
  | readonly ['join', paragraph: number]
  | readonly ['erase' | 'split', paragraph: number, offset: number];

export interface Scenario {
  readonly name: string;
  readonly seed: string[];
  // Both writers start offline. Every action makes a separate undo step.
  readonly alice: Edit[];
  readonly bob: Edit[];
  /** A one-way delivery before either writer finishes their command list. */
  readonly delivery?: {
    readonly to?: 'alice' | 'bob';
    readonly aliceSteps: number;
    readonly bobSteps: number;
    readonly received: string[];
  };
  readonly joined: string[];
  readonly undone: string[];
  /** Only the order of truly concurrent inserts can depend on the author IDs. */
  readonly bobFirst?: { joined: string[]; undone: string[] };
}

function permutations(ids: number[]): number[][] {
  return ids.length
    ? ids.flatMap((id) =>
        permutations(ids.filter((other) => id !== other)).map((tail) => [id, ...tail])
      )
    : [[]];
}

export const orders = [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
];

// Each editor replay names its governing placement rule. Keep issue numbers in
// the failure records: a single issue can mask failures of several requirements.
type Pair = Scenario & { readonly requirement: `PB-${string}` };

export const scenarios: Pair[] = [
  {
    requirement: 'PB-27',
    name: 'empty source',
    seed: ['Second', '', 'Third'],
    alice: [['type', 1, 0, 'X']],
    bob: [['join', 1]],
    joined: ['SecondX', 'Third'],
    undone: ['Second', 'X', 'Third'],
  },
  {
    requirement: 'PB-27',
    name: 'empty destination',
    seed: ['', 'DEF'],
    alice: [['type', 0, 0, 'Xa']],
    bob: [['join', 1]],
    joined: ['XaDEF'],
    undone: ['Xa', 'DEF'],
  },
  {
    requirement: 'PB-28',
    name: 'offline prefix',
    seed: ['', '', 'DEF'],
    alice: [
      ['type', 0, 0, 'Xa'],
      ['type', 0, 0, '!'],
      ['type', 1, 0, 'Y'],
    ],
    bob: [
      ['join', 1],
      ['join', 1],
    ],
    joined: ['!XaYDEF'],
    undone: ['!XaY', 'DEF'],
  },
  {
    requirement: 'PB-27',
    name: 'edited suffix',
    seed: ['P', '', 'DEF'],
    alice: [['type', 1, 0, 'X']],
    bob: [
      ['join', 2],
      ['type', 1, 3, '!'],
      ['join', 1],
    ],
    joined: ['PXDEF!'],
    undone: ['P', 'XDEF!'],
  },
  {
    requirement: 'PB-29',
    name: 'last neighbor deleted',
    seed: ['P', 'AB', '', 'C'],
    alice: [['type', 2, 0, 'X']],
    bob: [
      ['join', 2],
      ['erase', 1, 2],
      ['join', 1],
    ],
    joined: ['PAX', 'C'],
    undone: ['P', 'AX', 'C'],
  },
  {
    requirement: 'PB-29',
    name: 'observed deletion',
    seed: ['A', 'X'],
    alice: [],
    bob: [
      ['erase', 1, 1],
      ['join', 1],
    ],
    joined: ['A'],
    undone: ['A', ''],
  },
  {
    requirement: 'PB-06',
    name: 'identical joins',
    seed: ['A', 'B', 'D'],
    alice: [['join', 1]],
    bob: [['join', 1]],
    joined: ['AB', 'D'],
    undone: ['AB', 'D'],
  },
  {
    requirement: 'PB-30',
    name: 'split across a hidden break',
    seed: ['AB', '', 'C'],
    alice: [['type', 1, 0, 'X']],
    bob: [
      ['join', 1],
      ['split', 0, 1],
    ],
    joined: ['A', 'BX', 'C'],
    undone: ['ABX', 'C'],
  },
  {
    requirement: 'PB-28',
    name: 'equal text on both sides',
    seed: ['A', '', '', 'D'],
    alice: [
      ['type', 1, 0, 'XX'],
      ['type', 2, 0, 'XX'],
    ],
    bob: [
      ['join', 2],
      ['join', 1],
    ],
    joined: ['AXXXX', 'D'],
    undone: ['A', 'XXXX', 'D'],
  },
];

// A break has a stable number in the input. Deleting any subset leaves the others
// in order. Resolve current command offsets independently of both implementations.
for (const plan of permutations([1, 2, 3, 4])) {
  const active = [0, 1, 2, 3, 4];
  const joined = ['P', 'X', 'Y', 'Z', 'D'];
  const bob: Edit[] = [];
  let undone: string[] = [];
  for (const id of plan) {
    const index = active.indexOf(id);
    undone = [...joined];
    bob.push(['join', index]);
    joined[index - 1] += joined[index]!;
    joined.splice(index, 1);
    active.splice(index, 1);
  }
  scenarios.push({
    requirement: 'PB-28',
    name: 'break order ' + plan.join(''),
    seed: ['P', '', '', '', 'D'],
    alice: [
      ['type', 1, 0, 'X'],
      ['type', 2, 0, 'Y'],
      ['type', 3, 0, 'Z'],
    ],
    bob,
    joined,
    undone,
  });
}

// Number the three breaks between four populated w:p elements (CT_P,
// ECMA-376 Part 1 §17.3.1.22). Each author sees only their own joins.
// Undo restores Bob's last break at its original gap. No join deletes
// the w:t content (CT_Text, §17.3.3.31) on either side.
function localJoins(breaks: number[]): Edit[] {
  const remaining = [0, 1, 2, 3];
  return breaks.map((id) => {
    const at = remaining.indexOf(id);
    remaining.splice(at, 1);
    return ['join', at];
  });
}
for (const plan of permutations([1, 2, 3])) {
  for (const cut of [1, 2]) {
    const seed = ['One ', 'two ', 'three ', 'four'];
    const alice = plan.slice(0, cut);
    const bob = plan.slice(cut);
    const last = bob.at(-1)!;
    scenarios.push({
      requirement: 'PB-28',
      name: 'adjacent joins/A' + alice.join('') + '/B' + bob.join(''),
      seed,
      alice: localJoins(alice),
      bob: localJoins(bob),
      joined: [seed.join('')],
      undone: [seed.slice(0, last).join(''), seed.slice(last).join('')],
    });
  }
}

// Generate each schedule once. Only the transport and client IDs vary between
// trials. The visible text at first delivery is a prerequisite for the next edit.
export const partial: Pair[] = [];
for (const start of ['', 'A']) {
  for (const append of [false, true]) {
    const tail = (last: string) => (append ? [last + 'DE'] : [last, 'DE']);
    for (const step of ['split before', 'split inside', 'move', 'join again']) {
      const move = step === 'move';
      const another = step === 'join again';
      const index = move ? 1 : 0;
      const seed = [start, '', 'DE'];
      if (move) seed.unshift('P');
      if (another) seed.splice(2, 0, '');
      for (const extra of ['', '3']) {
        const alice: Edit[] = [['type', index, start.length, '12']];
        if (extra) alice.push(['type', index, start.length + 2, extra]);
        alice.push(['type', index + 1, 0, 'x']);
        if (another) alice.push(['type', 2, 0, 'y']);
        const bob: Edit[] = [['join', index + 1]];
        if (append && !another) bob.push(['join', index + 1]);
        const received = another ? [start + '12', '', 'DE'] : tail(start + '12');
        if (move) received.unshift('P');
        const delivery = { aliceSteps: 1, bobSteps: bob.length, received };
        const full = start + '12' + extra + 'x';
        let joined: string[];
        let undone: string[];
        if (move) {
          bob.push(['join', 1]);
          joined = tail('P' + full);
          undone = ['P', ...tail(full)];
        } else if (another) {
          bob.push(['join', 1]);
          if (append) bob.push(['join', 1]);
          joined = tail(full + 'y');
          undone = append ? [full + 'y', 'DE'] : [full, 'y', 'DE'];
        } else {
          const offset = start.length + Number(step === 'split inside');
          bob.push(['split', 0, offset]);
          joined = [full.slice(0, offset), ...tail(full.slice(offset))];
          undone = tail(full);
        }
        const name = [step, start || 'empty', append ? 'suffix' : 'separate', extra + 'x'].join(
          '/'
        );
        const requirement = move || another ? 'PB-31' : step === 'split inside' ? 'PB-03' : 'PB-30';
        partial.push({ requirement, name, seed, alice, bob, delivery, joined, undone });
      }
    }
  }
}

// Bob inserts ! after A once he sees the right-hand digits. Alice's x also
// follows A. Their tie depends on the IDs. Both must always precede the digits.
for (const split of [false, true]) {
  const expectText = (prefix: string) => ({
    joined: split ? [prefix + '1', '2', 'D'] : [prefix + '12D'],
    undone: [prefix + '12', 'D'],
  });
  partial.push({
    requirement: 'PB-32',
    name: split ? 'right first/split' : 'right first/join',
    seed: ['A', '', 'D'],
    alice: [
      ['type', 1, 0, '12'],
      ['type', 0, 1, 'x'],
    ],
    bob: [['join', 1], ['type', 0, 1, '!'], split ? ['split', 0, 3] : ['join', 1]],
    delivery: { aliceSteps: 1, bobSteps: 1, received: ['A12', 'D'] },
    ...expectText('Ax!'),
    bobFirst: expectText('A!x'),
  });
}

// Receive the first or the second empty paragraph before a split. The position
// of the missed text depends on which paragraph is still unseen.
for (const first of [1, 2]) {
  for (const edit of [false, true]) {
    const right = edit ? '!2xy' : '2xy';
    const value = (i: number) => (i === 1 ? 'x' : 'y');
    const bob: Edit[] = [
      ['join', 1],
      ['join', 1],
    ];
    if (edit) bob.push(['type', 0, 2, '!']);
    bob.push(['split', 0, 2]);
    partial.push({
      requirement: 'PB-30',
      name: 'two breaks/' + value(first) + (edit ? '/edit' : '/split'),
      seed: ['A', '', '', 'D'],
      alice: [
        ['type', 0, 1, '12'],
        ['type', first, 0, value(first)],
        ['type', 3 - first, 0, value(3 - first)],
      ],
      bob,
      delivery: { aliceSteps: 2, bobSteps: 2, received: ['A12' + value(first), 'D'] },
      joined: ['A1', right, 'D'],
      undone: ['A1' + right, 'D'],
    });
  }
}

// Bob has received both original inserts. The next update continues the
// left-hand text after 2. A structural change must preserve that origin.
for (const split of [false, true]) {
  partial.push({
    requirement: 'PB-31',
    name: split ? 'continue left/split' : 'continue left/join',
    seed: ['A', '', 'DE'],
    alice: [
      ['type', 0, 1, '12'],
      ['type', 1, 0, 'xy'],
      ['type', 0, 3, '3'],
    ],
    bob: [['join', 1], split ? ['split', 0, 4] : ['join', 1]],
    delivery: { aliceSteps: 2, bobSteps: 1, received: ['A12xy', 'DE'] },
    joined: split ? ['A123x', 'y', 'DE'] : ['A123xyDE'],
    undone: ['A123xy', 'DE'],
  });
}

// The first letter of an earlier joined paragraph can arrive between two
// Backspaces. That paragraph still owns its later letters. The next join must
// not treat that first letter as the end of the paragraph.
for (const start of ['A', '']) {
  for (const [label, plan, index] of [
    ['direct', [1, 2], 1],
    ['previous sibling', [1, 2, 3], 2],
    ['nested', [2, 1, 3], 2],
  ] as const) {
    const active = [0, ...plan].sort((a, b) => a - b);
    const bob: Edit[] = [];
    for (const id of plan) {
      const current = active.indexOf(id);
      bob.push(['join', current]);
      active.splice(current, 1);
    }
    const prefix = start + (index === 2 ? 'U' : '');
    const alice: Edit[] = [
      ['type', index, 0, 'X'],
      ['type', index, 1, 'Y'],
      ['type', index + 1, 0, 'Z'],
    ];
    if (index === 2) alice.push(['type', 1, 0, 'U']);
    partial.push({
      requirement: 'PB-31',
      name: 'between joins/' + label + '/' + (start || 'empty'),
      seed: [start, ...plan.map(() => ''), 'D'],
      alice,
      bob,
      delivery: { aliceSteps: 1, bobSteps: plan.length - 1, received: [start + 'X', '', 'D'] },
      joined: [prefix + 'XYZ', 'D'],
      undone: [prefix + 'XY', 'Z', 'D'],
    });
  }
}

// A later Backspace leaves the survivor in place. Its earlier joins share
// one boundary even if one of the removed paragraphs is still empty.
for (const start of ['A', '']) {
  for (const later of [false, true]) {
    const alice: Edit[] = [
      ['type', 0, start.length, '1'],
      ['type', 2, 0, '2'],
    ];
    if (later) alice.push(['type', 1, 0, 'X'], ['type', 3, 0, 'Z']);
    partial.push({
      requirement: 'PB-02',
      name: 'visible digits/' + (start || 'empty') + (later ? '/delayed' : '/received'),
      seed: [start, '', '', ''],
      alice,
      bob: [
        ['join', 1],
        ['join', 1],
        ['join', 1],
      ],
      delivery: { aliceSteps: 2, bobSteps: 2, received: [start + '12', ''] },
      joined: [start + (later ? '1X2Z' : '12')],
      undone: later ? [start + '1X2', 'Z'] : [start + '12', ''],
    });
  }
}

// Bob's undo must not add another paragraph at the break Alice just restored.
for (const [label, left, right] of [
  ['', 'A', 'B'],
  ['/empty left', '', 'B'],
  ['/empty right', 'A', ''],
  ['/both empty', '', ''],
] as const) {
  partial.push({
    requirement: 'PB-05',
    name: 'restore the joined break' + label,
    seed: [left, right],
    alice: [['split', 0, left.length]],
    bob: [['join', 1]],
    delivery: { to: 'alice', aliceSteps: 0, bobSteps: 1, received: [left + right] },
    joined: [left, right],
    undone: [left, right],
  });
}

// Controls for the separate case where both sides have text at the join.
// The first two cases have identical visible text when Bob presses Backspace.
// Only the origin of the characters differs.
export const populated: Pair[] = [
  {
    requirement: 'PB-01',
    name: 'populated/original',
    seed: ['A0', 'X', 'D'],
    alice: [
      ['type', 0, 2, '9'],
      ['type', 1, 1, '!'],
    ],
    bob: [['join', 1]],
    joined: ['A09X!', 'D'],
    undone: ['A09', 'X!', 'D'],
  },
  {
    requirement: 'PB-01',
    name: 'populated/received',
    seed: ['A', '', 'D'],
    alice: [
      ['type', 0, 1, '0'],
      ['type', 1, 0, 'X'],
      ['type', 0, 2, '9'],
      ['type', 1, 1, '!'],
    ],
    bob: [['join', 1]],
    delivery: { aliceSteps: 2, bobSteps: 0, received: ['A0', 'X', 'D'] },
    joined: ['A09X!', 'D'],
    undone: ['A09', 'X!', 'D'],
  },
];

export type Result = Partial<Record<'received' | 'joined' | 'undone' | 'redone', string[]>>;

// Keep the released tie order in compatibility tests. A different format can
// choose either whole outcome, but cannot mix them across delivery or history.
export function permittedResults(s: Scenario): Result[] {
  return (s.bobFirst ? [s, s.bobFirst] : [s]).map((outcome) => ({
    ...(s.delivery ? { received: s.delivery.received } : {}),
    joined: outcome.joined,
    undone: outcome.undone,
    redone: outcome.joined,
  }));
}

export function expectedResult(s: Scenario, ids: { alice: number; bob: number }): Result {
  const choices = permittedResults(s);
  return choices[ids.bob < ids.alice && s.bobFirst ? 1 : 0]!;
}

type Apply = (edit: Edit) => void;

/** The model reads its recipient synchronously. */
export function play(
  s: Scenario,
  alice: Apply,
  bob: Apply,
  deliver: (to: 'alice' | 'bob') => string[]
): { ready: boolean; result: Result } {
  const { to, resume } = playUntilDelivery(s, alice, bob);
  return resume(to && deliver(to));
}

/** Keep one command schedule. Let the editor reopen the recipient before either side edits again. */
export function playUntilDelivery(s: Scenario, alice: Apply, bob: Apply) {
  const d = s.delivery;
  if (d) {
    for (const edit of s.alice.slice(0, d.aliceSteps)) alice(edit);
    for (const edit of s.bob.slice(0, d.bobSteps)) bob(edit);
  }
  function resume(received: string[] | undefined) {
    const result: Result = {};
    if (d) {
      if (!received) throw new Error('Missing delivery result');
      result.received = received;
      if (
        received.length !== d.received.length ||
        received.some((text, i) => text !== d.received[i])
      )
        return { ready: false, result };
    }
    for (const action of s.alice.slice(d?.aliceSteps ?? 0)) alice(action);
    for (const action of s.bob.slice(d?.bobSteps ?? 0)) bob(action);
    return { ready: true, result };
  }
  return { to: d && (d.to ?? 'bob'), resume };
}
