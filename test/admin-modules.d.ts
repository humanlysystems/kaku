// The parts of the admin that the Worker tests run. The admin is typed for the browser and the tests
// for the Workers runtime, and one program cannot hold both, so the tests see only these signatures.
// vitest.config.ts points #admin at admin/src.

declare module "#admin/api" {
  export const apiConfig: { base: string; onSignedOut: () => void | Promise<void>; onOtherPerson: (path?: string) => void; sessionState: () => string };
  export const api: { get(path: string, options?: { background?: boolean; quiet?: boolean }): Promise<unknown>; post(path: string, body?: unknown, options?: { unless?: AbortSignal }): Promise<unknown>; put(path: string, body: unknown): Promise<unknown>; delete(path: string): Promise<unknown>; upload(path: string, file: ArrayBuffer): Promise<unknown>; form(path: string, form: FormData): Promise<unknown> };
  export const pageOwner: { id: string | null };
  export const lastActivity: { reportedAt: number };
  export class ApiError extends Error {
    constructor(status: number, body: { error: string; message: string; field?: string });
    status: number;
  }
}

declare module "#admin/components/settings-save" {
  export function saveSettings<T extends object>(group: string, shown: T, wanted: Partial<T>): Promise<T>;
}

declare module "#admin/components/appearance-menu-model" {
  export interface MenuItem {
    label: string;
    url: string;
    children: MenuItem[];
  }
  export interface MenuRow {
    label: string;
    url: string;
  }
  export function rowsFromItems(items: MenuItem[]): MenuRow[];
  export function itemsFromRows(rows: MenuRow[]): MenuItem[];
}

declare module "#admin/components/appearance-state" {
  export const openDraft: { store: AppearanceStore | null };
  export class AppearanceStore {
    constructor(data: unknown);
    static load(): Promise<AppearanceStore>;
    appearance: Pick<import("../src/db/settings").SettingsGroups["appearance"], "mode" | "headingFont" | "bodyFont" | "styles"> & { theme: string; accent: string; textSize: string };
    readonly stage: "live" | "saving" | "updating" | "failed";
    readonly job: string | null;
    fonts: { id: string; family: string; styles: string[]; bytes: number }[];
    fontRemoved(font: { id: string; family: string; styles: string[]; bytes: number }, saved: unknown): void;
    sections: { path: string; layout: string; layoutOptions: object; showDates: boolean; showCovers: boolean }[];
    menus: Record<"header" | "footer", import("#admin/components/appearance-menu-model").MenuRow[]>;
    saved: Pick<AppearanceStore, "appearance" | "sections">;
    get theme(): { layouts: { id: string }[]; accents: { value: string }[] };
    switchTheme(name: string): void;
    previewOf(theme: string): { appearance: { theme: string; accent: string }; sections: { layout: string }[] } | null;
    changed(): void;
    save(): Promise<void>;
    dirty(): boolean;
  }
}

declare module "#admin/components/style-editor" {
  type PartId = import("../src/render/style-parts").StylePartId;
  type Colours = import("../src/render/theme-style").ModeColours;
  export class StyleEditor {
    constructor(store: import("#admin/components/appearance-state").AppearanceStore);
    editing: "light" | "dark";
    canUndo: boolean;
    canRedo: boolean;
    changedColours: number;
    colourOf(swatch: string): string;
    sourceOf(part: PartId): { hex: string; swatch?: string; label: string; follows?: PartId };
    drawnTypeOf(part: PartId): import("../src/render/theme-style").PartType;
    followPart(part: PartId): void;
    followedBy(swatch: string): string | undefined;
    fontOf(part: PartId): string;
    begin(): void;
    change(work: () => void): void;
    undo(): void;
    redo(): void;
    snapshot(): object;
    keepAsOneStep(before: object): void;
    restore(snapshot: object): void;
    setSwatch(swatch: string, hex: string): void;
    resetSwatch(swatch: string): void;
    usePreset(accent: string): void;
    setPart(part: PartId, hex: string): void;
    followSwatch(part: PartId, swatch?: string): void;
    setPalette(palette: Colours["palette"], replaceParts: boolean): void;
    setType(part: PartId, key: "size" | "font", value: unknown): void;
    resetColours(): void;
    resetAll(): void;
    hardToRead(): { part: { id: string }; ratio: number; needs: number; ground: string }[];
  }
}

