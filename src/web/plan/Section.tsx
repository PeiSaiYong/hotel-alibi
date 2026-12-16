import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { motion } from "motion/react";
import type { LineState } from "../components/LineUnit";
import { EASE_OUT, usePrefersReducedMotion } from "../lib/fx";
import { img } from "../lib/images";
import type { Progress } from "../lib/storage";
import { ACT_IDS, LEVELS, STOREYS, levelFor, levelOnStorey, type ActLevel } from "./data";
import { levelState, marksFor, nextAct } from "./marks";
import { PLAN_WORDS, SUPPER_WON, ccLine, guestNow, levelName, noteFor, stampFor } from "./words";

/**
 * The house plan: the hotel cut open from the side, drawn from `data.ts`.
 * One drawing at four sizes: the plate before a film ("plate"), the plan
 * behind the HOUSE PLAN button ("full"), the sliver beside the call
 * ("sliver") and the header's icon ("icon").
 *
 * What is drawn = the levels + the act on screen + the list of acts won.
 * Nothing else is read. A level is named only while it is played or once it
 * is won; every other floor is a plain band with no number.
 */
export type PlanSize = "plate" | "full" | "sliver" | "icon";

interface Geom {
  /** Building width, in drawing units. */
  w: number;
  /** One storey's height. */
  sh: number;
  /** Width of the service shaft up the west side. */
  shaft: number;
  /** Where the wall with the glass stands on a working level. */
  wall: number;
  /** Where the five rail marks sit, outside the building. */
  rail: number;
  minX: number;
  maxX: number;
  /** Room above the ninth floor for the roof and its sign. */
  roof: number;
  /** Depth of the cellar under the pavement. */
  cellar: number;
  /** The plan's words, the people and the cards are drawn. */
  words: boolean;
  /** Pixels per unit before the drawing is measured. */
  guess: number;
}

const FULL: Geom = { w: 52, sh: 8, shaft: 5.4, wall: 25, rail: -4.4, minX: -9.4, maxX: 56.6, roof: 8, cellar: 4, words: true, guess: 7.4 };

const GEOMS: Record<PlanSize, Geom> = {
  plate: { ...FULL, guess: 14 },
  full: FULL,
  sliver: { w: 9, sh: 3.4, shaft: 1.7, wall: 4.8, rail: -1.75, minX: -3, maxX: 9.7, roof: 2.4, cellar: 0.8, words: false, guess: 5.2 },
  icon: { w: 9, sh: 1.6, shaft: 0, wall: 4.4, rail: 0, minX: -0.8, maxX: 9.8, roof: 1.3, cellar: 0.2, words: false, guess: 1.6 },
};

/** Where on a storey, from its top, the dot, the glass and the call line sit. */
const ROW_B = 0.55;

const INK = "#1c1512";
const PAPER = "#f6efe0";
const RED = "#c8352f";
const PENCIL = "#9d1b2a";
const WARM = "rgba(240, 165, 74, 0.30)";
const BRASS = "#c9a15a";
const BLANK = "rgba(28, 21, 18, 0.08)";

export interface PlanGeometry {
  size: PlanSize;
  viewBox: { x: number; y: number; w: number; h: number };
  /** The height of the dot's row on a storey, in drawing units. */
  rowB: (storey: number) => number;
}

export function planGeometry(size: PlanSize): PlanGeometry {
  const g = GEOMS[size];
  const top = -(STOREYS * g.sh + g.roof);
  return {
    size,
    viewBox: { x: g.minX, y: top, w: g.maxX - g.minX, h: STOREYS * g.sh + g.roof + g.cellar },
    rowB: (storey) => -(storey + 1) * g.sh + g.sh * ROW_B,
  };
}

/** Pixels per drawing unit, as the drawing is laid out now. */
function useScale(ref: RefObject<SVGSVGElement | null>, vbW: number, vbH: number, guess: number): number {
  const [k, setK] = useState(guess);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const take = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const next = Math.min(width / vbW, height / vbH);
      setK((now) => (Math.abs(now - next) > 0.01 ? next : now));
    };
    const box = node.getBoundingClientRect();
    take(box.width, box.height);
    if (typeof ResizeObserver !== "function") return;
    // contentRect ignores transforms, so a lift in progress does not change the scale
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) take(rect.width, rect.height);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, vbW, vbH]);
  return k;
}

