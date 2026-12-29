import { expect, it } from "vitest";
import { isDevelopmentBuild } from "../../src/app/deployment";

const release = "v1.0.0+" + "a".repeat(40);

it("keeps the development notice on Pages even with complete release settings", () => {
  for (const host of ["qrwarden.pages.dev", "preview.qrwarden.pages.dev", "QRWARDEN.pages.dev."]) {
    expect(isDevelopmentBuild(host, release, "public", "owner")).toBe(true);
  }
});

it("labels placeholders and local builds without asserting that any other copy is verified", () => {
  const host = "reader.example";
  expect(isDevelopmentBuild(host, release, "<SET_MINISIGN_PUBLIC_KEY>", "owner")).toBe(true);
  expect(isDevelopmentBuild(host, release, "public", "<SET_DNS_RELEASE_KEY_OWNER>")).toBe(true);
  expect(isDevelopmentBuild(host, "v1.0.0+" + "0".repeat(40), "public", "owner")).toBe(true);
  expect(isDevelopmentBuild(host, release, "public", "owner")).toBe(false);
});