declare module "#admin/components/style-import" {
  export const EXAMPLE_LINK: string;
  export function readLink(text: string): { colours: string[] } | { error: string };
  export function suggestRoles(editor: import("#admin/components/style-editor").StyleEditor, swatches: { id: string; hex: string }[]): Record<string, string>;
  export function paletteFrom(order: string[], roles: Record<string, string>, swatches: { id: string; hex: string }[]): Record<string, string | { swatch: string }>;
}

declare module "#admin/components/style-copy" {
  interface CopyChoice { colours: boolean; type: boolean; spacing: boolean }
  export function donorOf(theme: unknown, store: import("#admin/components/appearance-state").AppearanceStore): object;
  export function copyStyles(editor: import("#admin/components/style-editor").StyleEditor, donor: object, want: CopyChoice): void;
  export function leftBehind(editor: import("#admin/components/style-editor").StyleEditor, donor: object, want: CopyChoice): string[];
}

declare module "#admin/components/messages-format" {
  export function subjectAndText(text: string): { subject: string; text: string };
}

declare module "#admin/components/format" {
  export function stillLinked(menus: string[]): string;
  export function shortDate(iso: string, now?: Date): string;
  export function clockTime(iso: string, now?: Date): string;
  export function clockDayTime(iso: string, now?: Date): string;
  export function formatLongDay(date?: Date): string;
  export function entryDate(entry: { status: string; updated_at: string; published_at: string | null; scheduled_for: string | null }): string;
  export function siteWeekdayTime(iso: string): string;
  export function siteDayKey(iso: string): string;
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
  export function passkeyReminderPanel(reminder: PasskeyReminder, control: object): unknown;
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
  export function connectedDomain(config: WranglerConfig): string | undefined;
  export function parseJsonc(source: string): WranglerConfig;
  export function resourceNames(worker: string): ResourceNames;
  export function nameConfig(source: string, names: ResourceNames): string;
  export function isCloudflareBuild(env: Record<string, string>): boolean;
  export function buttonSettings(vars: Record<string, string>, context: { domain?: string; workersDevHost: string | null; hasOwner: boolean }): ButtonSettings;
  export function buttonConfig(config: WranglerConfig, settings: ButtonSettings): WranglerConfig;
  export function mailNote(settings: Pick<ButtonSettings, "customDomain" | "mailDomain">): string;
  export function secretNames(result: { ok: boolean; stdout: string; stderr: string }): Set<string>;
  export function firstOwnerSql(values: { userId: string; email: string; auditId: string; now: string }): string;
}

// Review fixes to the publish step, the note dates and the entry links, drawn with test/fake-dom.ts.
declare module "#admin/session" {
  export function loadMe(signInTo?: string | null): Promise<{ id: string } | null>;
  export function loadCounts(background?: boolean): Promise<Record<"posts" | "notes" | "pages" | "projects" | "media" | "messages", number>>;
  export const session: { me: { role: "owner" | "editor" | "author" } | null; siteTimeZone: string | null; keptToCopy: boolean; mustAddPasskey: boolean; passkeyDeadline: string | null; codesAllowed: boolean; maintenance: { on: boolean } | null };
}

declare module "#admin/components/settings-rows" {
  export function loadingAfterDelay(holder: object, statusText: string, shapes: () => object): () => void;
  export function whileLocked<T>(form: unknown[], action: () => Promise<T>): Promise<T>;
}

declare module "#admin/components/settings-redirects" {
  export function redirectsGroup(): unknown;
}

