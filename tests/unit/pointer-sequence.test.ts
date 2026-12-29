import { describe, expect, it } from "vitest";
import { PointerSequence } from "../../src/action/pointerSequence";

const tap = (timeStamp: number, clientX = 224, clientY = 444) =>
  ({ timeStamp, clientX, clientY, detail: 1, isTrusted: true });

describe("one pointer sequence across views", () => {
  it("leaves a repeated action on an unchanged page alone", () => {
    const guard = new PointerSequence();
    expect(guard.repeated(tap(100))).toBe(false);
    expect(guard.repeated(tap(170))).toBe(false);
  });

  it("recognizes adjusted touch coordinates and keeps a burst together", () => {
    const guard = new PointerSequence();
    expect(guard.repeated(tap(200))).toBe(false);
    guard.retire();
    expect(guard.repeated(tap(300, 215, 435))).toBe(true);
    expect(guard.repeated(tap(725, 224, 452))).toBe(true);
    expect(guard.repeated(tap(1400))).toBe(false);
  });

  it("permits a distinct tap immediately, even after another transition", () => {
    const guard = new PointerSequence();
    guard.retire();
    expect(guard.repeated(tap(0))).toBe(false);
    guard.retire();
    guard.retire();
    expect(guard.repeated(tap(40, 70, 444))).toBe(false);
    expect(guard.repeated(tap(150))).toBe(false);
  });

  it("protects the exit through 24 CSS pixels and accepts a distinct nearby tap", () => {
    const guard = new PointerSequence();
    expect(guard.repeated(tap(100, 196, 590))).toBe(false);
    guard.retire();
    expect(guard.repeated(tap(150, 196, 566))).toBe(true);
    expect(guard.repeated(tap(200, 196, 565))).toBe(false);
  });

  it("ends a burst when the keyboard takes over", () => {
    const guard = new PointerSequence();
    guard.repeated(tap(10));
    guard.retire();
    guard.reset();
    guard.retire();
    expect(guard.repeated(tap(30))).toBe(false);
  });

  it("never filters zero-detail activation or lets synthetic clicks retire the guard", () => {
    const guard = new PointerSequence();
    guard.repeated(tap(100));
    guard.retire();
    expect(guard.repeated({ ...tap(200), detail: 0 })).toBe(false);
    expect(guard.repeated({ ...tap(240, 10, 10), isTrusted: false })).toBe(false);
    expect(guard.repeated(tap(300))).toBe(true);
  });
});
