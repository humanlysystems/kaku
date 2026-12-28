// Back and Forward on a screen with unsaved changes: the admin undoes the move while it asks, and
// neither undoing nor going ahead adds or drops a history entry, so Back still reaches every page.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installFakeDocument } from "./fake-dom";

let moves = 0;

/** A stand-in for the browser's session history. `go` fires popstate later, as browsers do. */
class FakeHistory {
  entries: { url: string; state: unknown }[] = [{ url: "/ctrl/", state: null }];
  index = 0;
  onPop: (state: unknown) => void = () => undefined;
  get state(): unknown {
    return this.entries[this.index]?.state ?? null;
  }
  pushState(state: unknown, _title: string, url: string): void {
    this.entries.splice(this.index + 1, Infinity, { url, state });
    this.index += 1;
  }
  replaceState(state: unknown, _title: string, url: string): void {
    this.entries[this.index] = { url, state };
  }
  go(delta: number): void {
    moves += 1;
    this.index += delta;
    queueMicrotask(() => this.onPop(this.state));
  }
}

const fakeHistory = new FakeHistory();
installFakeDocument();
// The router reads the address and closes open dialogs when it draws a screen.
Object.assign((globalThis as unknown as { document: object }).document, { querySelectorAll: () => [] });
Object.assign(globalThis, { history: fakeHistory, location: { pathname: "/ctrl/a", search: "" } });
let routerModule: typeof import("#admin/router");
let session: { me: unknown };

beforeAll(async () => {
  routerModule = await import("#admin/router");
  session = ((await import("#admin/session")) as unknown as { session: typeof session }).session;
  // Every popstate goes to the admin's handler; the person answers "Leave" unless a test says otherwise.
  fakeHistory.onPop = (state) => void routerModule.leaveByHistory({ state }, async () => answer);
});

let answer = true;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const unsavedScreen = { render: () => ({}), leaveWarning: () => "You have unsaved changes." };

/** X → B → A, with A drawn and holding unsaved changes. */
async function openThreePages(): Promise<void> {
  fakeHistory.entries = [{ url: "/ctrl/x", state: null }];
  fakeHistory.index = 0;
  routerModule.pushAddress("/ctrl/b");
  routerModule.pushAddress("/ctrl/a");
  await routerModule.render();
  routerModule.router.current = unsavedScreen;
}

describe("Back with unsaved changes", () => {
  beforeEach(async () => {
    answer = true;
    session.me = { id: "asha" };
    moves = 0;
    await openThreePages();
  });

  it("goes to the previous page after Leave and keeps every entry", async () => {
    fakeHistory.go(-1);
    await settle();
    await settle();
    expect(fakeHistory.entries.map((entry) => entry.url)).toEqual(["/ctrl/x", "/ctrl/b", "/ctrl/a"]);
    expect(fakeHistory.entries[fakeHistory.index]?.url).toBe("/ctrl/b");
  });

  it("stays on the page after Cancel and keeps every entry", async () => {
    answer = false;
    fakeHistory.go(-1);
    await settle();
    await settle();
    expect(fakeHistory.entries.map((entry) => entry.url)).toEqual(["/ctrl/x", "/ctrl/b", "/ctrl/a"]);
    expect(fakeHistory.entries[fakeHistory.index]?.url).toBe("/ctrl/a");
  });

  it("goes straight there from a page kept for copying, where nothing is asked", async () => {
    session.me = null;
    fakeHistory.go(-1);
    await settle();
    await settle();
    // Only the person's own move: undoing and repeating it would leave two moves under way at once.
    expect(moves).toBe(1);
    expect(fakeHistory.entries[fakeHistory.index]?.url).toBe("/ctrl/b");
  });
});
