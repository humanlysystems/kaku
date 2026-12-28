// What the admin does when a request is answered "sign in to continue". The session may have ended,
// or the request may have carried a cookie that a confirmation in another tab replaced meanwhile, so
// the server is asked once more with the cookie the browser holds now.

export type WhoNow = "same" | "other" | "ended" | "unknown";

export interface SignedOutParts {
  /** Who the browser's current cookie belongs to. Never counts as activity, never calls back here. */
  whoNow: () => Promise<WhoNow>;
  /** The id of the person this page belongs to, or null once nobody is signed in. */
  person: () => string | null;
  /** Whether the session ended and the page was kept for copying. */
  isKept: () => boolean;
  /** When something on the page last changed. */
  lastEditAt: () => number;
  /** The screen that is open, as a number that changes with it. */
  screen: () => number;
  /** Whether nobody is at the page. */
  isAway: () => boolean;
  /** Whether the screen works with nobody signed in, such as the one an emailed link opens. */
  isPublic: () => boolean;
  /** Notes that nobody is signed in and leaves the screen as it is. */
  forget: () => void;
  /** Asks about unsaved work; true when there is none or the person goes ahead. */
  mayLeave: () => Promise<boolean>;
  /** Keeps the page for copying, with nobody signed in. */
  stay: () => void;
  toSignIn: () => void;
  /** Someone else signed in from another tab: this screen is not theirs. */
  toOtherPerson: () => void;
}

/**
 * Starts the admin afresh when a request shows that someone else is signed in by now. The request may belong
 * to a screen left since: a public one needs nobody signed in and stays, unless `path` says where a sign-in
 * on it was going.
 */
export const otherPersonHandler =
  (parts: Pick<SignedOutParts, "isPublic" | "forget"> & { toOtherPerson: (path?: string) => void }) =>
  (path?: string): void =>
    path === undefined && parts.isPublic() ? parts.forget() : parts.toOtherPerson(path);

/** The promise is settled once it is decided whether the page stays; refusals at the same moment share one decision. */
export function signedOutHandler(parts: SignedOutParts): () => Promise<void> {
  let checking = false;
  let asking: Promise<void> | null = null;
  let decision = Promise.resolve();
  const decide = async () => {
    const person = parts.person();
    if (!(person || parts.isKept())) return;
    checking = true;
    const who = await parts.whoNow().finally(() => (checking = false));
    // An emailed link has left the address bar by now, so replacing its screen would lose it.
    if (parts.isPublic() && (who === "ended" || who === "other")) return parts.forget();
    if (who === "other") return parts.toOtherPerson();
    if (!person || who !== "ended" || parts.person() !== person) return;
    // With nobody there nothing stays on screen, even while the question below is still open.
    if (parts.isAway()) return parts.toSignIn();
    asking ??= askAndLeave(parts, person).finally(() => (asking = null));
    await asking;
  };
  return () => (checking ? decision : (decision = decide()));
}

/** Asks about unsaved work until the answer covers everything typed, then leaves or keeps the page. */
async function askAndLeave(parts: SignedOutParts, person: string): Promise<void> {
  for (;;) {
    const asked = parts.screen();
    const going = await parts.mayLeave();
    // The question closes unanswered when someone else signs in meanwhile; their session is not touched.
    if (parts.person() !== person) return;
    const answeredAt = parts.lastEditAt();
    // They may have signed in again from another tab while the question was open.
    const since = await parts.whoNow();
    if (parts.person() !== person || since === "same") return;
    // Back or Forward may have opened such a screen meanwhile; the session was over before the question.
    if (parts.isPublic()) return parts.forget();
    if (since === "other") return parts.toOtherPerson();
    // The first press after a sleep can answer the question, and says nothing about who woke the computer.
    if (since === "ended" && parts.isAway()) return parts.toSignIn();
    // Back or Forward closes the question with its screen, which answers nothing about the one that is open now.
    if (!going && parts.screen() === asked) return parts.stay();
    // The page took typing while the server was asked, so that work has not been asked about yet.
    if (going && parts.lastEditAt() === answeredAt) return parts.toSignIn();
  }
}
