import { useState } from "react";
import type { PublicScenarioView } from "../../shared/contracts";
import { HowToPlay } from "./Beats";
import { isHotel, REPLIES_SETTING } from "../lib/copy";
import { mainPageHref } from "../lib/fx";
import { loadPrefs, savePrefs, type ReplyPace } from "../lib/prefs";
import { raiseLamp } from "./NameTag";
import { Sheet } from "./Sheet";
import { SoundLevels } from "./SoundSwitch";

interface HouseMenuProps {
  scenario: PublicScenarioView;
  live: boolean;
  busy: boolean;
  onReset: () => void;
  onReveal: () => void;
  /** Back out to the home page. Nothing in progress is lost. */
  onExit: () => void;
  onLeaderboard: () => void;
  /** Wipes the night from this device and begins again as a first visit. */
  onStartOver: () => void;
  onClose: () => void;
}

const PACES: ReplyPace[] = ["spoken", "atOnce"];

/** How a reply arrives: written out as it is spoken, or all at once. Kept on this device. */
function RepliesSetting() {
  const [pace, setPace] = useState<ReplyPace>(() => loadPrefs().replies);
  const choose = (next: ReplyPace) => {
    setPace(next);
    savePrefs({ ...loadPrefs(), replies: next });
  };
  return (
    <fieldset className="levels rank-pace">
      <legend>{REPLIES_SETTING.legend}</legend>
      <div className="rank-pace__row">
        {PACES.map((option) => (
          <label key={option} className={`rank-pace__option${pace === option ? " is-on" : ""}`}>
            <input
              type="radio"
              name="reply-pace"
              value={option}
              checked={pace === option}
              onChange={() => choose(option)}
            />
            <span>{REPLIES_SETTING[option]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Secondary actions, kept out of the way until asked for. */
export function HouseMenu({
  scenario,
  live,
  busy,
  onReset,
  onReveal,
  onExit,
  onLeaderboard,
  onStartOver,
  onClose,
}: HouseMenuProps) {
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [howToPlay, setHowToPlay] = useState(false);
  const hotel = isHotel(scenario);
  const shiftWord = hotel ? "call" : "run";

  return (
    <Sheet title={hotel ? "Call controls" : "Practice controls"} kicker="Menu" onClose={onClose}>
      <ul className="menu">
        <li>
          <button type="button" className="menu__item" onClick={onReset} disabled={busy}>
            <b>Reset {shiftWord}</b>
            <span>Start this {hotel ? "call" : "scenario"} again from the opening message.</span>
          </button>
        </li>
        {live && (
          <li>
            {confirmReveal ? (
              <div className="menu__confirm">
                <p>
                  End the {shiftWord} now? Your call is scored as it stands; unwon secrets stay sealed.
                </p>
                <div className="menu__row">
                  <button type="button" className="btn btn--primary" onClick={onReveal} disabled={busy}>
                    End and reveal
                  </button>
                  <button type="button" className="btn btn--ghost" onClick={() => setConfirmReveal(false)}>
                    Keep playing
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="menu__item" onClick={() => setConfirmReveal(true)} disabled={busy}>
                <b>Early reveal</b>
                <span>End the {shiftWord} now and see the result.</span>
              </button>
            )}
          </li>
        )}
        <li>
          <button type="button" className="menu__item" onClick={onLeaderboard}>
            <b>Leaderboard</b>
            <span>See who won the most acts in the fewest messages and post your score.</span>
          </button>
        </li>
        {hotel && (
          <li>
            <button
              type="button"
              className="menu__item"
              aria-expanded={howToPlay}
              onClick={() => setHowToPlay((open) => !open)}
            >
              <b>How to play</b>
            </button>
            {howToPlay && <HowToPlay />}
          </li>
        )}
        <li>
          {/* raise the lamp (LAMP1): where there is no key to hold, the menu holds it for three seconds */}
          <button
            type="button"
            className="menu__item"
            data-tag="Hold H, any time"
            onClick={() => {
              onClose();
              raiseLamp();
            }}
          >
            <b>Show controls</b>
            <span>Highlight controls and show their names for three seconds.</span>
          </button>
        </li>
        <li>
          <button type="button" className="menu__item" onClick={onExit}>
            <b>Return to the main menu</b>
            <span>
              {live
                ? hotel
                  ? "Your progress in this call is saved on this device — resume anytime."
                  : "Your practice run stays open in this tab."
                : "Your completed acts are saved."}
            </span>
          </button>
        </li>
        <li>
          <a className="menu__item" href={mainPageHref()}>
            <b>Exit to main page</b>
            <span>Leave the game and return to the main Hotel Alibi page.</span>
          </a>
        </li>
        <li>
          {confirmWipe ? (
            <div className="menu__confirm">
              <p>
                Start over? This deletes your completed acts and your current {hotel ? "call" : "run"} from this device.
              </p>
              <div className="menu__row">
                <button type="button" className="btn btn--primary" onClick={onStartOver}>
                  Yes, start over
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => setConfirmWipe(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="menu__item" onClick={() => setConfirmWipe(true)}>
              <b>Start over</b>
              <span>Delete saved progress on this device and start again.</span>
            </button>
          )}
        </li>
      </ul>

      <RepliesSetting />
      <SoundLevels />
    </Sheet>
  );
}
