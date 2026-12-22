import { describe, expect, it } from "vitest";
import { RELATIVE_TIME_SCRIPT, relativeTime } from "../src/lib/relative-time";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const before = (minutes: number) => relativeTime(new Date(NOW - minutes * 60_000).toISOString(), NOW, "en-GB");

describe("relative times", () => {
  it("says now, then minutes, hours and days, then the date", () => {
    expect(before(0)).toBe("now");
    expect(before(1)).toBe("1 minute ago");
    expect(before(5)).toBe("5 minutes ago");
    expect(before(120)).toBe("2 hours ago");
    expect(before(24 * 60)).toBe("yesterday");
    expect(before(3 * 24 * 60)).toBe("3 days ago");
    expect(before(20 * 24 * 60)).toContain("2 Dec 2026");
  });

  it("treats a clock that runs behind the server's as now", () => {
    expect(before(-3)).toBe("now");
  });

  it("words them in the page's language", () => {
    expect(relativeTime(new Date(NOW - 5 * 60_000).toISOString(), NOW, "de")).toBe("vor 5 Minuten");
  });

  it("sends the browser the same function, with nothing it would have to import", () => {
    expect(RELATIVE_TIME_SCRIPT).toContain("RelativeTimeFormat");
    expect(RELATIVE_TIME_SCRIPT).not.toMatch(/__name|__vite|import/);
  });
});