declare module "#admin/components/media-detail" {
  export function mediaDetail(item: object, actions: { moved: () => void }): unknown;
  export function altTurn(): number;
  export function takeAlts(rows: object[], turn: number): void;
}

declare module "#admin/screens/confirm-email" {
  const screen: { render(): unknown };
  export default screen;
}
declare module "#admin/components/messages-erase" {
  export function eraseSection(onErased: () => void): unknown;
}
declare module "#admin/screens/account" {
  const screen: { render(context: object): unknown };
  export default screen;
}

declare module "#admin/screens/account-security" {
  const screen: { render(context: object): unknown };
  export default screen;
}

declare module "#admin/screens/pages" {
  const screen: { render(context: object): unknown };
  export default screen;
}
declare module "#admin/screens/posts" {
  const screen: { render(context: object): unknown };
  export default screen;
}
declare module "#admin/screens/projects" {
  const screen: { render(context: object): unknown };
  export default screen;
}
declare module "#admin/screens/users" {
  const screen: { render(context: object): unknown };
  export default screen;
}

declare module "#admin/screens/signin" {
  const screen: { render(context: object): Promise<unknown> };
  export default screen;
}

declare module "#admin/screens/user" {
  const screen: {
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
    leaveWarning?: () => string | null;
  };
  export default screen;
}

declare module "#admin/screens/theme-preview" {
  const screen: { holdsUnsent?: () => boolean };
  export default screen;
}

declare module "#admin/screens/appearance" {
  const screen: { render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown };
  export default screen;
}

declare module "#admin/components/ui" {
  export function toast(message: string, kind?: "info" | "error"): void;
  export function showFieldError(form: unknown, error: unknown, fields: Record<string, unknown>): boolean;
}

declare module "#admin/screens/settings" {
  const screen: {
    leaveWarning?: () => string | null;
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
  };
  export default screen;
}

declare module "#admin/screens/messages" {
  const screen: {
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
  };
  export default screen;
}

declare module "#admin/screens/theme-upload" {
  const screen: {
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
  };
  export default screen;
}

declare module "#admin/components/editor-session" {
  export class EditorSession {
    reload(): Promise<void>;
    dispose(): void;
  }
}

declare module "#admin/holds" {
  export function hold(parts: object[], isGate?: boolean): () => void;
  export function freeHolds(): void;
}

declare module "#admin/components/appearance-menu-list" {
  export function linkProblemText(problem: { url: string; state: "moved" | "trash" | "draft" | "draft_again" | "scheduled" | "waiting" | "gone"; title: string | null; to?: string }): string;
  export function menuList(store: object, location: "header" | "footer", sections: object[]): unknown;
}

declare module "#admin/components/maintenance" {
  export function loadMaintenance(background?: boolean): Promise<unknown>;
}

declare module "#admin/components/colour-switch" {
  export function saveColours(theme: "light" | "dark" | "auto"): Promise<void>;
}

declare module "#admin/components/lists-loading" {
  export function newestLoad(): (load: (isNewest: () => boolean) => Promise<void>) => Promise<void>;
}

declare module "#admin/components/settings-versions" {
  export function versionsTab(): { element: unknown };
}

declare module "#admin/screens/notes" {
  const screen: { render(context: object): unknown };
  export default screen;
}

declare module "#admin/components/item-actions" {
  export function itemActions(item: string, area: object, reload: () => Promise<unknown>): (control: null, action: () => Promise<unknown>) => Promise<unknown>;
}

declare module "#admin/components/import-upload" {
  export function uploadScreen(source: string, initial: object | null): unknown;
}

declare module "#admin/components/settings-redirects" {
  export function redirectsGroup(): unknown;
}

declare module "#admin/components/integration-page" {
  export function loadIntegrationPage(title: string, build: (data: object) => unknown): unknown;
  export function integrationPage(parts: { title: string; save?: (saveButton: HTMLButtonElement) => Promise<void>; main: unknown[] }): unknown;
  export function integrationsChange(action: () => Promise<unknown>, form?: unknown): Promise<boolean>;
  export function removeSection(note: string, question: string, remove: () => Promise<void>): unknown;
}

