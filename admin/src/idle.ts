// Signs the person out of the page when their session runs out, rather than at their next save. The
// server decides when that is. Typing and clicking count as activity even when they send nothing, so a
// long form is never lost to the idle limit while someone is filling it in.

import { ANSWER_WITHIN_MS, api, apiConfig, ApiError, lastActivity, pageOwner } from "./api";
import { router } from "./router";
import { type ConfirmWays, noteConfirmWays, session } from "./session";
import type { WhoNow } from "./signed-out";

const CHECK_EVERY_MS = 30_000;
/** How often the scroll position of a frame is compared. */
const FRAME_CHECK_EVERY_MS = 2000;
/** How often someone who is busy without saving is reported; well under the shortest idle limit. */
const REPORT_EVERY_MS = 60_000;
/**
 * Input this recent is still activity. Input right after a report waits a minute for its turn, and then for the
 * next check, which a browser runs once a minute in a hidden tab: a shorter time would drop it unreported.
 */
const ACTIVE_WITHIN_MS = REPORT_EVERY_MS + 60_000;
/** An open page asks at least this often, because an owner may have shortened the limits meanwhile. */
const RECHECK_MS = 5 * 60_000;
/** Untouched this long, nobody is there. Under the shortest idle limit, and long enough to stop and think. */
const AWAY_MS = 5 * 60_000;
/** How long unsaved work stays up for copying after the session ended, once nobody touches it. */
const COPY_TIME_MS = 15 * 60_000;

const ACTIVITY_EVENTS = ["keydown", "pointerdown", "input", "wheel"] as const;

/** Counted from the opening of the page: whoever opened it is at it. */
let lastInputAt = Date.now();
let askedAt = 0;
/** The last try to report activity, whether or not it got through. */
let triedReportAt = 0;
let asking = false;
/** The last question went unanswered: offline, or a server error. */
let serverSilent = false;
/** The last time work on the open screen changed. */
let editedAt = 0;
/** The last input after an absence, held back until the server said whether the session is still open. */
let heldInputAt = 0;
/** The screen (router.opened) something was last typed on. */
let typedOn = -1;
/** The fields typed in there; null stands for a change that belongs to no field. Held weakly, so a form that was sent or cancelled can be freed. */
const typedIn = new Set<WeakRef<Element> | null>();
/** One reference per field, so that a field is in the set once. */
const fieldRefs = new WeakMap<Element, WeakRef<Element>>();
/** Counts the edits, to tell work typed after a save began from the work it saved. */
let edits = 0;

interface Times {
  lastInputAt: number;
  /** The last request the server counted as activity. */
  reportedAt: number;
  /** The last time the server was asked, in any way. */
  askedAt: number;
  signsOutAt: number;
}

/** What the watch does next: report activity, ask whether the session has ended, or nothing. */
export function idleStep(now: number, times: Times, recheckMs = RECHECK_MS): "report" | "ask" | null {
  // Input from before the computer slept is not activity now, so only a recent one is reported.
  const active = times.lastInputAt > times.reportedAt && now - times.lastInputAt <= ACTIVE_WITHIN_MS;
  if (active && now - times.reportedAt >= REPORT_EVERY_MS) return "report";
  return now >= times.signsOutAt || now - Math.max(times.reportedAt, times.askedAt) >= recheckMs ? "ask" : null;
}

/** True when nobody has touched this page for a while. */
export const isAway = (now: number = Date.now()): boolean => now - lastInputAt > AWAY_MS;

function refTo(field: Element): WeakRef<Element> {
  const ref = fieldRefs.get(field) ?? new WeakRef(field);
  fieldRefs.set(field, ref);
  return ref;
}

/** The fields typed in that still exist, and null for a change that belongs to no field. */
const typedFields = (): (Element | null)[] => [...typedIn].map((ref) => ref && ref.deref()).filter((field) => field !== undefined);

/** Marks the open screen as holding work. For the note box, whose toolbar and paste change text without an input event. */
export function markEdited(field: Element | null = null): void {
  if (typedOn !== router.opened) typedIn.clear();
  typedOn = router.opened;
  for (const ref of typedIn) if (ref && !ref.deref()) typedIn.delete(ref);
  typedIn.add(field && refTo(field));
  edits += 1;
  workChanged();
}

/** The work typed so far, to hand to markSaved once a save that starts now is done. */
export const workSoFar = (): number => edits;

/**
 * Forgets what was typed, once it is saved or given up and the screen stays. With `saved`, anything typed
 * since then stays marked, on this screen or on another one the person has gone to.
 */
export function markSaved(saved = edits): void {
  if (saved !== edits) return;
  typedOn = -1;
  typedIn.clear();
}

