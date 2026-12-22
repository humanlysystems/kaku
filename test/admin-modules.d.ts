// The parts of the admin that the Worker tests run. The admin is typed for the browser and the tests
// for the Workers runtime, and one program cannot hold both, so the tests see only these signatures.
// vitest.config.ts points #admin at admin/src.

declare module "#admin/api" {
  export const apiConfig: { base: string };
  export class ApiError extends Error {
    status: number;
  }
}

declare module "#admin/components/settings-save" {
  export function saveSettings<T extends object>(group: string, shown: T, wanted: Partial<T>): Promise<T>;
}

declare module "#admin/components/appearance-state" {
  export class AppearanceStore {
    static load(): Promise<AppearanceStore>;
    sections: { path: string; layout: string; layoutOptions: object }[];
    get theme(): { layouts: { id: string }[] };
    switchTheme(name: string): void;
    save(): Promise<void>;
    dirty(): boolean;
  }
}

/** A file read as text, for the command-line tool, which runs in Node and not in the Workers runtime. */
declare module "*?raw" {
  const source: string;
  export default source;
}