export interface SectionProps {
  size: PlanSize;
  /** The scenario id of the act on screen, or null when there is none. */
  current: string | null;
  progress: Progress;
  /** The state of the line, for the call line: its dots run while it answers. */
  line?: LineState;
  /** The act chosen in the list of calls: its level is lit, if it may be named. */
  lit?: string | null;
  /** The plate: the climb is drawn as it happens, starting this many seconds from now. */
  climb?: number | null;
  /** The plate on the first film of a visit: the street photograph lies over the drawing and lifts off. */
  street?: boolean;
  className?: string;
  /** Words for the drawing as a picture. Without them it is hidden from assistive technology. */
  label?: string;
  /**
   * WRITE IT IN: the act whose after-scene writes the second name into the ledger, and the stamp its floor
   * carries once that act is won (the after-scene's `planStamp`). Passed by the HOUSE PLAN.
   */
  ledger?: { act: string; stamp: string } | null;
}

export function Section({ size, current, progress, line, lit, climb = null, street = false, className, label, ledger = null }: SectionProps) {
  const g = GEOMS[size];
  const geo = planGeometry(size);
  const { viewBox: vb, rowB } = geo;
  const ref = useRef<SVGSVGElement>(null);
  const k = useScale(ref, vb.w, vb.h, g.guess);
  const reduced = usePrefersReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const marks = marksFor(progress);
  const next = nextAct(marks, current);
  const now = current ? levelFor(current) : undefined;
  const moving = climb !== null && !reduced;
  const begin = climb ?? 0;

  /** A length on screen, in drawing units. */
  const px = (n: number) => n / k;
  /** Drawn small (a phone's plan): the words are a little smaller, and my place is left to the line under the slate. */
  const small = k < 6.2;
  /** A text size: at least `min` pixels, growing with the drawing up to 1.6 times that. */
  const fs = (min: number, base: number) => {
    const least = small ? min * 0.88 : min;
    return Math.min(Math.max(least, base * k), least * 1.6) / k;
  };
  /** When a part of the climb happens, as a transition; nothing when the drawing is still. */
  const at = (t: number, duration = 0.4) => (moving ? { delay: begin + t, duration, ease: EASE_OUT } : { duration: 0 });

  const top = (storey: number) => -(storey + 1) * g.sh;
  const bottom = (storey: number) => -storey * g.sh;
  const words = g.words;

  // x positions on a working level
  const dotX = words ? 8.4 : size === "sliver" ? 3.25 : 2.3;
  const shaftX = g.shaft / 2;
  const medX = 23.4;
  const photoX = 28.4;
  const cardX = 34;
  const cardW = 5.6;
  const cardH = 3.2;
  const tableX = 45.2;

  /* ---------- the building ---------- */

  const building: ReactNode[] = [];
  // the cellar and the pavement
  if (g.cellar > 0.5) {
    building.push(<rect key="cellar" x={0} y={0} width={g.w} height={g.cellar - 0.6} fill={BLANK} stroke={INK} strokeOpacity={0.35} strokeWidth={px(0.8)} />);
  }
  building.push(
    <line key="street" x1={g.minX} x2={g.maxX} y1={0} y2={0} stroke={INK} strokeWidth={px(size === "icon" ? 0.9 : 1.6)} />,
  );

  for (let storey = 0; storey < STOREYS; storey += 1) {
    const working = levelOnStorey(storey);
    const state = working ? levelState(working.id, current, marks) : null;
    const y = top(storey);
    if (working && state === "plain") {
      building.push(<rect key={`blank-${storey}`} x={g.shaft} y={y} width={g.w - g.shaft} height={g.sh} fill={BLANK} />);
    } else if (!working && words) {
      // a plain floor: windows only, never numbered, lit or named
      const count = 6;
      const span = g.w - g.shaft - 6;
      for (let i = 0; i < count; i += 1) {
        building.push(
          <rect
            key={`win-${storey}-${i}`}
            x={g.shaft + 3 + (span / (count - 1)) * i - 1.1}
            y={y + g.sh * 0.32}
            width={2.2}
            height={g.sh * 0.34}
            fill="none"
            stroke={INK}
            strokeOpacity={0.42}
            strokeWidth={px(0.9)}
          />,
        );
      }
    }
    if (storey > 0) {
      building.push(<line key={`floor-${storey}`} x1={0} x2={g.w} y1={bottom(storey)} y2={bottom(storey)} stroke={INK} strokeOpacity={size === "icon" ? 0.35 : 0.8} strokeWidth={px(1.1)} />);
    }
    if (g.shaft > 0) {
      building.push(<line key={`hatch-${storey}`} x1={0} y1={bottom(storey)} x2={g.shaft} y2={y} stroke={INK} strokeOpacity={0.35} strokeWidth={px(0.8)} />);
    }
  }
  if (g.shaft > 0) {
    building.push(<line key="shaft" x1={g.shaft} x2={g.shaft} y1={0} y2={top(STOREYS - 1)} stroke={INK} strokeWidth={px(1.1)} />);
  }
  // the outer walls, the roof and its sign
  building.push(
    <rect key="walls" x={0} y={top(STOREYS - 1)} width={g.w} height={STOREYS * g.sh} fill="none" stroke={INK} strokeWidth={px(size === "icon" ? 1 : 2.4)} />,
  );
  if (size !== "icon") {
    const roofY = top(STOREYS - 1);
    const signW = g.w * 0.26;
    const signH = g.roof * 0.48;
    building.push(
      <rect key="cornice" x={-g.w * 0.02} y={roofY - g.roof * 0.14} width={g.w * 1.04} height={g.roof * 0.14} fill={INK} fillOpacity={0.22} stroke={INK} strokeWidth={px(1)} />,
      <line key="sign-l" x1={g.w / 2 - signW * 0.3} x2={g.w / 2 - signW * 0.3} y1={roofY - g.roof * 0.14} y2={roofY - g.roof * 0.3} stroke={INK} strokeWidth={px(1)} />,
      <line key="sign-r" x1={g.w / 2 + signW * 0.3} x2={g.w / 2 + signW * 0.3} y1={roofY - g.roof * 0.14} y2={roofY - g.roof * 0.3} stroke={INK} strokeWidth={px(1)} />,
      <rect key="sign" x={g.w / 2 - signW / 2} y={roofY - g.roof * 0.3 - signH} width={signW} height={signH} fill={PAPER} stroke={INK} strokeWidth={px(1.2)} />,
      <line key="sign-neon" x1={g.w / 2 - signW * 0.38} x2={g.w / 2 + signW * 0.38} y1={roofY - g.roof * 0.3 - signH / 2} y2={roofY - g.roof * 0.3 - signH / 2} stroke={RED} strokeWidth={px(size === "sliver" ? 1 : 2)} strokeLinecap="round" />,
    );
  }
  if (words) {
    // only the ground floor and the ninth carry their numeral
    building.push(
      <text key="num-g" className="chip-numeral" x={g.w + 1.2} y={bottom(0) - g.sh * 0.22} fontSize={g.sh * 0.42}>
        G
      </text>,
      <text key="num-9" className="chip-numeral" x={g.w + 1.2} y={bottom(STOREYS - 1) - g.sh * 0.22} fontSize={g.sh * 0.42}>
        9
      </text>,
    );
  }

  /* ---------- the levels ---------- */

  const levels: ReactNode[] = [];
  const labels: ReactNode[] = [];
  for (const id of ACT_IDS) {
    const level = LEVELS[id];
    const state = levelState(id, current, marks);
    const won = marks.struck.includes(id);
    const s = level.storey;
    const y0 = top(s);
    const yB = rowB(s);
    const named = state !== "plain";

    if (id === lit && (named || id === next)) {
      levels.push(<rect key={`lit-${id}`} x={g.shaft} y={y0} width={g.w - g.shaft} height={g.sh} fill="rgba(201, 161, 90, 0.16)" stroke={BRASS} strokeWidth={px(2)} />);
    }

    if (!words) {
      // the small sizes: warm where the guest is, a red stroke where a call was won
      if (state === "now") {
        const guestStorey = level.level === 4 ? 9 : s;
        const from = level.level === 4 ? g.w * 0.62 : g.wall;
        levels.push(<rect key={`warm-${id}`} x={from} y={top(guestStorey)} width={g.w - from} height={g.sh} fill="rgba(240, 165, 74, 0.55)" />);
      }
      if (won) {
        const x1 = size === "icon" ? g.wall + 0.8 : g.wall + 0.9;
        levels.push(
          <line key={`won-${id}`} x1={x1} y1={yB + g.sh * 0.22} x2={g.w - 1} y2={yB - g.sh * 0.22} stroke={PENCIL} strokeWidth={px(size === "icon" ? 1.2 : 1.6)} strokeLinecap="round" />,
        );
      }
      continue;
    }

    if (!named) continue;

    // the room: my stand, the wall with the glass in it, the guest's place
    if (state === "now" && level.level !== 4) {
      levels.push(
        <motion.rect
          key={`warm-${id}`}
          x={g.wall}
          y={y0}
          width={g.w - g.wall}
          height={g.sh}
          fill={WARM}
          initial={moving ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={at(1.55, 0.5)}
        />,
      );
    }
    levels.push(
      <path key={`stand-${id}`} d={`M ${dotX - 1.3} ${y0 + g.sh - 0.1} V ${yB + 1.3} H ${dotX + 1.3} V ${y0 + g.sh - 0.1}`} fill={PAPER} stroke={INK} strokeWidth={px(1.1)} />,
      <line key={`wall-${id}`} x1={g.wall} x2={g.wall} y1={y0} y2={y0 + g.sh} stroke={INK} strokeWidth={px(1.6)} />,
      <circle key={`glass-${id}`} cx={g.wall} cy={yB} r={0.55} fill={PAPER} stroke={INK} strokeWidth={px(1.1)} />,
    );
    if (level.level !== 4) {
      levels.push(<GuestPlace key={`place-${id}`} level={level} x={tableX} y0={y0} sh={g.sh} px={px} />);
    }

    // the card: struck once won; unstruck while it is played
    if (won || state === "now") {
      levels.push(
        <Card
          key={`card-${id}`}
          x={cardX}
          y={y0 + g.sh * 0.31}
          w={cardW}
          h={cardH}
          px={px}
          struck={won}
          stamp={won ? stampFor(level) : null}
          stampSize={fs(7.5, 0.95)}
        />,
      );
    }

    // its words
    labels.push(
      <text key={`name-${id}`} className="chip-label" x={g.shaft + 0.9} y={y0 + g.sh * 0.24} fontSize={fs(9.5, 1.3)}>
        {levelName(level)}
      </text>,
    );
    if (!small) {
      labels.push(
        <text key={`mine-${id}`} className="chip-label chip-label--quiet" x={g.shaft + 0.9} y={y0 + g.sh * 0.9} fontSize={fs(9, 1.15)}>
          {level.mine}
        </text>,
      );
    }
    if (won) {
      labels.push(
        <text key={`note-${id}`} className="chip-pencil" x={g.w - 0.7} y={y0 + g.sh * 0.22} textAnchor="end" fontSize={fs(11, 1.55)}>
          {noteFor(level)}
        </text>,
      );
    }
    // WRITE IT IN: once the act is won, a second stamp beside its struck card, pressed over any pencil line there
    if (won && ledger && ledger.act === id) {
      const size = fs(7.5, 0.95);
      const w = size * 7.9;
      const h = size * 1.75;
      const x = cardX + cardW + size;
      const cy = y0 + g.sh * 0.56;
      labels.push(
        <g key={`ledger-${id}`} transform={`rotate(-7 ${x + w / 2} ${cy})`}>
          <rect x={x} y={cy - h / 2} width={w} height={h} rx={0.3} fill={PAPER} fillOpacity={0.82} stroke={PENCIL} strokeOpacity={0.88} strokeWidth={px(1.2)} />
          <text className="chip-stamp" x={x + w / 2} y={cy + size * 0.35} textAnchor="middle" fontSize={size}>
            {ledger.stamp}
          </text>
        </g>,
      );
    }
    // the guest's place in words: on the level in play (Act 4's is the lit suite, a floor up). Once Act 4 is
    // won, Suite 909's own words change where "a line is ringing" stood (after-scene aft-l4-3, `planLabel`),
    // unless Act 5 is on screen and the same door carries its words.
    if (state === "now" && level.level !== 4) {
      labels.push(
        <motion.text
          key={`guest-${id}`}
          className="chip-label"
          x={g.w - 0.7}
          y={y0 + g.sh * 0.9}
          textAnchor="end"
          fontSize={fs(9.5, 1.25)}
          initial={moving ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={at(1.7)}
        >
          {guestNow(level)}
        </motion.text>,
      );
    } else if (state === "won" && level.level === 4 && now?.level !== 5) {
      labels.push(
        <text key={`guest-${id}`} className="chip-label" x={g.w - 0.7} y={top(STOREYS - 1) + g.sh * 0.9} textAnchor="end" fontSize={fs(9.5, 1.25)}>
          {SUPPER_WON}
        </text>,
      );
    }
  }

  /* ---------- earned extras (the full drawing only) ---------- */

  const extras: ReactNode[] = [];
  if (words) {
    // VOID · midnight on every unstruck card of Acts 1 to 3, once Act 5 is won. The band stays unnamed.
    for (const id of marks.voided) {
      if (id === current) continue;
      const s = LEVELS[id].storey;
      extras.push(
        <Card key={`void-${id}`} x={cardX} y={top(s) + g.sh * 0.31} w={cardW} h={cardH} px={px} struck={false} stamp={PLAN_WORDS.void} stampSize={fs(7.5, 0.95)} />,
      );
    }
    // Once Act 3 is won: the three lines that rise to nine from Table 4, Table 9 and Booth 1, pencilled "6:00 PM"
    if (ACT_IDS.some((id) => LEVELS[id].level === 3 && marks.struck.includes(id))) {
      const sources = ACT_IDS.filter((id) => LEVELS[id].level <= 3);
      const suiteY = rowB(STOREYS - 1);
      sources.forEach((id, index) => {
        const s = LEVELS[id].storey;
        const x = g.w - 1.4 - index * 1.1;
        extras.push(
          <path
            key={`thread-${id}`}
            d={`M ${cardX + cardW + 0.2} ${top(s) + g.sh * 0.48} H ${x} V ${suiteY + 1.2}`}
            fill="none"
            stroke={PENCIL}
            strokeOpacity={0.75}
            strokeWidth={px(1)}
            strokeDasharray={`${px(4)} ${px(3)}`}
          />,
        );
      });
      extras.push(
        <text key="six" className="chip-pencil" x={g.w - 4.6} y={top(7) + g.sh * 0.62} textAnchor="end" fontSize={fs(11, 1.6)}>
          {PLAN_WORDS.sixPm}
        </text>,
      );
    }
    // three for three, by the rail
    if (marks.threeForThree) {
      const cy = bottom(2);
      extras.push(
        <g key="three" transform={`rotate(-90 ${g.rail - 2.5} ${cy})`}>
          <rect x={g.rail - 2.5 - 7.4} y={cy - 1.25} width={14.8} height={2.1} fill="none" stroke={PENCIL} strokeWidth={px(1.2)} rx={0.3} />
          <text className="chip-stamp" x={g.rail - 2.5} y={cy + 0.35} textAnchor="middle" fontSize={fs(8, 1.05)}>
            {PLAN_WORDS.threeForThree}
          </text>
        </g>,
      );
    }
    // Act 5 won: his own invitation at the top, with its cc line
    const last = ACT_IDS.find((id) => LEVELS[id].level === 5);
    if (last && marks.struck.includes(last)) {
      const roofY = top(STOREYS - 1);
      const cc = ccLine(marks.cc, LEVELS[last].who);
      extras.push(<Card key="own" x={g.w * 0.68} y={roofY - g.roof * 0.86} w={cardW} h={cardH} px={px} struck={false} stamp={null} stampSize={0} />);
      if (cc) {
        extras.push(
          <text key="cc" className="chip-pencil" x={g.w * 0.68 - 1} y={roofY - g.roof * 0.2} fontSize={fs(11, 1.5)}>
            {cc}
          </text>,
        );
      }
    }
  }

  /* ---------- the rail: five marks, filled when won, ringed when now ---------- */

  const rail: ReactNode[] = [];
  if (size !== "icon") {
    for (const id of ACT_IDS) {
      const yB = rowB(LEVELS[id].storey);
      const won = marks.struck.includes(id);
      const r = words ? 0.75 : 0.5;
      rail.push(<circle key={`rail-${id}`} cx={g.rail} cy={yB} r={r} fill={won ? PENCIL : PAPER} stroke={won ? PENCIL : INK} strokeOpacity={won ? 1 : 0.55} strokeWidth={px(1)} />);
      if (id === current) {
        rail.push(<circle key={`rail-now-${id}`} cx={g.rail} cy={yB} r={r * 1.75} fill="none" stroke={RED} strokeWidth={px(1.3)} />);
      }
    }
  }

  /* ---------- my way up: the red line from the street door, and the dot ---------- */

  const way: ReactNode[] = [];
  const roughId = `${uid}-rough`;
  const startX = g.minX + (words ? 1.2 : 0.4);
  const groundY = -Math.min(0.6, g.sh * 0.2);
  if (now) {
    const yB = rowB(now.storey);
    const lead = size === "icon" ? 0 : shaftX;
    const d = size === "icon" ? "" : `M ${startX} ${groundY} H ${lead} V ${yB} H ${dotX - (words ? 0.9 : 0.35)}`;
    // where the line stood before this climb: the level below, or nothing for Act 1
    const below = ACT_IDS.map((id) => LEVELS[id]).filter((lvl) => lvl.level === now.level - 1)[0];
    const along = Math.abs(lead - startX);
    const up = Math.abs(yB - groundY);
    const across = Math.abs(dotX - lead);
    const total = along + up + across || 1;
    const from = below ? (along + Math.abs(rowB(below.storey) - groundY)) / total : 0;
    if (d) {
      way.push(
        <motion.path
          key={`way-${now.level}`}
          d={d}
          fill="none"
          stroke={PENCIL}
          strokeWidth={px(words ? 1.6 : 1.2)}
          strokeLinecap="round"
          strokeLinejoin="round"
          filter={words ? `url(#${roughId})` : undefined}
          initial={moving ? { pathLength: from } : false}
          animate={{ pathLength: 1 }}
          transition={at(0.5, 1.0)}
        />,
      );
    }
    // a tick at every level won along the way up
    if (size !== "icon") {
      for (const id of marks.struck) {
        const lvl = LEVELS[id];
        if (lvl.storey > now.storey) continue;
        const ty = rowB(lvl.storey);
        const t = words ? 0.75 : 0.45;
        way.push(
          <path key={`tick-${id}`} d={`M ${lead - t} ${ty - t * 0.2} l ${t * 0.6} ${t * 0.75} l ${t * 1.3} ${-t * 1.6}`} fill="none" stroke={PENCIL} strokeWidth={px(1.4)} strokeLinecap="round" strokeLinejoin="round" />,
        );
      }
    }
    // the service lift, rising past eight to nine with the ice (Act 4)
    if (now.level === 4 && g.shaft > 0) {
      const carH = g.sh * 0.5;
      way.push(
        <motion.rect
          key="lift"
          x={g.shaft * 0.18}
          width={g.shaft * 0.64}
          height={carH}
          y={bottom(STOREYS - 1) - carH / 2}
          fill={PAPER}
          stroke={INK}
          strokeWidth={px(1.1)}
          initial={moving ? { y: bottom(now.storey) - carH / 2 } : false}
          animate={{ y: bottom(STOREYS - 1) - carH / 2 }}
          transition={at(0.5, 1.6)}
        />,
      );
    }
  }

  // the dot and its words, YOU ARE HERE: on my working place, or at the street door when no act is on screen
  const dotY = now ? rowB(now.storey) : groundY - (words ? 0.9 : 0.4);
  const dotAt = now ? dotX : startX + (words ? 1.6 : 0.6);
  const dotR = words ? 0.62 : size === "sliver" ? 0.6 : 1.35;
  const rideX = now && moving ? shaftX - dotX : 0;
  const rideY = (() => {
    if (!now || !moving) return 0;
    const below = ACT_IDS.map((id) => LEVELS[id]).find((lvl) => lvl.level === now.level - 1);
    return (below ? rowB(below.storey) : groundY) - rowB(now.storey);
  })();
  const dot = (
    <motion.g
      key="dot"
      initial={moving ? { x: rideX, y: rideY, opacity: 0 } : false}
      animate={{ x: [rideX, rideX, 0], y: [rideY, 0, 0], opacity: 1 }}
      transition={moving ? { delay: begin + 0.5, duration: 1.0, times: [0, 0.8, 1], ease: "easeInOut" } : { duration: 0 }}
    >
      {size !== "icon" &&
        (reduced ? (
          <>
            <circle cx={dotAt} cy={dotY} r={dotR * 1.7} fill="none" stroke={RED} strokeOpacity={0.5} strokeWidth={px(1)} />
            <circle cx={dotAt} cy={dotY} r={dotR * 2.5} fill="none" stroke={RED} strokeOpacity={0.3} strokeWidth={px(1)} />
          </>
        ) : (
          <circle className="chip-ring" cx={dotAt} cy={dotY} r={dotR} fill="none" stroke={RED} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
        ))}
      <circle cx={dotAt} cy={dotY} r={dotR} fill={RED} stroke={size === "icon" ? PAPER : "none"} strokeWidth={px(0.8)} />
    </motion.g>
  );
  const here = words ? (
    <motion.text
      key="here"
      className="chip-here"
      x={now ? dotX + 1.5 : startX}
      y={now ? rowB(now.storey) + 0.45 : g.cellar - 0.9}
      fontSize={fs(9, 1.15)}
      initial={moving ? { opacity: 0, y: -0.8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={moving ? { delay: begin + 1.5, duration: 0.25, ease: EASE_OUT } : { duration: 0 }}
    >
      {PLAN_WORDS.here}
    </motion.text>
  ) : null;

  /* ---------- the guest, and the call ---------- */

  const guest: ReactNode[] = [];
  if (now && current) {
    const guestStorey = now.level === 4 ? STOREYS - 1 : now.storey;
    const gy0 = top(guestStorey);
    const gyB = rowB(guestStorey);
    const yB = rowB(now.storey);
    if (words && now.level === 4) {
      // one room lit at the east end of the floor above: no photograph, no name
      guest.push(
        <motion.rect key="suite" x={g.w * 0.72} y={gy0} width={g.w * 0.28} height={g.sh} fill={WARM} initial={moving ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={at(1.55, 0.5)} />,
        <motion.text
          key="suite-words"
          className="chip-label"
          x={g.w - 0.7}
          y={gy0 + g.sh * 0.9}
          textAnchor="end"
          fontSize={fs(9.5, 1.25)}
          initial={moving ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={at(1.7)}
        >
          {guestNow(now)}
        </motion.text>,
      );
      if (marks.struck.every((id) => LEVELS[id].storey !== guestStorey)) {
        guest.push(<GuestPlace key="suite-door" level={now} x={tableX} y0={gy0} sh={g.sh} px={px} />);
      }
    }
    if (words && now.level !== 4) {
      const photo = img(`portrait-l${now.level}`);
      if (photo) {
        const pw = 3;
        const ph = 3.8;
        const py = gyB - ph / 2 - 0.3;
        guest.push(
          <motion.g
            key="photo"
            initial={moving ? { opacity: 0, y: -2 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={at(1.7, 0.35)}
          >
            <g transform={`rotate(3 ${photoX + pw / 2} ${py + ph / 2})`}>
              <rect x={photoX - px(2)} y={py - px(2)} width={pw + px(4)} height={ph + px(4)} fill="#fff" stroke={INK} strokeOpacity={0.3} strokeWidth={px(0.6)} />
              <image href={photo} x={photoX} y={py} width={pw} height={ph} preserveAspectRatio="xMidYMin slice" />
              <circle cx={photoX + pw / 2} cy={py + px(1)} r={px(3.2)} fill={BRASS} stroke={INK} strokeWidth={px(0.6)} />
            </g>
          </motion.g>,
        );
      }
    }
    // the call: a dotted red line from the guest, through the glass, to the medallion beside me.
    // The suite's own room-service line is a double one, dropping from the floor above.
    const callFrom = words ? (now.level === 4 ? { x: g.w * 0.8, y: gyB } : { x: photoX - 0.2, y: gyB }) : { x: g.w - 1.2, y: gyB };
    const callTo = words ? { x: medX + 0.95, y: yB } : { x: dotX + 0.7, y: yB };
    const dead = line === "dead";
    const quiet = line === "off" || dead;
    const sag = dead ? 1.6 : 0;
    const via = now.level === 4 ? `L ${g.wall} ${yB}` : "";
    const callPath = `M ${callFrom.x} ${callFrom.y} ${via} Q ${(callFrom.x + callTo.x) / 2} ${yB + sag} ${callTo.x} ${callTo.y}`;
    const dash = `${px(1)} ${px(5)}`;
    const callStroke = quiet ? "rgba(28, 21, 18, 0.4)" : PENCIL;
    const run = line === "answering" && !reduced;
    const offsets = size === "icon" ? [] : now.level === 4 ? [-px(1.6), px(1.6)] : [0];
    offsets.forEach((offset, index) => {
      guest.push(
        <motion.path
          key={`call-${index}-${run ? "run" : "still"}`}
          d={callPath}
          transform={offset ? `translate(0 ${offset})` : undefined}
          fill="none"
          stroke={callStroke}
          strokeWidth={px(1.5)}
          strokeLinecap="round"
          strokeDasharray={dash}
          initial={moving ? { opacity: 0, strokeDashoffset: 0 } : false}
          animate={{ opacity: 1, strokeDashoffset: run ? [0, -px(6)] : 0 }}
          transition={{
            ...at(1.9, 0.4),
            strokeDashoffset: run ? { duration: 0.55, repeat: Infinity, ease: "linear" } : { duration: 0 },
          }}
        />,
      );
    });
    if (words) {
      const face = img(`face-l${now.level}`);
      const clip = `${uid}-face`;
      guest.push(
        <motion.g key="medallion" initial={moving ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={at(1.9, 0.3)}>
          <circle cx={medX} cy={yB} r={0.95} fill={BRASS} stroke={INK} strokeWidth={px(0.8)} />
          {face && (
            <>
              <clipPath id={clip}>
                <circle cx={medX} cy={yB} r={0.78} />
              </clipPath>
              <image href={face} x={medX - 0.78} y={yB - 0.78} width={1.56} height={1.56} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />
            </>
          )}
        </motion.g>,
      );
    }
  }

  /* ---------- the street photograph, lifted off on the first film of a visit ---------- */

  let front: ReactNode = null;
  if (street && size === "plate" && !reduced) {
    const photo = img("hotel-street");
    if (photo) {
      // Registered on three lines (art review 1.3): the centre line at 50%, the pavement at 92.8%,
      // and the top of the roof cornice at 8.3% meeting the top of the ninth floor.
      const height = (STOREYS * g.sh) / (0.928 - 0.083);
      const width = height * (1200 / 1500);
      const x = g.w / 2 - width / 2;
      const y = -0.928 * height;
      front = (
        <motion.image
          key="street-photo"
          href={photo}
          x={x}
          y={y}
          width={width}
          height={height}
          preserveAspectRatio="none"
          style={{ transformBox: "fill-box", transformOrigin: "50% 92.8%" }}
          initial={{ opacity: 1, scale: 1 }}
          animate={{ opacity: 0, scale: 1.04 }}
          transition={{ duration: 0.8, ease: "easeIn" }}
        />
      );
    }
  }

  const described = label !== undefined;
  return (
    <svg
      ref={ref}
      className={`chip-section chip-section--${size}${className ? ` ${className}` : ""}`}
      viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
      preserveAspectRatio="xMidYMid meet"
      role={described ? "img" : undefined}
      aria-label={described ? label : undefined}
      aria-hidden={described ? undefined : true}
      focusable="false"
    >
      {words && (
        <defs>
          <filter id={roughId} filterUnits="userSpaceOnUse" x={vb.x} y={vb.y} width={vb.w} height={vb.h}>
            <feTurbulence type="fractalNoise" baseFrequency={0.9} numOctaves={2} seed={7} result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale={px(1.2)} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </defs>
      )}
      {building}
      {levels}
      {extras}
      {guest}
      {rail}
      {way}
      {labels}
      {dot}
      {here}
      {front}
    </svg>
  );
}

interface CardProps {
  x: number;
  y: number;
  w: number;
  h: number;
  px: (n: number) => number;
  struck: boolean;
  stamp: string | null;
  stampSize: number;
}

/** An invitation, the order or the summons: a small drawn card. Once won, struck in red pencil with a wax seal. */
function Card({ x, y, w, h, px, struck, stamp, stampSize }: CardProps) {
  const seal = img("ui-seal");
  const cx = x + w / 2;
  const cy = y + h / 2;
  return (
    <g transform={`rotate(-4 ${cx} ${cy})`}>
      <rect x={x} y={y} width={w} height={h} fill="#fbf6ea" stroke={INK} strokeWidth={px(0.9)} />
      <line x1={x + w * 0.14} x2={x + w * 0.7} y1={y + h * 0.36} y2={y + h * 0.36} stroke={INK} strokeOpacity={0.35} strokeWidth={px(0.9)} />
      <line x1={x + w * 0.14} x2={x + w * 0.55} y1={y + h * 0.62} y2={y + h * 0.62} stroke={INK} strokeOpacity={0.35} strokeWidth={px(0.9)} />
      {struck && (
        <>
          <line x1={x - 0.3} y1={y + h + 0.2} x2={x + w + 0.3} y2={y - 0.2} stroke={PENCIL} strokeWidth={px(1.8)} strokeLinecap="round" />
          {seal ? (
            <image href={seal} x={x + w - 1.1} y={y + h - 1.3} width={1.7} height={1.7} />
          ) : (
            <circle cx={x + w - 0.3} cy={y + h - 0.4} r={0.8} fill={PENCIL} />
          )}
        </>
      )}
      {stamp && (
        <text className="chip-stamp" x={cx} y={cy + stampSize * 0.35} textAnchor="middle" fontSize={stampSize} transform={`rotate(-10 ${cx} ${cy})`}>
          {stamp}
        </text>
      )}
    </g>
  );
}

interface GuestPlaceProps {
  level: ActLevel;
  x: number;
  y0: number;
  sh: number;
  px: (n: number) => number;
}

/** The guest's place, empty or not: a table, the booth drawn as a closed box, or the door of the suite. */
function GuestPlace({ level, x, y0, sh, px }: GuestPlaceProps) {
  const line = { fill: PAPER, stroke: INK, strokeWidth: px(1.1) };
  if (level.guest === "Booth 1") {
    return <rect x={x - 3} y={y0 + sh * 0.38} width={6.2} height={sh * 0.4} rx={0.5} {...line} />;
  }
  if (level.guest === "Suite 909") {
    return (
      <g>
        <rect x={x + 1.6} y={y0 + sh * 0.28} width={2.2} height={sh * 0.46} {...line} />
        <path d={`M ${x + 1.9} ${y0 + sh * 0.6} q ${0.4} ${0.5} ${0.9} 0`} fill="none" stroke={INK} strokeWidth={px(0.9)} />
      </g>
    );
  }
  return <ellipse cx={x} cy={y0 + sh * 0.66} rx={2.6} ry={0.75} {...line} />;
}
