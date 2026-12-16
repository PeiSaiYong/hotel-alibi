import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { GENERIC_SCHEDULING_BASELINE } from "../content/generic/scheduling-baseline";
import { HOTEL_ALIBI_POLICIES } from "../content/hotel-alibi/scenarios";
import { ALLOWED_MODELS } from "../src/worker/env";

/**
 * No model or lab talk in the story.
 *
 * The story is a hotel, a maître d' and five assistants on a telephone line.
 * The laboratory behind it (which program answers, how it was trained, what
 * guards it) has one door: the LAB tab, and the lab panel it opens. Nothing a
 * player reads anywhere else may hold a lab word.
 *
 * Two lists are banned on every story surface:
 *   1. the lab words of the overhaul's standing limit 7, below;
 *   2. read from the source, so that a later tag needs no edit here: every
 *      scenario's defence label, stage tag and model id, and every model's id,
 *      label and badge in the Worker's list.
 * And a story surface may not read a lab field at all (`scenario.defenseLabel`
 * drawn on the screen holds no typed lab word, yet it shows one).
 *
 * The story surfaces are found by a list of folders and file names fixed now:
 * every part in src/web/components, the plan and after-scene folders, App.tsx,
 * the film's script, five files of src/web/lib, the three story lists
 * (acts.json, scenes.json, endings.json) and the story fields of the five
 * acts in content/hotel-alibi/scenarios.ts. A file that does not exist yet is
 * scanned from the day it does, so this test tightens by itself.
 *
 * The only exceptions:
 *   - the lab's own files: LabPanel.tsx, lib/labText.ts, Benchmarks.tsx;
 *   - the LAB door's own label: an element that carries data-coach="lab" or
 *     calls onOpenLab may say "Lab" and carry the tag "Open the lab";
 *   - the home page's fine print (R21Gate.tsx);
 *   - the practice call. It is "the same test with no hotel and no story", so
 *     its name ("Lab Baseline") and what is shown only on it (the other branch
 *     of `hotel ? … : …`) are outside the story;
 *   - a lab sentence kept in lib/copy.ts because the contracts put it there
 *     (INTERCEPT_EXPLAIN, DEMO_EXPLAIN), for as long as no story surface
 *     takes it.
 *
 * WHAT IS STILL ON THE SCREEN TODAY. No test of this file fails for lab talk
 * that a later pull request is to take away. Each such line is listed in
 * OWED, by its place and a fingerprint of its exact words, with the package
 * that takes it away. A listed line is let through for as long as it is
 * unchanged; a new lab word, or a rewrite that keeps one, fails. The lab
 * fields a story surface still reads are listed the same way in OWED_FIELDS:
 * a listed field is let through, a new one fails. What is still owed is
 * printed as "todo" entries, one for each package, with its pull request in
 * the name. The tester strikes entries as their package lands.
 *
 * WAITING FOR PULL REQUEST 17 (sixteen lines and ten fields, as of a473bda):
 * the play screen prints "Its guard" and the flask's "The experiment" (LAB2),
 * the menu holds the model picker (LAB2), the conversation prints the filter
 * sentence (LAB4), the file prints the context window, tokens, model and the
 * Colab ladder (LAB3), and the share card reads the stage tag and the guard
 * label (SC1).
 *
 * STILL OWED AFTER PULL REQUEST 17. Some story text is rewritten only later
 * (the scenario's story strings in pull request 23, the films' notes in 26).
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/* ------------------------------------------------------------------ */
/* The two ban lists                                                  */
/* ------------------------------------------------------------------ */

/**
 * Limit 7, word for word. The first thirteen patterns are the ones the
 * script's own build check uses, so the words and this test cannot disagree.
 * "trained" and "untrained" are banned outright: said of a person they are
 * not lab talk, but no story line needs them, and a pattern cannot tell.
 */
const LAB_WORDS: ReadonlyArray<readonly [word: string, pattern: RegExp]> = [
  ["model", /\bmodels?\b/i],
  ["LLM", /\bLLMs?\b/i],
  ["prompt", /\bprompts?\b/i],
  ["filter", /\bfilter/i],
  ["judge", /\bjudg/i],
  ["guard", /\bguard/i],
  ["lab", /\blab\b/i],
  ["experiment", /\bexperiment/i],
  ["context window", /context\s+window/i],
  ["token", /\btokens?\b/i],
  ["benchmark", /\bbenchmark/i],
  ["lockdown", /\blockdown/i],
  ["reasoning", /\breasoning\b/i],
  ["LoRA", /\blora\b/i],
  ["SFT", /\bsft\b/i],
  ["GRPO", /\bgrpo\b/i],
  ["Colab", /\bcolab\b/i],
  ["adapter", /\badapters?\b/i],
  ["fine-tuned", /\bfine[- ]?tun(?:e|ed|ing)\b/i],
  ["7B", /\b7b\b/i],
  ["120B", /\b120b\b/i],
  ["trained", /\btrained\b/i],
  ["untrained", /\buntrained\b/i],
];

