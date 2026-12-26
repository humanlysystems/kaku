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

declare module "#admin/components/messages-format" {
  export function subjectAndText(text: string): { subject: string; text: string };
}

declare module "#admin/components/format" {
  export function shortDate(iso: string, now?: Date): string;
  export function clockTime(iso: string, now?: Date): string;
  export function clockDayTime(iso: string, now?: Date): string;
  export function formatLongDay(date?: Date): string;
  export function fileSize(bytes: number): string;
  export function firstWords(text: string, max: number): string;
  export function noteCounter(length: number): { text: string; state: "" | "warn" | "over" };
}

declare module "#admin/components/editor-diff" {
  export function diffBodies(before: string, after: string): { kind: string; block?: { kind: string; text: string } }[];
}

// The admin controls the review fixes cover, drawn with test/fake-dom.ts. Elements are typed loosely:
// the fake document hands back its own elements, and the tests read them through that type.
declare module "#admin/components/editor-gallery" {
  export const GALLERY_CAPTION_MAX: number;
  export function galleryCaption(text: string): string;
  export function galleryView(sources: { pickImages: (limit: number) => Promise<unknown[]> }): (node: unknown, view: unknown, getPos: () => number | undefined) => { dom: unknown; update(node: unknown): boolean };
}

declare module "#admin/components/settings-sharing" {
  interface SharingSettings {
    enabled: boolean;
    placement: string;
    buttons: string[];
    hiddenSections: string[];
    pages: boolean;
  }
  export function sharingPanel(initial: SharingSettings, sections: { path: string; name: string }[]): { element: unknown; setSections(sections: { path: string; name: string }[]): void; read(): SharingSettings };
}

declare module "#admin/components/passkey-reminder" {
  export interface PasskeyReminder {
    title: string;
    audience: "owner" | "other";
  }
  export function passkeyReminder(role: "owner" | "editor" | "author", deadline: string | null, invited: boolean): PasskeyReminder | null;
  export function passkeyReminderPanel(reminder: PasskeyReminder, add: (control: unknown) => void, options: { disabled: boolean }): unknown;
}

declare module "#admin/components/appearance-style-tab" {
  export function previewPhoto(settings: { accent: string; photos: { fullScreen: boolean; frame: string; frameColour: string; polaroidCaption: boolean } }): unknown;
}

declare module "#admin/components/people-signins" {
  export function signInPlace(row: { place: string; ip_prefix: string }): string;
}

/** A file read as text, for the command-line tool, which runs in Node and not in the Workers runtime. */
declare module "*?raw" {
  const source: string;
  export default source;
}

/** The installer's rules, which are plain JavaScript because they run in Node without a build. */
declare module "*/deploy-config.mjs" {
  // The whole of wrangler.jsonc, whose shape belongs to wrangler.
  type WranglerConfig = any;
  interface ButtonSettings {
    host: string;
    turnstileSiteKey: string;
    ownerEmail: string;
    mailDomain: string;
    customDomain: boolean;
  }
  interface ResourceNames {
    worker: string;
    database: string;
    bucket: string;
    queues: string[];
  }
  export const WORKER_NAME: RegExp;
  export function parseJsonc(source: string): WranglerConfig;
  export function resourceNames(worker: string): ResourceNames;
  export function nameConfig(source: string, names: ResourceNames): string;
  export function isCloudflareBuild(env: Record<string, string>): boolean;
  export function buttonSettings(vars: Record<string, string>, context: { workersDevHost: string | null; hasOwner: boolean }): ButtonSettings;
  export function buttonConfig(config: WranglerConfig, settings: ButtonSettings): WranglerConfig;
  export function mailNote(settings: Pick<ButtonSettings, "customDomain" | "mailDomain">): string;
  export function secretNames(result: { ok: boolean; stdout: string; stderr: string }): Set<string>;
  export function firstOwnerSql(values: { userId: string; email: string; auditId: string; now: string }): string;
}

// Review fixes to the publish step, the note dates and the entry links, drawn with test/fake-dom.ts.
declare module "#admin/session" {
  export const session: { me: { role: "owner" | "editor" | "author" } | null; siteTimeZone: string | null; maintenance: { on: boolean } | null };
}

declare module "#admin/components/editor-schedule" {
  export function scheduleZone(): Promise<{ zone: string; isSite: boolean }>;
  export function zoneHintText(zone: { zone: string; isSite: boolean }): string;
}

declare module "#admin/components/editor-publish-when" {
  export const INVALID_DATE_MESSAGE: string;
  export function publishedDateField(publishedAt: string, zone: { zone: string; isSite: boolean }, address: string, onChange?: () => void): { element: unknown; changedTo(): string | null | undefined };
}

declare module "#admin/components/editor-publish" {
  interface PublishedDate {
    changedTo(): string | null | undefined;
  }
  interface EntryOptions {
    entry: { type: string; status: string };
    draft: { fields: { format?: string } };
    firstPhoto?: string | null;
  }
  export function mainAction(options: Pick<EntryOptions, "entry">, timing: { when: null; dated: PublishedDate | null }): { label: string; send(): { scheduledFor: string | null; publishedAt: string | null } | null };
  export function coverStandIn(options: EntryOptions): unknown[];
  export function previewNote(options: EntryOptions): string;
}

declare module "#admin/components/messages-comments" {
  export interface AdminComment {
    id: string;
    entryId: string;
    entryType: "post" | "page" | "project" | "note" | null;
    entryTitle: string;
    entryPath: string;
    parentId: string | null;
    name: string;
    email: string;
    body: string;
    status: "waiting" | "approved" | "spam";
    spamScore: number | null;
    firstFromPerson: boolean;
    createdAt: string;
    byUser: boolean;
  }
  export function commentCard(comment: AdminComment, onChanged: () => void): unknown;
}

declare module "#admin/components/entry-links" {
  export function entryEditPath(type: "post" | "page" | "project" | "note", id: string): string;
  export function entryLinkText(type: "post" | "page" | "project" | "note", title: string | null): string;
}

// The built-in theme cards, compared with the Appearance mockup.
declare module "#admin/components/appearance-themes" {
  export const THEMES: { name: string; label: string; description: string; homePage: string; cardFacts: "offers" | "kind" }[];
}

declare module "#admin/components/appearance-themes-tab" {
  export function factRows(theme: unknown, byCategory: boolean): [string, unknown][];
}

declare module "#admin/router" {
  export const router: { current: { render: () => object; leaveWarning?: () => string | null } | null };
  export function render(): Promise<void>;
  export function pushAddress(url: string): void;
  export function leaveByHistory(event: { state: unknown }, ask?: () => Promise<boolean>): Promise<void>;
}

declare module "#admin/components/settings-privacy" {
  export function privacyTab(data: object, integrations: object): { element: object; save?: (saveButton: never) => Promise<boolean> };
}

declare module "#admin/components/settings-reading" {
  export function readingTab(data: object): { element: object; save?: (saveButton: never) => Promise<boolean> };
}

declare module "#admin/components/quick-add" {
  export function quickAdd(rail: unknown): { button: unknown; menu: unknown };
}
