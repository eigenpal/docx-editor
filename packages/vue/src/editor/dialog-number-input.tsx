// A decimal dialog field for a plain number, such as spacing in points or a line
// spacing multiple. The empty-field rules of `MeasurementInput`, without a unit conversion.
//
// A re-render writes the numeric value back into the field, so a field cleared to retype
// would snap back to the last number, and the old handlers wrote `0` for it. The field
// therefore keeps the typed text while it is edited and reports only text that is a number.
// Blur shows the stored number again, and so does a `value` that the typed text does not give
// (a clamp). Other attributes (`class`, `min`, `aria-label`, …) fall through to the input.

import {
  dialogDecimalText,
  stepDialogNumber,
  readDialogNumber,
} from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';
import {
  defineComponent,
  ref,
  watch,
  type DefineComponent,
  type InputHTMLAttributes,
  type PropType,
} from 'vue';

/** Typed text, and the number that it gave the field. */
interface Draft {
  readonly text: string;
  readonly value: number | null;
}

const DialogNumberInputImpl = defineComponent({
  name: 'DocxDialogNumberInput',
  props: {
    // `null` is a valid `value`: an empty field for a mixed selection.
    value: { type: [Number, null] as PropType<number | null>, required: true },
  },
  emits: {
    valueChange: (_value: number) => true,
    empty: () => true,
  },
  setup(props, { emit, attrs }) {
    const { locale } = useMeasurementUnit();
    const draft = ref<Draft | null>(null);
    watch(locale, () => {
      draft.value = null;
    });
    // A number that the typed text does not give replaces the text.
    watch(
      () => props.value,
      (value) => {
        if (draft.value !== null && draft.value.value !== value) draft.value = null;
      }
    );
    const currentDraft = (): Draft | null =>
      draft.value !== null && draft.value.value === props.value ? draft.value : null;
    return () => {
      // Read `draft` itself: a host that keeps the same `value` after a reported number
      // changes no computed value, and the field must show the stored number again.
      const current = currentDraft();
      const number = props.value;
      const edit = (text: string) => {
        const typed = readDialogNumber(text);
        draft.value = { text, value: typed ?? props.value };
        if (typed !== null) emit('valueChange', typed);
        else if (text.trim() === '') emit('empty');
      };
      return (
        <input
          type="text"
          inputmode="decimal"
          role="spinbutton"
          aria-valuenow={number ?? undefined}
          aria-valuemin={attrs.min === undefined ? undefined : Number(attrs.min)}
          aria-valuemax={attrs.max === undefined ? undefined : Number(attrs.max)}
          value={current?.text ?? dialogDecimalText(number, locale.value)}
          onInput={(event) => edit((event.target as HTMLInputElement).value)}
          onKeydown={(event) => {
            if (event.defaultPrevented || event.isComposing) return;
            const next = stepDialogNumber(event.currentTarget as HTMLInputElement, event.key);
            if (next === null) return;
            event.preventDefault();
            edit(dialogDecimalText(next, locale.value));
          }}
          onBlur={() => {
            draft.value = null;
          }}
        />
      );
    };
  },
});

/** Props of {@link DialogNumberInput}. Other input attributes fall through to the `<input>`. */
export interface DialogNumberInputProps extends Omit<
  InputHTMLAttributes,
  'type' | 'value' | 'onInput'
> {
  /** The stored number, or `null` for an empty field (a mixed selection). */
  readonly value: number | null;
  /** Each typed text that is a number. Empty and partial text report nothing. */
  readonly onValueChange?: (value: number) => void;
  /** Called when the user clears the field. */
  readonly onEmpty?: () => void;
}

/** A number field that keeps typed text and never reads an empty field as zero. */
// Typed with the fallthrough attributes, which `defineComponent` cannot express.
export const DialogNumberInput =
  DialogNumberInputImpl as unknown as DefineComponent<DialogNumberInputProps>;
