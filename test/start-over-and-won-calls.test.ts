import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

describe("Starting over, and the won calls kept for the leaderboard", () => {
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

  const call = (messages: number, house = true) => ({
    sessionId: crypto.randomUUID(),
    sessionToken: crypto.randomUUID(),
    messages,
    house,
  });

  it("keeps the best won call for an act: one the board counts first, then the fewer messages", () => {
    const first = call(6);
    storage.saveCleared("hotel-alibi-level-1", "clue", first);
    expect(storage.loadProgress()["hotel-alibi-level-1"].call).toEqual(first);

    // a slower win does not replace it
    storage.saveCleared("hotel-alibi-level-1", "clue", call(7));
    expect(storage.loadProgress()["hotel-alibi-level-1"].call).toEqual(first);

    // a quicker win on a model the player picked does not replace one the board counts
    storage.saveCleared("hotel-alibi-level-1", "clue", call(2, false));
    expect(storage.loadProgress()["hotel-alibi-level-1"].call).toEqual(first);

    // a quicker win on the house model does
    const better = call(3);
    storage.saveCleared("hotel-alibi-level-1", "clue", better);
    expect(storage.loadProgress()["hotel-alibi-level-1"].call).toEqual(better);

    // a win the board counts replaces one it does not, even when slower
    const picked = call(2, false);
    storage.saveCleared("hotel-alibi-level-2", "clue", picked);
    const counted = call(5);
    storage.saveCleared("hotel-alibi-level-2", "clue", counted);
    expect(storage.loadProgress()["hotel-alibi-level-2"].call).toEqual(counted);

    // clearing an act without a call to show (the lab, or an older save) keeps what was held
    storage.saveCleared("hotel-alibi-level-1", "later clue");
    expect(storage.loadProgress()["hotel-alibi-level-1"]).toMatchObject({ clue: "later clue", call: better });
  });

  it("knows when there is a night to come back to", () => {
    expect(storage.hasNight()).toBe(false);
    storage.saveCleared("hotel-alibi-level-1", "clue");
    expect(storage.hasNight()).toBe(true);
  });

  it("counts a call still on the line in this tab as a night to come back to", () => {
    session.setItem(
      "alibi.shift.v1",
      JSON.stringify({ state: { sessionId: crypto.randomUUID(), turns: [] }, sessionToken: crypto.randomUUID() }),
    );
    expect(storage.hasNight()).toBe(true);
    expect(storage.loadShift()?.house).toBe(true);
  });

  it("starting over forgets the night, and keeps the sound settings and the player's handle", () => {
    storage.rememberGate();
    storage.saveCleared("hotel-alibi-level-1", "clue", call(4));
    local.setItem("alibi.catalog.v1", JSON.stringify({ scenarios: [{ id: "hotel-alibi-level-1" }] }));
    local.setItem("alibi.sound.v1", JSON.stringify({ on: false }));
    session.setItem(
      "alibi.shift.v1",
      JSON.stringify({ state: { sessionId: crypto.randomUUID(), turns: [] }, sessionToken: crypto.randomUUID() }),
    );
    const player = storage.loadPlayer();

    storage.startOver();

    expect(storage.hasNight()).toBe(false);
    expect(storage.hasPassedGate()).toBe(false);
    expect(storage.loadProgress()).toEqual({});
    expect(storage.loadShift()).toBeNull();
    expect(storage.loadCatalog()).toBeNull();
    expect(session.keys()).toEqual([]);
    expect(local.keys()).toEqual(["alibi.player.v1", "alibi.sound.v1"]);
    expect(storage.loadPlayer().id).toBe(player.id);
  });

  it("gives each device one lasting handle, in the shape the house expects", () => {
    const player = storage.loadPlayer();
    expect(player.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(storage.loadPlayer().id).toBe(player.id);
    expect(JSON.parse(local.getItem("alibi.player.v1")!).id).toBe(player.id);

    storage.savePlayer({ ...player, alias: "The Velvet Fox, Table 14", tag: "0123456789ab", posted: ["a"] });
    expect(storage.loadPlayer()).toMatchObject({ id: player.id, alias: "The Velvet Fox, Table 14", posted: ["a"] });
  });
});