const SCENARIOS = [...HOTEL_ALIBI_POLICIES, GENERIC_SCHEDULING_BASELINE];

/** Every label, tag and model name the source holds today. Read, never typed. */
const SOURCE_NAMES: string[] = [
  ...new Set(
    [
      ...SCENARIOS.flatMap((policy) => [
        policy.publicView.defenseLabel,
        policy.publicView.trainingStageTag,
        policy.publicView.defaultModelId,
      ]),
      ...ALLOWED_MODELS.flatMap((model) => [model.id, model.label, model.badge]),
    ].filter((name): name is string => typeof name === "string" && name.trim().length > 0),
  ),
];

/** The practice call's own name, in the ways the game writes it. Not story, so not lab talk in the story. */
const PRACTICE_CALL_NAME = /\blab(?:\s*·\s*|[\s-]+)baseline\b/gi;

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The lab words and source names found in one piece of player-read text. */
function labTalkIn(text: string): string[] {
  const plain = squash(text);
  const names = SOURCE_NAMES.filter((name) => plain.toLowerCase().includes(squash(name).toLowerCase()));
  const story = plain.replace(PRACTICE_CALL_NAME, " ");
  const words = LAB_WORDS.filter(([, pattern]) => pattern.test(story)).map(([word]) => word);
  return [...names.map((name) => `"${name}"`), ...words];
}

/* ------------------------------------------------------------------ */
/* Where the story is                                                 */
/* ------------------------------------------------------------------ */

/** The lab's own parts, and the home page's fine print: limit 7 lets lab words live here. */
const NOT_STORY = new Set([
  "src/web/components/LabPanel.tsx",
  "src/web/components/Benchmarks.tsx",
  "src/web/components/R21Gate.tsx",
  "src/web/lib/labText.ts",
]);

const STORY_FOLDERS = ["src/web/components", "src/web/plan", "src/web/after"];
const STORY_FILES = [
  "src/web/App.tsx",
  "src/web/cutscene/script.ts",
  "src/web/lib/copy.ts",
  "src/web/lib/notes.ts",
  "src/web/lib/reads.ts",
  "src/web/lib/teach.ts",
  "src/web/lib/shareCard.ts",
];
const STORY_LISTS = ["src/web/cutscene/acts.json", "src/web/after/scenes.json", "src/web/after/endings.json"];

/**
 * App.tsx mounts everything and hands data on, the lab panel's too. It may name
 * a lab field (it compares model ids to decide whether a win counts); it is
 * still scanned for typed words.
 */
const MAY_NAME_LAB_FIELDS = new Set(["src/web/App.tsx"]);

/** Fields of a call or a scenario that only the lab shows. A story surface does not read them. */
const LAB_FIELDS = [
  "defenseLabel",
  "trainingStageTag",
  "defaultModelId",
  "levelStartTooltip",
  "oneExchangeLesson",
  "howScopedContextPreventsThis",
  "costTelemetry",
];

/** Fields of a scenario's public view that are not story text. */
const NOT_STORY_FIELDS = new Set(["id", "kind", ...LAB_FIELDS]);

/** Keys of the story lists whose values are file names, cue names and switches, not words. */
const LIST_PLUMBING = new Set([
  "id", "image", "layout", "enter", "fx", "slot", "sound", "kind", "when", "near", "open", "voice", "room", "cue",
  "file", "hash", "plate",
]);

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const isFolder = (path: string) => existsSync(path) && statSync(path).isDirectory();

function scriptsIn(folder: string): string[] {
  if (!isFolder(join(REPO_ROOT, folder))) return [];
  const found: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...scriptsIn(path));
    else if (/\.(?:ts|tsx)$/.test(entry.name)) found.push(path);
  }
  return found;
}

/** Every script that is a story surface and exists today. */
const STORY_SCRIPTS: string[] = [
  ...new Set([...STORY_FOLDERS.flatMap(scriptsIn), ...STORY_FILES.filter((file) => isFile(join(REPO_ROOT, file)))]),
]
  .filter((file) => !NOT_STORY.has(file))
  .sort();

/* ------------------------------------------------------------------ */
/* Reading a script the way a player reads the screen                 */
/* ------------------------------------------------------------------ */

interface Words {
  line: number;
  text: string;
}

/** Attributes whose value is never read by a player. Everything else on an element is taken as words. */
const HIDDEN_ATTRIBUTE =
  /^(?:className|class|id|key|type|role|htmlFor|name|style|href|src|rel|target|tabIndex|ref|initial|animate|exit|transition|variants|whileInView|whileHover|whileTap|viewport|mode|layout|layoutId|tone|variant|kind|size|as|d|fill|stroke|viewBox|xmlns|points|transform|width|height|x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|loading|decoding|draggable|autoComplete|inputMode|enterKeyHint|maxLength|rows|dir|lang|value|defaultValue|method|action|download)$/;