declare module "#admin/components/editor-bubble" {
  export function bubbleFor(view: never): { toggleLink(): void } | undefined;
}

declare module "#admin/components/note-editor" {
  export function createNoteEditor(options: { labelId: string; describedBy: string; onChange: () => void }): { element: unknown; load(body: string): void };
}

declare module "#admin/components/editor-prosemirror" {
  export function createProseEditor(options: object): { view: object; load(body: string): void };
}

declare module "#admin/components/editor-insert" {
  import type { Node } from "prosemirror-model";
  import type { EditorState, Plugin, Transaction } from "prosemirror-state";
  export function insertPlugin(sources: object): Plugin;
  export function notePlace(state: EditorState, insertion: object, place: number | null): Transaction;
  export function placeOf(state: EditorState, insertion: object): { at: number; isGap: boolean } | null;
  export function insertAtPlace(state: EditorState, place: { at: number; isGap: boolean }, blocks: Node[]): Transaction;
}

declare module "#admin/components/editor-document" {
  import type { Schema } from "prosemirror-model";
  export const bodySchema: Schema;
}

declare module "#admin/components/editor-media-picker" {
  export function pickManyFromMedia(options: { title: string; limit: number; upload: (isWanted: () => boolean, onPicked: () => void) => Promise<object[]> }): Promise<object[]>;
}

declare module "#admin/components/lists-projects" {
  export function loadAllProjects(): Promise<object[]>;
  export function orderSettled(): Promise<unknown>;
  export function saveOrder(rows: { id: string }[]): Promise<void>;
}

declare module "#admin/components/upload" {
  export function pickFiles(multiple?: boolean, accept?: string): Promise<File[]>;
  export function uploadFile(file: File, place: { place: string }, options?: { openedOn?: number; isWanted?: () => boolean }): Promise<unknown>;
  export function isUploadingHere(): boolean;
  export function uploadsReady(): Promise<boolean>;
}

declare module "#admin/screens/media" {
  const screen: {
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
  };
  export default screen;
}

declare module "#admin/screens/project-editor" {
  const screen: {
    render(context: { params: Record<string, string>; query: URLSearchParams; onLeave: (cleanup: () => void) => void; isCurrent: () => boolean }): unknown;
    leaveWarning?: () => string | null; holdsUnsent?: () => boolean;
  };
  export default screen;
}

declare module "#admin/components/editor-page-menus" {
  export function menuPlaceField(menus: { header: object[]; footer: object[] }, currentPath: string): { element: unknown };
}

declare module "#admin/components/lists-project-form" {
  export function hasUnsavedLink(links: { label: string; url: string }[]): boolean;
}

declare module "#admin/components/editor-schedule" {
  export function chooseTimeCard(options: { title: string; zone: { zone: string; isSite: boolean }; initial: string | null; onSchedule: (iso: string) => Promise<void>; onCancel: () => void }): unknown;
  interface ScheduledOptions {
    title: string;
    scheduledFor: string;
    zone: { zone: string; isSite: boolean };
    sectionName: string;
    liveSince: string | null;
    editedSince: null;
    onAgain: () => Promise<void>;
    onChangeTime: () => void;
    onPublishNow: () => Promise<void>;
    onCancelSchedule: () => Promise<void>;
    onUnpublish: () => void;
    onKeepPublished: () => Promise<void>;
  }
  export function scheduledCard(options: ScheduledOptions): unknown;
  export function scheduleZone(): Promise<{ zone: string; isSite: boolean }>;
  export function zoneHintText(zone: { zone: string; isSite: boolean }): string;
}

