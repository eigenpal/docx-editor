import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshHostFor } from '../../packages/core/src/editor/document-refresh-host.ts';
import { runCases } from './action-coverage.ts';
import { handlerWitness } from './action-handler-witness.ts';
import {
  LOAD,
  LOAD_BYTES,
  SAVE,
  fixture,
  lines,
  mount,
  observe,
} from './action-lifecycle-fixture.ts';

test('a bypassed lifecycle handler earns no credit', () => {
  const { editor, close } = mount(fixture(lines(8, 'First')));
  const witness = handlerWitness('bypass');
  try {
    const events = observe(editor);
    witness.capture(events, 'change');
    witness.capture(refreshHostFor(editor), 'invalidate');
    // The refresh host keeps its dependencies, so its load calls loadBytes without load.
    const host = refreshHostFor(editor) as ReturnType<typeof refreshHostFor> & {
      load(bytes: Uint8Array): void;
    };
    host.load(fixture(lines(8, 'Second')));
    expect(() => witness.expect('load', [LOAD, LOAD_BYTES])).toThrow(/bypass load/);
    host.load(fixture(lines(8, 'Third')));
    witness.expect('load', [LOAD_BYTES]);
    expect(() => witness.proof(LOAD)).toThrow(/No verified step/);
    // Saving the surface directly runs the serializer without the save handler.
    const surface = editor.surface!;
    witness.capture(surface, 'hostElement');
    witness.capture(surface, 'saveSteps');
    const steps = surface.saveSteps();
    while (!steps.next().done);
    expect(() => witness.expect('save', [SAVE])).toThrow(/bypass save/);
    expect(() => witness.proof(SAVE)).toThrow(/No verified step/);
    // The coverage run gives the bypass frames no credit for load or save.
    const frames = witness.proof(LOAD_BYTES);
    const dir = mkdtempSync(join(tmpdir(), 'lifecycle-run-'));
    try {
      const { results, missing } = runCases(dir, ['reads'], (_, output) =>
        writeFileSync(
          join(output, 'results'),
          JSON.stringify({ action: 'claimed', routes: [LOAD_BYTES, LOAD, SAVE], frames })
        )
      );
      expect([...results.get('reads')!.get('claimed')!]).toEqual([LOAD_BYTES]);
      expect(missing).toEqual(
        [LOAD, SAVE].map(
          (route) =>
            'No frame for ' +
            route +
            ' in reads check claimed. Pass editorFrames() from a spy reached by this handler to checked().'
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    witness.done();
  } finally {
    witness.restore();
    close();
  }
});
