/**
 * The five sheets of the house plan: one parchment per working floor, each a
 * photograph of the same desk with that floor drafted on the scroll
 * (`plan-l1` to `plan-l5` in assets/img, and `plan-desk` for the bare desk the
 * scroll unrolls over). The pictures hold no names and nothing earned: every
 * mark that says who is where, or what was won, is drawn over them by
 * Scroll.tsx from the places below.
 *
 * Every place is in the picture's own units: 1000 wide by 800 high, from the
 * top-left corner. A place moves only if its picture is made again.
 */
import { img } from "../lib/images";
import { LEVELS } from "./data";

/** The picture's size in drawing units. All six pictures share it. */
export const SHEET_W = 1000;
export const SHEET_H = 800;

/** Where the parchment lies in every picture, as fractions of the picture. */
export const PARCHMENT = {
  /** Its left and right edges, a little inside the torn paper. */
  left: 0.098,
  right: 0.902,
  /** How deep the rolled end at the top is, and the one at the bottom. */
  rollTop: 0.072,
  rollBottom: 0.076,
} as const;

/** Where a line of words starts, ends or is centred. */
type Words = [x: number, y: number, anchor: "start" | "middle" | "end"];

export interface Sheet {
  /** My working place on this floor: the red dot. */
  me: [x: number, y: number];
  /** YOU ARE HERE, beside the dot. */
  here: Words;
  /** My place in words ("the podium"), where there is room for it. */
  mine?: Words;
  /** The guest's place: the pencil ring's middle and its two radii. */
  guest: [x: number, y: number, rx: number, ry: number];
  /** Where the guest's words are pencilled, and the short line that ties them to the ring (none if they sit beside it). */
  guestWords: Words;
  /** Their size, where the usual hand would not fit. */
  guestSize?: number;
  leader?: string;
  /** The guest's card, lying by their place: its middle and its tilt in degrees. */
  card: [x: number, y: number, tilt: number];
  /** Where the lines that rise to nine leave this sheet: from the guest's place to the lift. */
  thread?: string;
  /** Where "6:00 PM" is pencilled beside that line. */
  six?: Words;
}

/** Shared by every sheet: the same margins are clear on all five. */
export const COMMON = {
  /** The strip of label tape with the floor's name, under the top roll. */
  tape: [392, 92] as const,
  /** The pencilled note, written into the ruled box in the bottom-right corner. */
  note: [648, 729] as const,
  /** The wax seal, in the bottom margin, to the left of the note. */
  seal: [602, 708] as const,
  /** The street door on the ground floor: where I stand when no call is on. */
  door: [500, 716] as const,
  /** His own invitation, on the ninth floor's sheet once the last call is won: in the top margin, beside the summons. */
  own: [812, 114] as const,
} as const;

/** The five sheets, by level (1 to 5). */
export const SHEETS: Readonly<Record<number, Sheet>> = {
  1: {
    me: [420, 582],
    here: [440, 580, "start"],
    mine: [440, 597, "start"],
    guest: [272, 626, 42, 40],
    guestWords: [166, 722, "start"],
    leader: "M 250 664 Q 236 684 228 700",
    card: [344, 604, -8],
    thread: "M 314 624 H 374 V 302 L 326 272",
    six: [384, 470, "start"],
  },
  2: {
    me: [425, 291],
    here: [408, 326, "start"],
    mine: [408, 342, "start"],
    guest: [748, 410, 42, 40],
    guestWords: [786, 341, "end"],
    card: [750, 480, 7],
    thread: "M 706 404 Q 596 296 470 322 T 338 264",
    six: [540, 291, "start"],
  },
  3: {
    me: [425, 222],
    here: [425, 204, "middle"],
    mine: [443, 273, "middle"],
    guest: [757, 258, 54, 50],
    guestWords: [842, 129, "end"],
    leader: "M 782 205 Q 794 170 800 138",
    card: [662, 284, 8],
    thread: "M 706 286 Q 610 356 500 326 T 338 266",
    six: [536, 350, "start"],
  },
  4: {
    me: [772, 282],
    here: [758, 303, "end"],
    guest: [441, 209, 40, 46],
    guestWords: [392, 140, "start"],
    leader: "M 432 163 Q 426 154 420 147",
    card: [560, 284, -6],
  },
  5: {
    me: [240, 362],
    here: [214, 400, "start"],
    mine: [214, 416, "start"],
    guest: [692, 412, 62, 28],
    guestWords: [304, 424, "start"],
    guestSize: 22,
    card: [690, 112, 6],
    thread: "M 322 274 L 334 390 H 626",
    six: [310, 297, "end"],
  },
};

export interface SheetPictures {
  /** The floor's own picture: the desk with its sheet unrolled. */
  sheet: string;
  /** The same desk with no scroll on it. */
  desk: string;
}

/** The pictures for an act's floor, or `undefined` while either is missing: the plan then falls back to its line drawing. */
export function picturesFor(scenarioId: string): SheetPictures | undefined {
  const level = Object.hasOwn(LEVELS, scenarioId) ? LEVELS[scenarioId] : undefined;
  if (!level || !Object.hasOwn(SHEETS, level.level)) return undefined;
  const sheet = img(`plan-l${level.level}`);
  const desk = img("plan-desk");
  return sheet && desk ? { sheet, desk } : undefined;
}
