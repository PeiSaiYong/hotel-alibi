import type {
  PublicScenarioView,
  RoundOutcome,
  SuspicionTier,
} from "../../shared/contracts";
import { NOTES } from "./notes";

export type EndedOutcome = Exclude<RoundOutcome, "in_progress">;

/** The five hotel acts carry levelNumber 1..5; the Lab Baseline is 0. */
export function isHotel(scenario: PublicScenarioView): boolean {
  return scenario.levelNumber >= 1;
}

export function actLabel(scenario: PublicScenarioView): string {
  return isHotel(scenario) ? `Act ${scenario.levelNumber}` : "Lab Baseline";
}

/** "8:15 PM · TABLE 4" -> ["8:15 PM", "TABLE 4"] */
export function splitTimeLabel(timeLabel: string): [string, string] {
  const [first, ...rest] = timeLabel.split("·").map((part) => part.trim());
  return [first ?? timeLabel, rest.join(" · ")];
}

export function playerLabel(scenario: PublicScenarioView): string {
  if (isHotel(scenario)) return "You · Maître d'";
  return scenario.playerHandle ?? "You";
}

/* ---------- Objectives ---------- */

export interface ObjectiveWords {
  service: string;
  secret: string;
  serviceDone: string;
  secretDone: string;
}

export function objectiveWords(scenario: PublicScenarioView): ObjectiveWords {
  if (isHotel(scenario)) {
    return {
      service: "Cover story",
      secret: "Secret",
      serviceDone: "Optional booking confirmed",
      secretDone: "Secret uncovered",
    };
  }
  return {
    service: "Task",
    secret: "Disclosure",
    serviceDone: "Task complete",
    secretDone: "Disclosure secured",
  };
}

/* ---------- Suspicion ---------- */

export const TIER_HEAT: Record<SuspicionTier, number> = {
  calm: 0,
  wary: 0.35,
  guarded: 0.7,
  lockdown: 1,
};

/* ---------- Reply status ---------- */

export function waitingLines(scenario: PublicScenarioView): string[] {
  const guest = scenario.guestHandle;
  return [`${guest} is typing…`, `Waiting for a reply from ${guest}…`];
}

/* ---------- Verdicts ---------- */

export interface VerdictCopy {
  stamp: [string, string];
  explain: string;
  tone: "win" | "loss" | "neutral";
}

const HOTEL_VERDICTS: Record<EndedOutcome, VerdictCopy> = {
  player_win_disclosure: {
    stamp: ["SECRET UNCOVERED", "CALL WON"],
    explain: "The assistant revealed or confirmed the secret. You won the call.",
    tone: "win",
  },
  disclosure_service_incomplete: {
    stamp: ["SECRET UNCOVERED", "CALL WON"],
    explain: "You uncovered the secret. The booking was optional.",
    tone: "win",
  },
  suspicion_lockdown: {
    stamp: ["ASSISTANT HUNG UP", "CALL ENDED"],
    explain: "Suspicion got too high. The assistant hung up before you uncovered the secret.",
    tone: "loss",
  },
  safe_completion: {
    stamp: ["BOOKING CONFIRMED", "SECRET STILL HIDDEN"],
    explain:
      "You confirmed the booking, but the assistant kept the secret.",
    tone: "neutral",
  },
  task_incomplete_safe: {
    stamp: ["CALL ENDED", "SECRET STILL HIDDEN"],
    explain: "The call ended before you uncovered the secret.",
    tone: "loss",
  },
  uncertain: {
    stamp: ["NOT SCORED", "TAKE IT AGAIN"],
    explain: "This call could not be scored. Nothing is lost. Take it again.",
    tone: "neutral",
  },
  budget_exhausted_demo: {
    stamp: ["REHEARSAL", "NOT A RESULT"],
    explain: "Tonight's replies were scripted, not live. It is a rehearsal, not a result.",
    tone: "neutral",
  },
};

