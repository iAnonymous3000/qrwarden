import { describe, expect, it } from "vitest";

import { freshnessReport } from "../../scripts/check-data-freshness.mjs";

describe("analyzer snapshot freshness", () => {
  const now = Date.parse("2026-04-01T00:00:00Z");

  it.each(["2026-02-30", "2026-15-01", "2026-04-02", "2026-2-1"])(
    "rejects invalid or future capture date %s",
    (captured) => {
      const [psl] = freshnessReport({ publicSuffix: { captured } }, now);
      expect(psl).toMatchObject({ state: "invalid", remainingDays: null });
    },
  );

  it("accepts the exact 90-day boundary and expires immediately afterwards", () => {
    const data = { publicSuffix: { captured: "2026-01-01" } };
    expect(freshnessReport(data, now)[0]).toMatchObject({ state: "expiring", remainingDays: 0 });
    expect(freshnessReport(data, now + 1)[0]).toMatchObject({ state: "expired" });
  });

  it("tracks the domain registry and joint link service review independently of the IP registry", () => {
    const data = {
      ianaSpecialPurpose: { captured: "2026-03-31" },
      ianaSpecialUseDomains: { captured: "2025-12-31" },
      linkShorteners: { reviewed: "2026-01-22" },
    };
    const entries = freshnessReport(data, now);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "IANA special-purpose IP registries", state: "fresh" }),
      expect.objectContaining({ label: "IANA special-use domains", state: "expired" }),
      expect.objectContaining({ label: "Shorteners and publishing hosts", basis: "review", state: "expiring", remainingDays: 21 }),
    ]));
    const overdue = freshnessReport({ linkShorteners: { reviewed: "2025-12-31" } }, now);
    expect(overdue.find((entry) => entry.basis === "review")?.state).toBe("expired");
    expect(freshnessReport({}, now).every((entry) => entry.state === "invalid")).toBe(true);
  });
});