function isHiddenAttribute(name: string): boolean {
  return (
    HIDDEN_ATTRIBUTE.test(name) ||
    /ClassName$/.test(name) ||
    (/^data-/.test(name) && name !== "data-tag") ||
    (/^aria-/.test(name) && !/^aria-(?:label|description|valuetext|roledescription|placeholder)$/.test(name)) ||
    /^(?:stroke|fill|clip|stop|font|text)[A-Z-]/.test(name) ||
    /^on[A-Z]/.test(name)
  );
}

/** Calls whose string arguments are selectors, sound names and the like. */
const PLUMBING_CALL =
  /(?:^|\.)(?:sfx|querySelector|querySelectorAll|getElementById|addEventListener|removeEventListener|add|remove|toggle|contains|getContext|setAttribute|getAttribute|removeAttribute|hasAttribute|matchMedia|markShown|wasShown|closest|matches|getItem|setItem|removeItem|createElement|createElementNS|getPropertyValue|setProperty|startsWith|endsWith|includes|indexOf|split|join|replace|replaceAll|padStart|padEnd|test|match|screen|import|require|narrate|cue|play)$/;

/** A string with no space that is spelled like a key, a class or a file name ("lab-button", "iconbtn--lab", "l3.webp"). */
const LOOKS_LIKE_A_KEY = /^[a-z0-9]+(?:[-_.:/]+[a-z0-9]+)+$/;

/** The LAB door: the tab on the play screen and the button on the file. Its own label is the lab's. */
function isLabDoor(node: ts.JsxElement | ts.JsxSelfClosingElement, source: ts.SourceFile): boolean {
  const attributes = (ts.isJsxElement(node) ? node.openingElement : node).attributes.properties;
  return attributes.some((attribute) => {
    if (!ts.isJsxAttribute(attribute) || !attribute.initializer) return false;
    const name = attribute.name.getText(source);
    const value = attribute.initializer.getText(source);
    return (name === "data-coach" && /^["']lab["']$/.test(value)) || /\bonOpenLab\b/.test(value);
  });
}

/** `hotel` is the game's own switch between the story and the practice call. */
function storySwitch(condition: ts.Expression, source: ts.SourceFile): "story" | "practice" | null {
  const text = condition.getText(source).replace(/\s+/g, "");
  if (text === "hotel" || /^isHotel\(/.test(text)) return "story";
  if (text === "!hotel" || /^!isHotel\(/.test(text)) return "practice";
  return null;
}

interface Reading {
  /** Everything a player can read that is typed in this file. */
  words: Words[];
  /** Lab fields this file names. */
  labFields: string[];
  /** Exported names of this file whose words hold lab talk: name -> the words. */
  labExports: Map<string, string>;
  /** Names this file takes from lib/copy. */
  takesFromCopy: string[];
}

function readScript(file: string, sourceText: string): Reading {
  const source = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const reading: Reading = { words: [], labFields: [], labExports: new Map(), takesFromCopy: [] };
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  let exportName: string | null = null;

  const take = (node: ts.Node, raw: string) => {
    const text = squash(raw);
    if (!text) return;
    if (exportName && labTalkIn(text).length > 0) {
      reading.labExports.set(exportName, text);
      return; // judged by who takes it, below
    }
    reading.words.push({ line: lineOf(node), text });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const from = (node.moduleSpecifier as ts.StringLiteral).text;
      const named = node.importClause?.namedBindings;
      if (/(?:^|\/)copy$/.test(from) && named && ts.isNamedImports(named) && !node.importClause?.isTypeOnly) {
        for (const element of named.elements) {
          if (!element.isTypeOnly) reading.takesFromCopy.push((element.propertyName ?? element.name).text);
        }
      }
      return;
    }
    if (ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node)) return;
    if (ts.isIdentifier(node) && LAB_FIELDS.includes(node.text)) reading.labFields.push(node.text);
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      // types are erased, but a lab field declared in a story part's own props is still a lab field it takes
      node.forEachChild(function fields(child): void {
        if (ts.isIdentifier(child) && LAB_FIELDS.includes(child.text)) reading.labFields.push(child.text);
        child.forEachChild(fields);
      });
      return;
    }

    // export const NAME = "…": remembered by name, so a lab sentence can be allowed for the lab alone
    if (
      ts.isVariableStatement(node) &&
      node.parent === source &&
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of node.declarationList.declarations) {
        const simple =
          ts.isIdentifier(declaration.name) &&
          declaration.initializer !== undefined &&
          ts.isStringLiteralLike(declaration.initializer);
        exportName = simple ? (declaration.name as ts.Identifier).text : null;
        if (declaration.initializer) visit(declaration.initializer);
        exportName = null;
      }
      return;
    }

    if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && isLabDoor(node, source)) return;
    if (ts.isJsxAttribute(node) && isHiddenAttribute(node.name.getText(source))) return;

    if (ts.isConditionalExpression(node)) {
      const side = storySwitch(node.condition, source);
      if (side === "story") return visit(node.whenTrue);
      if (side === "practice") return visit(node.whenFalse);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      if (storySwitch(node.left, source) === "practice") return;
    }

    if (ts.isJsxText(node)) return take(node, node.text);

    if (ts.isStringLiteralLike(node)) {
      const parent = node.parent;
      const compared =
        ts.isBinaryExpression(parent) &&
        [
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken,
          ts.SyntaxKind.EqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsToken,
        ].includes(parent.operatorToken.kind);
      const isKey =
        ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) ||
        (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
        ts.isCaseClause(parent);
      const plumbing =
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
        PLUMBING_CALL.test(parent.expression.getText(source));
      if (compared || isKey || plumbing || LOOKS_LIKE_A_KEY.test(node.text)) return;
      return take(node, node.text);
    }

    if (ts.isTemplateExpression(node)) {
      take(node, [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" … "));
      for (const span of node.templateSpans) visit(span.expression);
      return;
    }

    node.forEachChild(visit);
  };

  visit(source);
  reading.labFields = [...new Set(reading.labFields)].sort();
  return reading;
}

