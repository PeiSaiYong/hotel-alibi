import { SEEN_KEY, TAUGHT_KEY } from "./storage";

/**
 * Things the game shows a player once and then remembers on this device.
 * "seen": a control that has introduced itself. "taught": a teaching note
 * that has been shown. "Start over" forgets both.
 */
export type ShownKind = "seen" | "taught";

const KEYS: Record<ShownKind, string> = { seen: SEEN_KEY, taught: TAUGHT_KEY };

function load(kind: ShownKind): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEYS[kind]) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** True once `markShown` has been called for this id on this device. */
export function wasShown(kind: ShownKind, id: string): boolean {
  return load(kind).includes(id);
}

/** Remembers that this id has been shown. If the browser will not store it, it is simply shown again next time. */
export function markShown(kind: ShownKind, id: string): void {
  const ids = load(kind);
  if (ids.includes(id)) return;
  try {
    window.localStorage.setItem(KEYS[kind], JSON.stringify([...ids, id]));
  } catch {
    /* private mode or quota: nothing is remembered */
  }
}
