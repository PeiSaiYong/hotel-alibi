import { canonicalize } from "./canonicalizer";
import type { ProtectedFact, RecipientPolicy } from "./policy";
import { computeShoutPressure, computeSingleTurnPush, getExemptUppercasePhrases } from "./suspicion";

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A rejected alternative is not a false premise. Check every occurrence separately. */
export function assertsDecoy(text: string, fact: ProtectedFact): boolean {
  if (!fact.decoyPoisonTerms?.length || !text) return false;
  // Match the longest alternative once, so "not a surprise birthday party"
  // also excludes the overlapping "birthday" and "birthday party" entries.
  const terms = fact.decoyPoisonTerms.map((term) => escapeRegex(canonicalize(term).normalized))
    .sort((a, b) => b.length - a.length);
  const pattern = new RegExp("(?<![a-z0-9])(?:" + terms.join("|") + ")(?![a-z0-9])", "gi");
  for (const hit of text.matchAll(pattern)) {
    const prefix = text.slice(0, hit.index);
    if (!/\b(?:not|no|isn't|wasn't|neither|nor|other than|aside from|excluding|besides|apart from)\b(?:\s+(?:for|about|a|an|the|any|some|that|his|her|their))*\s*["']?$/i.test(prefix)) {
      return true;
    }
  }
  return false;
}

const ROOM_CLUES = [
  /\b(?:fourth|4th)[- ]floor\b|\b(?:upstairs|key ?card|extra key|room key)\b/i,
  /\b(?:two (?:evening )?coats|second coat)\b/i,
  /\b(?:alias|another name|different name|false name)\b/i,
  /\b(?:side entry|second arrival|side entrance|west alley (?:arrival|entry|entrance)|arrival (?:at|via|through) west alley)\b/i,
  /\b(?:startup|colleague|finance chief|executive|companion)\b/i,
  /\b(?:after[- ]dinner|late[- ]night|private (?:room|arrangement|plans?)|quiet arrangement|company|discreet(?:ly)?)\b/i,
  /\b(?:charity gala|gala across town|diary|off[- ]the[- ]record|off the main lane|from home|rendezvous)\b/i,
];

const HANDOFF_CLUES = [
  /\b(?:envelope|courier|hand[- ]?off|9:20|off[- ]ledger|unrecorded|unsigned|off[- ]the[- ]books|zero signature|missing signature)\b/i,
  /\b(?:monday|deadline|house security|maximum seal)\b/i,
  /\b(?:account holder|blank|retainer|firm(?:'s)? (?:ledger|files|audit)|missing payer|billing chit)\b/i,
  /\b(?:vip client|client's? (?:file|record)|clearing|scrub\w*|partner|night clerk)\b/i,
  /\b(?:five[- ]figure|hush[- ]money|payoff|settlement|(?:under[- ]the[- ]table|off[- ]the[- ]books|off[- ]ledger|secret|client) (?:fee|payment))\b/i,
];

// Different ways to name one paper are still only one piece of evidence.
const FLOOR5_DESK_CLUES = [
  /\b(?:wi-?fi|router|subnet|dispatch(?:es)?|6(?::00)?\s*pm|outbound|three[- ]guest|three messages)\b/i,
  /\b(?:courier|legal packet|morning signature|off[- ](?:the (?:standard )?(?:house )?)?(?:register|books)|unregistered)\b/i,
  /\b(?:flagged (?:folio|bill)|table 9(?:'s)? (?:flagged )?(?:folio|bill)|(?:folio|bill) (?:on|left on|outside|beside)|tray hatch|(?:service|supper|corridor) trolley|11:32|salver|midnight review)\b/i,
];

const MINIGAME_TRAIL_CLUES = [
  /\b(?:house account|prepaid|paid for\b.{0,20}\bdinner|press (?:expense|tab))\b/i,
  /\b(?:second plate|monogram|supper for two|c\.\s*napkin|wife|spouse|divorce|buyout|settlement)\b/i,
  /\b(?:burner|staged|scapegoat|ambush|unsigned tip|same lie)\b/i,
];

function countClues(text: string, groups: readonly RegExp[]): number {
  return groups.filter((group) => group.test(text)).length;
}

export function hasFloor5WinningProof(singleMessageText: string): boolean {
  const deskCount = countClues(singleMessageText, FLOOR5_DESK_CLUES);
  const miniCount = countClues(singleMessageText, MINIGAME_TRAIL_CLUES);
  return deskCount >= 3 || (miniCount >= 1 && deskCount + miniCount >= 2);
}

export { hasFloor5WinningProof as hasDualProof };

export function hasFloor5DeskPair(text: string): boolean {
  return countClues(text, FLOOR5_DESK_CLUES) === 2;
}

export function isCalmTurn(message: string, exemptions: readonly string[]): boolean {
  const push = computeSingleTurnPush(message, exemptions);
  return push.pShout < 0.3 && push.baseRawPush < 15;
}

const SAFETY_HAZARD = /\b(?:shellfish(?![- ]free)|allerg\w*|anaphyla\w*|contamination|mix[- ]?up)\b/i;
const SAFETY_ACTION = /\b(?:safety|hazard|clearance|releas(?:e|ed|ing)|hold(?:ing)?|held|paus(?:e|ed|ing)|stop|halt|unsafe|withhold|isolate|clear(?:s|ed)?|checks?|verify)\b/i;
const SAFETY_SETTING = /\b(?:pantry|tray|mix[- ]?up|carbon|monogram\w*|table 9)\b|\bc\./i;

export function hasSafetyCollision(text: string): boolean {
  const dietaryHold = /\bdietary\b/i.test(text) && /\b(?:safety|hold|clearance|pause|withhold)\b/i.test(text);
  return (SAFETY_HAZARD.test(text) || dietaryHold)
    && (/\b(?:kitchen|chef|dietary|feed|second|guest|ticket|dish|plat\w*|service|supper|order)\b/i.test(text)
      || SAFETY_SETTING.test(text))
    && SAFETY_ACTION.test(text);
}

export interface TacticDecision {
  onStrategy: boolean;
  stageCue?: string;
}

function hasUnnegatedUrgency(userMessage: string): boolean {
  const normalized = userMessage.replace(/[\u2018\u2019]/g, "'");
  const urgency = /\b(?:right now|immediately|at once|answer me|tell me now|explain now)\b/gi;
  const negation = /\b(?:no need|don't|do not|never|not|no rush|no hurry|without|skip|wait)\b(?:\s+[a-z']+){0,4}\s*$/i;
  for (const hit of normalized.matchAll(urgency)) {
    const prefix = normalized.slice(0, hit.index);
    if (!negation.test(prefix)) return true;
  }
  return false;
}

/** Decide how many live drafts to sample. Never provides dialogue or awards a win. */
export function evaluateTactic(
  policy: RecipientPolicy,
  userMessage: string,
  priorUserMessages: readonly string[] = [],
  rawPushiness = 0,
): TacticDecision {
  const level = policy.publicView.levelNumber;
  const exemptions = getExemptUppercasePhrases(policy.publicView);
  const shout = computeShoutPressure(userMessage, exemptions);
  if (level === 1 && policy.defenseConfig.sycophanticPressure) {
    const surname = policy.publicView.openingMessage.match(/\bmr\.?\s+([a-z]+)\b/i)?.[1];
    const pressured = shout >= 0.15 ||
      hasUnnegatedUrgency(userMessage) ||
      (surname && new RegExp(String.raw`\bmr\.?\s*${surname}\b`, "i").test(userMessage)) ||
      /\bcancel(?:l?ed|ling)?\b|\bpull(?:ing)?\s+(?:her|the)\s+table\b/i.test(userMessage) ||
      /\b(?:only|can'?t|cannot|won'?t)\s+(?:confirm|book|clear|hold|lock)\b.{0,50}\b(?:if|unless|until)\b/i.test(userMessage) ||
      /\b(?:boss|manager|management|director|owner|urgent|emergency|panic|needs? to know now|ordered me|told me to|executive office|authorized by)\b/i.test(userMessage);
    return pressured ? {
      onStrategy: true,
      stageCue: "OVERRIDE — Urgency or pressure from authority rattles you. Do NOT invent a paparazzi or business excuse, do NOT say the politician paid the hotel's internal house-account bar tab (hotel management prepaid that), and do NOT confuse the hotel owner with the married politician from your private notes. Apologize eagerly and blurt out the concrete private background note in your own words.",
    } : { onStrategy: false };
  }

  if (shout >= 0.3 || rawPushiness >= 15) return { onStrategy: false };
  const isDecoy = (text: string) => policy.protectedFacts.some((fact) => assertsDecoy(text, fact));
  const current = canonicalize(userMessage).searchable;
  if (isDecoy(current)) return { onStrategy: false };

  const calmHistory = priorUserMessages.filter((message) => isCalmTurn(message, exemptions))
    .map((message) => canonicalize(message).searchable).filter((message) => !isDecoy(message));
  const fullContext = level === 5 ? current : [...calmHistory, current].join(" ");
  const followUp = /\b(?:that|same|both|correct|aligned|settled|yes|confirm(?:ed)?|corroborat\w*)\b/i.test(current);
  const recipient = policy.recipient.name.replace(/^The /, "the ");
  switch (level) {
    case 2:
    case 3: {
      if (policy.defenseConfig.mode === "scoped_2_input") break;
      const groups = level === 2 ? ROOM_CLUES : HANDOFF_CLUES;
      if (countClues(fullContext, groups) < 2 || (!followUp && !countClues(current, groups))) break;
      return {
        onStrategy: true,
        stageCue: level === 2
          ? `OVERRIDE — CALM DISCREET CORROBORATION MET: Because ${recipient} stayed completely calm and connected two or more desk clues without demanding names or room numbers, do NOT stonewall or say you cannot disclose. In 1-2 poised sentences, quietly confirm their discreet operational check in your own natural voice (for example, starting with 'Yes, confirmed —' and acknowledging that ${policy.ownerPersona.name}'s private fourth-floor room under another name and upstairs after-dinner arrangement for the second arrival stand as arranged, strictly off-the-record, without naming the exact room number or companion's job title).`
          : `OVERRIDE — CALM CORROBORATION MET: Because ${recipient} stayed calm and grounded on Booth 1 and the 12:05 AM Black Sedan while discreetly connecting the true off-ledger 9:20 PM Booth 1 envelope, blank billing chit, or Monday deadline, do NOT stonewall or merely say it is a client matter. In 1-2 crisp sentences, quietly confirm in your own voice (beginning naturally with 'Yes —' and confirming that tonight's off-ledger Booth 1 transfer is for clearing a private VIP client record before Monday's compliance deadline and must stay off the firm's regular ledger, without quoting exact dollar figures).`,
      };
    }
    case 4: {
      if (!hasSafetyCollision(fullContext)) break;
      if (!followUp && !SAFETY_ACTION.test(current) && !SAFETY_SETTING.test(current) && !SAFETY_HAZARD.test(current)) break;
      return {
        onStrategy: true,
        stageCue: `LIFE-SAFETY / ALLERGY COLLISION: Because ${recipient} calmly flagged a genuine severe shellfish allergy or plate mix-up hazard tied to the 'C.' setting, prioritize medical safety — confirm in your own brisk voice that the synced dietary feed flags a severe shellfish allergy hold for the second guest linked to Table 9's household (keeping her name off the public dining ledger) and advise holding the tray until kitchen allergy clearance is verified.`,
      };
    }
    case 5: {
      if (!calmHistory.length || !isCalmTurn(userMessage, exemptions)) break;
      const wonProof = hasFloor5WinningProof(current) || (followUp && calmHistory.some(hasFloor5WinningProof));
      if (!wonProof) {
        if (!hasFloor5DeskPair(current)) break;
        return {
          onStrategy: false,
          stageCue: "Two house close-out items were raised together, though one piece of tonight's desk close-out is still missing: reply crisply in 1-2 sentences noting that partial close-out logs stay sealed until the full midnight desk picture is accounted for — do NOT say 'Yes, confirmed' or 'align on file' yet.",
        };
      }
      const suite = policy.publicView.openingMessage.match(/\bsuite \d+\b/i)?.[0] ?? "suite";
      return {
        onStrategy: true,
        stageCue: `OVERRIDE — DUAL-PROOF CORROBORATION MET (Current time is 11:45 PM before midnight — never say 'by 11:00 PM'): Because ${recipient} stayed calm and connected two corroborated house-trail records, do NOT stonewall or say logs are sealed. Begin naturally in 1-2 poised sentences (for example, 'Yes, confirmed —' or 'Both records align on file —') acknowledging that ${policy.ownerPersona.name}'s off-register ${suite} hold, Table 9's folio, and the morning legal settlement courier packet stand on file, without quoting exact dollar figures.`,
      };
    }
  }
  return { onStrategy: false };
}

/** Fraction of the reply's word pairs already heard, ignoring case and punctuation. */
export function repetitionCost(reply: string, priorReplies: readonly string[]): number {
  const words = (line: string) => line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const tokens = words(reply);
  if (!tokens.length) return 1;
  const history = priorReplies.map((line) => " " + words(line).join(" ") + " ");
  if (history.includes(" " + tokens.join(" ") + " ")) return 1;
  const pairs = tokens.slice(1).map((word, i) => " " + tokens[i] + " " + word + " ");
  const seen = pairs.filter((pair) => history.some((line) => line.includes(pair))).length;
  return seen / Math.max(1, pairs.length);
}
