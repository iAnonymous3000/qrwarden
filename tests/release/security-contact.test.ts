import { describe, expect, it } from "vitest";
import { checkSecurityContact, securityContactStatus } from "../../scripts/check-data-freshness.mjs";

const timestamp = "2027-07-16T00:00:00.000Z";
const field = "Expires: " + timestamp;
const end = Date.parse(timestamp);
const warning = end - 60 * 86_400_000;

describe("security contact renewal", () => {
  it("checks the shipped policy using an explicit clock", async () => {
    expect((await checkSecurityContact(0)).state).toBe("fresh");
    expect((await checkSecurityContact(8_640_000_000_000_000)).state).toBe("expired");
  });

  it.each([
    [warning - 1, "fresh"], [warning, "expiring"], [end - 1, "expiring"], [end, "expired"], [end + 1, "expired"],
  ] as const)("reports the exact warning and release boundaries at %i", (now, state) => {
    const result = securityContactStatus(`# Expires: example\r\n${field}\r\n`, now);
    expect(result.state).toBe(state);
    expect(result.message).toContain(timestamp);
  });

  it.each([
    "", "# " + field, field + "\n" + field, field + "\nexpires: invalid", field + "\n Expires : invalid",
    field + " extra", "Expires: 2027-02-29T00:00:00.000Z", "Expires: 2027-01-01T24:00:00.000Z",
    "Expires: 2027-07-16", "Expires: 2027-07-16T00:00:00.000",
  ])("treats missing, inconsistent and malformed dates as invalid (%#)", (content) => {
    expect(securityContactStatus(content, end).state).toBe("invalid");
  });
});
