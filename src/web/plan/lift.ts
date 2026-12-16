/**
 * Where the house plan was lifted from: the small tower beside the call,
 * measured as it was pressed. The plan screen reads it as it opens and travels
 * from there, as a paper does when it is picked up.
 */
let origin: { rect: DOMRect; at: number } | null = null;

/** How long a press is remembered: the plan screen may still be on its way the first time. */
const FRESH_MS = 1500;

export function liftFrom(rect: DOMRect | null): void {
  origin = rect ? { rect, at: performance.now() } : null;
}

/** The place the plan was just lifted from; null if it was opened some other way. */
export function takeLift(): DOMRect | null {
  return origin && performance.now() - origin.at < FRESH_MS ? origin.rect : null;
}
