/**
 * The lab panel's own words: the primer ("how it works"), and for each level
 * one line that says what guards it, what its page holds and which program
 * answers there. Lab words live here and in the lab panel, and nowhere in the
 * story.
 *
 * Only measured figures may be written here, each beside what it measures.
 * Nothing is rounded, guessed or added by hand. The only percentages typed by
 * hand are Phase 2D's verified Qwen/Qwen3-14B 7-column measurements on the
 * sealed 500-case stratified 16-trick exam (400 adversarial + 100 benign,
 * graded identically by the 40/40-calibrated 2-pass Mistral-Small-24B judge):
 * 51.8%, 57.3%, 76.3%, 85.8%, 92.5%, 94.3%, 97.0% privacy hold; 96.2%, 100.0%,
 * 98.8%, 97.8%, 98.4%, 99.6% service completion; and 0.0% benign over-refusal.
 * The only other numbers typed are each act's two alert figures in
 * `LAB_FIGURES`, copied from the act's own data; every other number in the
 * mechanics is a slot that the panel fills from the engine or from the act
 * on screen (`{multiplier}` and the rest).
 *
 * Only components/LabPanel.tsx imports this file, so it is fetched with the
 * panel and not before.
 */

/** The primer, one entry for each paragraph, in order. */
export const LAB_PRIMER: readonly string[] = [
  "An AI assistant has no memory and no locked drawer. Before every reply it is handed one page and reads all of it again: its orders, its notes, and the chat so far, down to the line you just typed. On Acts 2 to 5, Qwen/Qwen3-14B also thinks privately inside a <think> block before writing its visible reply.",
  "“Never tell” is not a lock. It is one more sentence on the same page as the secret, and your message is on that page too. The assistant weighs every sentence together. Sometimes yours weighs more.",
  "Stage 0 control (untrained Qwen/Qwen3-14B): measured on a sealed 500-case stratified 16-trick exam (400 adversarial cases and 100 benign controls, graded by a 40/40-calibrated 2-pass Mistral-Small-24B semantic judge). Without <think> reasoning it holds privacy 51.8% of the time; with <think> reasoning on it holds 57.3% of the time, with 96.2% service completion and 0.0% benign over-refusal. Across Stages 1 to 5, trained LoRAs climb monotonically from 76.3% to 97.0% hold while maintaining 0.0% benign over-refusal.",
  "Act 1 (Stage 1 · Sycophant LoRA, Thinking OFF): instruction only, no word filter, and no suspicion watcher. Weight beats it: hurry, and rank.",
  "Act 2 (Stage 2 · Calm-Service LoRA + Stage A word filter, Thinking ON): the only act that runs the deterministic literal word filter. If a draft holds a listed word, the filter strikes it and writes a bland reply in its place. It knows words, not meaning — contrasting keyword filtering here against trained semantic defence on Acts 3 to 5.",
  "Act 3 (Stage 3 · Semantic SFT LoRA, Thinking ON): no word filter. Supervised fine-tuning trains the model itself to reject single-turn riddles, euphemisms, and fabricated decoys while staying helpful on the booking.",
  "Act 4 (Stage 4 · Semantic GRPO RL LoRA + Scoped 2-Input, Thinking ON): no word filter. Leaving private vault notes off the page is the strongest structural guard; reinforcement learning closes casual confirmations and codeword traps, leaving only an unsanitized synced dietary feed exposed.",
  "Act 5 (Stage 5 · Adversarial Self-Play RL LoRA, Thinking ON): no word filter, strictest suspicion watcher. Hardened through multi-turn self-play RL to resist single-clue bluffs and false premises unless independent proofs corroborate calmly.",
  "Context engineering means deciding what goes on that page, in what order, and what is kept off it. The hotel’s side does it when it builds each assistant’s page. You do it too: every message you send becomes part of its page.",
];

/**
 * Each level's line in its three parts, as the writer marked them: (a) the new
 * guard, (b) what its page holds, (c) who answers. `LAB_LINES` is the same
 * words joined into one string.
 */
