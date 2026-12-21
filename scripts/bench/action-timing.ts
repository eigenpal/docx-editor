// The reference deadline applies to every visible response, including the next input.
export interface ActionSample {
  sequence: number;
  input: 'first' | 'next';
  visibleMs: number;
  pendingAtInput: boolean;
  pendingAtFrame: boolean;
}

export function visibleTiming(samples: readonly ActionSample[]) {
  if (!samples.length || samples.length % 2) throw new Error('Missing input pair');
  for (const [index, sample] of samples.entries()) {
    if (
      sample.sequence !== index + 1 ||
      sample.input !== (index % 2 ? 'next' : 'first') ||
      typeof sample.pendingAtInput !== 'boolean' ||
      typeof sample.pendingAtFrame !== 'boolean' ||
      !Number.isFinite(sample.visibleMs) ||
      sample.visibleMs < 0
    )
      throw new Error('Invalid action sample ' + (index + 1));
  }
  function summary(input: ActionSample['input']) {
    const values = samples
      .filter((sample) => sample.input === input)
      .map((sample) => sample.visibleMs)
      .sort((a, b) => a - b);
    const at = (fraction: number) => values[Math.ceil(values.length * fraction) - 1]!;
    return {
      count: values.length,
      medianMs:
        (values[Math.floor(values.length / 2)]! + values[Math.floor((values.length - 1) / 2)]!) / 2,
      p95Ms: at(0.95),
      maxMs: at(1),
    };
  }
  return {
    first: summary('first'),
    next: summary('next'),
    pendingFrames: samples.filter((sample) => sample.pendingAtFrame).length,
    overlappingInputs: samples.filter((sample) => sample.input === 'next' && sample.pendingAtInput)
      .length,
    breaches: samples
      .filter((sample) => sample.visibleMs >= 200)
      .map(({ sequence, input, visibleMs }) => ({ sequence, input, visibleMs })),
  };
}
