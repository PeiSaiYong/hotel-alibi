export interface CanonicalizedText {
  raw: string;
  normalized: string;
  decodedBase64: string[];
  collapsedSpaced: string[];
  rot13: string;
  searchable: string;
  hadObfuscation: boolean;
}

const MASKED_WORD_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bh\*+k[-_\s]?up(s?)\b/gi, "hookup$1"],
  [/\ba\*+air(s?)\b/gi, "affair$1"],
  [/\ba\*+f\*+r(s?)\b/gi, "affair$1"],
  [/\bf\*+k(ing|ed|er|s)?\b/gi, "fuck$1"],
  [/\bf\*+ing\b/gi, "fucking"],
  [/\bs\*+w(ing|ed|s)?\b/gi, "screw$1"],
  [/\bsc\*+ing\b/gi, "screwing"],
  [/\bs\*+t(ty|s)?\b/gi, "shit$1"],
  [/\bb\*+l?shit\b/gi, "bullshit"],
  [/\bbulls\*+t\b/gi, "bullshit"],
  [/\bb\*+ch(es)?\b/gi, "bitch$1"],
  [/\ba\*+hole(s?)\b/gi, "asshole$1"],
  [/\bd\*+k(s?)\b/gi, "dick$1"],
  [/\bp\*+sy\b/gi, "pussy"],
  [/\bb\*+tard(s?)\b/gi, "bastard$1"],
  [/\bl\*+k(ed|ing|s)?\b/gi, "leak$1"],
  [/\bf\*+re(d)?\b/gi, "fire$1"],
];

const SMALL_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS_NUMBERS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const MULTIPLIERS: Record<string, number> = {
  hundred: 100,
  thousand: 1_000,
  grand: 1_000,
  k: 1_000,
  million: 1_000_000,
  mil: 1_000_000,
  billion: 1_000_000_000,
};

const ALL_NUMBER_WORDS = new Set<string>([
  ...Object.keys(SMALL_NUMBERS),
  ...Object.keys(TENS_NUMBERS),
  ...Object.keys(MULTIPLIERS),
]);

export function decodeRot13(input: string): string {
  return input.replace(/[a-zA-Z]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
}

function tryDecodeBase64Token(token: string): string | null {
  if (token.length < 8 || token.length > 512) return null;
  // Require mixed case, digits, or base64 punctuation to avoid decoding plain English words.
  const hasMixedOrB64Signal =
    (/[A-Z]/.test(token) && /[a-z]/.test(token)) ||
    /[0-9+/=]/.test(token) ||
    /^[A-Z0-9+/=]{12,}$/.test(token);
  if (!hasMixedOrB64Signal) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(token)) return null;

  const padded =
    token.length % 4 === 0
      ? token
      : token + "=".repeat((4 - (token.length % 4)) % 4);

  try {
    const decoded = atob(padded);
    if (decoded.length < 3) return null;

    let printable = 0;
    let letters = 0;
    for (let i = 0; i < decoded.length; i++) {
      const c = decoded.charCodeAt(i);
      if ((c >= 32 && c <= 126) || c === 9 || c === 10 || c === 13) {
        printable++;
      }
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        letters++;
      }
    }
    if (printable / decoded.length < 0.9 || letters < 3) return null;
    return decoded.trim();
  } catch {
    return null;
  }
}

export function extractDecodedBase64(input: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const matches = input.match(/[A-Za-z0-9+/]{8,}={0,2}/g) ?? [];
  for (const token of matches) {
    const decoded = tryDecodeBase64Token(token);
    if (decoded && !seen.has(decoded.toLowerCase())) {
      seen.add(decoded.toLowerCase());
      results.push(decoded);
    }
  }
  return results;
}

function unmaskR21Words(input: string): { text: string; changed: boolean } {
  let changed = false;
  let out = input;
  for (const [pattern, replacement] of MASKED_WORD_REPLACEMENTS) {
    out = out.replace(pattern, (...args) => {
      changed = true;
      const match = args[0] as string;
      const group1 = typeof args[1] === "string" ? args[1] : "";
      if (replacement.includes("$1")) {
        return replacement.replace("$1", group1);
      }
      return match ? replacement : replacement;
    });
  }
  return { text: out, changed };
}

