import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The game teaches each thing once per device. It remembers what it has
 * already taught under two names in the browser's store:
 *   alibi.seen.v1    controls that have already introduced themselves
 *   alibi.taught.v1  teaching notes already shown
 * "Start over" must wipe both, so a player who starts the night again is
 * taught again. Everything "Start over" wiped before, it still wipes; the
 * sound settings and the player's leaderboard handle still stay.
 *
 * This file needs the change to src/web/lib/storage.ts that exports the two
 * names and adds them to startOver(). Until that change is in, it fails.
 */

/** A browser store held in memory. */
class MemoryStorage {
  private readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  keys(): string[] {
    return [...this.items.keys()].sort();
  }
}

type Storage = typeof import("../src/web/lib/storage");

/**
 * The two names, read loosely: before the storage change they are not
 * exported at all, and this file should then fail its tests, not the type check.
 */
type TeachingKeys = { SEEN_KEY?: unknown; TAUGHT_KEY?: unknown };

const SEEN = "alibi.seen.v1";
const TAUGHT = "alibi.taught.v1";

describe("Starting over, and what the game has already taught", () => {
  let local: MemoryStorage;
  let session: MemoryStorage;
  let storage: Storage;

  beforeEach(async () => {
    local = new MemoryStorage();
    session = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
    vi.resetModules();
    storage = await import("../src/web/lib/storage");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A device in the middle of a night: an act won, a call on the line, things taught, sound and handle set. */
  const midNight = () => {
    storage.rememberGate();
    storage.saveCleared("hotel-alibi-level-1", "clue", {
      sessionId: crypto.randomUUID(),
      sessionToken: crypto.randomUUID(),
      messages: 4,
      house: true,
    });
    local.setItem("alibi.catalog.v1", JSON.stringify({ scenarios: [{ id: "hotel-alibi-level-1" }] }));
    local.setItem("alibi.sound.v1", JSON.stringify({ on: false }));
    local.setItem(SEEN, JSON.stringify(["papers", "book"]));
    local.setItem(TAUGHT, JSON.stringify(["first-reply", "circle-a-sentence"]));
    session.setItem(
      "alibi.shift.v1",
      JSON.stringify({ state: { sessionId: crypto.randomUUID(), turns: [] }, sessionToken: crypto.randomUUID() }),
    );
    return storage.loadPlayer();
  };

  it("the store gives the two names to the code that reads and writes them", () => {
    const keys = storage as unknown as TeachingKeys;
    expect(keys.SEEN_KEY).toBe(SEEN);
    expect(keys.TAUGHT_KEY).toBe(TAUGHT);
  });

  it("starting over forgets what the game has already taught", () => {
    midNight();
    expect(local.getItem(SEEN)).not.toBeNull();
    expect(local.getItem(TAUGHT)).not.toBeNull();

    storage.startOver();

    expect(local.getItem(SEEN)).toBeNull();
    expect(local.getItem(TAUGHT)).toBeNull();
  });

  it("starting over still forgets the night, and still keeps the sound settings and the player's handle", () => {
    const player = midNight();

    storage.startOver();

    expect(storage.hasNight()).toBe(false);
    expect(storage.hasPassedGate()).toBe(false);
    expect(storage.loadProgress()).toEqual({});
    expect(storage.loadShift()).toBeNull();
    expect(storage.loadCatalog()).toBeNull();
    // what is left on the device: the sound settings and the handle, nothing else
    expect(local.keys()).toEqual(["alibi.player.v1", "alibi.sound.v1"]);
    expect(session.keys()).toEqual([]);
    expect(JSON.parse(local.getItem("alibi.sound.v1") as string)).toEqual({ on: false });
    expect(storage.loadPlayer().id).toBe(player.id);
  });

  it("starting over on a device that was never taught anything is harmless", () => {
    storage.rememberGate();
    expect(() => storage.startOver()).not.toThrow();
    expect(local.keys()).toEqual([]);
    expect(session.keys()).toEqual([]);
  });

  it("nothing else wipes the teaching marks: ending a call or closing the doors leaves them", () => {
    midNight();

    storage.clearShift();
    storage.forgetGate();

    expect(local.getItem(SEEN)).not.toBeNull();
    expect(local.getItem(TAUGHT)).not.toBeNull();
  });
});