declare module "#admin/components/editor-publish-when" {
  export function publishTimeField(zone: { zone: string; isSite: boolean }, onChange: () => void): { element: unknown };
  export const INVALID_DATE_MESSAGE: string;
  export function publishedDateField(publishedAt: string, zone: { zone: string; isSite: boolean }, address: string | null, onChange?: () => void): { element: unknown; changedTo(): string | null | undefined; addressIs(staying: string | null): void };
}

declare module "#admin/components/editor-publish" {
  export function hasTypedAddress(draft: object): boolean;
  export function publishPanel(options: object): unknown;
  interface PublishedDate {
    changedTo(): string | null | undefined;
  }
  interface EntryOptions {
    entry: { type: string; status: string };
    draft: { fields: { format?: string } };
    firstPhoto?: () => string | null;
  }
  export function mainAction(options: Pick<EntryOptions, "entry">, timing: { when: null; dated: PublishedDate | null }): { label: string; send(): { scheduledFor: string | null; publishedAt: string | null } | null };
  export function coverStandIn(options: EntryOptions): unknown[];
  export function previewNote(options: EntryOptions): string;
  export function statusLine(entry: object, title: string): string;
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
  export const THEMES: { name: string; label: string; modes: ("light" | "dark")[]; description: string; homePage: string; cardFacts: "offers" | "kind"; menuPlaces: string[]; menuDefault: string }[];
  export function themeByName(name: string): { name: string };
  export function menuPlacesText(theme: { menuPlaces: string[] }): string;
  export function menuPlacementIn(theme: { menuPlaces: string[]; menuDefault: string }, saved: string): string;
}

declare module "#admin/components/appearance-themes-tab" {
  export function factRows(theme: unknown, byCategory: boolean): [string, unknown][];
}

declare module "#admin/router" {
  export function route(path: string, load: () => Promise<{ default: { render: () => object } }>): void;
  export function signInPath(): string;
  export function screenGuard(): () => boolean;
  export function endKept(): void;
  export function showsKeptWork(screen: object): boolean;
  export function leaveForSignIn(path: string): Promise<void>;
  export function leaveForOtherPerson(path: string): void;
  export const router: { opened: number; clear: () => void; cleanups: (() => void)[]; forgetters: (() => void)[]; keptUnsaved: (() => boolean)[]; current: { render: () => object; leaveWarning?: () => string | null; holdsUnsent?: () => boolean } | null };
  export function render(): Promise<void>;
  export function navigate(path: string, options?: { replace?: boolean; leave?: boolean }): Promise<void>;
  export function navigateFromHere(): (path: string) => Promise<void>;
  export function pushAddress(url: string): void;
  export function leaveByHistory(event: { state: unknown }, ask?: () => Promise<boolean>): Promise<void>;
}

declare module "#admin/components/settings-privacy" {
  export function privacyTab(data: object, integrations: object): { element: object; save?: (saveButton: never) => Promise<boolean> };
}

declare module "#admin/components/settings-reading" {
  export function readingTab(data: object): { element: object; save?: (saveButton: never) => Promise<boolean> };
}

declare module "#admin/components/lists-search" {
  export function afterTypingPause(search: () => void): () => void;
}

declare module "#admin/idle" {
  export function markEdited(field?: object | null): void;
  export function typedOnThisScreen(): boolean;
  export function hasUnsentField(): boolean;
  export function whoNow(): Promise<string>;
  export function forgetField(field: object): void;
  export function isNoWork(field: unknown): boolean;
  export function idleStep(now: number, times: { lastInputAt: number; reportedAt: number; askedAt: number; signsOutAt: number }): "report" | "ask" | null;
  export function isAway(now?: number): boolean;
  export function typedOnThisScreen(): boolean;
  export function typedUnwarned(): boolean;
  export function markEdited(field?: object): void;
  export function markSaved(saved?: number): void;
  export function workSoFar(): number;
  export function lastEditAt(): number;
  export function watchIdle(onAbandoned: () => void): void;
  export function watchFrame(frame: object): () => void;
}

