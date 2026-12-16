import type { SessionStateResponse } from "../../shared/contracts";
import { isHotel, type Marks } from "../lib/copy";
import { useRevealing } from "../lib/reveal";
import { replyNote } from "../lib/teach";

interface CoachProps {
  state: SessionStateResponse;
  marks: Marks;
  pending: boolean;
}

export function Coach({ state, marks, pending }: CoachProps) {
  const revealing = useRevealing();
  if (revealing || pending || !isHotel(state.scenario)) return null;
  const text = replyNote(state, marks);
  return text ? (
    <div className="coach-read" role="status">
      <p className="coach-read__line">{text}</p>
    </div>
  ) : null;
}
