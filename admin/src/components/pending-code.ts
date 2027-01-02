// Keep the address only while this sign-in page is open. Never persist an
// email address on disk or copy it to a newly opened tab.

import type { ScreenContext } from "../router";

let current: PendingCode | null = null;
/** How long an emailed code works; the address typed for it is not kept in the tab for longer. */
const PENDING_MS = 10 * 60_000;

export interface PendingCode {
  address: string;
  /** The server's message when it sends no more codes for a while; the code screen shows it. */
  paused: string | null;
  at: number;
}

const timeLeft = (pending: PendingCode): number => pending.at + PENDING_MS - Date.now();

let expiry: number | undefined;

export function forgetPendingCode(): void {
  window.clearTimeout(expiry);
  current = null;
}

function forgetOnTime(pending: PendingCode): void {
  window.clearTimeout(expiry);
  expiry = window.setTimeout(forgetPendingCode, timeLeft(pending));
}

export function rememberPendingCode(address: string, paused: string | null): void {
  const pending: PendingCode = { address, paused, at: Date.now() };
  current = pending;
  forgetOnTime(pending);
}

/** The code sign-in this tab is in the middle of, or null when there is none or its code has expired. */
export function pendingCode(): PendingCode | null {
  const pending = current;
  if (pending && timeLeft(pending) > 0) {
    forgetOnTime(pending);
    return pending;
  }
  forgetPendingCode();
  return null;
}

/** Runs `clear` when the code expires while the screen showing its address is still open. */
export function onCodeExpired(pending: PendingCode, onLeave: ScreenContext["onLeave"], clear: () => void): void {
  const timer = window.setTimeout(clear, timeLeft(pending));
  onLeave(() => window.clearTimeout(timer));
}