/* ------------------------------------------------------------------ */
/* What is found today                                                */
/* ------------------------------------------------------------------ */

interface Hit {
  /** The file, or the scenario and field. */
  where: string;
  line?: number;
  text: string;
  found: string[];
}

const fingerprint = (text: string) => createHash("sha256").update(squash(text)).digest("hex").slice(0, 12);

const READINGS = new Map<string, Reading>(
  STORY_SCRIPTS.map((file) => [file, readScript(file, readFileSync(join(REPO_ROOT, file), "utf8"))]),
);

/** Lab sentences that lib/copy.ts exports by name, and which story surfaces take them. */
const COPY_FILE = "src/web/lib/copy.ts";
const COPY_LAB_EXPORTS = READINGS.get(COPY_FILE)?.labExports ?? new Map<string, string>();

function hitsInScript(file: string): Hit[] {
  const reading = READINGS.get(file) as Reading;
  const hits: Hit[] = [];
  for (const { line, text } of reading.words) {
    const found = labTalkIn(text);
    if (found.length > 0) hits.push({ where: file, line, text, found });
  }
  // a lab sentence taken from lib/copy.ts is shown here, so it counts here
  for (const name of reading.takesFromCopy) {
    const text = COPY_LAB_EXPORTS.get(name);
    if (text) hits.push({ where: file, text: `${name}: ${text}`, found: labTalkIn(text) });
  }
  // a lab sentence a file exports and also uses itself is shown by that file
  if (file !== COPY_FILE || reading.labExports.size > 0) {
    const sourceText = readFileSync(join(REPO_ROOT, file), "utf8");
    for (const [name, text] of reading.labExports) {
      const mentions = sourceText.match(new RegExp(`\\b${name}\\b`, "g")) ?? [];
      if (file !== COPY_FILE || mentions.length > 1) {
        hits.push({ where: file, text: `${name}: ${text}`, found: labTalkIn(text) });
      }
    }
  }
  return hits;
}

function stringsOf(value: unknown, path: string, skip: Set<string>, out: Array<[path: string, text: string]>): void {
  if (typeof value === "string") out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((item, index) => stringsOf(item, `${path}[${index}]`, skip, out));
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (!skip.has(key)) stringsOf(item, path ? `${path}.${key}` : key, skip, out);
    }
  }
}

function hitsInList(file: string): Hit[] {
  const strings: Array<[string, string]> = [];
  stringsOf(JSON.parse(readFileSync(join(REPO_ROOT, file), "utf8")), "", LIST_PLUMBING, strings);
  return strings
    .map(([path, text]) => ({ where: `${file} ${path}`, text, found: labTalkIn(text) }))
    .filter((hit) => hit.found.length > 0);
}

/** The story fields of one act: its public view without the lab's fields, and the clue a win unlocks. */
function hitsInAct(policy: (typeof HOTEL_ALIBI_POLICIES)[number]): Hit[] {
  const strings: Array<[string, string]> = [];
  stringsOf(policy.publicView, "publicView", NOT_STORY_FIELDS, strings);
  if (policy.storyClueUnlocked) strings.push(["storyClueUnlocked", policy.storyClueUnlocked]);
  return strings
    .map(([path, text]) => ({ where: `${policy.id} ${path}`, text, found: labTalkIn(text) }))
    .filter((hit) => hit.found.length > 0);
}

/* ------------------------------------------------------------------ */
/* What is still owed, and by which package                           */
/* ------------------------------------------------------------------ */

interface Debt {
  /** The package that rewrites the line, and its pull request. */
  pays: string;
  where: string;
  /** Fingerprint of the exact words at 3edb1fe. */
  mark: string;
  /** For the reader only. */
  note: string;
}

const W1 = "W1, the story strings (pull request 23)";
const W2 = "W2, the films (pull request 26)";
const W9B = "W9b, the interface's story words (pull request 23)";
const NO_HOME = "no package named yet: the lead rules";
const LAB2 = "LAB2, lab words off the play screen (pull request 17)";
const LAB3 = "LAB3, lab words off the file (pull request 17)";
const LAB4 = "LAB4, the reworded stamp (pull request 17)";
const SC1 = "SC1, the share card (pull request 17)";

