import { STOREYS, levelFor, placeNamed, type PlaceSide } from "./data";

export interface TowerProps {
  /** The act whose film this is: my level is marked on the tower. */
  scenarioId: string;
  /** Where the camera is in this shot: the `name` of a place in `PLACES`, as the shot's `room` gives it. */
  room?: string;
}

const W = 9;
const SH = 2.6;
const SHAFT = 1.6;
/** The sepia of the parchment plan's own drafting ink, and its aged paper. */
const INK = "#3a2815";
const RED = "#c8352f";
const WARM = "rgba(214, 120, 34, 0.5)";
const PARCHMENT = "#d8c08a";
const PARCHMENT_EDGE = "#b89a5e";

/** Where on a storey the camera's ring sits, by the side of the building the place is on. */
const CAMERA_X: Record<Exclude<PlaceSide, "house">, number> = { mine: 3.2, guest: 7.2, room: 5.6, way: SHAFT / 2, out: -0.65 };

/**
 * The tiny tower in the corner of every shot of a film: my own level marked
 * in red, and the floor the camera is on lit and ringed, so the player knows
 * whether a picture is on my level or somewhere I cannot go. It names nothing
 * and shows nothing earned. The film's `corner` slot draws it with each shot's `room`.
 * It is a scrap of the same parchment the house plan is drafted on: aged paper,
 * sepia ink, my red pencil.
 */
export function Tower({ scenarioId, room }: TowerProps) {
  const level = levelFor(scenarioId);
  if (!level) return null;
  const place = placeNamed(room);
  const rowB = (storey: number) => -(storey + 1) * SH + SH * 0.55;
  const top = -STOREYS * SH;

  let lit: { y: number; height: number } | null = null;
  let ring: { x: number; y: number } | null = null;
  if (place?.side === "house") {
    lit = { y: top, height: -top };
  } else if (place?.side === "out") {
    ring = { x: CAMERA_X.out, y: -0.9 };
  } else if (place) {
    // the service stairs and the service lift are seen where I take them: on my own level
    const storey = place.side === "way" ? level.storey : place.storey;
    lit = { y: -(storey + 1) * SH, height: SH };
    ring = { x: CAMERA_X[place.side], y: rowB(storey) };
  }

  return (
    <svg className="chip-corner" viewBox={`-1.8 ${top - 1.6} ${W + 3.6} ${-top + 2.4}`} aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="chip-corner-paper" cx="45%" cy="40%" r="75%">
          <stop offset="0" stopColor={PARCHMENT} />
          <stop offset="1" stopColor={PARCHMENT_EDGE} />
        </radialGradient>
      </defs>
      <rect x={-1.8} y={top - 1.6} width={W + 3.6} height={-top + 2.4} rx={0.35} fill="url(#chip-corner-paper)" />
      <rect x={-1.45} y={top - 1.25} width={W + 2.9} height={-top + 1.7} rx={0.2} fill="none" stroke={INK} strokeOpacity={0.35} strokeWidth={0.1} />
      {lit && <rect x={0} y={lit.y} width={W} height={lit.height} fill={WARM} />}
      {Array.from({ length: STOREYS - 1 }, (_, index) => (
        <line key={index} x1={0} x2={W} y1={-(index + 1) * SH} y2={-(index + 1) * SH} stroke={INK} strokeOpacity={0.45} strokeWidth={0.12} />
      ))}
      <line x1={SHAFT} x2={SHAFT} y1={0} y2={top} stroke={INK} strokeOpacity={0.6} strokeWidth={0.14} />
      <rect x={0} y={top} width={W} height={-top} fill="none" stroke={INK} strokeWidth={0.3} />
      <line x1={-1.6} x2={W + 1.6} y1={0} y2={0} stroke={INK} strokeWidth={0.3} />
      {/* a cornice over the top storey: a building's roofline, not the cap of a battery */}
      <line x1={-0.55} x2={W + 0.55} y1={top - 0.42} y2={top - 0.42} stroke={INK} strokeWidth={0.2} />
      {/* my level, in the red of my pencil */}
      <circle cx={CAMERA_X.mine} cy={rowB(level.storey)} r={0.75} fill={RED} />
      {ring && <circle cx={ring.x} cy={ring.y} r={1.15} fill="none" stroke={INK} strokeWidth={0.32} />}
    </svg>
  );
}
