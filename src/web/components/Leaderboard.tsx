import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LeaderboardResponse } from "../../shared/contracts";
import { errorLine, fetchLeaderboard, postLeaderboard } from "../api";
import { loadCatalog, loadPlayer, loadProgress, savePlayer, type Player } from "../lib/storage";
import { useDialog } from "../lib/useDialog";
import { IconClose } from "./Icons";
// Its own stylesheet, fetched with it: the board opens from the home page, before the game's styles exist.
import "../styles/ranks.css";

interface LeaderboardProps {
  onClose: () => void;
}

/** What this device holds: the won calls the house would count, and the wins it would not. */
function standing(player: Player) {
  const progress = loadProgress();
  const story = new Set(
    (loadCatalog()?.scenarios ?? []).filter((scenario) => scenario.levelNumber >= 1).map((scenario) => scenario.id)
  );
  const posted = new Set(player.posted ?? []);
  const acts = Object.entries(progress).filter(([id]) => story.size === 0 || story.has(id));
  const calls = acts.flatMap(([, act]) => (act.call ? [act.call] : []));
  const counted = calls.filter((call) => call.house);
  return {
    counted,
    fresh: counted.filter((call) => !posted.has(call.sessionId)),
    /** Won on a model the player picked. */
    picked: calls.length - counted.length,
    /** Cleared before wins were kept for the board. Only knowable when the catalogue is at hand. */
    older: story.size > 0 ? acts.length - calls.length : 0,
    messages: counted.reduce((sum, call) => sum + call.messages, 0),
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The leaderboard: who has won the most acts in the fewest messages.
 * A player posts their night by choice. The house names them; nobody types a name.
 */
export function Leaderboard({ onClose }: LeaderboardProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);

  const [board, setBoard] = useState<LeaderboardResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [player, setPlayer] = useState<Player>(() => loadPlayer());
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [rank, setRank] = useState<number | null>(null);
  const [turnedAway, setTurnedAway] = useState(0);

  const mine = useMemo(() => standing(player), [player]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    fetchLeaderboard(controller.signal)
      .then((fresh) => setBoard((held) => held ?? fresh))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorLine(err));
      });
    return () => controller.abort();
  }, [attempt]);

  const post = useCallback(async () => {
    if (posting || mine.counted.length === 0) return;
    setPosting(true);
    setPostError(null);
    try {
      const sent = mine.counted.map(({ sessionId, sessionToken }) => ({ sessionId, sessionToken }));
      const result = await postLeaderboard(player.id, sent);
      // A call the house could not find just now may be found next time; everything else has been settled.
      const retry = new Set(
        result.notCounted.filter((item) => item.reason === "not_found").map((item) => item.sessionId)
      );
      const next: Player = {
        ...player,
        alias: result.you.alias,
        tag: result.you.tag,
        posted: [
          ...new Set([...(player.posted ?? []), ...sent.map((run) => run.sessionId).filter((id) => !retry.has(id))]),
        ],
      };
      savePlayer(next);
      setPlayer(next);
      setBoard(result.board);
      setRank(result.you.rank);
      setTurnedAway(result.notCounted.length);
    } catch (err) {
      setPostError(errorLine(err));
    } finally {
      setPosting(false);
    }
  }, [posting, mine, player]);

  const myRow = player.tag ? board?.entries.find((entry) => entry.tag === player.tag) : undefined;
  const myRank = myRow?.rank ?? rank;
  const acts = board?.actsInStory ?? 5;

  return (
    <div className="scrim ranks-scrim" onClick={onClose}>
      <div
        ref={ref}
        className="sheet ranks"
        role="dialog"
        aria-modal="true"
        aria-label="Leaderboard"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="sheet__head">
          <div>
            <p className="kicker">Hotel Alibi &middot; the best nights</p>
            <h2 className="sheet__title">Leaderboard</h2>
          </div>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
            <IconClose />
          </button>
        </header>

        <div className="sheet__body">
          <section className="ranks__you" aria-label="Your night">
            {player.alias ? (
              <p className="ranks__name">
                The house knows you as <b>{player.alias}</b>
                {myRank ? <>, ranked <b>#{myRank}</b></> : null}.
              </p>
            ) : mine.counted.length > 0 ? (
              <p className="ranks__name">
                You have won <b>{plural(mine.counted.length, "act")}</b> in{" "}
                <b>{plural(mine.messages, "message")}</b>. Post your night and the house gives you a name.
              </p>
            ) : (
              <p className="ranks__name">
                Win an act and you can post your night here. The house gives you a name; nobody types one.
              </p>
            )}

            {mine.fresh.length > 0 && (
              <button
                type="button"
                className="btn btn--primary"
                data-autofocus
                onClick={() => void post()}
                disabled={posting}
              >
                {posting ? "Posting…" : player.alias ? "Update my row" : "Post my night"}
              </button>
            )}

            {player.alias && !myRank && board && mine.fresh.length === 0 && (
              <p className="ranks__note">Your night is posted, but not yet among the rows the board keeps.</p>
            )}
            {postError && (
              <p className="ranks__note ranks__note--fault" role="alert">
                {postError}
              </p>
            )}
            {turnedAway > 0 && (
              <p className="ranks__note" role="status">
                {plural(turnedAway, "call")} could not be counted. The house only counts an act it can see was won.
              </p>
            )}
            {mine.picked > 0 && (
              <p className="ranks__note">
                {plural(mine.picked, "act")} won with custom settings. Only wins with the house settings count here.
              </p>
            )}
            {mine.older > 0 && (
              <p className="ranks__note">
                {plural(mine.older, "act")} cleared before the board opened. Win {mine.older === 1 ? "it" : "them"}{" "}
                again to post {mine.older === 1 ? "it" : "them"}.
              </p>
            )}
          </section>

          {board ? (
            board.entries.length > 0 ? (
              <ol className="ranks__list">
                <li className="ranks__row ranks__row--head" aria-hidden="true">
                  <span>#</span>
                  <span>Name</span>
                  <span>Acts won</span>
                  <span>Messages</span>
                </li>
                {board.entries.map((entry) => (
                  <li
                    key={entry.tag}
                    className={`ranks__row${entry.tag === player.tag ? " is-you" : ""}${entry.rank <= 3 ? " is-top" : ""}`}
                    aria-label={`Rank ${entry.rank}: ${entry.alias}, ${entry.actsWon} of ${acts} acts won in ${plural(entry.messages, "message")}${entry.tag === player.tag ? " (you)" : ""}`}
                  >
                    <span className="ranks__rank">{entry.rank}</span>
                    <span className="ranks__alias">
                      {entry.alias}
                      {entry.tag === player.tag && <i>you</i>}
                    </span>
                    <span className="ranks__acts">
                      <b>{entry.actsWon}</b> of {acts}
                    </span>
                    <span className="ranks__msgs">{entry.messages}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="ranks__empty">Nobody has posted a night yet. The first row is still free.</p>
            )
          ) : loadError ? (
            <div className="ranks__empty" role="alert">
              <p>{loadError}</p>
              <button type="button" className="btn btn--ghost" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            </div>
          ) : (
            <p className="ranks__empty" role="status">
              Reading the board…
            </p>
          )}

          <p className="ranks__rule">
            Ranked by acts won, then by the fewest messages typed. A tie goes to whoever got there first.
            {board && board.totalPlayers > 0 ? ` ${plural(board.totalPlayers, "player")} on the board.` : ""}
          </p>
        </div>
      </div>
    </div>
  );
}
