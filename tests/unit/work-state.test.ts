import { describe, expect, it } from "vitest";
import { WorkState } from "../../src/app/workState";

describe("work generation", () => {
  it("retires callbacks even when switching sources without a pause", () => {
    const state = new WorkState();
    state.begin();
    const current = state.generation;
    state.begin();
    expect(state.generation).toBeGreaterThan(current);
    expect(state.suspended).toBe(false);
  });

  it("retires active callbacks once and resumes with a new generation", () => {
    const state = new WorkState();
    state.begin();
    const active = state.generation;
    state.suspend();
    const paused = state.generation;
    expect(paused).toBeGreaterThan(active);
    expect(state.suspended).toBe(true);
    state.suspend();
    expect(state.generation).toBe(paused);
    state.begin();
    expect(state.suspended).toBe(false);
    expect(state.generation).toBeGreaterThan(paused);
  });
});
