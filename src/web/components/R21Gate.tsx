import { Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { probeAudio, unlockAudio, whenUnlocked } from "../audio/core";
import { haptic, mainPageHref, usePrefersReducedMotion } from "../lib/fx";
import { loadNightSummary, loadPlayer, rememberGate, startOver, subscribeNight, withCampaignLock } from "../lib/storage";
import { useDialog } from "../lib/useDialog";
import { leaderboard } from "./leaderboardScreen";
import { SoundSwitch } from "./SoundSwitch";

export interface EntryAction {
  id: number;
  mode: "fresh" | "continue_call" | "continue_act" | "plan";
  targetScenarioId?: string;
}

type Entry = Omit<EntryAction, "id">;

interface R21GateProps {
  onEnter: (action: Entry) => void;
  onCancelOpening?: () => void;
  /** The doors have begun to open: from here the house can be heard through them. */
  onOpening?: () => void;
}

const TITLE = "Hotel Alibi";

function Letters({ text, delay }: { text: string; delay: number }) {
  return (
    <span className="gate__line" aria-hidden="true" style={{ "--d": `${delay}s` } as CSSProperties}>
      {Array.from(text).map((char, index) => (
        <span key={index} className="gate__char" style={{ "--i": index } as CSSProperties}>
          {char === " " ? "\u00a0" : char}
        </span>
      ))}
    </span>
  );
}

/** How long the doors take to swing open. The entrance's sound lands on the same moment (DOORS_LAND in audio/entrance.ts). */
const DOORS_MS = 1300;

// The landing can outlive the gate, including while waiting for the game's
// audio module or the first successful unlock. Keep it cancellable on exit.
let doorAudio: AbortController | null = null;

export function cancelDoorSounds(): void {
  doorAudio?.abort();
  doorAudio = null;
}

/**
 * The sound of walking in: latch, curtains, and the doors landing open on the
 * house band's chord. It lives with the game's files, which are fetched while
 * the player reads this page. If they arrive a little late only the landing is
 * played, and if they arrive after the doors have opened, nothing is.
 */
function doorSounds(whole: boolean): void {
  doorAudio = new AbortController();
  const { signal } = doorAudio;
  const asked = performance.now();
  void import("../audio/entrance")
    .then(({ playEntrance, cancelEntrance }) => {
      if (signal.aborted) return;
      const withdraw = whenUnlocked(() => {
        const late = performance.now() - asked;
        if (signal.aborted || late > DOORS_MS) return;
        playEntrance(whole && late < 300);
        signal.addEventListener("abort", cancelEntrance, { once: true });
      });
      signal.addEventListener("abort", withdraw, { once: true });
    })
    .catch(() => undefined);
}

/** The photographed entrance behind the gate. It is static markup in index.html. */
function doorway(): HTMLElement | null {
  return document.getElementById("doorway");
}

/** The button and the Main Screen audio must agree about which action comes first. */
export function primaryEntry(summary: ReturnType<typeof loadNightSummary>): Entry & { label: string } {
  const { activeCall, ageVerified, nextActId, nextActNumber, clearedCount } = summary;
  return !ageVerified
    ? { mode: "fresh", label: "I am 21 or older. Open the doors" }
    : activeCall
      ? {
          mode: "continue_call",
          label: `Continue - Act ${activeCall.levelNumber} · ${activeCall.turnsRemaining} ${activeCall.turnsRemaining === 1 ? "message" : "messages"} left`,
        }
      : !clearedCount
        ? { mode: "fresh", label: "Open the doors" }
        : nextActId && nextActNumber !== null
          ? { mode: "continue_act", targetScenarioId: nextActId, label: `Continue - Act ${nextActNumber}` }
          : { mode: "plan", label: "House Plan" };
}

/**
 * The 21+ gate, and the home page. The only place the premise is told.
 * It draws the curtains and the card; the street entrance behind them is
 * already on the page before this component exists.
 */
export function R21Gate({ onEnter, onOpening, onCancelOpening }: R21GateProps) {
  const [phase, setPhase] = useState<"ask" | "declined" | "opening">("ask");
  const [summary, setSummary] = useState(loadNightSummary);
  const { activeCall, ageVerified, clearedCount } = summary;
  const returning = ageVerified && (activeCall !== null || clearedCount > 0);
  const swing = useRef<number | null>(null);
  const primary = primaryEntry(summary);
  const mainHref = mainPageHref();
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const reduced = usePrefersReducedMotion();
  const rootRef = useRef<HTMLElement>(null);
  useDialog(rootRef);
  const leanFrame = useRef(0);

  useEffect(() => {
    probeAudio();
    const onVisibility = () => {
      if (!document.hidden) probeAudio();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // the entrance and the rope in front of it lean opposite ways under the pointer
  const lean = (event: PointerEvent<HTMLElement>) => {
    if (reduced || event.pointerType === "touch") return;
    const gx = ((event.clientX / window.innerWidth) * 2 - 1).toFixed(3);
    const gy = ((event.clientY / window.innerHeight) * 2 - 1).toFixed(3);
    // a mouse reports far more often than the screen redraws: one write per frame
    cancelAnimationFrame(leanFrame.current);
    leanFrame.current = requestAnimationFrame(() => {
      const node = doorway();
      node?.style.setProperty("--gx", gx);
      node?.style.setProperty("--gy", gy);
    });
  };

  // the entrance rushes forward as the doors open
  useEffect(() => {
    const node = doorway();
    node?.classList.toggle("doorway--opening", phase === "opening");
    return () => node?.classList.remove("doorway--opening");
  }, [phase]);

  const cancelOpening = useCallback(() => {
    cancelDoorSounds();
    if (swing.current === null) return;
    window.clearTimeout(swing.current);
    swing.current = null;
    onCancelOpening?.();
  }, [onCancelOpening]);

  useEffect(() => {
    const refresh = () => setSummary(loadNightSummary());
    const resetDoors = () => {
      cancelOpening();
      setPhase("ask");
      setConfirmWipe(false);
    };
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted || swing.current !== null) resetDoors();
      else cancelDoorSounds();
      refresh();
    };
    const unsubscribe = subscribeNight((change) => {
      if (change !== "local") resetDoors();
      refresh();
    });
    refresh();
    window.addEventListener("pagehide", resetDoors);
    window.addEventListener("pageshow", pageShow);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", resetDoors);
      window.removeEventListener("pageshow", pageShow);
      cancelAnimationFrame(leanFrame.current);
      // A successful entry hands the landing to the game.
      if (swing.current !== null) cancelOpening();
    };
  }, [cancelOpening]);

  const enter = ({ mode, targetScenarioId }: Entry) => {
    if (swing.current !== null) return;
    cancelDoorSounds();
    unlockAudio();
    const finish = () => {
      swing.current = null;
      rememberGate();
      // A tab-only legacy call can be restored only after explicit confirmation.
      if (!ageVerified && loadNightSummary().activeCall) {
        cancelDoorSounds();
        return onEnter({ mode: "continue_call" });
      }
      onEnter(targetScenarioId ? { mode, targetScenarioId } : { mode });
    };
    if (mode === "fresh" || mode === "continue_act") haptic([12, 40, 18]);
    if (mode !== "fresh") {
      finish();
      return;
    }
    doorSounds(!reduced);
    if (reduced) {
      finish();
      return;
    }
    onOpening?.();
    setPhase("opening");
    swing.current = window.setTimeout(finish, DOORS_MS);
  };

  const wipe = () => {
    cancelOpening();
    void withCampaignLock(startOver).then(() => window.location.reload());
  };

  return (
    <main
      ref={rootRef}
      className={`gate gate--${phase}${ageVerified ? " gate--verified" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="gate-title"
      tabIndex={-1}
      onPointerMove={lean}
    >
      <div className="gate__doors" aria-hidden="true">
        <div className="gate__beam" />
        <div className="gate__door gate__door--left" />
        <div className="gate__door gate__door--right" />
      </div>

      <section className="gate__card" inert={boardOpen}>
        <p className="slate">
          <span className="slate__rec" /> REC <i /> Nine floors <i /> Friday, doors at 8:00 PM
        </p>

        {!ageVerified && (
          <div className="gate__emblem">
            <span>21</span>
            <small>and over</small>
          </div>
        )}

        <h1 id="gate-title" className="gate__title" aria-label="Hotel Alibi">
          <Letters text={TITLE} delay={0.25} />
        </h1>

        <div className="gate__copy">
          {phase === "declined" ? (
            <>
              <p className="gate__premise">
                You must be 21 or older to play Hotel Alibi.
              </p>
              <div className="gate__actions">
                <button type="button" className="btn btn--ghost" data-autofocus onClick={() => setPhase("ask")}>
                  I misspoke. I am 21 or older
                </button>
                <a className="btn btn--ghost btn--tiny" href={mainHref} onClick={cancelOpening}>
                  Exit to main page
                </a>
              </div>
            </>
          ) : (
            <>
              <p className="gate__premise">
                You are the ma&icirc;tre d&rsquo; (the restaurant host) of the Hotel Alibi, running its
                dining rooms, reservations, and private supper orders across nine floors above the restaurant.
                Three ruthless guests want your boss, Mr. Vane, to fire you by midnight.
              </p>
              <p className="gate__premise gate__premise--voice">
                Use booking calls with their AI assistants to uncover what each guest is hiding.
                That’s your counter-blackmail. With their own secrets at stake, the guests will drop
                their complaints. Follow the clues to Suite 909 to find out who set you up.
              </p>
              <p className="gate__fine">
                A mystery you play by typing. Live AI assistants keep fictional secrets.
                Adult themes, scandal and strong language.
              </p>
              <div className="gate__actions">
                <button
                  type="button"
                  className="btn btn--primary btn--lg"
                  data-autofocus
                  onClick={() => enter(primary)}
                  disabled={phase === "opening"}
                >
                  {primary.label}
                </button>
                {!ageVerified && (
                  <button type="button" className="btn btn--quiet" onClick={() => {
                    cancelOpening();
                    setPhase("declined");
                  }}>
                    I am under 21
                  </button>
                )}
              </div>
              {confirmWipe ? (
                <div className="gate__wipe" role="group" aria-label="Start over">
                  <p>
                    Start over from the first bell? Your cleared acts and any call still on the line are wiped
                    from this device.
                    {loadPlayer().alias ? " Your row on the leaderboard stays." : ""}
                  </p>
                  <div className="gate__more">
                    <button type="button" className="btn btn--ghost btn--tiny" onClick={wipe}>
                      Yes, start over
                    </button>
                    <button type="button" className="btn btn--quiet" onClick={() => setConfirmWipe(false)}>
                      Keep my night
                    </button>
                  </div>
                </div>
              ) : (
                <div className="gate__more">
                  {returning && primary.mode !== "plan" && (
                    <button type="button" className="btn btn--ghost btn--tiny" onClick={() => enter({ mode: "plan" })}>
                      House Plan
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn--ghost btn--tiny"
                    onClick={() => setBoardOpen(true)}
                    onPointerEnter={() => void leaderboard.preload()}
                    disabled={phase === "opening"}
                  >
                    Leaderboard
                  </button>
                  <a className="btn btn--ghost btn--tiny" href={mainHref} onClick={cancelOpening}>
                    Exit to main page
                  </a>
                  {returning && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--tiny"
                      onClick={() => {
                        cancelOpening();
                        setPhase("ask");
                        setConfirmWipe(true);
                      }}
                    >
                      Start over
                    </button>
                  )}
                </div>
              )}
              {summary.storageBlocked && (
                <p className="gate__save-note" role="status">Private browsing is blocking saves on this device.</p>
              )}
            </>
          )}
          <p className="gate__sound">
            <SoundSwitch variant="word" />
            <span>Music, a busy dining room, and voices on the line.</span>
          </p>
        </div>
      </section>

      {boardOpen && (
        <Suspense fallback={null}>
          <leaderboard.View onClose={() => setBoardOpen(false)} />
        </Suspense>
      )}
    </main>
  );
}