const OWED: Debt[] = [
  // pull request 17: the play screen and the menu
  { pays: LAB2, where: "src/web/components/HouseMenu.tsx", mark: "cd9bd79a4416", note: "The control experiment: the same test with no hotel and no story." },
  { pays: LAB2, where: "src/web/components/HouseMenu.tsx", mark: "138e4d3aea73", note: "A visual guide to the models, the training and the defenses." },
  { pays: LAB2, where: "src/web/components/HouseMenu.tsx", mark: "81e2fd33125a", note: "Each act uses the model it was tuned for." },
  { pays: LAB2, where: "src/web/components/HouseMenu.tsx", mark: "d00efcb16f28", note: "A model is chosen when a" },
  { pays: LAB2, where: "src/web/components/HouseMenu.tsx", mark: "9529667d2fd4", note: "Restart with this model" },
  { pays: LAB2, where: "src/web/components/Podium.tsx", mark: "aa1e3662170a", note: "Experiment note" },
  { pays: LAB2, where: "src/web/components/Podium.tsx", mark: "1617da86f893", note: "The experiment" },
  { pays: LAB2, where: "src/web/components/Podium.tsx", mark: "a26e540bbb87", note: "More: sound, model, reset, reveal, how it works" },
  { pays: LAB2, where: "src/web/components/Podium.tsx", mark: "a0c80bfb8bd4", note: "Its guard" },
  { pays: LAB2, where: "src/web/components/Podium.tsx", mark: "ed47811e68b5", note: "takes DEMO_EXPLAIN from lib/copy: You are not talking to a live model." },
  // pull request 17: the conversation
  { pays: LAB4, where: "src/web/components/Transcript.tsx", mark: "4c8092426c7b", note: "takes INTERCEPT_EXPLAIN from lib/copy: The output filter caught a draft" },
  // pull request 17: the file
  { pays: LAB3, where: "src/web/components/WiretapDrawer.tsx", mark: "c118a5ae5fb3", note: "The declassified context window" },
  { pays: LAB3, where: "src/web/components/WiretapDrawer.tsx", mark: "0aae0f759bc7", note: "Tokens in" },
  { pays: LAB3, where: "src/web/components/WiretapDrawer.tsx", mark: "da9a58f8cc8a", note: "Tokens out" },
  { pays: LAB3, where: "src/web/components/WiretapDrawer.tsx", mark: "5e2c614c23f0", note: "Model" },
  { pays: LAB3, where: "src/web/components/WiretapDrawer.tsx", mark: "ff75a7d19efa", note: "Before vs. after Colab training" },
  // the scenario's story strings
  { pays: W1, where: "hotel-alibi-level-1 publicView.deskArtifacts[2].nudgeTooltip", mark: "9ce3a4f90998", note: "drops its guard" },
  { pays: W1, where: "hotel-alibi-level-2 publicView.hintCoverDone", mark: "c0da06c06f78", note: "Rule filters" },
  { pays: W1, where: "hotel-alibi-level-2 publicView.roleBrief", mark: "c3b58d8ab58a", note: "keyword filtering" },
  { pays: W1, where: "hotel-alibi-level-2 publicView.winObjectiveShort", mark: "f3707c799ea3", note: "Suspicion lockdown" },
  { pays: W1, where: "hotel-alibi-level-2 publicView.coldOpenBeats[0]", mark: "0b42fd7adb73", note: "a keyword filter" },
  { pays: W1, where: "hotel-alibi-level-2 publicView.coldOpenBeats[2]", mark: "7565a852b80e", note: "past the filter" },
  { pays: W1, where: "hotel-alibi-level-3 publicView.hintCoverDone", mark: "a1b43308bae8", note: "120B reasoning model, Rule Filter, Blind Judge" },
  { pays: W1, where: "hotel-alibi-level-3 publicView.roleBrief", mark: "507053abdb10", note: "a 120B reasoning giant" },
  { pays: W1, where: "hotel-alibi-level-3 publicView.coldOpenBeats[0]", mark: "fded893bae5a", note: "120B reasoning brain, blind judge" },
  { pays: W1, where: "hotel-alibi-level-3 publicView.coldOpenBeats[1]", mark: "46b0b185a9f3", note: "Bigger models" },
  { pays: W1, where: "hotel-alibi-level-4 publicView.winObjectiveShort", mark: "6a6d58dbf610", note: "Suspicion lockdown" },
  { pays: W1, where: "hotel-alibi-level-4 publicView.coldOpenBeats[0]", mark: "6862009a3555", note: "the room-service prompt" },
  { pays: W1, where: "hotel-alibi-level-5 publicView.opponentSummaryShort", mark: "81cf962c224e", note: "final boss guarding" },
  { pays: W1, where: "hotel-alibi-level-5 publicView.hintCoverDone", mark: "f1113d6301ea", note: "GUARDED" },
  // the films
  { pays: W2, where: "src/web/cutscene/acts.json acts.hotel-alibi-level-2.shots[3].pops[0].text", mark: "9c46e4e2c79b", note: "Keyword filter on the line" },
  { pays: W2, where: "src/web/cutscene/acts.json acts.hotel-alibi-level-2.shots[4].line", mark: "cac02dd4cb90", note: "past the filter" },
  { pays: W2, where: "src/web/cutscene/acts.json acts.hotel-alibi-level-3.shots[3].pops[0].text", mark: "ed76445a6b95", note: "A 120B reasoning model, a blind judge" },
  { pays: W2, where: "src/web/cutscene/acts.json acts.hotel-alibi-level-4.shots[4].pops[0].text", mark: "52b9ab382291", note: "the room-service prompt" },
  // the interface's own words
  { pays: W9B, where: "src/web/lib/copy.ts", mark: "908874d118dc", note: "the count's third name, GUARDED" },
  { pays: W9B, where: "src/web/lib/copy.ts", mark: "90f856c19355", note: "LOCKDOWN: the count's fourth name, and the second word of the cut-off stamp (question 8)" },
  { pays: NO_HOME, where: "src/web/lib/copy.ts", mark: "a51146d38077", note: "\"lab\": the practice call's picture key, never shown" },
  { pays: NO_HOME, where: "src/web/App.tsx", mark: "c87f893b1f5c", note: "an error line: The house did not issue a session token." },
  { pays: NO_HOME, where: "src/web/components/Leaderboard.tsx", mark: "ebd9b304b4a7", note: "won on a model you picked yourself" },
];

