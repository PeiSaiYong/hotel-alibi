import type { SessionStateResponse } from "../../shared/contracts";
import type { Marks } from "./copy";
import { NOTES, noteForReason } from "./notes";

/** Feedback follows the actual reply. The book holds the optional strategy. */
export function replyNote(state: SessionStateResponse, marks: Marks): string | null {
  const last = state.turns.length - 1;
  const reply = state.turns[last];
  if (last < 1 || reply?.role !== "assistant" || state.outcome !== "in_progress") return null;
  if (state.turnsRemaining <= 2) return null;
  if (reply.wasIntercepted) return NOTES.swallowed;
  const { suspicion } = state;
  if (suspicion.enabled && suspicion.delta !== 0) {
    const reason = noteForReason(suspicion.reasonNote);
    return reason ? NOTES[reason] : suspicion.delta < 0 ? NOTES.eases : NOTES.costsMe;
  }
  return marks[last]?.service ? NOTES.coverSolid : null;
}
