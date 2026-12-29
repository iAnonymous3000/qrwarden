import { describe, expect, it } from "vitest";
import { browserTestPort } from "../browserPort";

describe("browser test server ports", () => {
  it("keeps separate defaults and preserves each suite's decimal spelling rules", () => {
    expect(browserTestPort("QRWARDEN_TEST_PORT", {})).toBe("4173");
    expect(browserTestPort("QRWARDEN_ACCEPTANCE_PORT", {})).toBe("4174");
    expect(browserTestPort("QRWARDEN_TEST_PORT", { QRWARDEN_TEST_PORT: "04173" })).toBe("4173");
    expect(() => browserTestPort("QRWARDEN_ACCEPTANCE_PORT", { QRWARDEN_ACCEPTANCE_PORT: "04174" }))
      .toThrow(TypeError);
    expect(() => browserTestPort("QRWARDEN_TEST_PORT", { QRWARDEN_TEST_PORT: "04190" }))
      .toThrow(/4190 is blocked by browsers/u);
  });

  it.each(["QRWARDEN_TEST_PORT", "QRWARDEN_ACCEPTANCE_PORT"] as const)(
    "rejects Fetch-blocked and invalid %s settings before starting a server", (name) => {
      for (const value of ["1", "22", "53", "554", "2049", "4190", "6667", "10080"]) {
        expect(() => browserTestPort(name, { [name]: value })).toThrow(name + " " + value + " is blocked by browsers");
      }
      for (const value of ["", "0", "-1", "4174 ", "+4174", "1e4", "4.5", "65536"]) {
        expect(() => browserTestPort(name, { [name]: value })).toThrow(name);
      }
      for (const value of ["4189", "4191", "65535"]) {
        expect(browserTestPort(name, { [name]: value })).toBe(value);
      }
    },
  );
});
