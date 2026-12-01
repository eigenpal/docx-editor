// A `type="number"` field for one length in the chrome's measurement unit.
//
// The length stays in twips; only the field converts. A re-render writes the numeric value back
// into the field, so a field cleared to retype, or a partial number, would snap back to the last
// length. The field therefore keeps the typed text while it is edited, and reports a length only
// for text that parses. Blur shows the length again. Other attributes (`class`, `min`,
// `aria-label`, …) fall through to the input.

import {
  defineComponent,
  ref,
  watch,
  type DefineComponent,
  type InputHTMLAttributes,
  type PropType,
} from 'vue';
import { parseMeasurement, twipsToMeasurement } from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

const LengthInputImpl = defineComponent({
  name: 'DocxLengthInput',
  props: {
    /** The length in twips, or `null` for an empty field (a mixed selection). */
    twips: { type: Number as PropType<number | null>, default: null },
    unit: { type: String as PropType<MeasurementUnit>, required: true },
    /** Each typed text that is a length, in twips. Empty or partial text reports nothing. */
    onLength: { type: Function as PropType<(twips: number) => void>, required: true },
  },
  setup(props) {
    const draft = ref<string | null>(null);
    // Typed text is in the old unit, so a unit change shows the length again.
    watch(
      () => props.unit,
      () => {
        draft.value = null;
      }
    );
    return () => (
      <input
        type="number"
        value={
          draft.value ?? (props.twips === null ? '' : twipsToMeasurement(props.twips, props.unit))
        }
        onInput={(event) => {
          const text = (event.target as HTMLInputElement).value;
          draft.value = text;
          const typed = parseMeasurement(text, props.unit);
          if (typed !== null) props.onLength(typed);
        }}
        onBlur={() => {
          draft.value = null;
        }}
      />
    );
  },
});

/** The props, plus the input attributes that fall through to the `<input>`. */
type LengthInputProps = {
  readonly twips: number | null;
  readonly unit: MeasurementUnit;
  readonly onLength: (twips: number) => void;
} & Omit<InputHTMLAttributes, 'type' | 'value' | 'onInput'>;

// Typed with the fallthrough attributes, which `defineComponent` cannot express.
export const LengthInput = LengthInputImpl as unknown as DefineComponent<LengthInputProps>;