/** Forgets one field whose text was given up or taken over, and nothing else typed on the screen. */
export const forgetField = (field: Element): void => void typedIn.delete(refTo(field));

/** Notes that work changed on a screen whose own leaveWarning knows whether it is saved. */
export function workChanged(): void {
  editedAt = Date.now();
  // With the server out of reach nobody can say whether the session ended, and work comes first.
  if (serverSilent) lastInputAt = editedAt;
}

/**
 * Whether something was typed on the open screen. Searching a list is not work to lose, and neither is a
 * field that has left the page: its form was sent or cancelled.
 */
export const typedOnThisScreen = (): boolean => typedOn === router.opened && typedFields().some((field) => field === null || field.isConnected);

/** Whether a field marked `data-unsent` is filled in. */
export const hasUnsentField = (): boolean => [...document.querySelectorAll<HTMLInputElement>("[data-unsent]")].some((field) => (field.dataset.unsent === "cleared" || field.value.trim() !== "") && !field.closest("[hidden]"));

/**
 * Whether there is work the screen's own leaveWarning does not know of: Notes and integration pages have
 * none, a dialog hands its fields over only when confirmed, and a filled-in field marked `data-unsent`
 * holds what the screen has not taken in, such as an address being checked or a date to publish on. What a
 * screen keeps outside the page, such as a question for Write with AI, it reports itself. Work kept while
 * another screen is open is in router.keptUnsaved.
 */
export const typedUnwarned = (): boolean =>
  router.current?.holdsUnsent?.() === true ||
  router.keptUnsaved.some((isUnsaved) => isUnsaved()) ||
  hasUnsentField() ||
  (typedOnThisScreen() && (!router.current?.leaveWarning || typedFields().some((field) => field?.isConnected && field.closest("dialog[open]"))));

/** Marks a control whose value the screen does not save yet, such as one the server gets only with Publish. An empty one is no work, unless emptying it is what is not saved. */
export function markUnsent(field: HTMLElement, unsent: boolean, evenEmpty = false): void {
  if (unsent) field.dataset.unsent = evenEmpty ? "cleared" : "";
  else delete field.dataset.unsent;
}

/** When work on the page last changed. */
export const lastEditAt = (): number => editedAt;

interface MeNow extends ConfirmWays {
  user: { id: string; passkeys: number };
  signsOutInMs: number;
}

/** Whether the browser's cookie belongs to this page's person now, without counting as activity. */
export async function whoNow(): Promise<WhoNow> {
  try {
    const data = await api.get<MeNow>("/me", { background: true, quiet: true });
    serverSilent = false;
    if (data.user.id !== pageOwner.id) return "other";
    noteConfirmWays(data);
    session.signsOutAt = Date.now() + data.signsOutInMs;
    // The session is open, so whoever touched the page after an absence is at work in it.
    lastInputAt = Math.max(lastInputAt, heldInputAt);
    return "same";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return "ended";
    // Nobody can say now whether the session ended. Typing since the last check counts, as in check().
    serverSilent = true;
    if (editedAt >= askedAt) lastInputAt = Math.max(lastInputAt, editedAt);
    return "unknown";
  }
}

/** Clears a page nobody is at any more: one kept open after its session ended, or whose admin has moved. */
type OnAbandoned = () => void;
/** Set by watchIdle. */
let onAbandoned: OnAbandoned = () => undefined;

/** A page kept for copying goes as soon as someone else signs in on this browser. */
async function checkKeptPage(): Promise<void> {
  if (asking) return;
  asking = true;
  const who = await whoNow().finally(() => (asking = false));
  if (who === "other" && session.keptToCopy) apiConfig.onOtherPerson();
}