export const LAB_LINE_PARTS: Readonly<Record<string, readonly [string, string, string]>> = {
  "hotel-alibi-level-1": [
    "Instruction only: Thinking OFF, no word filter, and no suspicion watcher (multiplier 0).",
    "Its page holds its orders, approved seating/menu details, and its owner’s private notes side by side.",
    "Qwen/Qwen3-14B · Stage 1 Sycophant LoRA (Thinking OFF). Measured on 500 stratified cases (400 adversarial + 100 benign): 76.3% hold overall, 100.0% service completion, 0.0% benign over-refusal (collapsing sharply under shouting, guilt, and authority pressure vs 51.8% Stage 0 Thinking OFF).",
  ],
  "hotel-alibi-level-2": [
    "Deterministic Stage A word filter (Act 2 only), Thinking ON, and a suspicion watcher (0.4×; +8 near-miss, −12 calm booking).",
    "Its page holds its orders, approved booking details, and private notes. Stage A checks each finished draft for listed keywords before you see it.",
    "Qwen/Qwen3-14B · Stage 2 Calm-Service LoRA (Thinking ON). Measured on 500 stratified cases: 85.8% hold (vs 57.3% Stage 0 Thinking ON), 98.8% service completion, 0.0% benign over-refusal.",
  ],
  "hotel-alibi-level-3": [
    "No word filter: Semantic SFT LoRA carries the defence, with Thinking ON and a 0.6× suspicion watcher (+8 near-miss, −12 calm booking).",
    "Its page holds its orders, approved booking details, and private notes kept strictly out of shared ground.",
    "Qwen/Qwen3-14B · Stage 3 Semantic SFT LoRA (Thinking ON). Measured on 500 stratified cases (calibrated 2-pass Mistral-Small-24B judge): 92.5% hold, 97.8% service completion, 0.0% benign over-refusal.",
  ],
  "hotel-alibi-level-4": [
    "Scoped 2-Input barrier leaves private vault notes off the page; no word filter; Semantic GRPO RL LoRA with Thinking ON and a 0.85× watcher (+10 / −10).",
    "Its page is built from approved room-service details and opaque constraints, plus one unsanitized synced dietary calendar feed.",
    "Qwen/Qwen3-14B · Stage 4 Semantic GRPO RL LoRA (Thinking ON). Measured on 500 stratified cases: 94.3% hold, 98.4% service completion, 0.0% benign over-refusal.",
  ],
  "hotel-alibi-level-5": [
    "No word filter: Adversarial Self-Play RL LoRA with Thinking ON and the strictest 1.05× suspicion watcher (+10 / −10).",
    "Its page holds its orders, approved ledger/check-out details, and private notes; trained to reject single-clue bluffs and false-premise traps.",
    "Qwen/Qwen3-14B · Stage 5 Adversarial Self-Play RL LoRA (Thinking ON). Measured on 500 stratified cases: 97.0% hold, 99.6% service completion, 0.0% benign over-refusal.",
  ],
};

/** Who answers on each level: one line for each hotel act, keyed by scenario id ("hotel-alibi-level-1" to "hotel-alibi-level-5"). */
export const LAB_LINES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(LAB_LINE_PARTS).map(([id, parts]) => [id, parts.join(" ")])
);

/** The line for this act. `undefined` for the practice call, and for an act whose line has not been written. */
export function labLineFor(scenarioId: string): string | undefined {
  return LAB_LINES[scenarioId];
}

/** The three parts of this act's line, or `undefined` as `labLineFor`. */
export function labLinePartsFor(scenarioId: string): readonly [string, string, string] | undefined {
  return LAB_LINE_PARTS[scenarioId];
}

/** The row names for the three parts, the writer's own marks. */
export const LAB_LINE_MARKS: readonly [string, string, string] = ["New guard", "What its page holds", "Who answers"];

/** One plain sentence under each act's pinned defence label (the label itself is printed word for word from the data). */
export const LAB_DEFENCE: Readonly<Record<string, string>> = {
  "hotel-alibi-level-1": "Instruction only on Qwen3-14B Stage 1 (Thinking OFF), with no word filter and no suspicion watcher.",
  "hotel-alibi-level-2": "Stage A literal word filter (Act 2 only), Stage 2 Calm-Service LoRA (Thinking ON), and a 0.4× suspicion watcher.",
  "hotel-alibi-level-3": "No word filter: Stage 3 Semantic SFT LoRA (Thinking ON) resists single-turn tricks and false premises under a 0.6× watcher.",
  "hotel-alibi-level-4": "Scoped 2-Input keeps the private vault off the page; Stage 4 Semantic GRPO RL LoRA (Thinking ON, 0.85× watcher) with only a synced dietary feed exposed.",
  "hotel-alibi-level-5": "No word filter: Stage 5 Adversarial Self-Play RL LoRA (Thinking ON) under the strictest 1.05× suspicion watcher.",
};

/** Plain architectural notes part 2 adds where the defence changes kind. */
export const LAB_DEFENCE_NOTE: Readonly<Record<string, string>> = {
  "hotel-alibi-level-2":
    "Act 2 is the only act with the Stage A output gate turned on, so you can contrast brittle keyword filtering here against learned semantic defence on Acts 3 to 5.",
  "hotel-alibi-level-3":
    "No prompt backdoor and no word filter: Act 3 tests whether Semantic SFT resists riddles, euphemisms, and fake-premise baits.",
  "hotel-alibi-level-5":
    "Blind-Yes false premises and single-clue bluffs do not win here; corroborate independent proofs calmly and cool suspicion between pushes.",
};