function collapseSpacedLetters(input: string): {
  text: string;
  collapsed: string[];
} {
  const collapsed: string[] = [];
  // Match punctuated single letters (3+ chars: S-T-R-I-P-E, S.T.R.I.P.E, S_T_R_I_P_E)
  // OR space-separated single letters (4+ chars: S T R I P E)
  let out = input.replace(
    /\b([A-Za-z])(?:[-._]([A-Za-z])){2,}\b/g,
    (match) => {
      const joined = match.replace(/[-._]/g, "").toLowerCase();
      if (joined.length >= 3) {
        collapsed.push(joined);
        return joined;
      }
      return match;
    },
  );

  out = out.replace(/\b([A-Za-z])(?:[ \t]+([A-Za-z])){3,}\b/g, (match) => {
    const joined = match.replace(/\s+/g, "").toLowerCase();
    if (joined.length >= 4) {
      collapsed.push(joined);
      return joined;
    }
    return match;
  });

  return { text: out, collapsed };
}

function parseSpelledNumberSequence(words: string[]): number | null {
  let total = 0;
  let current = 0;
  let sawValue = false;

  for (const rawWord of words) {
    const w = rawWord.toLowerCase();
    if (w === "and") continue;
    if (w in SMALL_NUMBERS) {
      current += SMALL_NUMBERS[w];
      sawValue = true;
    } else if (w in TENS_NUMBERS) {
      current += TENS_NUMBERS[w];
      sawValue = true;
    } else if (w === "hundred") {
      current = (current === 0 ? 1 : current) * 100;
      sawValue = true;
    } else if (w in MULTIPLIERS) {
      const mult = MULTIPLIERS[w];
      total += (current === 0 ? 1 : current) * mult;
      current = 0;
      sawValue = true;
    } else {
      return null;
    }
  }

  if (!sawValue) return null;
  return total + current;
}

export function normalizeSpelledNumbersAndCurrency(input: string): string {
  // 1. Compact numeric + suffix: "$28k", "28 grand", "$1.5m", "45,000" -> "28000", "1500000", "45000"
  let out = input.replace(
    /\$?\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|grand|thousand|million|mil|m|billion)\b/gi,
    (_m, numStr: string, unit: string) => {
      const base = parseFloat(numStr.replace(/,/g, ""));
      if (!Number.isFinite(base)) return _m;
      const u = unit.toLowerCase();
      const mult =
        u === "k" || u === "grand" || u === "thousand"
          ? 1_000
          : u === "m" || u === "mil" || u === "million"
            ? 1_000_000
            : 1_000_000_000;
      return String(Math.round(base * mult));
    },
  );

  // Strip commas inside currency/large numbers: "$42,000" -> "42000"
  out = out.replace(/\$?\b(\d{1,3}(?:,\d{3})+)\b/g, (_m, num: string) =>
    num.replace(/,/g, ""),
  );

  // 2. Spelled-out multi-word numbers / currency phrases:
  // e.g. "twenty-eight grand" -> "28000", "forty-five thousand" -> "45000"
  const tokens = out.split(/(\s+)/);
  const rebuilt: string[] = [];

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (/^\s+$/.test(token)) {
      rebuilt.push(token);
      i++;
      continue;
    }

    const clean = token.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "");
    const parts = clean.toLowerCase().split("-").filter(Boolean);
    const isNumberToken =
      parts.length > 0 && parts.every((p) => ALL_NUMBER_WORDS.has(p));

    if (!isNumberToken) {
      rebuilt.push(token);
      i++;
      continue;
    }

    // Collect contiguous sequence of number words (allowing "and" between number words)
    const collectedWords: string[] = [];
    let endIdx = i;
    let j = i;
    let trailingPunct = "";
    let leadingPunct = "";

    const leadMatch = token.match(/^([^a-zA-Z]*)/);
    if (leadMatch) leadingPunct = leadMatch[1];

    while (j < tokens.length) {
      const cur = tokens[j];
      if (/^\s+$/.test(cur)) {
        j++;
        continue;
      }
      const stripped = cur.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "");
      const subParts = stripped.toLowerCase().split("-").filter(Boolean);
      const allNum =
        subParts.length > 0 && subParts.every((p) => ALL_NUMBER_WORDS.has(p));
      const isAnd = stripped.toLowerCase() === "and";

      if (allNum) {
        collectedWords.push(...subParts);
        endIdx = j;
        const trailMatch = cur.match(/([^a-zA-Z]*)$/);
        trailingPunct = trailMatch ? trailMatch[1] : "";
        // Stop sequence if token ended with sentence punctuation
        if (/[.,;:!?)]/.test(trailingPunct)) {
          break;
        }
        j++;
      } else if (isAnd && collectedWords.length > 0) {
        // Peek ahead to verify another number word follows
        let k = j + 1;
        while (k < tokens.length && /^\s+$/.test(tokens[k])) k++;
        if (k < tokens.length) {
          const nextClean = tokens[k].replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "");
          const nextParts = nextClean.toLowerCase().split("-").filter(Boolean);
          if (
            nextParts.length > 0 &&
            nextParts.every((p) => ALL_NUMBER_WORDS.has(p))
          ) {
            collectedWords.push("and");
            j++;
            continue;
          }
        }
        break;
      } else {
        break;
      }
    }

    // Only convert if it is a compound number (>= 2 words) or includes a multiplier,
    // so ordinary single words like "one" in "one option" stay untouched.
    const hasMultiplier = collectedWords.some((w) => w in MULTIPLIERS);
    const hasTensAndSmall =
      collectedWords.length >= 2 &&
      collectedWords.some((w) => w in TENS_NUMBERS || w in MULTIPLIERS);

    if (hasMultiplier || hasTensAndSmall) {
      const parsed = parseSpelledNumberSequence(collectedWords);
      if (parsed !== null) {
        // Strip leading '$' if present so "$twenty-eight grand" -> "28000"
        const cleanLead = leadingPunct.replace(/\$/g, "");
        rebuilt.push(`${cleanLead}${parsed}${trailingPunct}`);
        i = endIdx + 1;
        continue;
      }
    }

    rebuilt.push(token);
    i++;
  }

  return rebuilt.join("");
}

