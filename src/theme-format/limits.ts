// Limits on templates, so a template, bundled or uploaded, can neither loop for ever nor fill the
// Worker's memory. Each is checked where the template is read (size, nesting, partial depth) or while
// it renders (output size, steps). See docs/design.md, "What a theme is made of".

/** Characters in one template file. Minimal's largest template is under 4 000. */
export const MAX_TEMPLATE_CHARS = 128 * 1024;

/** Characters in one stylesheet. The largest bundled stylesheet is under 70 000. */
export const MAX_STYLESHEET_CHARS = 512 * 1024;

/** Characters in all of a theme's stylesheets together, so many sheets at their own limit cannot fill memory. */
export const MAX_THEME_CSS_CHARS = 1024 * 1024;

/** Characters in all of a theme's templates and partials together. Each parsed template is held while the theme is checked. */
export const MAX_THEME_TEMPLATE_CHARS = 1024 * 1024;

/**
 * Nodes all of one theme's template checks may read together, each partial counted every time it is
 * placed. A partial that places another many times over, a few levels deep, or hundreds of partials
 * each checked on their own, would otherwise take minutes to check.
 */
export const MAX_CHECK_STEPS = 200_000;

/** Errors all of one theme's template checks report together before the rest are counted, not built. */
export const MAX_CHECK_ERRORS = 100;

/** Characters in a path under assets/. The longest in a bundled theme is under 80. */
export const MAX_ASSET_PATH_CHARS = 255;

/** Errors one stylesheet reports before the rest are counted, not built. */
export const MAX_STYLESHEET_ERRORS = 100;

/** Blocks ({{#if}}, {{#unless}}, {{#each}}) open inside one another in one file. */
export const MAX_NESTING_DEPTH = 24;

/** Partials placed inside partials, counting from the page template. A loop of partials stops here. */
export const MAX_PARTIAL_DEPTH = 8;

/**
 * Characters one page may render to. A post's body is placed whole, so this sits well above the
 * longest post and well below what a Worker can hold.
 */
export const MAX_OUTPUT_CHARS = 8 * 1024 * 1024;

/**
 * Nodes visited while one page renders. An {{#each}} inside an {{#each}} over the same list can
 * multiply the work without writing anything, which the output limit alone does not catch.
 */
export const MAX_RENDER_STEPS = 2_000_000;

/** Dots in one placeholder, such as entry.cover.url (two). */
export const MAX_PATH_SEGMENTS = 8;

/** Switches and choices one theme.json may offer in Appearance › Style. */
export const MAX_THEME_OPTIONS = 12;
