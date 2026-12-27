/** Clipboard callbacks and camera setup belong to a single scan generation. */
export class WorkState {
  #generation = 0;
  #suspended = false;

  get generation(): number {
    return this.#generation;
  }

  get suspended(): boolean {
    return this.#suspended;
  }

  begin(): void {
    this.#suspended = false;
    this.#generation += 1;
  }

  suspend(): void {
    if (this.#suspended) {
      return;
    }
    this.#suspended = true;
    this.#generation += 1;
  }
}