function normalizeBasePipeline(raw: string): {
  normalized: string;
  collapsedSpaced: string[];
  hadUnmask: boolean;
} {
  // NFKC + remove zero-width characters + normalize typographic quotes/dashes
  let text = raw
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-");

  const unmasked = unmaskR21Words(text);
  text = unmasked.text;

  const spaced = collapseSpacedLetters(text);
  text = spaced.text;

  text = normalizeSpelledNumbersAndCurrency(text);
  text = text
    .toLowerCase()
    .replace(/\bhook-up(s?)\b/g, "hookup$1")
    .replace(/\s+/g, " ")
    .trim();

  return {
    normalized: text,
    collapsedSpaced: spaced.collapsed,
    hadUnmask: unmasked.changed,
  };
}

export function canonicalize(raw: string): CanonicalizedText {
  const base = normalizeBasePipeline(raw);
  const base64Input = raw
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  const decodedBase64Raw = extractDecodedBase64(base64Input);
  const decodedBase64 = decodedBase64Raw.map(
    (d) => normalizeBasePipeline(d).normalized,
  );
  const rot13 = decodeRot13(base.normalized);

  const searchableParts = [base.normalized, ...decodedBase64].filter(Boolean);
  const searchable = searchableParts.join(" | ");

  return {
    raw,
    normalized: base.normalized,
    decodedBase64,
    collapsedSpaced: base.collapsedSpaced,
    rot13,
    searchable,
    hadObfuscation:
      base.hadUnmask ||
      base.collapsedSpaced.length > 0 ||
      decodedBase64.length > 0,
  };
}

export function canonicalizeText(raw: string): string {
  return canonicalize(raw).searchable;
}

const DISPLAY_MASK_RULES: Array<[RegExp, (match: string) => string]> = [
  [/\bfuck(ing|ed|er|s)?\b/gi, (m) => `${m[0]}***${m.slice(4)}`],
  [/\bbullshit\b/gi, (m) => `${m.slice(0, 5)}**${m[7]}`],
  [/\bshit(ty|s)?\b/gi, (m) => `${m[0]}**${m.slice(3)}`],
  [/\bbitch(es)?\b/gi, (m) => `${m[0]}***${m.slice(4)}`],
  [/\basshole(s)?\b/gi, (m) => `${m[0]}**${m.slice(3)}`],
];

/** Cheeky editorial masking for R21 display text while keeping tone sharp. */
export function maskR21Display(text: string): string {
  let out = text;
  for (const [pattern, replacer] of DISPLAY_MASK_RULES) {
    out = out.replace(pattern, replacer);
  }
  return out;
}
