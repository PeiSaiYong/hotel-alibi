/**
 * The hotel's levels and places: the one list every screen takes level and
 * place names from (the header, the hotel panel, a film shot's `room`, the
 * after-scenes, the house plan). Nobody types a place name anywhere else.
 *
 * Every name is the naming sheet's (script.md, section N), and the floors are
 * the cross-section's (script.md, A.1). This file holds only public names and
 * house words: no secret, no clue, nothing earned.
 */

/** Where a place is drawn on its storey of the house plan. */
export type PlaceSide =
  /** My side of a level, left of the wall with the glass. */
  | "mine"
  /** The guest's side of a level, right of the glass. */
  | "guest"
  /** A room or a floor as a whole. */
  | "room"
  /** The service stairs and the service lift, up the west side. */
  | "way"
  /** Outside the building, at the street. */
  | "out"
  /** The hotel as a whole: no one floor (a shot of the house plan itself, or of the whole house). */
  | "house";

export interface Place {
  /** The one name of this place, exactly as every screen, time label, film shot and after-scene writes it. */
  name: string;
  /** The level it is on. 1 is the lowest level in play. */
  level: number;
  /** The floor as the lift counts it: 0 is the ground floor, 9 the ninth. */
  storey: number;
  /** Where it is drawn on that storey. */
  side: PlaceSide;
}

export interface ActLevel {
  /** 1 for Act 1, and one higher for each act after it. */
  level: number;
  /** My working place on this level: the `name` of a Place. */
  mine: string;
  /** Where the guest is in this act: the `name` of a Place. */
  guest: string;
  /** The guest's name, as the public scenario gives it (`ownerName`). */
  who: string;
  /** The floor as the lift counts it: 0 for the ground floor. */
  storey: number;
  /** That storey's printed name: "GROUND", "THIRD FLOOR". */
  label: string;
  /** The same floor in prose: "ground floor", "third floor". */
  floor: string;
  /** The room I work in on this level: the `name` of a Place ("the Grill", "outside Suite 909"). */
  room: string;
}

/** The five hotel acts, keyed by scenario id ("hotel-alibi-level-1" … "hotel-alibi-level-5"). */
export const LEVELS: Readonly<Record<string, ActLevel>> = {
  "hotel-alibi-level-1": {
    level: 1,
    mine: "the podium",
    guest: "Table 4",
    who: "Vesper",
    storey: 0,
    label: "GROUND",
    floor: "ground floor",
    room: "the Dining Room",
  },
  "hotel-alibi-level-2": {
    level: 2,
    mine: "the Grill desk",
    guest: "Table 9",
    who: "Julian",
    storey: 3,
    label: "THIRD FLOOR",
    floor: "third floor",
    room: "the Grill",
  },
  "hotel-alibi-level-3": {
    level: 3,
    mine: "the Bar desk",
    guest: "Booth 1",
    who: "Sloan",
    storey: 6,
    label: "SIXTH FLOOR",
    floor: "sixth floor",
    room: "the Bar",
  },
  "hotel-alibi-level-4": {
    level: 4,
    mine: "the pantry desk",
    // The call comes down the suite's own line from the floor above (script W2, p4).
    guest: "Suite 909",
    who: "Mr. Vane",
    storey: 8,
    label: "EIGHTH FLOOR",
    floor: "eighth floor",
    room: "the pantry",
  },
  "hotel-alibi-level-5": {
    level: 5,
    mine: "the floor desk",
    guest: "Suite 909",
    who: "Mr. Vane",
    storey: 9,
    label: "NINTH FLOOR",
    floor: "ninth floor",
    room: "outside Suite 909",
  },
};

/** Every place a film shot's `room` may name. Includes every `mine` and every `guest`. */
export const PLACES: readonly Place[] = [
  // The whole house: the films' and after-scenes' shots of the hotel at large, and of its plan
  { name: "the Hotel Alibi", level: 1, storey: 0, side: "house" },
  // Outside, and the ground floor (level 1)
  { name: "the street", level: 1, storey: 0, side: "out" },
  { name: "the West Alley", level: 1, storey: 0, side: "out" },
  { name: "the lobby", level: 1, storey: 0, side: "room" },
  { name: "Lift Bank A", level: 1, storey: 0, side: "room" },
  { name: "Lift Bank B", level: 1, storey: 0, side: "room" },
  { name: "the Dining Room", level: 1, storey: 0, side: "room" },
  { name: "the podium", level: 1, storey: 0, side: "mine" },
  { name: "Table 4", level: 1, storey: 0, side: "guest" },
  { name: "Table 4B", level: 1, storey: 0, side: "guest" },
  { name: "the Velvet Alcove", level: 1, storey: 0, side: "guest" },
  // The ways up, from the ground to the ninth floor on the west side
  { name: "the service stairs", level: 1, storey: 0, side: "way" },
  { name: "the service lift", level: 1, storey: 0, side: "way" },
  // Third floor (level 2)
  { name: "the Grill", level: 2, storey: 3, side: "room" },
  { name: "the Grill desk", level: 2, storey: 3, side: "mine" },
  { name: "Table 9", level: 2, storey: 3, side: "guest" },
  // Sixth floor (level 3)
  { name: "the Bar", level: 3, storey: 6, side: "room" },
  { name: "the Bar desk", level: 3, storey: 6, side: "mine" },
  { name: "Booth 1", level: 3, storey: 6, side: "guest" },
  // The plain floors, never numbered: drawn on the one directly over the Bar
  { name: "the bedrooms", level: 3, storey: 7, side: "room" },
  // Eighth floor (level 4)
  { name: "the pantry", level: 4, storey: 8, side: "room" },
  { name: "the pantry desk", level: 4, storey: 8, side: "mine" },
  // Ninth floor (level 5): one corridor, and Suite 909 at its east end
  { name: "outside Suite 909", level: 5, storey: 9, side: "room" },
  { name: "the floor desk", level: 5, storey: 9, side: "mine" },
  { name: "Room 907", level: 5, storey: 9, side: "room" },
  { name: "Suite 909", level: 5, storey: 9, side: "guest" },
];

/** `undefined` for the practice call. */
export function levelFor(scenarioId: string): ActLevel | undefined {
  return Object.hasOwn(LEVELS, scenarioId) ? LEVELS[scenarioId] : undefined;
}

/** The place of that name, or `undefined` if no place is called that. */
export function placeNamed(name: string | undefined): Place | undefined {
  return name === undefined ? undefined : PLACES.find((place) => place.name === name);
}

/** The five acts' scenario ids, lowest level first. */
export const ACT_IDS: readonly string[] = Object.keys(LEVELS).sort((a, b) => LEVELS[a].level - LEVELS[b].level);

/** The ground floor and the nine above it. Only the five working storeys are ever named or lit. */
export const STOREYS = 10;

/** The working level on that storey, if there is one. */
export function levelOnStorey(storey: number): { id: string; level: ActLevel } | undefined {
  const id = ACT_IDS.find((key) => LEVELS[key].storey === storey);
  return id ? { id, level: LEVELS[id] } : undefined;
}
