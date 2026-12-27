import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import * as copyModule from "../../src/copy";
import { COPY } from "../../src/copy";

const SOURCE_SHA256: Readonly<Record<string, string>> = {
  "index.ts": "f3184dd54a38a6dfb1f9a03766712cdb8ea269898dddf1e0dbdaba1c3203a19c",
};
const RUNTIME_CONTRACT_SHA256 =
  "beec1f44aec5a8f55220641b1f1fcd4d0bebede2cba438e6d1610b08a7f094e2";
const COPY_KEY_COUNT = 268;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function materialize(key: string, value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    return JSON.stringify(value);
  }
  if (typeof value !== "function") {
    throw new TypeError(`Unexpected copy export type for ${key}`);
  }
  switch (key) {
    case "sharedSuffixNote":
      return (value as (suffix: string) => string)("pages.dev");
    case "reviewBody":
      return (value as (count: number) => string)(7);
    case "copyField":
    case "showField":
    case "hideField":
      return (value as (label: string) => string)("path");
    case "reportPathSegmentsHidden":
    case "reportUrlEntriesHidden":
      return [
        (value as (count: number) => string)(1),
        (value as (count: number) => string)(3),
      ].join(" | ");
    case "omittedFromDisplay":
      return [
        (value as (omitted: number, total?: number) => string)(3),
        (value as (omitted: number, total?: number) => string)(3, 12),
      ].join(" | ");
    case "partialField": {
      const describe = value as (missing?: number) => string;
      return [describe(), describe(1), describe(132)].join(" | ");
    }
    case "appearanceFollowing":
    case "appearanceUsing":
      return [
        (value as (theme: string) => string)("dark"),
        (value as (theme: string) => string)("light"),
      ].join(" | ");
    default:
      throw new TypeError(`Copy function ${key} needs an explicit snapshot input`);
  }
}

function renderedSnapshot(
  dictionary: Readonly<Record<string, unknown>>,
): readonly (readonly [string, string])[] {
  return Object.entries(dictionary).map(([key, value]) => [
    key,
    materialize(key, value),
  ]);
}

describe("reviewed copy contract", () => {
  it("advertises English consistently in public app and contact metadata", async () => {
    const asset = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
    const [shell, manifest, contact] = await Promise.all([
      asset("../../index.html"),
      asset("../../public/app.webmanifest"),
      asset("../../public/.well-known/security.txt"),
    ]);
    expect(shell).toMatch(/<html\s[^>]*\blang="en"/u);
    expect(JSON.parse(manifest)).toMatchObject({ lang: "en" });
    expect(contact.match(/^Preferred-Languages:.*$/gimu)).toEqual(["Preferred-Languages: en"]);
  });

  it("pluralizes review details for plain-language results", () => {
    expect(COPY.partialField(1)).toContain("1 character omitted");
    expect(COPY.partialField(132)).toContain("132 characters omitted");
    expect(COPY.reviewBody(1)).toContain("1 detail to review");
    expect(COPY.reviewBody(2)).toContain("2 details to review");
  });

  it("snapshots every source byte, runtime export, key, and rendered string", async () => {
    for (const [file, expected] of Object.entries(SOURCE_SHA256)) {
      const source = await readFile(
        new URL(`../../src/copy/${file}`, import.meta.url),
      );
      expect(sha256(source), file).toBe(expected);
    }

    expect(Object.keys(copyModule)).toEqual(["COPY"]);
    expect(Object.isFrozen(COPY)).toBe(true);
    const snapshot = renderedSnapshot(COPY);
    expect(snapshot).toHaveLength(COPY_KEY_COUNT);
    expect(
      snapshot.every(([key, value]) => key.length > 0 && value.length > 0),
    ).toBe(true);
    expect(sha256(JSON.stringify(snapshot))).toBe(RUNTIME_CONTRACT_SHA256);
  });
});
