import type { InjectionKey } from 'vue';

/** Where an app action in the table menu reports its result: a line under the demo heading. */
export const tableStatusKey: InjectionKey<(text: string) => void> = Symbol('tableStatus');
