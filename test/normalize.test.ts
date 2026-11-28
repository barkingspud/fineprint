import { describe, expect, it } from "vitest";
import { addMonths, anniversariesReached, normalizeName, periodBounds, quarterKey, roundCents } from "../src/engine/normalize";

describe("dates", () => {
  it("adds months and clamps to the end of short months", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-03-15", -12)).toBe("2025-03-15");
  });

  it("counts anniversaries including the first increase date", () => {
    expect(anniversariesReached("2026-06-01", "2026-05-31")).toBe(0);
    expect(anniversariesReached("2026-06-01", "2026-06-01")).toBe(1);
    expect(anniversariesReached("2026-06-01", "2027-05-31")).toBe(1);
    expect(anniversariesReached("2026-06-01", "2027-06-01")).toBe(2);
  });

  it("finds month and quarter bounds", () => {
    expect(periodBounds("2026-02-14", "month")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(periodBounds("2026-08-14", "quarter")).toEqual({ start: "2026-07-01", end: "2026-09-30" });
    expect(quarterKey("2026-12-31")).toBe("2026-Q4");
  });
});

describe("names and rounding", () => {
  it("ignores punctuation and legal suffixes", () => {
    expect(normalizeName("Wren & Finch Architects, LLC")).toBe("wren and finch architects");
  });
  it("rounds half away from zero", () => {
    expect(roundCents(2048.5)).toBe(2049);
    expect(roundCents(-2048.5)).toBe(-2049);
    expect(roundCents(7166.25)).toBe(7166);
  });
});
