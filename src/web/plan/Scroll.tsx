import "../styles/planscroll.css";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { motion } from "motion/react";
import { EASE_OUT, usePrefersReducedMotion } from "../lib/fx";
import type { Progress } from "../lib/storage";
import { ACT_IDS, LEVELS, STOREYS, levelFor } from "./data";
import { levelState, marksFor } from "./marks";
import { COMMON, PARCHMENT, SHEETS, SHEET_H, SHEET_W, picturesFor } from "./sheets";
import { PLAN_WORDS, SUPPER_WON, ccLine, guestNow, levelName, noteFor, stampFor } from "./words";

/**
 * The house plan as a parchment on my desk: one sheet per working floor,
 * drafted from above, with the desk and what lies on it round the edges. The
 * sheet is a photograph (sheets.ts); everything that says who is where and
 * what was won is drawn over it here, in my red pencil and the house's
 * stamps, from the same words and the same rules as the line drawing
 * (Section.tsx): a floor is named only while it is played or once it is won.
 *
 * It moves. The scroll unrolls as the plan opens and rolls up and out again
 * when another floor is asked for; the pencil then rings the guest's place,
 * and the stamp and the seal come down on a floor that was won. With reduced
 * motion it is simply there.
 */

const RED = "#c8352f";
const PENCIL = "#9d1b2a";
const INK = "#1c1512";

/** How long the scroll takes to unroll, and to roll up, in seconds. plan.css runs the same two times. */
const UNROLL = 0.9;
const ROLL_UP = 0.42;
/** The longest a floor change waits for its picture before it shows what it has. */
const PICTURE_WAIT_MS = 2500;

/** A ring as a hand draws it: a little over one turn, not quite closed, drifting outward. */
function ringPath(cx: number, cy: number, rx: number, ry: number): string {
  const steps = 46;
  const turns = 1.13;
  let d = "";
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const angle = -2.25 + t * turns * Math.PI * 2;
    const drift = 1 + 0.05 * Math.sin(angle * 1.7 + 0.6) + 0.07 * (t - 0.5);
    d += `${i === 0 ? "M" : "L"} ${(cx + Math.cos(angle) * rx * drift).toFixed(1)} ${(cy + Math.sin(angle) * ry * drift).toFixed(1)} `;
  }
  return d.trim();
}

/** The outline of pressed wax: a circle that ran a little before it set. */
function waxPath(radius: number): string {
  const steps = 28;
  let d = "";
  for (let i = 0; i < steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2;
    const r = radius * (1 + 0.07 * Math.sin(angle * 3 + 1) + 0.05 * Math.sin(angle * 7 + 2));
    d += `${i === 0 ? "M" : "L"} ${(Math.cos(angle) * r).toFixed(1)} ${(Math.sin(angle) * r).toFixed(1)} `;
  }
  return `${d}Z`;
}

function decoded(url: string): Promise<void> {
  if (typeof Image !== "function") return Promise.resolve();
  const picture = new Image();
  picture.src = url;
  const ready = typeof picture.decode === "function" ? picture.decode().catch(() => undefined) : Promise.resolve();
  return Promise.race([ready, new Promise<void>((resolve) => setTimeout(resolve, PICTURE_WAIT_MS))]);
}

/** When a mark is put down, counted from the moment the sheet lies flat; nothing when the sheet is still. */
type At = (seconds: number, duration?: number) => { delay: number; duration: number; ease: typeof EASE_OUT } | { duration: 0 };

interface StampProps {
  x: number;
  y: number;
  tilt: number;
  words: string;
  size: number;
  /** A stamp pressed on its own slip of paper, over whatever is under it. */
  paper?: boolean;
  still: boolean;
  transition: ReturnType<At>;
}