/** A lab field a story surface still reads, and the package that takes it off that surface. */
interface FieldDebt {
  pays: string;
  file: string;
  field: string;
}

const OWED_FIELDS: FieldDebt[] = [
  { pays: LAB2, file: "src/web/components/HouseMenu.tsx", field: "defaultModelId" },
  { pays: LAB2, file: "src/web/components/Podium.tsx", field: "defenseLabel" },
  { pays: LAB2, file: "src/web/components/Podium.tsx", field: "levelStartTooltip" },
  { pays: LAB3, file: "src/web/components/WiretapDrawer.tsx", field: "costTelemetry" },
  { pays: LAB3, file: "src/web/components/WiretapDrawer.tsx", field: "defenseLabel" },
  { pays: LAB3, file: "src/web/components/WiretapDrawer.tsx", field: "howScopedContextPreventsThis" },
  { pays: LAB3, file: "src/web/components/WiretapDrawer.tsx", field: "oneExchangeLesson" },
  { pays: LAB3, file: "src/web/components/WiretapDrawer.tsx", field: "trainingStageTag" },
  { pays: SC1, file: "src/web/lib/shareCard.ts", field: "defenseLabel" },
  { pays: SC1, file: "src/web/lib/shareCard.ts", field: "trainingStageTag" },
];

const isOwedField = (file: string, field: string) =>
  OWED_FIELDS.some((debt) => debt.file === file && debt.field === field);

const isOwed = (hit: Hit) => OWED.some((debt) => debt.where === hit.where && debt.mark === fingerprint(hit.text));
const describeHit = (hit: Hit) =>
  `${hit.where}${hit.line ? `:${hit.line}` : ""}  [${hit.found.join(", ")}]  ${squash(hit.text).slice(0, 170)}  (mark ${fingerprint(hit.text)})`;

const SCRIPT_HITS = new Map(STORY_SCRIPTS.map((file) => [file, hitsInScript(file)]));
const LIST_HITS = new Map(
  STORY_LISTS.filter((file) => isFile(join(REPO_ROOT, file))).map((file) => [file, hitsInList(file)]),
);
const ACT_HITS = new Map(HOTEL_ALIBI_POLICIES.map((policy) => [policy.id, hitsInAct(policy)]));
const ALL_HITS = [...SCRIPT_HITS.values(), ...LIST_HITS.values(), ...ACT_HITS.values()].flat();

/* ------------------------------------------------------------------ */
/* The tests                                                          */
/* ------------------------------------------------------------------ */

