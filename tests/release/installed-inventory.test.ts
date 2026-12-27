import path from "node:path";
import { describe, expect, it } from "vitest";

import { checkedInventory } from "../../scripts/release/generate-license-report.mjs";

const root = path.resolve("inventory-fixture");
const location = "node_modules/@example/fixture";
const nested = `node_modules/parent/${location}`;
const locked = {
  license: "MIT", version: "1.0.0", integrity: "sha512-example",
  resolved: "https://registry.npmjs.org/@example/fixture/-/fixture-1.0.0.tgz",
};
const packages = { [location]: locked, [nested]: { ...locked, optional: true } };
function installed(at = location) {
  const directory = path.join(root, at);
  return { ...locked, name: "@example/fixture", location: at, path: directory, realpath: directory };
}

describe("installed license inventory", () => {
  it("requires all mandatory entries and collapses identical nested copies", () => {
    const single = checkedInventory(root, packages, [installed()]);
    expect(Object.keys(single)).toEqual(["@example/fixture@1.0.0"]);
    expect(checkedInventory(root, packages, [installed(), installed(nested)])).toEqual(single);
    expect(() => checkedInventory(root, packages, [installed(nested)])).toThrow("absent");
    expect(() => checkedInventory(root, packages, [])).toThrow("missing");
  });

  it.each([
    { realpath: path.resolve("elsewhere") },
    { location: "node_modules/unlisted" },
    { name: "other" },
    { license: "ISC" },
    { version: "2.0.0" },
    { resolved: "https://example.org/other.tgz" },
  ])("rejects mismatched installed metadata %o", (change) => {
    expect(() => checkedInventory(root, packages, [{ ...installed(), ...change }])).toThrow("differs");
  });

  it("rejects duplicate locations and inconsistent archives of one version", () => {
    expect(() => checkedInventory(root, packages, [installed(), installed()])).toThrow("differs");
    const conflict = { ...packages, [nested]: { ...locked, integrity: "sha512-other" } };
    expect(() => checkedInventory(root, conflict, [installed(), installed(nested)])).toThrow("conflicting");
  });
});
