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
  readonly joined: string[];
  readonly undone: string[];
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

export const scenarios: Scenario[] = [
  {
    name: 'empty source',
    seed: ['Second', '', 'Third'],
    alice: [['type', 1, 0, 'X']],
    bob: [['join', 1]],
    joined: ['SecondX', 'Third'],
    undone: ['Second', 'X', 'Third'],
  },
  {
    name: 'empty destination',
    seed: ['', 'DEF'],
    alice: [['type', 0, 0, 'Xa']],
    bob: [['join', 1]],
    joined: ['XaDEF'],
    undone: ['Xa', 'DEF'],
  },
  {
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
    name: 'identical joins',
    seed: ['A', 'B', 'D'],
    alice: [['join', 1]],
    bob: [['join', 1]],
    joined: ['AB', 'D'],
    undone: ['AB', 'D'],
  },
  {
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