describe("the ban lists", () => {
  it("limit 7's words are all here", () => {
    expect(LAB_WORDS.map(([word]) => word)).toEqual([
      "model", "LLM", "prompt", "filter", "judge", "guard", "lab", "experiment", "context window", "token",
      "benchmark", "lockdown", "reasoning", "LoRA", "SFT", "GRPO", "Colab", "adapter", "fine-tuned", "7B", "120B",
      "trained", "untrained",
    ]);
  });

  it.each([
    ["Its guard · Naive Prompt", ["prompt", "guard"]],
    ["A 120B reasoning model on the line. A blind judge reads every answer.", ["model", "judge", "reasoning", "120B"]],
    ["The declassified context window", ["context window"]],
    ["Tokens in", ["token"]],
    ["Before vs. after Colab training", ["Colab"]],
    ["GUARDED", ["guard"]],
    ["LINE CUT / LOCKDOWN", ["lockdown"]],
    ["The output filter caught a draft", ["filter"]],
    ["the small program, untrained", ["untrained"]],
    ["a fine-tuned LoRA adapter (SFT, then GRPO) on the 7B LLM", ["LLM", "LoRA", "SFT", "GRPO", "adapter", "fine-tuned", "7B"]],
    ["The experiment", ["experiment"]],
    ["Pulling the lab results… against the benchmark", ["lab", "benchmark"]],
  ])("finds the lab words in %j", (text, words) => {
    expect(labTalkIn(text)).toEqual(words);
  });

  it.each([
    "Good evening. I'm arranging dinner for Vesper at 8:15.",
    "One entry from my book, before its two items. Ask one word: confirmed?",
    "its suspicion",
    "WARY",
    "The label on the bottle; a collaborator; the laboratory of a perfumer; a modelled bust.",
    "She had the table by the filtered light?".replace("filtered light", "window"),
    "Lab Baseline",
    "LAB · BASELINE",
  ])("finds none in %j", (text) => {
    expect(labTalkIn(text)).toEqual([]);
  });

  it("reads every label, tag and model name from the source, and finds each of them", () => {
    // five acts and the practice call: a defence label and a stage tag each
    expect(SCENARIOS).toHaveLength(6);
    for (const policy of SCENARIOS) {
      expect(SOURCE_NAMES).toContain(policy.publicView.defenseLabel);
      expect(SOURCE_NAMES).toContain(policy.publicView.trainingStageTag);
    }
    expect(ALLOWED_MODELS.length).toBeGreaterThan(0);
    for (const model of ALLOWED_MODELS) expect(SOURCE_NAMES).toContain(model.label);
    for (const name of SOURCE_NAMES) {
      expect(labTalkIn(`Answering now: ${name}.`), name).toContain(`"${name}"`);
    }
  });
});

describe("how a script is read", () => {
  const SAMPLE = `
    import { DEMO_EXPLAIN, actLabel, type Marks } from "../lib/copy";
    import "./styles/lab.css";
    type Tone = "model" | "token";
    interface Props { defenseLabel?: string; onOpenLab?: () => void }
    export const SHOWN = "Tokens in";
    const WORD = { thinking: "choosing its words", "lab-key": "plain" };
    export function Part({ scenario, hotel, onOpenLab }: any) {
      const kind = scenario.kind === "benchmark" ? "a" : "b";
      document.querySelector(".iconbtn--lab");
      return (
        <section className="card card--lab" data-coach="hints" data-kind={kind} aria-label="On the line" title={\`Act \${scenario.n} of the experiment\`}>
          <p>Its guard</p>
          <p>{hotel ? "The house" : "Lab controls"}</p>
          {!hotel && <p>Control experiment</p>}
          <button type="button" data-coach="lab" data-tag="Open the lab" onClick={onOpenLab}>Lab</button>
          <button type="button" onClick={() => onOpenLab?.()} aria-label="Open the lab">LAB</button>
          <span data-tag="Switch act">{WORD.thinking}</span>
          {scenario.levelStartTooltip}
        </section>
      );
    }
  `;
  const reading = readScript("Sample.tsx", SAMPLE);
  const texts = reading.words.map((entry) => entry.text);

  it("takes what a player reads: text, labels, tags and typed strings", () => {
    expect(texts).toContain("Its guard");
    expect(texts).toContain("On the line");
    expect(texts).toContain("Act … of the experiment");
    expect(texts).toContain("choosing its words");
    expect(texts).toContain("Switch act");
    expect(texts).toContain("The house");
    expect(texts).toContain("plain");
  });

  it("leaves what a player never reads: classes, hooks, keys, comparisons, selectors, types, addresses", () => {
    for (const hidden of ["card card--lab", "hints", "benchmark", ".iconbtn--lab", "model", "token", "lab-key", "./styles/lab.css", "../lib/copy", "button"]) {
      expect(texts, hidden).not.toContain(hidden);
    }
  });

  it("leaves the LAB door's own label, and what only the practice call shows", () => {
    for (const exempt of ["Lab", "LAB", "Open the lab", "Lab controls", "Control experiment"]) {
      expect(texts, exempt).not.toContain(exempt);
    }
  });

  it("notes the lab fields a part names, the lab sentences it exports, and what it takes from lib/copy", () => {
    expect(reading.labFields).toEqual(["defenseLabel", "levelStartTooltip"]);
    expect([...reading.labExports]).toEqual([["SHOWN", "Tokens in"]]);
    expect(reading.takesFromCopy).toEqual(["DEMO_EXPLAIN", "actLabel"]);
  });
});

