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
});
