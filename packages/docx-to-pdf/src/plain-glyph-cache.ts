/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { ShapedRun } from '@docx-editor.dev/core/layout';
import { number as n, type Work } from './context.ts';
import type { EmbeddedFace } from './fonts.ts';
import { createGlyphBatch, sameGlyphSteps, type GlyphSteps } from './glyph-batch.ts';
import { composedPairOr } from './sound-mark-text.ts';

// Bound both the number of words and the length of their saved PDF commands.
const MAX_PLANS = 4096;
const MAX_GLYPHS = 128;
const MAX_COMMAND_CHARS = 2_000_000;

interface Plan {
  face: EmbeddedFace;
  size: number;
  scale: number;
  horizontal: number;
  paintedScale: number;
  prefix: string;
  offsets: number[];
  codes: string[];
  command?: { x: number; steps: GlyphSteps; show: string };
}

// ECMA-376 Part 1 §17.3.3.31 w:t (CT_Text), §17.3.2.26 w:rFonts (CT_Fonts)
// and §17.3.2.38 w:sz (CT_HpsMeasure). Codes belong to one PDF font subset.
// At a new x coordinate, check the exact rounded positions before reusing a command.
// The caller still registers the face on each page and supplies the color and baseline.
export class PlainGlyphCache {
  private plans = new WeakMap<ShapedRun, Plan | null>();
  private entries = 0;
  private characters = 0;

  constructor(private readonly work: Work) {}

  private store(run: ShapedRun, previous: Plan | undefined, next: Plan | null): void {
    if (previous) {
      // Replacing a size or face keeps the same slot and releases the old command.
      this.characters -= previous.command?.show.length ?? 0;
    } else {
      if (this.entries >= MAX_PLANS || this.characters >= MAX_COMMAND_CHARS) {
        this.plans = new WeakMap();
        this.entries = this.characters = 0;
      }
      this.entries++;
    }
    this.plans.set(run, next);
  }

  paint(
    run: ShapedRun,
    face: EmbeddedFace,
    size: number,
    scale: number,
    horizontal: number,
    paintedScale: number,
    x: number,
    baseline: number
  ): string | undefined {
    const count = run.glyphs.length;
    if (count < 2 || count > MAX_GLYPHS || run.clusters.length !== count) return;
    let plan = this.plans.get(run);
    if (plan === null) return;
    if (
      !plan ||
      plan.face !== face ||
      plan.size !== size ||
      plan.scale !== scale ||
      plan.horizontal !== horizontal ||
      plan.paintedScale !== paintedScale
    ) {
      if (
        !Object.isFrozen(run) ||
        !Object.isFrozen(run.glyphs) ||
        !Object.isFrozen(run.clusters) ||
        (run.exactAdvancesX && !Object.isFrozen(run.exactAdvancesX))
      )
        return;
      const advances = run.exactAdvancesX?.length === count ? run.exactAdvancesX : undefined;
      const offsets: number[] = [];
      let pen = 0;
      for (let i = 0; i < count; i++) {
        const g = run.glyphs[i]!;
        const c = run.clusters[i]!;
        if (
          !Object.isFrozen(g) ||
          !Object.isFrozen(c) ||
          c.glyphStart !== i ||
          c.glyphEnd !== i + 1 ||
          (g.drawScale ?? 1) !== 1 ||
          g.originY + g.offsetY !== 0
        ) {
          this.store(run, plan, null);
          return;
        }
        offsets.push(((advances ? pen : g.originX) + g.offsetX) * scale * horizontal);
        if (advances) pen += advances[i]!;
      }
      // Check the budget before adding any codes to the embedded font subset.
      this.work.tick(count);
      const codes = run.clusters.map((c, i) =>
        face.encode(run.glyphs[i]!.id, composedPairOr(run.text.slice(c.textStart, c.textEnd)))
      );
      const prefix = `/${face.name} ${n(size)} Tf\n`;
      const next = {
        face,
        size,
        scale,
        horizontal,
        paintedScale,
        prefix,
        codes,
        offsets,
      };
      this.store(run, plan, next);
      plan = next;
    } else {
      this.work.tick(count);
    }
    const known = plan.command;
    if (
      known &&
      (known.x === x || sameGlyphSteps(known.steps, plan.offsets, x, size * paintedScale))
    ) {
      const matrix = `${n(paintedScale)} 0 0 1 ${n(x + plan.offsets[0]!)} ${n(baseline)}`;
      return plan.prefix + matrix + ' Tm ' + known.show;
    }
    const out: string[] = [];
    const steps: GlyphSteps = { advances: [], adjustments: [] };
    const batch = createGlyphBatch(out, paintedScale, steps);
    for (let i = 0; i < count; i++)
      batch.add(face, size, x + plan.offsets[i]!, baseline, plan.codes[i]!);
    const show = batch.flush();
    if (out.length === 1 && show) {
      const length = this.characters + show.length - (known?.show.length ?? 0);
      if (length <= MAX_COMMAND_CHARS) {
        plan.command = { x, steps, show };
        this.characters = length;
      }
    }
    return plan.prefix + out.join('\n');
  }
}