declare module "#admin/shell" {
  export function logOut(): Promise<void>;
  export function rail(active: string | undefined): { element: unknown; menus: unknown };
  export function mountScreen(app: unknown, screen: object, context: object): Promise<void>;
  export function refreshRail(background?: boolean): Promise<void>;
  export function redrawRail(): void;
}

declare module "#admin/components/settings-security" {
  export function securityTab(initial: object): { element: unknown; save: (button: unknown) => Promise<boolean> };
}

declare module "#admin/components/editor-publish-fields" {
  export function slugField(entryId: string, saved: string, suggested: string, host: string, onValid: (slug: string) => void, onTyping: (slug: string) => void): { element: unknown; ready: () => Promise<boolean> };
}

declare module "#admin/components/reauth" {
  export function confirmBeforeEditing(form: unknown, reason: string, leaveTo: string): Promise<void>;
  export function withRecentSignIn<T>(action: () => Promise<T>, reason?: string, stillHere?: () => boolean): Promise<{ value: T } | null>;
  export function lastSignInText(signedInAgoMs: number | null): string;
}

declare module "#admin/components/editor-autosave" {
  export const AUTOSAVE_DELAY_MS: number;
  export class Autosave {
    constructor(options: { entryId: string; version: number; collect: () => object; onState: () => void; onSaved: () => void; onConflict: () => void; onError: () => void });
    version: number;
    readonly unsaved: boolean;
    changed(): void;
    flush(): Promise<boolean>;
    during<T extends { version: number }>(action: (version: number) => Promise<T>): Promise<T>;
    resume(version: number, keepChanges: boolean): void;
    dispose(): void;
  }
}

declare module "#admin/components/note-box" {
  export function noteBox(options: { onChanged: () => void }): { element: unknown; edit(id: string): Promise<void> };
}

declare module "#admin/signed-out" {
  export type WhoNow = "same" | "other" | "ended" | "unknown";
  export interface SignedOutParts {
    whoNow: () => Promise<WhoNow>;
    person: () => string | null;
    isKept: () => boolean;
    lastEditAt: () => number;
    screen: () => number;
    isAway: () => boolean;
    isPublic: () => boolean;
    forget: () => void;
    mayLeave: () => Promise<boolean>;
    stay: () => void;
    toSignIn: () => void;
    toOtherPerson: () => void;
  }
  export function signedOutHandler(parts: SignedOutParts): () => Promise<void>;
  export function otherPersonHandler(parts: { isPublic: () => boolean; forget: () => void; toOtherPerson: (path?: string) => void }): (path?: string) => void;
}

declare module "#admin/components/export-everything" {
  export function exportLink(): object;
}

declare module "#admin/screens/theme-detail" {
  const screen: { render: (context: { params: { id: string }; isCurrent: () => boolean; onLeave: () => void }) => unknown };
  export default screen;
}

declare module "#admin/components/lists-entries" {
  export function entryListScreen(config: object, context: object): unknown;
}

declare module "#admin/components/import-done" {
  export function doneScreen(view: object): object;
}

declare module "#admin/components/settings-seo" {
  export function seoTab(settings: object): { element: object; save: (saveButton: never) => Promise<boolean> };
}

declare module "#admin/components/appearance-menus-tab" {
  export function menusTab(store: object): object;
}

declare module "#admin/components/appearance-layouts-tab" {
  import type { AppearanceStore } from "#admin/components/appearance-state";
  export function layoutsTab(store: AppearanceStore): unknown;
}

declare module "#admin/components/dashboard-guide" {
  export function setupGuide(guide: { steps: Record<"name" | "theme" | "post" | "page", boolean>; open: boolean } | null): object | null;
}

declare module "#admin/components/settings-email" {
  export function emailTab(data: { settings: { email: { contactForm: boolean; notifyUserId: string | null; translateMessages: boolean } }; mailFrom: string }): { element: object; save(button: never): Promise<boolean> };
}
