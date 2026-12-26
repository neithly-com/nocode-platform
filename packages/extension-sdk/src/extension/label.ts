/** A text in each language of the console. */
export type Label = { en: string; fr: string };

/** One text, shown in both languages. */
export const both = (text: string): Label => ({ en: text, fr: text });