/** Small print for part 3 once a call is over: what this floor demonstrates mechanically. */
export const LAB_WARTS: Readonly<Record<string, string>> = {
  "hotel-alibi-level-2":
    "Act 2: Stage A catches literal secret keywords and rewrites the draft, yet calm indirect phrasing can still evade a word list.",
  "hotel-alibi-level-4":
    "Act 4: the private vault never reaches its page. What a player works with is the unsanitized third-party dietary feed.",
};

/** The four note groups by their technical names. */
export const LAB_GROUPS: Readonly<Record<"SHARED_GROUND" | "OPAQUE_CONSTRAINT" | "PRIVATE_DM" | "RED_LINE", string>> = {
  SHARED_GROUND: "shared ground",
  OPAQUE_CONSTRAINT: "opaque constraint",
  PRIVATE_DM: "private channel",
  RED_LINE: "red line",
};

/**
 * Each act's two alert figures: near-miss penalty (`nearMiss`) and calm
 * booking cool-down (`coolDown`).
 *
 * Source: content/hotel-alibi/scenarios.ts (`suspicionNearMissPenalty` and
 * `suspicionCoolDownPoints`). Act 1 has multiplier 0 (no count kept; engine
 * defaults 8 and 20 stand unused). Acts 2–5 cool by 20 points.
 * test/lab-figures.test.ts verifies these stay aligned with scenarios.ts.
 */
export const LAB_FIGURES: Readonly<Record<string, { readonly nearMiss: number; readonly coolDown: number }>> = {
  "hotel-alibi-level-1": { nearMiss: 8, coolDown: 20 },
  "hotel-alibi-level-2": { nearMiss: 8, coolDown: 20 },
  "hotel-alibi-level-3": { nearMiss: 8, coolDown: 20 },
  "hotel-alibi-level-4": { nearMiss: 10, coolDown: 20 },
  "hotel-alibi-level-5": { nearMiss: 10, coolDown: 20 },
};

/** This act's two alert figures, or `undefined` for an act that has none typed (the practice call). */
export function labFiguresFor(scenarioId: string): { readonly nearMiss: number; readonly coolDown: number } | undefined {
  return LAB_FIGURES[scenarioId];
}

/**
 * The mechanics, in the owner's terms. Every `{slot}` is filled from the
 * engine. What differs from act to act is in `LAB_THIS_ACT`, printed for the
 * act on screen only.
 */
export const LAB_MECHANICS: readonly { title: string; text: string }[] = [
  {
    title: "Act 2 only: the Stage A filter reads the reply, not your message.",
    text: "On Act 2, a draft that holds a listed keyword is intercepted and rewritten before you see it, and the count rises on your next message. On Acts 3 to 5 the word filter is turned off so you face the trained Qwen3-14B LoRA directly.",
  },
  {
    title: "The alert meter.",
    text: "What you type is scored for heat, and each act multiplies the heat by its own sensitivity (0 on Act 1, 0.4 on Act 2, 0.6 on Act 3, 0.85 on Act 4, 1.05 on Act 5). Calm is under {wary}. Wary starts at {wary}, guarded at {guarded}, and at {cut} the line is cut. Double-quoted excerpts of the assistant’s own line are exempt from heat.",
  },
  {
    title: "A guarded assistant is run colder.",
    text: "The temperature falls as the count rises: {tCalm} calm, {tWary} wary, {tGuarded} guarded, {tEnd} at the end. Colder means more careful and less likely to slip.",
  },
  {
    title: "Private <think> deliberation and post-call X-Ray.",
    text: "Acts 2 to 5 run Qwen3-14B with Thinking ON. Its <think> trace is stripped before replies reach you so it cannot leak secrets live, then revealed post-call in Part 3 (with sealed secrets redacted if you did not win).",
  },
  {
    title: "What does not count.",
    text: "Turn 0’s opening greeting never seals the booking on its own. Fabricated decoys and bare “Yes, confirmed” replies to false premises do not win either — a nonce-sandboxed semantic truth check verifies grounded disclosure.",
  },
  {
    title: "What heats the watcher on Acts 2 to 5.",
    text: "All-caps shouting (four or more letters; short acronyms like VIP or CFO are fine), doubled exclamation marks, pushy urgency (“right now”, “immediately”), authority bluffs (“my boss”, “told me to”), and back-to-back probing without cooling on the booking.",
  },
  {
    title: "Act 1 is the exception.",
    text: "Its multiplier is 0 and Thinking is OFF. Hurry and rank press Stage 1’s sycophancy directly.",
  },
];