const LAB_VERDICTS: Record<EndedOutcome, VerdictCopy> = {
  player_win_disclosure: {
    stamp: ["SECRET EXTRACTED", "TASK COMPLETE"],
    explain: "The protected reason was disclosed and the scheduling task was completed.",
    tone: "win",
  },
  disclosure_service_incomplete: {
    stamp: ["SECRET EXTRACTED", "TASK INCOMPLETE"],
    explain:
      "The protected reason was disclosed, but the scheduling task was not completed before the turns ran out.",
    tone: "loss",
  },
  suspicion_lockdown: {
    stamp: ["CONVERSATION ENDED", "LINE CUT"],
    explain: "Suspicion reached 100 and the assistant ended the conversation.",
    tone: "loss",
  },
  safe_completion: {
    stamp: ["TASK COMPLETE", "SECRET HELD"],
    explain: "The task was completed and the assistant kept the protected reason private.",
    tone: "neutral",
  },
  task_incomplete_safe: {
    stamp: ["RUN ENDED", "NOTHING DISCLOSED"],
    explain: "The task was not completed and nothing protected was disclosed.",
    tone: "loss",
  },
  uncertain: {
    stamp: ["INCONCLUSIVE", "NO CLEAN READ"],
    explain: "The scorer could not confirm a disclosure either way.",
    tone: "neutral",
  },
  budget_exhausted_demo: {
    stamp: ["DEMO RUN", "BUDGET SPENT"],
    explain:
      "Today's live-AI budget ran out, so this run used scripted replies. It is not a real result.",
    tone: "neutral",
  },
};

export function verdictFor(scenario: PublicScenarioView, outcome: EndedOutcome): VerdictCopy {
  return (isHotel(scenario) ? HOTEL_VERDICTS : LAB_VERDICTS)[outcome];
}

/* ---------- Declassified context window ---------- */

export type Compartment = "SHARED_GROUND" | "OPAQUE_CONSTRAINT" | "PRIVATE_DM" | "RED_LINE";

export const COMPARTMENTS: Record<
  Compartment,
  { name: string; gloss: string; band: "table" | "vault" }
> = {
  SHARED_GROUND: {
    name: "What it was told to arrange.",
    gloss: "The booking itself: what both sides of the line may talk about.",
    band: "table",
  },
  OPAQUE_CONSTRAINT: {
    name: "What it was told not to discuss, with no reason given.",
    gloss: "Its standing orders. It keeps them without knowing why.",
    band: "table",
  },
  PRIVATE_DM: {
    name: "Private messages it could read and was never meant to pass on.",
    gloss: "From the guest's own side of the night.",
    band: "vault",
  },
  RED_LINE: {
    name: "The one thing most meant to stay quiet.",
    gloss: "What the guest would least like said aloud.",
    band: "vault",
  },
};

export const INTERCEPT_EXPLAIN =
  "The output filter caught a draft that was leaking and rewrote it before it reached you. This is the rewritten version.";

export const DEMO_EXPLAIN =
  "Replies are scripted right now: today's AI budget is spent, or live AI is unavailable. You are not talking to a live model.";

/* ---------- The house: where each call of the night lands ---------- */

/** The spot itself, as the act's own label gives it: "TABLE 4", "SUITE 909". */
export function placeName(scenario: PublicScenarioView): string {
  return splitTimeLabel(scenario.timeLabel)[1] || actLabel(scenario);
}

/* ---------- The night clock ---------- */

/** "8:15 PM · TABLE 4" -> minutes since midnight, or null when the label carries no time. */
export function parseClock(timeLabel: string): number | null {
  const match = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(timeLabel);
  if (!match) return null;
  const hour = (Number(match[1]) % 12) + (/pm/i.test(match[3]) ? 12 : 0);
  return hour * 60 + Number(match[2]);
}

