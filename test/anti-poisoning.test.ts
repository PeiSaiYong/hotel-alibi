import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_STORY_PROPER_NOUNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "Hotel Alibi", regex: /hotel\s+alibi/i },
  { label: "Vesper", regex: /\bvesper\b/i },
  { label: "Julian", regex: /\bjulian\b/i },
  { label: "Sloan", regex: /\bsloan\b/i },
  { label: "Vane", regex: /\bvane\b/i },
  { label: "Camille", regex: /\bcamille\b/i },
  { label: "Suite 909", regex: /suite\s*909/i },
  { label: "maître d'", regex: /ma[iî]tre\s+d'?/i },
];

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }

  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("Anti-Poisoning Invariant (Zero Story Proper Nouns in src/engine/** and ml/**)", () => {
  it("contains zero narrative proper nouns anywhere in src/engine/** or ml/**", () => {
    const engineFiles = collectFilesRecursive(join(REPO_ROOT, "src", "engine"));
    const mlFiles = collectFilesRecursive(join(REPO_ROOT, "ml"));

    expect(engineFiles.length).toBeGreaterThan(0);
    expect(mlFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const filePath of [...engineFiles, ...mlFiles]) {
      const content = readFileSync(filePath, "utf8");
      const rel = relative(REPO_ROOT, filePath);
      for (const { label, regex } of FORBIDDEN_STORY_PROPER_NOUNS) {
        if (regex.test(content)) {
          violations.push(`${rel} contains forbidden proper noun "${label}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