/** A rubber stamp: it comes down from above and lands. */
function Stamp({ x, y, tilt, words, size, paper = false, still, transition }: StampProps) {
  const w = words.length * size * 0.64 + size * 1.5;
  const h = size * 1.95;
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt})`}>
      <motion.g initial={still ? false : { scale: 1.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={transition}>
        <g className="plan-scroll-grow">
          <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={3} fill={paper ? "rgba(236, 222, 190, 0.86)" : "none"} stroke={PENCIL} strokeOpacity={0.9} strokeWidth={2.6} />
          <rect x={-w / 2 + 4} y={-h / 2 + 4} width={w - 8} height={h - 8} rx={1.5} fill="none" stroke={PENCIL} strokeOpacity={0.6} strokeWidth={1} />
          <text className="chip-stamp" x={0} y={size * 0.36} textAnchor="middle" fontSize={size}>
            {words}
          </text>
        </g>
      </motion.g>
    </g>
  );
}

export interface ScrollProps {
  /** The act whose floor is asked for. The sheet on the desk follows it, rolling up and out again. */
  view: string;
  /** The scenario id of the act on the line, or null when there is none. */
  current: string | null;
  progress: Progress;
  /** WRITE IT IN: the act whose after-scene writes the second name into the ledger, and its floor's stamp once won. */
  ledger?: { act: string; stamp: string } | null;
  /** Words for the plan as a picture. Left out, the picture is hidden from a screen reader: something round it says the same. */
  label?: string;
  /** How long the scroll lies rolled before it first opens, in seconds: the plate before a film opens it on its own beat. */
  delay?: number;
}

export function Scroll({ view, current, progress, ledger = null, label, delay = 0 }: ScrollProps) {
  const reduced = usePrefersReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [shown, setShown] = useState(view);
  const [rolled, setRolled] = useState(true);
  /** Counts the times a sheet was laid down, so that its marks are drawn again each time. */
  const [laid, setLaid] = useState(0);
  const opened = useRef(false);

  useEffect(() => {
    if (!opened.current) {
      // it arrives rolled, and opens once its two pictures are here and it has been seen so
      opened.current = true;
      let waiting = true;
      let open = false;
      const since = performance.now();
      const first = picturesFor(view);
      const here = first ? Promise.all([decoded(first.sheet), decoded(first.desk)]) : Promise.resolve();
      const held = (): Promise<void> => {
        const left = delay * 1000 - (performance.now() - since);
        return left > 0 ? new Promise((resolve) => setTimeout(resolve, left)) : Promise.resolve();
      };
      void here.then(held).then(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (!waiting) return;
            open = true;
            setShown(view);
            // the marks start their count from the moment the sheet begins to open
            setLaid((count) => count + 1);
            setRolled(false);
          });
        });
      });
      return () => {
        waiting = false;
        // put away before it ever opened: the next sheet asked for opens as the first does
        if (!open) opened.current = false;
      };
    }
    if (view === shown) {
      setRolled(false);
      return;
    }
    let live = true;
    const next = picturesFor(view);
    const ready = next ? decoded(next.sheet) : Promise.resolve();
    const rolledUp = reduced ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, ROLL_UP * 1000));
    if (!reduced) setRolled(true);
    void Promise.all([ready, rolledUp]).then(() => {
      if (!live) return;
      setShown(view);
      setLaid((count) => count + 1);
      setRolled(false);
    });
    return () => {
      live = false;
    };
    // `delay` is read once, as the scroll first opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, shown, reduced]);

  const pictures = picturesFor(shown);
  const level = levelFor(shown);
  const sheet = level ? SHEETS[level.level] : undefined;
  if (!pictures || !level || !sheet) return null;

  const marks = marksFor(progress);
  const state = levelState(shown, current, marks);
  const won = marks.struck.includes(shown);
  const named = state !== "plain";
  const isNow = state === "now";
  const now = current ? levelFor(current) : undefined;
  const last = ACT_IDS.find((id) => LEVELS[id].level === 5);
  const threeWon = ACT_IDS.some((id) => LEVELS[id].level === 3 && marks.struck.includes(id));

  const at: At = (seconds, duration = 0.4) => (reduced ? { duration: 0 } : { delay: UNROLL + seconds, duration, ease: EASE_OUT });
  const hidden = reduced ? false : { opacity: 0 };
  const undrawn = reduced ? false : { pathLength: 0, opacity: 0 };
  const rough = `${uid}-rough`;
  const worn = `${uid}-worn`;
  const wax = `${uid}-wax`;

  /** What is written and pressed into the paper: it takes the paper's colour, as pencil and stamp ink do. */
  const ink: ReactNode[] = [];
  /** What lies on the paper: the tape, the card, the seal, the dot. */
  const things: ReactNode[] = [];

  /* ---------- the floor's name, on a strip of label tape ---------- */

  if (named) {
    const words = levelName(level);
    const size = 12.5;
    const length = words.length * size * 0.62;
    const [x, y] = COMMON.tape;
    things.push(
      <motion.g key="tape" initial={hidden} animate={{ opacity: 1 }} transition={at(0.05, 0.3)}>
        <g className="plan-scroll-grow plan-scroll-grow--tape">
          <g transform={`rotate(-1.4 ${x} ${y})`}>
            <rect x={x - 9} y={y - 14} width={length + 18} height={20} rx={1.5} fill="#15110f" stroke="rgba(255, 255, 255, 0.14)" strokeWidth={0.8} />
            <text className="plan-scroll-tape" x={x} y={y + 0.6} fontSize={size} textLength={length} lengthAdjust="spacing">
              {words}
            </text>
          </g>
        </g>
      </motion.g>,
    );
    if (sheet.mine) {
      const [mx, my, anchor] = sheet.mine;
      ink.push(
        <motion.text key="mine" className="chip-label chip-label--quiet plan-scroll-mine" x={mx} y={my} textAnchor={anchor} fontSize={11.5} initial={hidden} animate={{ opacity: 1 }} transition={at(0.25)}>
          {level.mine}
        </motion.text>,
      );
    }
  }

  /* ---------- the guest: the card by their place, the ring, their words ---------- */

  const [gx, gy, grx, gry] = sheet.guest;
  const [wx, wy, wAnchor] = sheet.guestWords;
  let guestWords: string | null = null;
  if (isNow) guestWords = guestNow(level);
  // Act 4, once won: Suite 909's own words change where "a line is ringing" stood, unless Act 5 is on the line
  else if (state === "won" && level.level === 4 && now?.level !== 5) guestWords = SUPPER_WON;

  if (isNow) {
    ink.push(
      <motion.path
        key="ring"
        d={ringPath(gx, gy, grx, gry)}
        fill="none"
        stroke={PENCIL}
        strokeWidth={3.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        filter={`url(#${rough})`}
        initial={undrawn}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={at(0.45, 0.75)}
      />,
    );
  }
  if (guestWords) {
    if (sheet.leader) {
      ink.push(
        <motion.path key="leader" d={sheet.leader} fill="none" stroke={PENCIL} strokeWidth={2} strokeLinecap="round" filter={`url(#${rough})`} initial={undrawn} animate={{ pathLength: 1, opacity: 1 }} transition={at(1.1, 0.25)} />,
      );
    }
    ink.push(
      <motion.text key="guest" className="chip-pencil" x={wx} y={wy} textAnchor={wAnchor} fontSize={sheet.guestSize ?? 25} transform={`rotate(-1.5 ${wx} ${wy})`} initial={hidden} animate={{ opacity: 1 }} transition={at(1.25, 0.5)}>
        {guestWords}
      </motion.text>,
    );
  }

  const [cx, cy, tilt] = sheet.card;
  if (won || isNow) {
    things.push(
      <motion.g key="card" initial={hidden} animate={{ opacity: 1 }} transition={at(0.2, 0.3)}>
        <g transform={`translate(${cx} ${cy}) rotate(${tilt})`}>
          <rect x={-29} y={-17} width={62} height={40} rx={1.5} fill="rgba(0, 0, 0, 0.35)" />
          <rect x={-31} y={-20} width={62} height={40} rx={1.5} fill="#f3ead6" stroke={INK} strokeOpacity={0.55} strokeWidth={1} />
          <line x1={-22} x2={8} y1={-8} y2={-8} stroke={INK} strokeOpacity={0.55} strokeWidth={1.6} />
          <line x1={-22} x2={22} y1={0} y2={0} stroke={INK} strokeOpacity={0.3} strokeWidth={1} />
          <line x1={-22} x2={22} y1={7} y2={7} stroke={INK} strokeOpacity={0.3} strokeWidth={1} />
          <line x1={-22} x2={2} y1={13} y2={13} stroke={INK} strokeOpacity={0.3} strokeWidth={1} />
        </g>
      </motion.g>,
    );
  }
  if (won) {
    // the pencil's strike and the stamp go over the card and the paper alike: they lie above the card, and still take the colour of what is under them
    things.push(
      <motion.path
        key="strike"
        className="plan-scroll-pressed"
        d={`M ${cx - 36} ${cy + 16} L ${cx + 37} ${cy - 17}`}
        fill="none"
        stroke={PENCIL}
        strokeWidth={3}
        strokeLinecap="round"
        initial={undrawn}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={at(0.55, 0.25)}
      />,
      <g key="stamp" className="plan-scroll-pressed" filter={`url(#${worn})`}>
        <Stamp x={cx + 6} y={cy + 23} tilt={-11} words={stampFor(level)} size={15.5} still={reduced} transition={at(0.85, 0.16)} />
      </g>,
    );
    // WRITE IT IN: a second stamp beside the struck card, pressed on its own slip
    if (ledger && ledger.act === shown) {
      things.push(<Stamp key="ledger" x={cx + 116} y={cy - 22} tilt={-7} words={ledger.stamp} size={13} paper still={reduced} transition={at(1.15, 0.16)} />);
    }
    const [nx, ny] = COMMON.note;
    ink.push(
      <motion.text key="note" className="chip-pencil" x={nx} y={ny} fontSize={22} transform={`rotate(-2.5 ${nx} ${ny})`} initial={hidden} animate={{ opacity: 1 }} transition={at(1.3, 0.5)}>
        {noteFor(level)}
      </motion.text>,
    );
    const [sx, sy] = COMMON.seal;
    things.push(
      <g key="seal" transform={`translate(${sx} ${sy})`}>
        <motion.g initial={reduced ? false : { scale: 1.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={at(1.55, 0.18)}>
          <path d={waxPath(25)} transform="translate(2 3)" fill="rgba(0, 0, 0, 0.4)" />
          <path d={waxPath(25)} fill={`url(#${wax})`} />
          <circle r={15.5} fill="none" stroke="rgba(40, 4, 8, 0.55)" strokeWidth={2.2} />
          <circle r={15.5} fill="none" stroke="rgba(255, 200, 190, 0.2)" strokeWidth={1} transform="translate(-0.8 -0.8)" />
          <text className="plan-scroll-seal" x={0} y={7.5} textAnchor="middle" fontSize={21}>
            A
          </text>
        </motion.g>
      </g>,
    );
  }

  /* ---------- earned extras ---------- */

  // Once Act 3 is won: the pencilled line from each of the three guests' places to the lift and up to nine, "6:00 PM"
  if (threeWon && named && sheet.thread) {
    ink.push(
      <motion.path
        key="thread"
        d={sheet.thread}
        fill="none"
        stroke={PENCIL}
        strokeOpacity={0.8}
        strokeWidth={2}
        strokeDasharray="9 7"
        strokeLinecap="round"
        initial={hidden}
        animate={{ opacity: 1 }}
        transition={at(1.7, 0.5)}
      />,
    );
    if (sheet.six) {
      const [x, y, anchor] = sheet.six;
      ink.push(
        <motion.text key="six" className="chip-pencil" x={x} y={y} textAnchor={anchor} fontSize={23} initial={hidden} animate={{ opacity: 1 }} transition={at(1.9, 0.4)}>
          {PLAN_WORDS.sixPm}
        </motion.text>,
      );
    }
  }
  // Act 5 won: his own invitation, unstruck, with its cc line
  if (last && shown === last && marks.struck.includes(last)) {
    const cc = ccLine(marks.cc, LEVELS[last].who);
    things.push(
      <g key="own" transform={`translate(${COMMON.own[0]} ${COMMON.own[1]}) rotate(-5)`}>
        <rect x={-29} y={-17} width={62} height={40} rx={1.5} fill="rgba(0, 0, 0, 0.35)" />
        <rect x={-31} y={-20} width={62} height={40} rx={1.5} fill="#f3ead6" stroke={INK} strokeOpacity={0.55} strokeWidth={1} />
        <line x1={-22} x2={8} y1={-8} y2={-8} stroke={INK} strokeOpacity={0.55} strokeWidth={1.6} />
        <line x1={-22} x2={22} y1={0} y2={0} stroke={INK} strokeOpacity={0.3} strokeWidth={1} />
        <line x1={-22} x2={22} y1={7} y2={7} stroke={INK} strokeOpacity={0.3} strokeWidth={1} />
      </g>,
    );
    if (cc) {
      ink.push(
        <motion.text key="cc" className="chip-pencil" x={166} y={722} fontSize={24} transform="rotate(-1.5 166 722)" initial={hidden} animate={{ opacity: 1 }} transition={at(1.9, 0.5)}>
          {cc}
        </motion.text>,
      );
    }
  }

  /* ---------- the dot and its words, YOU ARE HERE: at my working place, or at the street door when no call is on ---------- */

  const atDoor = !now && level.level === 1;
  if (isNow || atDoor) {
    const [dx, dy] = isNow ? sheet.me : COMMON.door;
    // at the door the words stand to the left of the dot: the seal and the note keep the right of that margin
    const [hx, hy, anchor] = isNow ? sheet.here : ([COMMON.door[0] - 16, COMMON.door[1] + 5, "end"] as const);
    things.push(
      <motion.g key="dot" initial={hidden} animate={{ opacity: 1 }} transition={at(0.1, 0.25)}>
        <g className="plan-scroll-grow">
          {reduced ? (
            <>
              <circle cx={dx} cy={dy} r={13} fill="none" stroke={RED} strokeOpacity={0.5} strokeWidth={1.4} />
              <circle cx={dx} cy={dy} r={19} fill="none" stroke={RED} strokeOpacity={0.3} strokeWidth={1.4} />
            </>
          ) : (
            <circle className="chip-ring" cx={dx} cy={dy} r={7.5} fill="none" stroke={RED} strokeWidth={1.6} />
          )}
          <circle cx={dx} cy={dy} r={7.5} fill={RED} stroke="rgba(60, 8, 8, 0.5)" strokeWidth={0.8} />
        </g>
        <text className="chip-here plan-scroll-here" x={hx} y={hy} textAnchor={anchor} fontSize={13}>
          {PLAN_WORDS.here}
        </text>
      </motion.g>,
    );
  }

  const vars = {
    "--sheet": `url("${pictures.sheet}")`,
    "--desk": `url("${pictures.desk}")`,
    "--edge": PARCHMENT.left,
    "--wide": PARCHMENT.right - PARCHMENT.left,
    "--roll-top": PARCHMENT.rollTop,
    "--roll-bottom": PARCHMENT.rollBottom,
  } as CSSProperties;

  return (
    <div className={`plan-scroll${rolled ? " is-rolled" : ""}`} role={label === undefined ? undefined : "img"} aria-label={label} aria-hidden={label === undefined ? true : undefined} style={vars}>
      <div className="plan-scroll-inner">
        <img className="plan-scroll-desk" src={pictures.desk} alt="" draggable={false} />
        <div className="plan-scroll-sheet" />
        <div className="plan-scroll-roll plan-scroll-roll--top" />
        <div className="plan-scroll-roll plan-scroll-roll--bottom" />
        <img className="plan-scroll-full" src={pictures.sheet} alt="" draggable={false} />
        <div className="plan-scroll-marks" key={`${shown}-${laid}`} aria-hidden="true">
          <svg className="plan-scroll-ink" viewBox={`0 0 ${SHEET_W} ${SHEET_H}`} preserveAspectRatio="none" focusable="false">
            <defs>
              <filter id={rough} x="-10%" y="-10%" width="120%" height="120%">
                <feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="4" result="noise" />
                <feDisplacementMap in="SourceGraphic" in2="noise" scale="3.4" />
              </filter>
            </defs>
            {ink}
          </svg>
          <svg className="plan-scroll-things" viewBox={`0 0 ${SHEET_W} ${SHEET_H}`} preserveAspectRatio="none" focusable="false">
            <defs>
              <filter id={worn} x="-10%" y="-10%" width="120%" height="120%">
                <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="9" result="grain" />
                <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.5 1.3" result="holes" />
                <feComposite in="SourceGraphic" in2="holes" operator="in" />
              </filter>
              <radialGradient id={wax} cx="36%" cy="30%" r="75%">
                <stop offset="0" stopColor="#b8323a" />
                <stop offset="0.55" stopColor="#7e141d" />
                <stop offset="1" stopColor="#4a0a11" />
              </radialGradient>
            </defs>
            {things}
          </svg>
        </div>
        <div className="plan-scroll-lamp" aria-hidden="true" />
        <div className="plan-scroll-smoke" aria-hidden="true" />
      </div>
    </div>
  );
}

export interface FloorsProps {
  /** The act whose floor is on the desk. */
  view: string;
  current: string | null;
  progress: Progress;
  /** The act under the pointer in the list of calls. */
  lit: string | null;
  onView: (scenarioId: string) => void;
}

/** May this act's floor be laid on the desk? Only a floor that may be named, and the ground floor when none may. */
export function mayView(scenarioId: string, current: string | null, progress: Progress): boolean {
  const marks = marksFor(progress);
  if (levelState(scenarioId, current, marks) !== "plain") return true;
  const none = ACT_IDS.every((id) => levelState(id, current, marks) === "plain");
  return none && LEVELS[scenarioId]?.level === 1;
}

/**
 * The lift's own row of buttons, ground floor first: the plan's rail. A lamp
 * is lit on the floor in play and ticked on a floor that was won; a floor not
 * reached is dark, and carries no number unless it is the ground or the ninth.
 */
export function Floors({ view, current, progress, lit, onView }: FloorsProps) {
  const marks = marksFor(progress);
  return (
    <div className="plan-floors" role="group" aria-label="The floors of the house">
      {ACT_IDS.map((id) => {
        const level = LEVELS[id];
        const state = levelState(id, current, marks);
        const named = state !== "plain";
        const open = mayView(id, current, progress);
        const numbered = named || level.storey === 0 || level.storey === STOREYS - 1;
        const voided = marks.voided.includes(id) && id !== current;
        const classes = ["plan-floor", state === "now" ? "is-now" : "", marks.struck.includes(id) ? "is-won" : "", view === id ? "is-view" : "", lit === id ? "is-lit" : ""];
        return (
          <button
            key={id}
            type="button"
            className={classes.filter(Boolean).join(" ")}
            disabled={!open}
            aria-pressed={view === id}
            aria-label={named ? levelName(level) : open ? level.floor : PLAN_WORDS.later}
            onClick={() => onView(id)}
          >
            <span className="plan-floor-lamp" aria-hidden="true">
              {numbered ? (level.storey === 0 ? "G" : level.storey) : ""}
            </span>
            {voided && <span className="plan-floor-void">{PLAN_WORDS.void}</span>}
          </button>
        );
      })}
      {marks.threeForThree && <span className="plan-floors-three">{PLAN_WORDS.threeForThree}</span>}
    </div>
  );
}

export interface LiftProps {
  /** The act about to be played: its floor is where the lift is going. */
  current: string;
  progress: Progress;
  /** The act whose floor the lift has reached on its way up. Left out, it has arrived. */
  at?: string;
}

const DIAL_ANGLES = [-68, -34, 0, 34, 68];

/** The opening film's floor indicator. Only the needle moves as the lift climbs. */
export function Lift({ current, progress, at = current }: LiftProps) {
  const marks = marksFor(progress);
  const angle = DIAL_ANGLES[ACT_IDS.indexOf(at)] ?? DIAL_ANGLES[0];
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const brass = `url(#${id}-brass)`;
  const spindle = `url(#${id}-spindle)`;
  return (
    <svg className="lift-dial" aria-hidden="true" focusable="false" viewBox="0 0 280 164">
      <defs>
        <linearGradient id={`${id}-brass`} x1="0" y1="0" x2="1" y2="0.34">
          <stop stopColor="#57351d" />
          <stop offset=".18" stopColor="#ba8843" />
          <stop offset=".31" stopColor="#f4da95" />
          <stop offset=".52" stopColor="#95632c" />
          <stop offset=".72" stopColor="#d9ae61" />
          <stop offset=".91" stopColor="#805025" />
          <stop offset="1" stopColor="#472917" />
        </linearGradient>
        <radialGradient id={`${id}-enamel`} cx=".46" cy=".8" r=".78">
          <stop stopColor="#38342e" />
          <stop offset=".76" stopColor="#1c1c1b" />
          <stop offset="1" stopColor="#0b0a09" />
        </radialGradient>
        <radialGradient id={`${id}-spindle`} cx=".36" cy=".26" r=".8">
          <stop stopColor="#fff1ba" />
          <stop offset=".4" stopColor="#dfb460" />
          <stop offset=".73" stopColor="#865126" />
          <stop offset="1" stopColor="#442411" />
        </radialGradient>
        <pattern id={`${id}-grain`} width="7" height="3" patternUnits="userSpaceOnUse">
          <path d="M0 .5h7 M1 2h4" stroke="#442811" strokeWidth=".55" opacity=".45" />
          <path d="M0 1h5" stroke="#fff3c9" strokeWidth=".4" opacity=".5" />
        </pattern>
        <path id={`${id}-case`} d="M10 157v-25a130 130 0 0 1 260 0v25l-4 4H14Z" />
      </defs>

      <use href={`#${id}-case`} fill={brass} stroke="#341d10" strokeWidth="3" />
      <use href={`#${id}-case`} fill={`url(#${id}-grain)`} opacity=".44" />
      <path d="M12 132a128 128 0 0 1 256 0" fill="none" stroke="#ffe6a3" strokeOpacity=".72" />
      <path d="M17 139v-7a123 123 0 0 1 246 0v7Z" fill={`url(#${id}-enamel)`} stroke="#57391b" strokeWidth="3" />
      <path d="M21 132a119 119 0 0 1 238 0 M27 132a113 113 0 0 1 226 0" stroke={brass} fill="none" />
      <path d="M69 132a71 71 0 0 1 142 0" stroke="#af8447" strokeOpacity=".65" fill="none" />
      <path d="M88 131h104M100 127h80M110 123h60" stroke={brass} />

      {/* Eight subdivisions between stops. Keep the engravings upright as they follow the arc. */}
      {Array.from({ length: 41 }, (_, i) => (
        <path key={i} transform={`rotate(${(i - 20) * 4.25} 140 132)`} d={i % 8 === 4 ? "M140 21v10" : "M140 21v5"}
          stroke="#dbb572" strokeWidth={i % 8 === 4 ? 2.5 : 1} />
      ))}
      {ACT_IDS.map((act, index) => {
        const { storey } = LEVELS[act];
        const numbered = storey === 0 || storey === STOREYS - 1 || levelState(act, current, marks) !== "plain";
        const bearing = DIAL_ANGLES[index];
        return (
          <g key={act} transform={`rotate(${bearing} 140 132)`}>
            {numbered ? (
              <text x="140" y="50" textAnchor="middle" transform={`rotate(${-bearing} 140 43)`}
                fontFamily="Georgia, serif" fontSize="23" fontWeight="bold" fill="#edd39a">
                {storey === 0 ? "G" : storey}
              </text>
            ) : (
              <path d="M140 37l3 6-3 6-3-6Z" fill="#a9824d" />
            )}
            {marks.struck.includes(act) && (
              <circle cx="140" cy="61" r="2.8" fill="#ffe4a0" stroke="#e8a642" strokeOpacity=".3" strokeWidth="4" />
            )}
          </g>
        );
      })}

      <path d="M12 158h256M32 149h72m72 0h72" stroke="#553315" />
      <path d="M13 159h254M32 150h72m72 0h72" stroke="#f9d895" opacity=".6" />
      <text x="142" y="154" textAnchor="middle" fontSize="11" fontWeight="bold" letterSpacing="3" fill="#331f10">FLOOR</text>
      {[19, 261].map((x) => (
        <g key={x} transform={`translate(${x} 149) rotate(${x < 140 ? -36 : 21})`}>
          <circle r="5" fill={spindle} stroke="#4b2c12" />
          <path d="M-3.4 0h6.8" stroke="#3f240d" strokeWidth="1.5" />
        </g>
      ))}
      <g className="lift-dial__needle" style={{ transform: `rotate(${angle}deg)` }}>
        <path d="M140 65l6 64-6 9-6-9Z" fill="#a8201e" stroke="#e8bb65" strokeWidth="1.5" />
        <path d="M140 76v49l-4 3Z" fill="#fb5740" />
      </g>
      <circle cx="140" cy="132" r="11" fill={brass} stroke="#281706" strokeWidth="2" />
      <circle cx="140" cy="132" r="8" fill={spindle} stroke="#744417" />
      <circle cx="140" cy="132" r="4" fill="none" stroke="#fff1ba" strokeOpacity=".5" />
    </svg>
  );
}
