// The switches and choices a theme declares at the top of theme.json (`options`), with what an owner set.
// Only values other than the theme's own are kept, so a theme that changes a default changes it for
// everyone who never touched the option.

/** A switch or choice a theme declares, read by templates as {{options.<name>}}. Appearance › Style shows a control for it; the first value is the default. */
export interface ThemeOption {
  name: string;
  label: string;
  values: (string | boolean)[];
}

export type ThemeOptionValues = Record<string, string | boolean>;

/** The chosen values the theme still offers and that differ from its first ones, or undefined when there are none. */
export function fitThemeOptions(chosen: ThemeOptionValues | undefined, declared: readonly ThemeOption[] | undefined): ThemeOptionValues | undefined {
  const kept = (declared ?? []).flatMap(({ name, values }) => {
    const value = chosen && Object.hasOwn(chosen, name) ? chosen[name]! : values[0]!;
    return value !== values[0] && values.includes(value) ? [[name, value] as const] : [];
  });
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Every option the theme declares with the value templates read: the owner's, else the theme's first. */
export const themeOptionValues = (chosen: ThemeOptionValues | undefined, declared: readonly ThemeOption[] | undefined): ThemeOptionValues => ({
  ...Object.fromEntries((declared ?? []).map(({ name, values }) => [name, values[0]!])),
  ...fitThemeOptions(chosen, declared),
});