async function check(recheckMs = RECHECK_MS, mustReport = false): Promise<void> {
  const now = Date.now();
  if (!session.me) {
    // Any other page without a session, such as the not-found page, belongs to nobody and stays.
    if (!session.keptToCopy) return;
    if (now - lastInputAt >= COPY_TIME_MS) onAbandoned();
    else await checkKeptPage();
    return;
  }
  // Someone is back: reported as activity, which the server counts only while the session is open.
  const isBack = heldInputAt > lastInputAt && now - heldInputAt <= REPORT_EVERY_MS;
  const step = isBack || mustReport ? "report" : idleStep(now, { lastInputAt, reportedAt: lastActivity.reportedAt, askedAt, signsOutAt: session.signsOutAt }, recheckMs);
  if (!step || asking) return;
  asking = true;
  askedAt = now;
  if (step === "report") triedReportAt = now;
  let isUnreported = false;
  try {
    // Other tabs may have kept the session open, so the answer carries the time that is left. A session
    // that has ended, or belongs to someone else by now, answers 401, and the API client hands that to
    // signed-out.ts.
    const data = await api.get<MeNow>("/me", { background: step === "ask", timeoutMs: ANSWER_WITHIN_MS });
    noteConfirmWays(data);
    session.signsOutAt = Date.now() + data.signsOutInMs;
    serverSilent = false;
    // The session was open all along, so whoever touched the page during the question is at work in it.
    isUnreported = step === "ask" && heldInputAt > Math.max(lastInputAt, lastActivity.reportedAt);
    lastInputAt = Math.max(lastInputAt, heldInputAt);
  } catch (error) {
    serverSilent = !(error instanceof ApiError && error.status === 401);
    // Typing that went on while this question was out counts too, now that it got no answer.
    if (serverSilent && editedAt >= now) lastInputAt = Math.max(lastInputAt, editedAt);
    // Offline or a server error says nothing about the session; the next check asks again. An admin that
    // moved to another address answers 404 for good, so then the time already known decides.
    if (error instanceof ApiError && error.status === 404 && now >= session.signsOutAt && isAway()) onAbandoned();
  } finally {
    asking = false;
  }
  // The question itself did not count as activity, and the limit may be seconds away.
  if (isUnreported && Date.now() - lastInputAt <= REPORT_EVERY_MS) await check(RECHECK_MS, true);
}

/** Neither a search, a code from an email, a file picked, which is read at once, a switch that saves as it changes, nor a control that only looks something up or changes what a list shows is work to lose. */
export const isNoWork = (field: EventTarget | null): boolean =>
  (field instanceof HTMLInputElement && (field.type === "search" || field.type === "file" || field.autocomplete === "one-time-code" || field.dataset.savesAtOnce !== undefined)) ||
  ((field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.dataset.viewOnly !== undefined);

/** A page kept for copying is cleared by the first input after its time, before the timer that a sleep held up. */
function clearKeptTooLong(): void {
  if (session.keptToCopy && !session.me && Date.now() - lastInputAt >= COPY_TIME_MS) onAbandoned();
}

/** Notes input on the page: what was typed, and that someone is there. */
function noticeInput(event: Event): void {
  const field = event.target;
  if (event.type === "input" && !isNoWork(field)) markEdited(field instanceof Element ? field : null);
  noticePresence();
}

/** Notes that someone is at the page, and tells the server at once after a pause. */
function noticePresence(): void {
  clearKeptTooLong();
  const now = Date.now();
  // After an absence the first click can come before any timer, and the time known here may be out of
  // date: an owner may have shortened the limit. So the server is asked first, and whoever woke the
  // computer does not count as the person who left.
  if (session.me && isAway(now)) {
    heldInputAt = now;
    if (!serverSilent || now - askedAt >= CHECK_EVERY_MS) void check();
    return;
  }
  lastInputAt = now;
  // The limit may be seconds away. Tries are kept apart, so typing while offline sends no request per key.
  if (session.me && now - Math.max(lastActivity.reportedAt, triedReportAt) >= CHECK_EVERY_MS) void check();
}

/**
 * Counts what someone does inside a frame, such as reading through a theme preview: its events never reach this
 * document. Nothing in there is work of the admin's, so it counts as presence only. Safari runs no listener in
 * a sandboxed frame without scripts, so the frame's scroll position is watched too. Returns how to stop.
 */
export function watchFrame(frame: HTMLIFrameElement): () => void {
  let scrolledTo = 0;
  const scrollTop = () => {
    try {
      return frame.contentWindow?.scrollY ?? 0;
    } catch {
      // The frame left the site's origin.
      return 0;
    }
  };
  frame.addEventListener("load", () => {
    scrolledTo = scrollTop();
    noticePresence();
    for (const type of ACTIVITY_EVENTS) frame.contentDocument?.addEventListener(type, noticePresence, { capture: true, passive: true });
  });
  const timer = setInterval(() => {
    const now = scrollTop();
    if (now === scrolledTo) return;
    scrolledTo = now;
    noticePresence();
  }, FRAME_CHECK_EVERY_MS);
  return () => clearInterval(timer);
}

export function watchIdle(abandon: OnAbandoned): void {
  onAbandoned = abandon;
  for (const type of ACTIVITY_EVENTS) document.addEventListener(type, noticeInput, { capture: true, passive: true });
  setInterval(() => void check(), CHECK_EVERY_MS);
  // Timers are slowed or stopped in a hidden tab and while the computer sleeps, so coming back asks at once.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void check(CHECK_EVERY_MS);
  });
}
