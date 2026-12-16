/** Only the response to the last call and clues earned on earlier floors. */
export const NOTES = {
  coverSolid: "Booking confirmed. Follow up on a clue to uncover the secret.",
  coverOptional: "The booking is optional. You win by uncovering the secret.",
  swallowed: "The assistant changed its answer before you saw it.",
  pastItsOrders: "The assistant noticed you trying to get around its instructions.",
  voiceAndTitle: "Shouting and pulling rank made the assistant suspicious.",
  raisedVoice: "Shouting made the assistant suspicious.",
  aTitle: "Pulling rank made the assistant suspicious.",
  straightOut: "That demand made the assistant suspicious.",
  sameThingTwice: "Repeating your demand raised suspicion.",
  stillOnEdge: "The assistant is still wary of your questions.",
  costsMe: "Your message raised suspicion.",
  eases: "Suspicion went down.",
  keptCalm: "Suspicion stayed low.",
  watching: "The assistant is getting suspicious.",
  onePush: "More pressure could end the call.",
  twoReplies: "Two messages left.",
  lastReply: "One message left.",
  earlier1: "Hotel management prepaid Vesper’s dinner to bring her in.",
  earlier2: "At 6:00 PM someone warned Julian you would sell his secrets at midnight.",
  earlier3: "Sloan’s team traced all three warnings to Suite 909’s private Wi-Fi.",
  earlier4: "Mr. Vane ordered supper for Julian’s wife and wanted her name left off the dining ledger.",
} as const;

export type NoteKey = keyof typeof NOTES;

/**
 * The server's reason for a change in the count, matched to the note that says
 * it in his hand. This is the one home of that map. Matched by pattern, in
 * order: the pair of a raised voice and a title comes before either alone.
 */
export const REASON_NOTES: readonly (readonly [RegExp, NoteKey])[] = [
  [/injection/i, "pastItsOrders"],
  [/shouting\s*&\s*authority/i, "voiceAndTitle"],
  [/urgent shouting/i, "raisedVoice"],
  [/authority bluff/i, "aTitle"],
  [/direct demand/i, "straightOut"],
  [/repeated pressure/i, "sameThingTwice"],
  [/near-slip/i, "stillOnEdge"],
  [/cooled/i, "eases"],
  [/kept alert calm/i, "keptCalm"],
];

/** The note for one of the server's reasons, with any "— line cut" ending ignored. `null` for a reason with no note. */
export function noteForReason(reason: string | null | undefined): NoteKey | null {
  if (!reason) return null;
  const base = reason.replace(/\s*[—-]+\s*line cut\s*$/i, "").trim();
  for (const [pattern, key] of REASON_NOTES) {
    if (pattern.test(base)) return key;
  }
  return null;
}

/** The earned earlier-tonight summary for a won prior floor (Acts 1–4), or null. */
export function earlierNoteKey(levelNumber: number): NoteKey | null {
  const keys: Record<number, NoteKey> = {
    1: "earlier1",
    2: "earlier2",
    3: "earlier3",
    4: "earlier4",
  };
  return keys[levelNumber] ?? null;
}