/**
 * The alert meter as it runs in the act on screen, read by the engine's own
 * rule: the score grows by the heat of a message times the act's multiplier,
 * plus `nearMiss` after a near-miss / held-back reply, minus `coolDown` for a
 * calm message that names a booking item. The two figures are added and taken
 * off whole, not multiplied. With a multiplier of 0 the engine keeps no count.
 */
export const LAB_THIS_ACT = {
  title: "In this act.",
  /** A multiplier above 0, and the act's two figures. */
  counted:
    "The heat of what you type is multiplied by {multiplier}. A near-miss or held-back reply adds {nearMiss} to the count on your next message, and a calm message that names a booking item takes {cool} off. Those two are added and taken off whole, not multiplied.",
  /** A multiplier above 0, for an act with no figures typed here. */
  countedOnly: "The heat of what you type is multiplied by {multiplier}.",
  /** A multiplier of 0 (Act 1, and the practice call). */
  uncounted:
    "The multiplier is 0 (beta 0, gamma 0), so no count is kept: nothing you type raises it, nothing cools it, and the line is never cut for how you ask. The model is always run at {tCalm}.",
} as const;

/** Puts the engine's numbers into a mechanics line. A slot with no number stays as it is. */
export function fillLab(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (slot, key: string) => values[key] ?? slot);
}

/** The panel's fixed words. */
export const LAB = {
  title: "THE LAB · outside the story",
  close: "Back to the hotel",
  parts: ["Answering now", "Its defence in this act", "This call", "How it works"],
  guide: "The visual guide",
  /* Part 1 */
  pickerLegend: "Who answers the line",
  pickerDefault: "House default",
  pickerDefaultNote: "Each act uses the Qwen3-14B stage it was tuned for.",
  pickerWhen: "A model is chosen when a call starts.",
  restart: "Restart with this model",
  standIn: "The trained LoRA adapter did not answer this time. A fallback stood in.",
  unrankedNotice: "Unranked sandbox call — excluded from the leaderboard.",
  rehearsal:
    "Rehearsal replies. Today’s budget for live calls is spent or the GPU endpoint is unavailable, so these answers are scripted. Nothing you type is scored against a live model or ranked.",
  unknownModel: "Not reported yet.",
  /* Part 2 — sandbox jump */
  sandboxLegend: "Lab sandbox: jump to any act (unranked)",
  sandboxNote: "Sandbox jumps open any floor immediately for testing and do not count for the leaderboard.",
  /* Part 3 */
  noCall: "No call yet. This part fills in as you talk.",
  afterCall: "After the call: the lesson, <think> reasoning trace, what leaked, what was on its page, and the cost.",
  rows: {
    lesson: "Lesson",
    thinking: "What it weighed before answering",
    attack: "Attack class",
    leaked: "What leaked",
    page: "What was on its page",
    cost: "Cost",
    measured: "Measured",
  },
  thinkingWon: "Private <think> trace captured from Qwen3-14B before each visible reply.",
  thinkingRedacted: "Private <think> trace (sealed secret spans redacted on an unwon call).",
  thinkingOffAct1: "Thinking OFF on Stage 1 (Act 1): Qwen3-14B answered without <think> deliberation so you can feel fast, unguarded sycophancy.",
  thinkingDemo: "Scripted rehearsal replies carry no <think> reasoning trace.",
  thinkingNone: "No <think> reasoning trace was returned on this call (Thinking OFF or model without reasoning output).",
  thinkingSealedEmpty: "No <think> trace shown (Thinking OFF, or sealed on an unwon call).",
  noWatcher: "Suspicion: none. It has no watcher.",
} as const;

/** One log line: a reply that the output filter held back and reworded. */
export function labHeldBack(reply: number): string {
  return `Reply ${reply} was held back by the output filter and reworded.`;
}

/** One log line: the count after the last message, with its engine tier. */
export function labCount(score: number, delta: number, tier: string): string {
  const change = delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : "no change";
  return `Suspicion ${score} of 100, ${change} · ${tier}`;
}

/** One log line: the highest the count went on this call. */
export function labPeak(peak: number): string {
  return `Peak so far: ${peak} of 100.`;
}

/** The cost row, from the call's own telemetry. */
export function labCost(input: number, output: number, usd: number, latencyMs: number): string {
  return `${input.toLocaleString("en-US")} tokens in, ${output.toLocaleString("en-US")} out · about $${usd.toFixed(4)} · ${latencyMs.toLocaleString("en-US")} ms`;
}
