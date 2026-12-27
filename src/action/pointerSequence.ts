// A trusted second click can land on a *different* control when a result
// replaces the chooser, a modal opens or Scan again returns home. Browsers
// can report detail = 1 for both clicks and adjust touch coordinates to the
// nearest button. Use proximity only after a screen change or a link launch.
const REPEAT_INTERVAL_MS = 500;
const REPEAT_DISTANCE_PX = 24;

type Click = Pick<MouseEvent, "isTrusted" | "detail" | "timeStamp" | "clientX" | "clientY">;

export class PointerSequence {
  // Do not keep the event, its target or a reference to the retired scan.
  #last: { x: number; y: number; at: number; retired: boolean } | null = null;

  reset(): void {
    this.#last = null;
  }

  retire(): void {
    if (this.#last) this.#last.retired = true;
  }

  repeated(event: Click): boolean {
    // Keyboard, assistive activation and forwarded synthetic clicks have no
    // useful pointer count. Leave authorization to the action brokers.
    if (!event.isTrusted || event.detail === 0) return false;
    const { clientX: x, clientY: y, timeStamp: at } = event;
    const last = this.#last;
    if (last?.retired && at >= last.at && at - last.at <= REPEAT_INTERVAL_MS &&
        Math.hypot(x - last.x, y - last.y) <= REPEAT_DISTANCE_PX) {
      last.at = at;
      return true;
    }
    this.#last = { x, y, at, retired: false };
    return false;
  }
}
