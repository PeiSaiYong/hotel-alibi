import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The menu setting "Replies: spoken / at once" is remembered on the device.
 * It is the one new stored thing of the second sockets (package P1):
 *
 *   alibi.prefs.v1   in localStorage: how the player likes the game to behave
 *
 * Four rules come with it, and this file holds them in place:
 *   1. "Start over" keeps it, as it keeps the sound settings. Starting the
 *      night again is not a reason to forget how a player likes replies shown.
 *   2. It is read and written only through src/web/lib/prefs.ts.
 *   3. src/web/lib/prefs.ts is part of the game, not of the home page.
 *   4. src/web/lib/storage.ts (which is on the home page) gains nothing for
 *      it, except the key's name if prefs.ts wants to take the name from there.
 *
 * WAITING FOR PACKAGE P1. Until src/web/lib/prefs.ts exists, the tests under
 * "the file that owns the key" and "saving and reading the setting" fail, each
 * saying that the file is not there yet. The others are true before P1 and
 * must stay true after it.
 *
 * The names used here are the ones P1 fixed (contracts, 20.7 and 20.15):
 * loadPrefs(), savePrefs(), DEFAULT_PREFS and PREFS_KEY, and the stored form
 * {"replies":"spoken"} or {"replies":"atOnce"} ("atOnce" is one word).
 * prefs.ts is loaded by its address at run time, not by an import at the top,
 * so that this file still loads, and its other tests still run, before P1.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = "src/web";
const PREFS_FILE = "src/web/lib/prefs.ts";
const STORAGE_FILE = "src/web/lib/storage.ts";
const HOME_ENTRY = "src/web/main.tsx";
const PREFS = "alibi.prefs.v1";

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

/** What src/web/lib/prefs.ts exports, as contracts 20.7 has it. Written out here because the file is not on main yet. */
interface PrefsFile {
  DEFAULT_PREFS: Readonly<{ replies: string }>;
  PREFS_KEY: string;
  loadPrefs(): { replies: string };
  savePrefs(prefs: { replies: "spoken" | "atOnce" }): void;
}

const repoPath = (absolute: string) => relative(REPO_ROOT, absolute).split("\\").join("/");
const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const read = (file: string) => readFileSync(join(REPO_ROOT, file), "utf8");

/** Source with its comments blanked, so a key named in a comment is not taken for a use of it. */
function code(file: string): string {
  return read(file)
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Every script of the web app. */
function webScripts(folder = WEB): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...webScripts(path));
    else if (/\.(?:ts|tsx)$/.test(entry.name)) found.push(path);
  }
  return found.sort();
}

/** The scripts the home page downloads: the plain imports from its entry, followed to the end. An import() starts a later download and is not followed. */
function homePageScripts(): string[] {
  const seen = new Set<string>();
  const queue = [HOME_ENTRY];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of code(file).matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
      const address = match[1].replace(/[?#].*$/, "");
      if (!address.startsWith(".")) continue;
      const base = resolve(dirname(join(REPO_ROOT, file)), address);
      const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find(isFile);
      if (target && /\.(?:ts|tsx)$/.test(target)) queue.push(repoPath(target));
    }
  }
  return [...seen].sort();
}

/** Stops a test with a plain sentence while the file P1 creates is not there. */
function needPrefsFile(): void {
  expect(
    isFile(join(REPO_ROOT, PREFS_FILE)),
    `${PREFS_FILE} is not there yet. Package P1 (second sockets) creates it: it is the one file that reads and writes "${PREFS}".`,
  ).toBe(true);
}

describe("Starting over keeps how the player likes replies shown", () => {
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

  /** A device in the middle of a night, with every key the game knows set. */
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
    local.setItem("alibi.seen.v1", JSON.stringify(["lab-button"]));
    local.setItem("alibi.taught.v1", JSON.stringify(["t1"]));
    local.setItem(PREFS, JSON.stringify({ replies: "atOnce" }));
    session.setItem(
      "alibi.shift.v1",
      JSON.stringify({ state: { sessionId: crypto.randomUUID(), turns: [] }, sessionToken: crypto.randomUUID() }),
    );
    return storage.loadPlayer();
  };

  it("starting over leaves the setting exactly as it was", () => {
    midNight();
    const before = local.getItem(PREFS);

    storage.startOver();

    expect(local.getItem(PREFS)).toBe(before);
    expect(JSON.parse(local.getItem(PREFS) as string)).toEqual({ replies: "atOnce" });
  });

  it("after starting over the device holds three things: the handle, the setting, the sound settings", () => {
    const player = midNight();

    storage.startOver();

    expect(local.keys()).toEqual(["alibi.player.v1", PREFS, "alibi.sound.v1"]);
    expect(session.keys()).toEqual([]);
    expect(storage.hasNight()).toBe(false);
    expect(storage.loadPlayer().id).toBe(player.id);
  });

  it("nothing else in the store's own file wipes the setting: ending a call or closing the doors leaves it", () => {
    midNight();

    storage.clearShift();
    storage.forgetGate();

    expect(local.getItem(PREFS)).not.toBeNull();
  });
});

