import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The home page is the first thing a visitor downloads, so it carries only
 * itself: the doors, the leaderboard button, the sound switch. The game
 * arrives later, in its own files, when the doors open.
 *
 * This test walks the plain imports from src/web/main.tsx, the ones the
 * bundler puts into the home page's own files. An import() call is where a
 * separate file begins, so the walk stops there and only notes the address.
 * Type-only imports are erased by the build and are not followed.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "src/web/main.tsx";

/** The only stylesheets the home page may carry. Every other one belongs to a later file. */
const HOME_STYLESHEETS = [
  "src/web/styles/fonts.css",
  "src/web/styles/tokens.css",
  "src/web/styles/base.css",
  "src/web/styles/gate.css",
];

/** Places the home page must never pull in, each with the reason a builder will read if this fails. */
const KEPT_OUT: { what: string; test: (file: string) => boolean }[] = [
  { what: "the dossier", test: (file) => /\/(PreAct5TrailBoard|DeskChits|Notepad)\.tsx$/.test(file) },
  { what: "the plan", test: (file) => file.startsWith("src/web/plan/") },
  {
    what: "the after-scenes",
    test: (file) => file.startsWith("src/web/after/") || file.startsWith("src/web/assets/after/"),
  },
  { what: "the lab panel", test: (file) => /\/LabPanel\.tsx$/.test(file) },
  {
    what: "the play screen",
    test: (file) =>
      file === "src/web/App.tsx" ||
      file.startsWith("src/web/cutscene/") ||
      /\/components\/(Podium|Transcript|Composer|Shelf|LineUnit|Cutscene|CaseBoard|FileOverlay|WiretapDrawer|Inspect)\.tsx$/.test(
        file,
      ),
  },
];

const repoPath = (absolute: string) => relative(REPO_ROOT, absolute).split("\\").join("/");

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** Finds the file an import address points at, the way the bundler does. Packages return null. */
function resolveImport(fromFile: string, address: string): string | null {
  if (!address.startsWith(".")) return null;
  const bare = address.replace(/[?#].*$/, ""); // "./x.mp3?url&no-inline" names the file x.mp3
  const base = resolve(dirname(join(REPO_ROOT, fromFile)), bare);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (isFile(candidate)) return repoPath(candidate);
  }
  throw new Error(`${fromFile} imports "${address}", which is not a file in the repository.`);
}

interface Imports {
  /** Plain imports: these land in the same download as the file that names them. */
  plain: string[];
  /** import() calls: each starts a separate download. */
  later: string[];
  /** Folder patterns handed to import.meta.glob. */
  globs: string[];
}

function importsOf(file: string): Imports {
  // Comments are left in: an import statement is only taken from the start of a line, where a comment line
  // has its own marker first, and a glob pattern such as "img/*.webp" must not be mistaken for a comment.
  const source = readFileSync(join(REPO_ROOT, file), "utf8");
  const found: Imports = { plain: [], later: [], globs: [] };

  if (file.endsWith(".css")) {
    for (const match of source.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) found.plain.push(match[1]);
    return found;
  }
  if (!/\.(ts|tsx)$/.test(file)) return found;

  // import X from "a"; import { a, b } from "a"; import * as a from "a"   (not: import type ... from "a")
  for (const match of source.matchAll(/^\s*import\s+(type\s+)?[\w*\s{},$]+?\s+from\s*["']([^"']+)["']/gm)) {
    if (!match[1]) found.plain.push(match[2]);
  }
  // import "a";
  for (const match of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.plain.push(match[1]);
  // export { a } from "a"; export * from "a"   (not: export type ... from "a")
  for (const match of source.matchAll(/^\s*export\s+(type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s*from\s*["']([^"']+)["']/gm)) {
    if (!match[1]) found.plain.push(match[2]);
  }
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) found.later.push(match[1]);
  for (const match of source.matchAll(/import\.meta\.glob\(\s*["']([^"']+)["']/g)) found.globs.push(match[1]);
  return found;
}

interface Walk {
  /** Every repository file the home page carries, with the chain of imports that led to it. */
  reached: Map<string, string[]>;
  /** Every file an import() on the way points at. */
  later: Set<string>;
  /** Every import.meta.glob pattern on the way, as a path from the repository root. */
  globs: string[];
}

function walk(entry: string): Walk {
  const reached = new Map<string, string[]>([[entry, [entry]]]);
  const later = new Set<string>();
  const globs: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const chain = reached.get(file) as string[];
    const imports = importsOf(file);
    for (const address of imports.plain) {
      const target = resolveImport(file, address);
      if (target === null || reached.has(target)) continue;
      reached.set(target, [...chain, target]);
      queue.push(target);
    }
    for (const address of imports.later) {
      const target = resolveImport(file, address);
      if (target !== null) later.add(target);
    }
    for (const pattern of imports.globs) {
      globs.push(repoPath(resolve(dirname(join(REPO_ROOT, file)), pattern)));
    }
  }
  return { reached, later, globs };
}

describe("The home page stays light", () => {
  const home = walk(ENTRY);
  const files = [...home.reached.keys()].sort();
  const via = (file: string) => (home.reached.get(file) as string[]).join(" -> ");

  it("the walk finds the home page's own parts, so an empty result cannot pass for a clean one", () => {
    expect(files).toContain("src/web/Root.tsx");
    expect(files).toContain("src/web/components/R21Gate.tsx");
    expect(files).toContain("src/web/lib/storage.ts");
    for (const sheet of HOME_STYLESHEETS) expect(files).toContain(sheet);
  });

  it("the game is fetched later, in its own file, and is not part of the home page", () => {
    expect([...home.later]).toContain("src/web/App.tsx");
    expect(files).not.toContain("src/web/App.tsx");
  });

  for (const rule of KEPT_OUT) {
    it(`plain imports from ${ENTRY} never reach ${rule.what}`, () => {
      const found = files.filter(rule.test).map(via);
      expect(found, `The home page now carries ${rule.what}. Load it with import() instead.`).toEqual([]);
    });
  }

  it("the home page carries no stylesheet beyond its own four", () => {
    const extra = files.filter((file) => file.endsWith(".css") && !HOME_STYLESHEETS.includes(file)).map(via);
    expect(extra, "A new stylesheet belongs to the screen that needs it, not to the home page.").toEqual([]);
  });

  it("no folder of files gathered for the home page holds the plan or the after-scenes", () => {
    const wrong = home.globs.filter((pattern) => /\/(after|plan)\//.test(pattern));
    expect(wrong).toEqual([]);
  });

  it("the rules above bite: the same walk from the game does reach the play screen and its stylesheets", () => {
    const game = walk("src/web/App.tsx");
    const gameFiles = [...game.reached.keys()];
    expect(gameFiles).toContain("src/web/components/Podium.tsx");
    expect(gameFiles.some((file) => file.endsWith(".css") && !HOME_STYLESHEETS.includes(file))).toBe(true);
    expect(gameFiles.some((file) => KEPT_OUT.some((rule) => rule.test(file)))).toBe(true);
  });
});
