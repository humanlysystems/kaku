// What the admin does when a request is answered "sign in to continue" (admin/src/signed-out.ts).

import { describe, expect, it } from "vitest";
import { otherPersonHandler, type SignedOutParts, signedOutHandler, type WhoNow } from "#admin/signed-out";

function page(over: Partial<SignedOutParts> & { who: WhoNow }) {
  const seen: string[] = [];
  let person: string | null = "asha";
  const parts: SignedOutParts = {
    whoNow: async () => over.who,
    person: () => person,
    isKept: () => false,
    lastEditAt: () => 0,
    screen: () => 1,
    isAway: () => false,
    isPublic: () => false,
    forget: () => void (seen.push("forgot"), (person = null)),
    mayLeave: async () => (seen.push("asked"), true),
    stay: () => void (seen.push("stayed"), (person = null)),
    toSignIn: () => void (seen.push("sign-in"), (person = null)),
    toOtherPerson: () => void seen.push("other"),
    ...over,
  };
  return { seen, handle: signedOutHandler(parts) };
}

describe("a request that shows someone else is signed in", () => {
  it("leaves a public screen opened since as it is, unless a sign-in on it is going somewhere", () => {
    const seen: string[] = [];
    let isPublic = true;
    const handOver = otherPersonHandler({ isPublic: () => isPublic, forget: () => void seen.push("forgot"), toOtherPerson: (path = "/") => void seen.push(path) });
    handOver();
    handOver("/posts");
    isPublic = false;
    handOver();
    expect(seen).toEqual(["forgot", "/posts", "/"]);
  });
});

describe("a request answered with sign in to continue", () => {
  it("changes nothing when only that request's cookie was old, or the server cannot be reached", async () => {
    for (const who of ["same", "unknown"] as const) {
      const { seen, handle } = page({ who });
      await handle();
      expect(seen).toEqual([]);
    }
  });

  it("leaves a screen that needs nobody signed in as it is, so an emailed link is not lost", async () => {
    for (const who of ["ended", "other"] as const)
      for (const away of [true, false]) {
        const { seen, handle } = page({ who, isPublic: () => true, isAway: () => away });
        await handle();
        expect(seen).toEqual(["forgot"]);
      }
  });

  it("asks someone at work before leaving, and lets them stay to copy", async () => {
    const leaving = page({ who: "ended" });
    await leaving.handle();
    expect(leaving.seen).toEqual(["asked", "sign-in"]);
    const staying = page({ who: "ended", mayLeave: async () => false });
    await staying.handle();
    await staying.handle();
    expect(staying.seen).toEqual(["stayed"]);
  });

  it("clears the page without asking when nobody is there, even over an open question", async () => {
    let away = false;
    const { seen, handle } = page({ who: "ended", isAway: () => away, mayLeave: () => new Promise(() => undefined) });
    void handle();
    await new Promise((resolve) => setTimeout(resolve));
    away = true;
    await handle();
    expect(seen).toEqual(["sign-in"]);
  });

  it("clears the page when whoever answers the question has only just woken the computer", async () => {
    for (const goes of [true, false]) {
      let away = false;
      const { seen, handle } = page({ who: "ended", isAway: () => away, mayLeave: async () => ((away = true), goes) });
      await handle();
      expect(seen).toEqual(["sign-in"]);
    }
  });

  it("leaves the screen when someone else signed in from another tab", async () => {
    const { seen, handle } = page({ who: "other" });
    await handle();
    expect(seen).toEqual(["other"]);
  });

  it("leaves the new person signed in when they arrive while the question is open", async () => {
    let person = "asha";
    const { seen, handle } = page({ who: "ended", person: () => person, mayLeave: async () => ((person = "ben"), false) });
    await handle();
    expect(seen).toEqual([]);
  });

  it("keeps someone who signed in again while the question was open", async () => {
    for (const going of [true, false]) {
      const answers: WhoNow[] = ["ended", "same"];
      const { seen, handle } = page({ who: "ended", whoNow: async () => answers.shift() ?? "same", mayLeave: async () => going });
      await handle();
      expect(seen).toEqual([]);
    }
  });

  it("asks about the screen that is open now when Back closed the question with its own", async () => {
    let screen = 1;
    const asked: number[] = [];
    // The next screen holds no work, so nothing keeps the page there.
    const { seen, handle } = page({ who: "ended", screen: () => screen, mayLeave: async () => (asked.push(screen), screen === 1 ? ((screen = 2), false) : true) });
    await handle();
    expect(asked).toEqual([1, 2]);
    expect(seen).toEqual(["sign-in"]);
  });

  it("leaves a public screen as it is when Back opened it while the question was open", async () => {
    for (const since of ["ended", "other", "unknown"] as const) {
      const answers: WhoNow[] = ["ended", since];
      let screen = 1;
      const { seen, handle } = page({ who: since, whoNow: async () => answers.shift() ?? since, screen: () => screen, isPublic: () => screen === 2, mayLeave: async () => ((screen = 2), false) });
      await handle();
      expect(seen).toEqual(["forgot"]);
    }
  });

  it("is settled for every refusal only once it is decided whether the page stays", async () => {
    let answer: (who: WhoNow) => void = () => undefined;
    const { seen, handle } = page({ who: "same", whoNow: () => new Promise((resolve) => (answer = resolve)) });
    let settled = 0;
    const all = Promise.all([handle(), handle()].map((one) => one.then(() => (settled += 1))));
    await new Promise((resolve) => setTimeout(resolve));
    expect(settled).toBe(0);
    answer("same");
    await all;
    expect([settled, seen]).toEqual([2, []]);
  });

  it("asks again about work typed while the server was asked for the last time", async () => {
    let edits = 0;
    const answers: WhoNow[] = ["ended", "ended", "ended"];
    const asked: number[] = [];
    const { seen, handle } = page({
      who: "ended",
      lastEditAt: () => edits,
      whoNow: async () => (answers.length === 2 && (edits += 1), answers.shift() ?? "ended"),
      mayLeave: async () => (asked.push(edits), edits === 0),
    });
    await handle();
    expect(asked).toEqual([0, 1]);
    expect(seen).toEqual(["stayed"]);
  });

  it("gives up a page kept for copying once the browser is someone else's, and only then", async () => {
    for (const who of ["same", "ended", "unknown", "other"] as const) {
      const { seen, handle } = page({ who, person: () => null, isKept: () => true });
      await handle();
      expect(seen).toEqual(who === "other" ? ["other"] : []);
    }
  });

  it("asks the server once for several refusals at the same moment", async () => {
    let asked = 0;
    const { handle } = page({ who: "same", whoNow: async () => ((asked += 1), "same") });
    await Promise.all([handle(), handle(), handle()]);
    expect(asked).toBe(1);
  });
});