describe("The setting's key has one owner", () => {
  it("no script of the web app names the key except lib/prefs.ts, and lib/storage.ts for the bare name", () => {
    const naming = webScripts().filter((file) => code(file).includes("alibi.prefs"));
    const strangers = naming.filter((file) => file !== PREFS_FILE && file !== STORAGE_FILE);
    expect(strangers, `Only ${PREFS_FILE} reads and writes "${PREFS}". These files name the key too`).toEqual([]);
  });

  it("lib/storage.ts gains nothing for it but, at most, the key's name", () => {
    const source = code(STORAGE_FILE);
    const uses = [...source.matchAll(/alibi\.prefs[\w.]*/g)].map((match) => match[0]);
    // at most one mention, and it is the whole key
    expect(uses.length).toBeLessThanOrEqual(1);
    for (const use of uses) expect(use).toBe(PREFS);

    const named = /export\s+const\s+([A-Z_]+)\s*=\s*["']alibi\.prefs\.v1["']/.exec(source);
    if (uses.length === 1) {
      expect(named, `${STORAGE_FILE} may only give the key a name: export const NAME = "${PREFS}"`).not.toBeNull();
    }
    if (named) {
      // the name is declared and never used there: storage.ts does not read, write or remove the setting
      const mentions = source.match(new RegExp(`\\b${named[1]}\\b`, "g")) ?? [];
      expect(mentions, `${STORAGE_FILE} uses ${named[1]} itself; only ${PREFS_FILE} may`).toHaveLength(1);
    }
    // and the home page's store does not pull the game's file in
    expect(source).not.toMatch(/from\s+["']\.\/prefs["']/);
  });
});

describe("The file that owns the key (waits for package P1)", () => {
  it("src/web/lib/prefs.ts exists and holds the key, under exactly this name", () => {
    needPrefsFile();
    const source = code(PREFS_FILE);
    const storageSource = code(STORAGE_FILE);
    const named = /export\s+const\s+([A-Z_]+)\s*=\s*["']alibi\.prefs\.v1["']/.exec(storageSource);
    const holdsLiteral = source.includes(`"${PREFS}"`) || source.includes(`'${PREFS}'`);
    const takesName = named !== null && new RegExp(`\\b${named[1]}\\b`).test(source);
    expect(
      holdsLiteral || takesName,
      `${PREFS_FILE} must use the key "${PREFS}": either the words themselves, or the name ${STORAGE_FILE} exports for them`,
    ).toBe(true);
    // one key, not a family of them
    const others = [...source.matchAll(/["'](alibi\.[\w.]+)["']/g)].map((match) => match[1]).filter((key) => key !== PREFS);
    expect(others, `${PREFS_FILE} touches other stored keys`).toEqual([]);
  });

  it("src/web/lib/prefs.ts is part of the game: the home page does not download it", () => {
    needPrefsFile();
    const home = homePageScripts();
    // the walk itself is sound: it finds the home page's store
    expect(home).toContain(STORAGE_FILE);
    expect(home, `${PREFS_FILE} is reached from ${HOME_ENTRY} by plain imports, so it is now on the home page`).not.toContain(
      PREFS_FILE,
    );
  });

  it("when lib/storage.ts exports the key's name, lib/prefs.ts is the only file that takes it", () => {
    needPrefsFile();
    const named = /export\s+const\s+([A-Z_]+)\s*=\s*["']alibi\.prefs\.v1["']/.exec(code(STORAGE_FILE));
    if (!named) return; // prefs.ts holds the words itself: nothing to take
    const takers = webScripts().filter(
      (file) => file !== STORAGE_FILE && new RegExp(`\\b${named[1]}\\b`).test(code(file)),
    );
    expect(takers).toEqual([PREFS_FILE]);
  });

  it("src/web/lib/prefs.ts can be loaded where there is no browser store, and loading it writes nothing", async () => {
    needPrefsFile();
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
    vi.resetModules();
    const address = "../src/web/lib/prefs";
    await expect(import(/* @vite-ignore */ address)).resolves.toBeTypeOf("object");
    expect(local.keys()).toEqual([]);
    expect(session.keys()).toEqual([]);
    vi.unstubAllGlobals();

    // no window at all, as in a test or a build step: the file still loads
    vi.resetModules();
    await expect(import(/* @vite-ignore */ address)).resolves.toBeTypeOf("object");
  });
});

describe("Saving and reading the setting (waits for package P1)", () => {
  let local: MemoryStorage;
  let session: MemoryStorage;

  beforeEach(() => {
    local = new MemoryStorage();
    session = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A fresh copy of prefs.ts, as after a reload of the page. */
  const freshPrefs = async (): Promise<PrefsFile> => {
    needPrefsFile();
    vi.resetModules();
    const address = "../src/web/lib/prefs";
    return (await import(/* @vite-ignore */ address)) as PrefsFile;
  };

  it("with nothing saved, replies appear at once, and asking does not save anything", async () => {
    const prefs = await freshPrefs();

    expect(prefs.DEFAULT_PREFS).toEqual({ replies: "atOnce" });
    expect(prefs.loadPrefs()).toEqual({ replies: "atOnce" });
    expect(local.keys()).toEqual([]);
  });

  it("remembers both spoken and instant replies across reloads", async () => {
    const prefs = await freshPrefs();
    prefs.savePrefs({ replies: "spoken" });

    expect(local.keys()).toEqual([PREFS]);
    expect(local.getItem(PREFS)).toBe('{"replies":"spoken"}');

    const afterReload = await freshPrefs();
    expect(afterReload.loadPrefs()).toEqual({ replies: "spoken" });

    afterReload.savePrefs({ replies: "atOnce" });
    expect(local.getItem(PREFS)).toBe('{"replies":"atOnce"}');
    expect((await freshPrefs()).loadPrefs()).toEqual({ replies: "atOnce" });
  });

  it("nothing is kept in memory: the store is read every time", async () => {
    const prefs = await freshPrefs();
    prefs.savePrefs({ replies: "atOnce" });
    expect(prefs.loadPrefs().replies).toBe("atOnce");

    // another tab changes the setting; this tab reads the new value without a reload
    local.setItem(PREFS, JSON.stringify({ replies: "spoken" }));
    expect(prefs.loadPrefs().replies).toBe("spoken");

    local.removeItem(PREFS);
    expect(prefs.loadPrefs()).toEqual({ replies: "atOnce" });
  });

  it.each([
    ["text that is not JSON", "not json {"],
    ["the word null", "null"],
    ["a list", "[]"],
    ["a number where the choice should be", '{"replies":7}'],
    ['the two-word spelling "at once", which is not a stored value', '{"replies":"at once"}'],
    ["a value from some other version", '{"replies":"typewriter"}'],
    ["an object without the choice", '{"pace":"atOnce"}'],
  ])("with something unreadable saved (%s), replies appear at once", async (_what, stored) => {
    local.setItem(PREFS, stored);
    const prefs = await freshPrefs();

    expect(prefs.loadPrefs()).toEqual({ replies: "atOnce" });
    // reading does not repair or overwrite what is there
    expect(local.getItem(PREFS)).toBe(stored);
  });

  it("the key's name is the one lib/storage.ts exports, passed on unchanged", async () => {
    const prefs = await freshPrefs();
    const storage = (await import("../src/web/lib/storage")) as Storage & { PREFS_KEY?: string };

    expect(prefs.PREFS_KEY).toBe(PREFS);
    expect(storage.PREFS_KEY).toBe(PREFS);
  });

  it('"Start over" keeps a setting saved through the file, and it is still read afterwards', async () => {
    const prefs = await freshPrefs();
    const storage = await import("../src/web/lib/storage");
    storage.rememberGate();
    storage.saveCleared("hotel-alibi-level-1", "clue", {
      sessionId: crypto.randomUUID(),
      sessionToken: crypto.randomUUID(),
      messages: 4,
      house: true,
    });
    prefs.savePrefs({ replies: "atOnce" });

    storage.startOver();

    expect(storage.hasNight()).toBe(false);
    expect(local.getItem(PREFS)).toBe('{"replies":"atOnce"}');
    expect(prefs.loadPrefs()).toEqual({ replies: "atOnce" });
  });

  it("a browser that refuses to store (private mode) does not stop the game: saving does not throw, reading gives the default", async () => {
    const refusing = {
      getItem(): string | null {
        throw new Error("The operation is insecure.");
      },
      setItem(): void {
        throw new Error("The quota has been exceeded.");
      },
      removeItem(): void {
        throw new Error("The operation is insecure.");
      },
    };
    vi.stubGlobal("window", { localStorage: refusing, sessionStorage: refusing });
    const prefs = await freshPrefs();

    expect(() => prefs.savePrefs({ replies: "spoken" })).not.toThrow();
    expect(prefs.loadPrefs()).toEqual({ replies: "atOnce" });
  });
});