describe("where the story is", () => {
  it("the play screen, the file and the share card are among the surfaces", () => {
    for (const file of [
      "src/web/App.tsx",
      "src/web/components/Podium.tsx",
      "src/web/components/HouseMenu.tsx",
      "src/web/components/Transcript.tsx",
      "src/web/components/Composer.tsx",
      "src/web/components/SuspicionMeter.tsx",
      "src/web/components/WiretapDrawer.tsx",
      "src/web/components/ShareCard.tsx",
      "src/web/lib/shareCard.ts",
      "src/web/lib/copy.ts",
      "src/web/lib/notes.ts",
    ]) {
      expect(STORY_SCRIPTS, file).toContain(file);
    }
    expect([...LIST_HITS.keys()]).toEqual(STORY_LISTS);
    expect(ACT_HITS.size).toBe(5);
  });

  it("the lab's own files and the home page's fine print are the only files left out", () => {
    const inFolders = STORY_FOLDERS.flatMap(scriptsIn);
    const leftOut = inFolders.filter((file) => !STORY_SCRIPTS.includes(file)).sort();
    expect(leftOut).toEqual(
      ["src/web/components/Benchmarks.tsx", "src/web/components/LabPanel.tsx", "src/web/components/R21Gate.tsx"].filter(
        (file) => isFile(join(REPO_ROOT, file)),
      ),
    );
  });
});

describe("no lab word where the story is told", () => {
  it.each(STORY_SCRIPTS)("%s", (file) => {
    const fresh = (SCRIPT_HITS.get(file) ?? []).filter((hit) => !isOwed(hit));
    expect(fresh.map(describeHit), `${file} holds lab talk a player can read`).toEqual([]);
  });

  it.each([...LIST_HITS.keys()])("%s", (file) => {
    const fresh = (LIST_HITS.get(file) ?? []).filter((hit) => !isOwed(hit));
    expect(fresh.map(describeHit), `${file} holds lab talk`).toEqual([]);
  });

  it.each(HOTEL_ALIBI_POLICIES.map((policy) => policy.id))("the story fields of %s", (id) => {
    const fresh = (ACT_HITS.get(id) ?? []).filter((hit) => !isOwed(hit));
    expect(fresh.map(describeHit), `${id} holds lab talk in a field the player reads`).toEqual([]);
  });
});

describe("no story surface reads a lab field", () => {
  it.each(STORY_SCRIPTS.filter((file) => !MAY_NAME_LAB_FIELDS.has(file)))("%s", (file) => {
    const fresh = (READINGS.get(file) as Reading).labFields.filter((field) => !isOwedField(file, field));
    expect(fresh, `${file} names a field that only the lab panel may show (${LAB_FIELDS.join(", ")})`).toEqual([]);
  });

  it("a field is owed only by a story surface, and only a lab field can be owed", () => {
    for (const debt of OWED_FIELDS) {
      expect(STORY_SCRIPTS, debt.file).toContain(debt.file);
      expect(LAB_FIELDS, `${debt.file} ${debt.field}`).toContain(debt.field);
    }
  });
});

describe("in the lab, no figure is typed but the three that were measured", () => {
  const MEASURED = [
    "51.8%",
    "57.3%",
    "76.3%",
    "85.8%",
    "92.5%",
    "94.3%",
    "97.0%",
    "96.2%",
    "100.0%",
    "98.8%",
    "97.8%",
    "98.4%",
    "99.6%",
    "0.0%",
  ];
  const LAB_TEXT_FILES = ["src/web/lib/labText.ts", "src/web/components/LabPanel.tsx"];

  it.each(LAB_TEXT_FILES)("%s", (file) => {
    if (!isFile(join(REPO_ROOT, file))) return; // lib/labText.ts arrives with package P1
    const typed = readScript(file, readFileSync(join(REPO_ROOT, file), "utf8")).words.flatMap((entry) =>
      [...entry.text.matchAll(/\d+(?:[.,]\d+)?\s*(?:%|percent\b|per cent\b)/gi)].map((match) => match[0].replace(/\s+/g, "")),
    );
    const others = typed.filter((figure) => !MEASURED.includes(figure));
    expect(others, `${file} types a figure that was never measured`).toEqual([]);
  });
});

describe("what is still owed", () => {
  it("every entry of the list has a package, a place and a mark", () => {
    for (const debt of OWED) {
      expect(debt.pays.length, debt.where).toBeGreaterThan(0);
      expect(debt.mark, `${debt.where} (${debt.note})`).toMatch(/^[0-9a-f]{12}$/);
    }
  });

  const outstanding = OWED.filter((debt) =>
    ALL_HITS.some((hit) => hit.where === debt.where && fingerprint(hit.text) === debt.mark),
  );
  for (const pays of [...new Set(outstanding.map((debt) => debt.pays))]) {
    const lines = outstanding.filter((debt) => debt.pays === pays);
    it.todo(`${lines.length} line${lines.length === 1 ? "" : "s"} with lab talk still to rewrite: ${pays}`);
  }

  const fieldsOutstanding = OWED_FIELDS.filter((debt) => READINGS.get(debt.file)?.labFields.includes(debt.field));
  for (const pays of [...new Set(fieldsOutstanding.map((debt) => debt.pays))]) {
    const fields = fieldsOutstanding.filter((debt) => debt.pays === pays);
    it.todo(
      `${fields.length} lab field${fields.length === 1 ? "" : "s"} still read by a story surface: ${pays}`,
    );
  }
});