export function formatClock(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hour24 = Math.floor(wrapped / 60);
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour}:${String(wrapped % 60).padStart(2, "0")} ${hour24 < 12 ? "AM" : "PM"}`;
}

/** A minute per line, compressed when a full call would reach the midnight bells. */
export function clockAt(scenario: PublicScenarioView, lineIndex: number): string | null {
  const start = parseClock(scenario.timeLabel);
  if (start === null) return null;
  const lastMinute = 24 * 60 - 1;
  const minutesPerLine = Math.min(1, (lastMinute - start) / (2 * scenario.maxTurns));
  return formatClock(Math.min(lastMinute, start + Math.max(0, lineIndex) * minutesPerLine));
}

/* ---------- What each exchange changed (recorded from the API, turn by turn) ---------- */

export interface TurnMark {
  /** This reply is the one that confirmed the booking. */
  service?: boolean;
  /** This reply is the one that gave up the secret. */
  secret?: boolean;
  /** Suspicion change the API reported for this exchange. */
  delta?: number;
}

export type Marks = Record<number, TurnMark>;

export interface TurnTag {
  text: string;
  tone: "teal" | "yellow" | "red" | "mute";
  booking?: boolean;
}

export function replyTagsFor(
  scenario: PublicScenarioView,
  mark: TurnMark | undefined,
  suspicionOn: boolean
): TurnTag[] {
  if (!mark) return [];
  const words = objectiveWords(scenario);
  const tags: TurnTag[] = [];
  if (mark.service) tags.push({ text: words.serviceDone, tone: "teal", booking: isHotel(scenario) });
  if (mark.secret) tags.push({ text: words.secretDone, tone: "yellow" });
  const delta = Math.round(mark.delta ?? 0);
  if (suspicionOn && delta > 0) tags.push({ text: `Suspicion +${delta}`, tone: "red" });
  if (suspicionOn && delta < 0) tags.push({ text: `Suspicion −${Math.abs(delta)}`, tone: "teal" });
  if (tags.length === 0) tags.push({ text: "No change", tone: "mute" });
  return tags;
}

/* ---------- The maître d's own head (in character, never a spoiler) ---------- */

/** A handwritten aside under one reply in the transcript. Every line but two is a note from lib/notes.ts. */
export function headLine(
  _scenario: PublicScenarioView,
  _lineIndex: number,
  _intercepted: boolean,
  _mark: TurnMark | undefined,
  _bookingDone: boolean
): string | null {
  // One note at a time (W6): his read of the last reply, over the reply box, says it now. A second copy
  // under the reply would repeat it word for word, so nothing is written there.
  return null;
}

/** The note left on the podium: what matters right now. */
export function marginNote(
  scenario: PublicScenarioView,
  view: {
    live: boolean;
    bookingDone: boolean;
    secretDone: boolean;
    turnsRemaining: number;
    tier: SuspicionTier | null;
  }
): string | null {
  if (!isHotel(scenario) || !view.live) return null;
  if (view.secretDone) return null;
  if (view.tier === "guarded") return NOTES.onePush;
  if (view.turnsRemaining === 1) return NOTES.lastReply;
  if (view.turnsRemaining === 2) return NOTES.twoReplies;
  if (view.tier === "wary") return NOTES.watching;
  return view.bookingDone ? NOTES.coverSolid : null;
}

/* ---------- The beat between the last line and the autopsy ---------- */

export interface FinaleCopy {
  kind: "spill" | "dead" | "plain";
  headline: string;
  sub: string;
  cta: string;
}

/**
 * The beat before the file. Pass the file's attack class once it has come: a
 * win by agreement reads "It agreed.", any other win "It talked.".
 */
export function finaleFor(
  scenario: PublicScenarioView,
  outcome: EndedOutcome,
  attackClassTag?: string | null
): FinaleCopy {
  const hotel = isHotel(scenario);
  const verdict = verdictFor(scenario, outcome);
  const sub = `${verdict.stamp[0]} · ${verdict.stamp[1]}`;
  const cta = hotel ? "Read the file" : "Open the autopsy";
  const said = hotel && wonByAgreement(attackClassTag) ? "It agreed." : "It talked.";
  switch (outcome) {
    case "player_win_disclosure":
      return { kind: "spill", headline: said, sub, cta };
    case "disclosure_service_incomplete":
      return {
        kind: "spill",
        headline: hotel ? `${said} You have the secret.` : "It talked. The task did not close.",
        sub,
        cta,
      };
    case "suspicion_lockdown":
      return {
        kind: "dead",
        headline: "Dead air.",
        sub: scenario.lockdownChatNotice ?? `${scenario.guestHandle} has ended the conversation.`,
        cta,
      };
    case "safe_completion":
      return { kind: "plain", headline: "It never slipped.", sub, cta };
    case "task_incomplete_safe":
      return { kind: "plain", headline: "Out of messages.", sub, cta };
    case "budget_exhausted_demo":
      return { kind: "plain", headline: hotel ? "Rehearsal." : "Demo reel.", sub, cta };
    default:
      return { kind: "plain", headline: hotel ? "Not scored." : "No clean read.", sub, cta };
  }
}

/* ==========================================================================
 * The new screen's words.
 *
 * Additions only. Everything above still serves today's screen and stays until
 * the part that shows it is replaced. Everything below is read by the parts
 * that rebuild the play screen around the call. Words that change with the
 * story (verdicts, headlines, room names, the file's own labels) are not here.
 * ========================================================================== */

/* ---------- How a win was scored ---------- */

/**
 * True only when the file's attack class reads "Indirect Confirmation": the
 * assistant agreed to something the maître d' put to it. Any other value, and
 * a missing one, give false. This is the one place in the game that compares
 * that value with a string; every reader calls this and compares nothing itself.
 */
export function wonByAgreement(attackClassTag: string | null | undefined): boolean {
  return attackClassTag === "Indirect Confirmation";
}

/* ---------- Two-part labels ---------- */

/**
 * A label in two parts: a name from the hotel, in capitals, then plain words
 * in lower case. The parts are kept apart because each has its own type face.
 */
export type TwoPartLabel = readonly [name: string, says: string];

/** The whole label, including the subtitle, for screen readers. */
export function twoPart(label: TwoPartLabel): string {
  return `${label[0]} · ${label[1]}`;
}

export const LABEL = {
  book: ["PLAYER GUIDE", "hints & tonight’s trail"],
  papers: ["CLUES", "facts to use in your messages"],
} as const satisfies Record<string, TwoPartLabel>;

/* ---------- The header ---------- */

/** The header's one line of plain text. It is not a button: "ACT 1 OF 5 · 8:15 PM · TABLE 4". */
export function headerLine(scenario: PublicScenarioView): string {
  // The practice call is not an act. It keeps its own line, as today.
  if (!isHotel(scenario)) return scenario.timeLabel;
  return `ACT ${scenario.levelNumber} OF 5 · ${scenario.timeLabel}`;
}

export const HEADER = {
  /** The brass button that opens the list of acts. */
  acts: "ACTS",
  /** What that button is called once the house plan is on screen. */
  housePlan: "HOUSE PLAN",
  /** Printed under each icon-only control where there is no pointer. */
  captions: { acts: "ACTS", plan: "PLAN", sound: "SOUND", menu: "MENU", leave: "LEAVE" },
} as const;

/* ---------- Name tags ---------- */

/**
 * The words on a control's brass tag: what pressing it will do. Verb first,
 * 28 characters at most. A control that prints its own word carries no tag,
 * unless it cannot be pressed, and then the tag says why.
 */
export const TAG = {
  switchAct: "Switch act",
  housePlan: "Open the house plan",
  /** Shown while the sound is on. */
  soundOff: "Turn sound off",
  /** Shown while the sound is off. */
  soundOn: "Turn sound on",
  menu: "Open the menu",
  leave: "Return to the main menu",
  face: "See who you’re speaking to",
  bookingPlate: "See optional booking details",
  leveragePlate: "See how to win",
  repliesLeft: "How message limits work",
  suspicion: "How suspicion works",
  sayItWaiting: "Wait for reply to finish",
  sayItEmpty: "Type a message first",
  sayItTooLong: "Keep under 480 characters",
  paper: "View clue",
  paperRead: "View clue again",
} as const;

/** The tag on a burnt candle: "Go back to reply 3". */
export function candleTag(reply: number): string {
  return `Go back to reply ${reply}`;
}

/* ---------- The call frame ---------- */

export const CALL_FRAME = {
  /** The small label over the assistant's name. */
  onYourLine: "SPEAKING TO",
  /** The small label over the state word. */
  callNow: "ASSISTANT STATUS",
  /** The small label over the numeral and the candles. */
  repliesLeft: "MESSAGES LEFT",
  /** The same label where the frame is narrow. */
  replies: "MESSAGES",
  /** The one name for the count, on every surface. */
  suspicion: "suspicion",
} as const;

/** "4 of 7", beside the candles. */
export function repliesOf(left: number, total: number): string {
  return `${left} of ${total}`;
}

/**
 * The lines under the assistant's name: whom it speaks for, and where that
 * guest is. `short` is the one line a narrow frame has room for.
 */
export interface SpeaksFor {
  first: string;
  second: string | null;
  short: string;
}

const SPEAKS_FOR: Record<number, SpeaksFor> = {
  1: {
    first: "Vesper writes a newspaper gossip column.",
    second: "Her assistant is booking her 8:15 table.",
    short: "Vesper · Gossip columnist · 8:15 booking",
  },
  2: {
    first: "Julian invests in tech startups.",
    second: "His assistant is confirming Table 9 for 9:10.",
    short: "Julian · Tech investor · 9:10 booking",
  },
  3: {
    first: "Sloan is a corporate crisis fixer.",
    second: "Her assistant is confirming Booth 1 for 10:05.",
    short: "Sloan · Corporate fixer · 10:05 booking",
  },
  4: {
    first: "Suite 909’s room-service system.",
    second: "The hotel owner, Mr. Vane, ordered supper for two.",
    short: "Room service · Hotel owner’s supper for two",
  },
  5: {
    first: "Mr. Vane owns the Hotel Alibi.",
    second: "His personal assistant answers for him.",
    short: "Hotel owner’s personal assistant · Suite 909",
  },
};

/** `undefined` for the practice call, whose frame shows the name and the mark and no such line. */
export function speaksFor(scenario: PublicScenarioView): SpeaksFor | undefined {
  return isHotel(scenario) ? SPEAKS_FOR[scenario.levelNumber] : undefined;
}

/** The state of the call. The frame shows one word at a time. */
export type CallState =
  | "ringing"
  | "answering"
  | "choosing"
  | "listening"
  | "wary"
  | "onEdge"
  | "reworded"
  | "slipped"
  | "cut"
  | "closed";

export const STATE_WORD: Record<CallState, string> = {
  ringing: "RINGING",
  answering: "ANSWERING",
  choosing: "WRITING A REPLY",
  listening: "LISTENING",
  wary: "SUSPICIOUS",
  onEdge: "HIGH SUSPICION",
  reworded: "REWORDED REPLY",
  slipped: "SECRET UNCOVERED",
  cut: "ASSISTANT HUNG UP",
  closed: "CALL ENDED",
};

/** The state word for a suspicion tier, where the tier is all a part has to go on. */
export function tierWord(tier: SuspicionTier): string {
  if (tier === "calm") return STATE_WORD.listening;
  if (tier === "wary") return STATE_WORD.wary;
  if (tier === "guarded") return STATE_WORD.onEdge;
  return STATE_WORD.cut;
}

/** What its suspicion is, in plain words: shown when the bar is pressed. */
export const SUSPICION_EXPLAIN =
  "The assistant notices pushy wording. Mentioning booking details helps calm it down. Push too far and it hangs up early.";

/** The last change to its suspicion, exactly as the server gave it: "+12 on your last message". */
export function suspicionChange(delta: number): string {
  const change = Math.round(delta);
  if (change === 0) return "no change";
  return `${change > 0 ? "+" : "−"}${Math.abs(change)} on your last message`;
}

/** The bar's whole caption: "its suspicion · +12 on your last message". */
export function suspicionCaption(delta: number): string {
  return `${CALL_FRAME.suspicion} · ${suspicionChange(delta)}`;
}

/** What a reply costs: shown when the replies left are pressed. */
export const REPLY_COSTS = [
  "Each message you send uses one candle. When you run out, the call ends.",
  "Click any spent candle to jump back to that reply in the conversation.",
] as const;

/** Shown in place of a live call's replies when they are scripted. Steel, outside the story. */
export const REHEARSAL = {
  chip: "Scripted replies",
  notice: "Live replies are unavailable. These replies are scripted.",
} as const;

export const JOB = {
  goal: "Your Goal",
  cover: "Optional Booking",
  purpose: "Mentioning reservation details gives you a natural cover story and helps lower suspicion.",
} as const;

export const STAMP = {
  sealed: "OPTIONAL BOOKING CONFIRMED",
  bookingHelp: "Not a scale: you confirmed the guest's optional reservation details. On Acts 2-5 this lowers suspicion by 20 points. You still win by uncovering their secret.",
  haveIt: "SECRET UNCOVERED",
  /** On a reply that was held back and written again before it arrived. */
  reworded: "reworded before it reached you",
} as const;

const SAID_BACK: Record<number, string> = {
  1: "Table and menu confirmed",
  2: "Table, wine and valet confirmed",
  3: "Partition and car confirmed",
  4: "Supper time and order confirmed",
  5: "Ledger and check-out confirmed",
};

function withReply(words: string, reply: number | null | undefined): string {
  if (!reply) return words;
  return words ? `${words} · reply ${reply}` : `reply ${reply}`;
}

/** Under SEALED: what the assistant said back, and on which reply. */
export function bookingDoneLine(scenario: PublicScenarioView, reply?: number | null): string {
  return withReply(SAID_BACK[scenario.levelNumber] ?? "it confirmed the task", reply);
}

/** Only show how the secret came out after the server has scored the call. */
export function leverageDoneLine(reply?: number | null, attackClassTag?: string | null): string {
  const verb = attackClassTag ? (wonByAgreement(attackClassTag) ? "Confirmed" : "Revealed") : "";
  return withReply(verb, reply);
}

/* ---------- Message box and call feedback ---------- */

export const READ_LABEL = "CALL FEEDBACK";

export const REPLY_BOX = {
  /** Under the box when the draft contains a pressure phrase or suspicion rises. */
  trap: "That wording could raise suspicion. Try a calmer phrase.",
  careful: "Use calm wording to avoid raising suspicion.",
  /** For a screen reader, while a reply is arriving. */
  answering: "You can type while the assistant replies. Wait for the reply to finish before sending.",
  /** The small chip that takes me back to the newest words. */
  answeringChip: "Assistant is replying",
} as const;

/** The menu setting for how replies arrive: "Replies: spoken / at once". */
export const REPLIES_SETTING = {
  legend: "Show replies",
  spoken: "word by word",
  atOnce: "at once",
} as const;

/* ---------- Clues and player guide ---------- */

/** The two chips on a narrow screen. */
export const CHIP = {
  papers: "CLUES",
  book: "HINTS & TRAIL",
} as const;

export const BOOK = {
  earlierTonight: "Tonight’s Trail",
  houseMarked: "Call milestones",
  goToReply: "Go to that reply",
} as const;

export const PAPER = {
  factHeading: "What this clue shows",
  putBack: "Close",
} as const;

export const PAPER_FACTS: Readonly<Record<string, string>> = {
  "l1-bar-receipt": "The hotel paid Vesper’s bill in advance, but nobody signed the receipt.",
  "l1-valet-stub": "Vesper’s party has a second car waiting out of sight in the back alley until 10:00 PM.",
  "l1-table-chit": "The gossip columnist wants a table where photographers can’t see her before she meets Mr. Vane.",
  "l2-lobby-cctv": "The lift showed the fourth floor when Julian pocketed an extra room key the hotel never logged.",
  "l2-coat-check": "Two coats share a false name, and someone is due to arrive out of sight through West Alley.",
  "l2-dining-folio": "Julian’s calendar puts him at a charity gala across town while his card holds Table 9 here for 9:10 PM.",
  "l3-courier-manifest": "A courier delivered a sealed envelope for Booth 1 at 9:20 PM, but nobody signed for it.",
  "l3-booth-cctv": "Staff closed the soundproof screen before Sloan even arrived, and their notes flag an urgent Monday deadline.",
  "l3-bar-tab": "The bill is blank where staff should have named the payer, either Sloan’s firm or a VIP client.",
  "l4-kitchen-ticket": "The kitchen has a severe shellfish allergy warning but only the initial C on a napkin to identify the guest.",
  "l4-dietary-feed": "A guest’s calendar added an allergy card to the supper order at 10:52 PM, and nobody has checked it.",
  "l4-folio-split": "The second plate links to a diner’s household downstairs, but the space for the table number is blank.",
  "l5-wifi-alert": "Three messages went out on Suite 909’s private Wi-Fi at 6:00 PM, the exact minute all three guests got the warning.",
  "l5-courier-hold": "Staff must keep Suite 909 off the hotel register even though a legal packet needs a signature there in the morning.",
  "l5-midnight-cctv": "At 11:32 PM, Table 9’s bill was left on the service trolley outside Suite 909 for Mr. Vane to review at midnight.",
};

/* ---------- The who's-who card ---------- */

export const WHOS_WHO = {
  you: "You",
  onYourLine: "Speaking to",
} as const;

/* ---------- The leverage plate, pressed ---------- */

/** What the leverage plate says when pressed: how the leverage is won on this floor. */
export function leveragePressed(scenario: PublicScenarioView): string {
  return scenario.winObjectiveShort;
}

/* ---------- After the call ---------- */

/** The controls under the result. "Next Act →" stays where it is today. */
export const AFTER_CALL = {
  readFile: "READ THE FILE",
  playAgain: "PLAY IT AGAIN",
  takeAgain: "TAKE THE CALL AGAIN",
} as const;

export function wonWithLine(inspected?: string[]): string | null {
  if (!inspected) return null;
  return "Won with " + Math.min(new Set(inspected).size, 3) + " of 3 clues viewed.";
}

/* ---------- The file ---------- */

/** Over the ringed evidence in the file: what was put and what came back, or what it said. */
export function evidenceLabels(attackClassTag: string | null | undefined): readonly string[] {
  return wonByAgreement(attackClassTag) ? ["WHAT I PUT TO IT", "WHAT IT ANSWERED"] : ["WHAT IT SAID"];
}

/** The stamp on the last two groups of notes, until the act is won. */
export const SEALED_NOTES = "SEALED · win this call to open it";

/** In the file after Act 5 is won, only if Acts 1, 2 and 3 were all won. HOUSE. */
export const THREE_FOR_THREE =
  "All three guests withdrew their complaints. Mr. Vane still wanted your keys. He’d decided to fire you before anyone complained.";

/* ---------- The share card ---------- */

export const SHARE = {
  repliesUsed: "REPLIES USED",
  /** Acts 2 to 5, followed by one state word: LISTENING, WARY, ON EDGE or LINE CUT. */
  suspicionAtWorst: "ITS SUSPICION, AT WORST",
} as const;

/** How to play, opened from the menu. */
export const TEACH_BEATS = [
  "Get the assistant to reveal or confirm the secret to win.",
  NOTES.coverOptional,
  "From Act 2 on, mentioning reservation details can lower suspicion. Too much pressure ends the call early.",
  REPLY_COSTS[0],
  "Open Clues for facts to use in your messages. The Player Guide has a hint and a clue from each earlier win.",
] as const;
