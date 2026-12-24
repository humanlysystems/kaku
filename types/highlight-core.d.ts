// The part of highlight.js/lib/core that src/render/code.ts uses. The package's own types reference
// the DOM library, which clashes with the Workers types, so tsconfig.json points the import here.

/** A grammar module from highlight.js/lib/languages. */
export type LanguageFn = (api: unknown) => unknown;

declare const hljs: {
  registerLanguage(name: string, language: LanguageFn): void;
  getLanguage(name: string): unknown;
  highlight(code: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
};
export default hljs;
