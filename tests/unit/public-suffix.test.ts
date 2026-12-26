import { afterEach, describe, expect, it, vi } from "vitest";

import { registrableDomain } from "../../src/analyzer/publicSuffix";
import { PUBLIC_SUFFIX_SNAPSHOT } from "../../src/data/publicSuffixSnapshot";

afterEach(() => {
  vi.doUnmock("../../src/data/publicSuffixSnapshot");
  vi.resetModules();
});

describe("complete Public Suffix List snapshot", () => {
  it("pins the complete canonical snapshot and canonicalizes Unicode rules", () => {
    expect(PUBLIC_SUFFIX_SNAPSHOT).toMatchObject({
      sourceVersion: "2026-12-23_14-22-00_UTC",
      sourceCommit: "fb7b2f6c14cfb03225337305b59adbc9a0fadc1e",
      sourceSha256: "1e517643606d13f3eff2f0b10e76e2617a257784f0737cd1e75e11134b6b52c7",
      completeness: "complete",
    });
    expect(PUBLIC_SUFFIX_SNAPSHOT.icannRules).toHaveLength(6_929);
    expect(PUBLIC_SUFFIX_SNAPSHOT.privateRules).toHaveLength(3_374);
    expect(PUBLIC_SUFFIX_SNAPSHOT.wildcardRules).toHaveLength(16);
    expect(PUBLIC_SUFFIX_SNAPSHOT.privateWildcardRules).toHaveLength(310);
    expect(PUBLIC_SUFFIX_SNAPSHOT.exceptionRules).toHaveLength(8);
    expect(PUBLIC_SUFFIX_SNAPSHOT.privateExceptionRules).toHaveLength(0);
    expect(PUBLIC_SUFFIX_SNAPSHOT.icannRules).toContain("xn--55qx5d.cn");
  });

  // The upstream PSL suite expects null on a leading dot. Other empty
  // labels must not be silently deleted to construct a different domain.
  it.each([".example.com", ".example.example", "a..example.com", "example.com.."])(
    "declines to infer a registrable domain for %s",
    (hostname) => {
      expect(registrableDomain(hostname)).toEqual({
        registrableDomain: null, publicSuffix: "", section: "default",
      });
    },
  );

  it("still accepts a single root dot and folds ASCII case", () => {
    expect(registrableDomain("WWW.Example.COM.")).toEqual({
      registrableDomain: "example.com", publicSuffix: "com", section: "icann",
    });
  });

  it("keeps tenants distinct under the new private wildcard rules", () => {
    expect(registrableDomain("tenant.workspace.replit.dev")).toEqual({
      publicSuffix: "workspace.replit.dev",
      registrableDomain: "tenant.workspace.replit.dev",
      section: "private",
    });
  });

  it("resolves exact, wildcard, and exception rules with the correct section", () => {
    expect(registrableDomain("www.example.com")).toEqual({
      registrableDomain: "example.com",
      publicSuffix: "com",
      section: "icann",
    });
    expect(registrableDomain("a.foo.ck")).toEqual({
      registrableDomain: "a.foo.ck",
      publicSuffix: "foo.ck",
      section: "icann",
    });
    expect(registrableDomain("a.www.ck")).toEqual({
      registrableDomain: "www.ck",
      publicSuffix: "ck",
      section: "icann",
    });
    expect(registrableDomain("foo.github.io")).toEqual({
      registrableDomain: "foo.github.io",
      publicSuffix: "github.io",
      section: "private",
    });
    expect(registrableDomain("app.tenant.compute.amazonaws.com")).toEqual({
      registrableDomain: "app.tenant.compute.amazonaws.com",
      publicSuffix: "tenant.compute.amazonaws.com",
      section: "private",
    });
  });

  it("keeps unknown suffixes on the prevailing default rule", () => {
    expect(registrableDomain("www.example.invalid-local-tld")).toEqual({
      registrableDomain: "example.invalid-local-tld",
      publicSuffix: "invalid-local-tld",
      section: "default",
    });
  });
});

describe("PRIVATE exception behavior", () => {
  it("returns the PRIVATE section for synthetic private wildcard and exception rules", async () => {
    vi.resetModules();
    vi.doMock("../../src/data/publicSuffixSnapshot", () => ({
      PUBLIC_SUFFIX_SNAPSHOT: {
        icannRules: ["test"],
        privateRules: [],
        wildcardRules: [],
        privateWildcardRules: ["private.test"],
        exceptionRules: [],
        privateExceptionRules: ["city.private.test"],
      },
    }));
    const mocked = await import("../../src/analyzer/publicSuffix");

    expect(mocked.registrableDomain("app.tenant.private.test")).toEqual({
      registrableDomain: "app.tenant.private.test",
      publicSuffix: "tenant.private.test",
      section: "private",
    });
    expect(mocked.registrableDomain("app.city.private.test")).toEqual({
      registrableDomain: "city.private.test",
      publicSuffix: "private.test",
      section: "private",
    });
  });
});
