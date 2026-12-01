// A `type="number"` field for one length in the chrome's measurement unit.
//
// The length stays in twips; only the field converts. A re-render writes the numeric value back
// into the field, so a field cleared to retype, or a partial number, would snap back to the last
// length. The field therefore keeps the typed text while it is edited, and reports a length only
// for text that parses. Blur shows the length again, and so does a `twips` value that the typed
// text does not give (a clamp, or a reset after Enter). Other attributes (`class`, `min`,
// `aria-label`, …) fall through to the input.

import {
  computed,
  defineComponent,
  ref,
  watch,
  type DefineComponent,
  type InputHTMLAttributes,
  type PropType,
} from 'vue';
import {
  measurementToTwips,
  parseMeasurement,
  twipsToMeasurement,
} from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';

/** Typed text, the length in twips that it gave the field, and the length before the edit. */
interface Draft {
  readonly text: string;
  readonly twips: number | null;
  readonly seed: number | null;
}

const MeasurementInputImpl = defineComponent({
  name: 'DocxMeasurementInput',
  props: {
    twips: { type: Number as PropType<number | null>, required: true },
    unit: { type: String as PropType<MeasurementUnit | undefined>, default: undefined },
  },
  emits: {
    lengthChange: (_twips: number) => true,
    clear: () => true,
  },
  setup(props, { emit }) {
    const rootUnit = useMeasurementUnit().unit;
    const unit = computed(() => props.unit ?? rootUnit.value);
    const draft = ref<Draft | null>(null);
    // Typed text is in the old unit, so a unit change shows the length again.
    watch(unit, () => {
      draft.value = null;
    });
    // A length that the typed text does not give replaces the text.
    watch(
      () => props.twips,
      (twips) => {
        if (draft.value !== null && draft.value.twips !== twips) draft.value = null;
      }
    );
    /** The draft while it still gives the shown length. */
    const currentDraft = (): Draft | null =>
      draft.value !== null && draft.value.twips === props.twips ? draft.value : null;
    return () => {
      // Read `draft` itself, not a computed over it: a host that keeps the same `twips` after
      // a reported length changes no computed value, and the field must render the old
      // length again rather than keep the typed text.
      const current = currentDraft();
      return (
        <input
          type="number"
          value={
            current?.text ??
            (props.twips === null ? '' : twipsToMeasurement(props.twips, unit.value))
          }
          onInput={(event) => {
            const text = (event.target as HTMLInputElement).value;
            const typed = parseMeasurement(text, unit.value);
            // The field shows a rounded length: 708 twips reads 1.25 cm, which is 709. Text
            // that reads as the length shown before the edit keeps its twips, so arrow-key
            // steps up and back down never move it.
            const editing = currentDraft();
            const seed = editing === null ? props.twips : editing.seed;
            const length =
              typed !== null &&
              seed !== null &&
              typed === measurementToTwips(twipsToMeasurement(seed, unit.value), unit.value)
                ? seed
                : typed;
            draft.value = { text, twips: length ?? props.twips, seed };
            if (length !== null) emit('lengthChange', length);
            else if (text.trim() === '') emit('clear');
          }}
          onBlur={() => {
            draft.value = null;
          }}
        />
      );
    };
  },
});

/**
 * Props of {@link MeasurementInput}. Other input attributes (`class`, `min`, `step`,
 * `aria-label`, …) fall through to the `<input>`.
 *
 * @public
 */
export interface MeasurementInputProps extends Omit<
  InputHTMLAttributes,
  'type' | 'value' | 'onInput'
> {
  /** The length in twips, or `null` for an empty field (a mixed selection). */
  readonly twips: number | null;
  /** The unit of the field. Defaults to the unit of the enclosing Root (`useMeasurementUnit`). */
  readonly unit?: MeasurementUnit;
  /**
   * Each typed text that is a length, in twips (`@length-change` in a template). Partial
   * text reports nothing.
   *
   * The field is controlled: set `twips` to the reported length in the same update. If
   * `twips` stays the same, the field shows that length again and the typed text is lost.
   */
  readonly onLengthChange?: (twips: number) => void;
  /**
   * The field holds no number (`@clear` in a template): the user cleared it, or the browser
   * reports partial text such as `-` as empty. No length is reported, so `twips` keeps its
   * value unless you change it here, for example to `null` to show an empty field again.
   */
  readonly onClear?: () => void;
}

/**
 * A number input that shows a twips length in the measurement unit and reports typed lengths
 * in twips. Use it in custom dialog layouts. A field that is cleared, or holds partial text
 * such as `-`, keeps the typed text and reports no length, so the length stays. A cleared
 * field emits `clear`. A value that the rounded display does not change (708 twips
 * shows 1.25 cm) reports the original twips. Update `twips` with each reported length, or
 * the field shows the old length again.
 *
 * @example
 * ```vue
 * <MeasurementInput
 *   :twips="values.marginTop"
 *   min="0"
 *   step="0.1"
 *   aria-label="Top margin"
 *   @length-change="(twips) => setValue('marginTop', Math.max(0, twips))"
 * />
 * ```
 *
 * @public
 */
// Typed with the fallthrough attributes, which `defineComponent` cannot express.
export const MeasurementInput =
  MeasurementInputImpl as unknown as DefineComponent<MeasurementInputProps>;
