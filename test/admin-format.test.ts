import { describe, expect, it } from "vitest";
import { clockDayTime, clockTime, fileSize, firstWords, formatLongDay, noteCounter, shortDate } from "#admin/components/format";

const NOW = new Date(2026, 11, 21, 18, 0);
const at = (year: number, month: number, day: number, hour = 9, minute = 41) => new Date(year, month - 1, day, hour, minute).toISOString();

describe("dates and sizes in the admin", () => {
  it("names the year only when it is another one", () => {
    expect(shortDate(at(2026, 12, 20), NOW)).toBe("20 Dec");
    expect(shortDate(at(2025, 12, 20), NOW)).toBe("20 Dec 2025");
    expect(shortDate(at(2026, 9, 3), NOW)).toBe("3 Sep");
  });

  it("gives a time for today, then yesterday, then the date", () => {
    expect([clockTime(at(2026, 12, 21), NOW), clockTime(at(2026, 12, 20), NOW), clockTime(at(2026, 12, 19), NOW)]).toEqual(["09:41", "yesterday", "19 Dec"]);
    expect([clockDayTime(at(2026, 12, 21), NOW), clockDayTime(at(2026, 12, 20, 22, 3), NOW), clockDayTime(at(2026, 12, 19), NOW)]).toEqual(["Today 09:41", "Yesterday 22:03", "19 Dec, 09:41"]);
  });

  it("puts a comma after the weekday", () => {
    expect(formatLongDay(NOW)).toBe("Monday, 21 December");
  });

  it("drops the decimal once it says nothing", () => {
    expect([500, 2048, 2.44 * 1024 ** 2, 22.3 * 1024 ** 2, 3.21 * 1024 ** 3].map(fileSize)).toEqual(["500 B", "2 KB", "2.4 MB", "22 MB", "3.2 GB"]);
  });

  it("cuts a preview between words", () => {
    expect(firstWords("Short\n\nand sweet", 42)).toBe("Short and sweet");
    expect(firstWords("I walked the ridge, and then the fog came in", 20)).toBe("I walked the ridge…");
    expect(firstWords("Donaudampfschifffahrt", 10)).toBe("Donaudampf…");
  });
});

describe("the note box's counter", () => {
  it("counts down, turns amber at 20 left and red when over", () => {
    expect(noteCounter(0)).toEqual({ text: "500 left", state: "" });
    expect(noteCounter(479)).toEqual({ text: "21 left", state: "" });
    expect(noteCounter(480)).toEqual({ text: "20 left", state: "warn" });
    expect(noteCounter(500)).toEqual({ text: "0 left", state: "warn" });
    expect(noteCounter(515)).toEqual({ text: "15 over", state: "over" });
  });
});
