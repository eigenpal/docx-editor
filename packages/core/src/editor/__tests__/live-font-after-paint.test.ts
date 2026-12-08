// A publish asks for fonts after the next paint, unless the request must leave now.
//
// The request reads every font family of the document. After a format over the whole
// document, such as `w:b` (CT_OnOff, ECMA-376 Part 1, 17.3.2.1) on every run, that read held
// back the frame that shows the edit. A face that the caret uses for the first time still
// asks at once, so a family the user just picked starts to load without a frame of delay.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createLiveFontResolution, type LiveFontRequest } from '../live-font-resolution.ts';

type Face = { family: string; weight: number; style: 'normal' | 'italic' };
const microtasks = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};
const paint = () => new Promise((resolve) => setTimeout(resolve, 150));

function queueFor(faces: () => Face[]) {
  const scans: number[] = [];
  const requests: LiveFontRequest[] = [];
  let families = ['Arial'];
  const queue = createLiveFontResolution(
    () => ({
      generation: 1,
      dynamic: true,
      families: () => {
        scans.push(1);
        return families;
      },
      faces,
      defaultFamily: 'Calibri',
    }),
    async (request) => void requests.push(request)
  );
  return {
    queue,
    scans,
    requests,
    setFamilies: (next: string[]) => (families = next),
  };
}

const node = () => document.body;

test('a publish reads the families after the next paint', async () => {
  const faces: Face[] = [{ family: 'Arial', weight: 400, style: 'normal' }];
  const { queue, scans, requests, setFamilies } = queueFor(() => faces);
  queue.schedule(true);
  await microtasks();
  expect(requests).toHaveLength(1);
  const before = scans.length;
  setFamilies(['Arial', 'Georgia']);
  queue.scheduleAfterPaint(node);
  await microtasks();
  // Not in the task of the edit: the frame that shows it comes first.
  expect(scans.length).toBe(before);
  expect(requests).toHaveLength(1);
  await paint();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.families).toEqual(['Georgia']);
});

test('a caret face that no request asked for yet asks at once', async () => {
  let faces: Face[] = [{ family: 'Arial', weight: 400, style: 'normal' }];
  const { queue, requests } = queueFor(() => faces);
  queue.schedule(true);
  await microtasks();
  faces = [{ family: 'Brand Sans', weight: 400, style: 'normal' }, ...faces];
  queue.scheduleAfterPaint(node);
  await microtasks();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.families).toContain('Brand Sans');
});

test('settled sends a request that waits for a paint', async () => {
  const faces: Face[] = [{ family: 'Arial', weight: 400, style: 'normal' }];
  const { queue, requests, setFamilies } = queueFor(() => faces);
  queue.schedule(true);
  await microtasks();
  setFamilies(['Arial', 'Georgia']);
  queue.scheduleAfterPaint(node);
  await queue.settled();
  expect(requests).toHaveLength(2);
  await paint();
  // The paint finds nothing left to send.
  expect(requests).toHaveLength(2);
});
