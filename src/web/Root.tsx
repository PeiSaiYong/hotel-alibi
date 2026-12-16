import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { R21Gate, type EntryAction } from "./components/R21Gate";
import { screen } from "./lib/lazy";

// The game is everything behind the doors. The home page does not wait for it.
const game = screen(() => import("./App").then((module) => module.App));

/**
 * The front of the house: the 21+ gate, which is also the home page, and the
 * game behind it. The gate is small and is on screen first; the game is fetched
 * while the player reads the gate.
 */
export function Root() {
  const [gateOpen, setGateOpen] = useState(false);
  const [entryAction, setEntryAction] = useState<EntryAction | null>(null);
  const sequence = useRef(0);
  // Once the game has been mounted it stays mounted, so stepping out to the home page loses nothing.
  const [gameWanted, setGameWanted] = useState(gateOpen);
  // From the touch on the doors until they are open: the house is heard through them.
  const [entering, setEntering] = useState(false);

  // The photographed entrance is static markup outside the app (see index.html): it shows only at the doors.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("at-door", !gateOpen);
  }, [gateOpen]);

  useEffect(() => {
    if (gameWanted) return;
    // Wait for the home page's own pictures and type, then fetch the game behind it
    // and let it start reading the night's catalogue.
    let cancelled = false;
    const fetchGame = () => {
      void game.preload().then((ready) => {
        if (ready && !cancelled) setGameWanted(true);
      });
    };
    if (document.readyState === "complete") fetchGame();
    else window.addEventListener("load", fetchGame, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", fetchGame);
    };
    // Runs once: by the time the gate opens, the game is wanted either way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const opening = useCallback(() => setEntering(true), []);

  const cancelOpening = useCallback(() => setEntering(false), []);

  const enter = useCallback((entry: Omit<EntryAction, "id">) => {
    setEntryAction({ ...entry, id: ++sequence.current });
    setGameWanted(true);
    setGateOpen(true);
    setEntering(false);
  }, []);

  const exit = useCallback(() => {
    setEntryAction(null);
    setEntering(false);
    setGateOpen(false);
  }, []);

  return (
    <>
      {gameWanted && (
        <Suspense
          fallback={
            gateOpen ? (
              <div className="boot" role="status">
                <span className="boot__candle" aria-hidden="true" />
                <p className="boot__line">Lighting the candles…</p>
              </div>
            ) : null
          }
        >
          <game.View gateOpen={gateOpen} entryAction={entryAction} entering={entering} onExit={exit} />
        </Suspense>
      )}
      {!gateOpen && <R21Gate onEnter={enter} onOpening={opening} onCancelOpening={cancelOpening} />}
    </>
  );
}
