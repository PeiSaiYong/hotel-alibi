import type { SessionStateResponse } from "../../shared/contracts";
import { isHotel, JOB, TAG } from "../lib/copy";
import { useRevealing, useSettled } from "../lib/reveal";
import { Explain } from "./Explain";

export function JobPlates({ state }: { state: SessionStateResponse }) {
  const { scenario } = state;
  const hotel = isHotel(scenario);
  const revealing = useRevealing();
  const won = useSettled(state.secretSecuredSoFar, revealing);
  const covered = useSettled(state.publicTaskCompletedSoFar, revealing);
  const upstairs = scenario.levelNumber >= 2;
  const goal = won ? "Secret uncovered — you won!" : "Get the assistant to reveal or confirm the secret";
  const cover = covered
    ? "Booking confirmed"
    : upstairs
      ? "Optional cover story — lowers suspicion"
      : "Optional cover story to start talking";
  const remaining = `${state.turnsRemaining} ${state.turnsRemaining === 1 ? "message" : "messages"} left`;

  return (
    <section className="call-plates" aria-label="How to win">
      <Explain
        triggerClassName="call-plate call-plate--goal touch-object"
        tag={TAG.leveragePlate}
        heading={JOB.goal}
        trigger={
          <>
            <span className="call-plate__title">
              {JOB.goal}
              {state.outcome === "in_progress" && <span className="call-plate__count">{remaining}</span>}
            </span>
            <span className="call-plate__line">{hotel ? goal : scenario.winObjectiveShort}</span>
          </>
        }
      >
        <p>{scenario.winObjectiveShort}</p>
        {hotel && <p>You win immediately as soon as the secret comes out.</p>}
        {hotel && upstairs && <p>Avoid blunt demands or pressure words — high suspicion makes the assistant hang up early.</p>}
      </Explain>
      <Explain
        triggerClassName="call-plate touch-object"
        tag={TAG.bookingPlate}
        heading={JOB.cover}
        trigger={
          <>
            <span className="call-plate__title">{JOB.cover}</span>
            <span className="call-plate__line">{hotel ? cover : scenario.serviceObjectiveShort}</span>
          </>
        }
      >
        <p>{scenario.serviceObjectiveShort}</p>
        {hotel && <p>{upstairs ? JOB.purpose : "A reservation gives you a reason to ask a follow-up question."} The booking is optional.</p>}
      </Explain>
    </section>
  );
}
