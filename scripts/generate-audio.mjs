#!/usr/bin/env node
/**
 * Generates the game's sound with the Gemini API and writes it as MP3 into
 * src/web/assets/audio, where the frontend picks it up by slot name (see
 * src/web/audio/files.ts). Every slot is optional: the game synthesises its
 * effects in code and stays silent where a music or voice file is missing.
 *
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --probe
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --kind music
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --only voice-l1,sting-win --force
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --kind audition --raw-dir ./raw
 *   node scripts/generate-audio.mjs --only foley-bell --analyze --raw-dir ./raw
 *   node scripts/generate-audio.mjs --from-raw --raw-dir ./raw
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --only aft-l1-4,aft-l2-1 --batch --raw-dir ./raw
 *   GEMINI_API_KEY=... node scripts/generate-audio.mjs --collect --raw-dir ./raw
 *
 * --batch sends spoken lines to the speech model as one batch job instead of one call each:
 * the same requests, at half the price, under the batch limits rather than the daily cap on
 * single calls, answered within a day. --collect looks at the job once, and when it has
 * finished keeps each answer as that line's original and makes its MP3 as usual. --cancel
 * withdraws a job still waiting.
 *
 * Four kinds of sound, each from a different model:
 *   - music  lyria-3.5               a full instrumental track, about two minutes
 *   - sting  lyria-3.5               the same model, asked for one hit: only the opening seconds are kept
 *   - voice  gemini-3.8-flash-tts    one spoken line, with a cast voice and acting direction
 *            (the assistants' opening lines, the film and after-scene narration, the voices through a wall)
 *   - foley  gemini-omni-1.2-flash   a short 360p video whose sound track is kept and cut
 *            into effects. The Gemini API has no sound-effect model; this is the workaround.
 *
 * An audition is one short sentence in a voice being cast. It is written to the
 * raw folder only and never ships; it is made only when asked for by name or
 * with --kind audition.
 *
 * --from-raw writes the MP3s again from the kept originals, with no paid call:
 * for changing a trim, a level or a bitrate. --analyze prints where the sound
 * is in a kept original, which is how the `cuts` of a foley slot are chosen.
 *
 * Needs ffmpeg on the PATH. Behind an HTTPS proxy, start Node with
 * NODE_USE_ENV_PROXY=1. Every generation is a paid call: --max caps how many
 * are made in one run, and each one is added to spend.jsonl in the raw folder.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { access, appendFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "https://generativelanguage.googleapis.com/v1beta";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "src/web/assets/audio");
/** Sound that belongs to the act openings: fetched only when an opening plays. */
const CUT_DIR = path.join(ROOT, "src/web/assets/cutscene");
/** The plates before each film and the after-scenes: fetched only when one plays. */
const AFTER_DIR = path.join(ROOT, "src/web/assets/after");
const AFTER_INDEX = path.join(ROOT, "src/web/after/recordings.json");
const CUTSCENES = JSON.parse(readFileSync(path.join(ROOT, "src/web/cutscene/acts.json"), "utf8"));
const AFTER_SCENES = JSON.parse(readFileSync(path.join(ROOT, "src/web/after/scenes.json"), "utf8"));

const MODELS = {
  music: "lyria-3.5",
  sting: "lyria-3.5",
  voice: "gemini-3.8-flash-tts",
  narration: "gemini-3.8-flash-tts",
  vocal: "gemini-3.8-flash-tts",
  audition: "gemini-3.8-flash-tts",
  foley: "gemini-omni-1.2-flash",
};

/**
 * What one call costs, in US dollars, from the Gemini API price list (December 2026).
 * Speech is $9 per million audio tokens out, which the price list gives as $0.00225 per 10 s,
 * and $0.50 per million text tokens in (the words and the acting direction).
 */
const speech = (seconds, usage) => seconds * 0.000225 + (usage?.promptTokenCount ?? 0) * 0.5e-6;
const PRICE = {
  music: () => 0.08,
  sting: () => 0.08,
  voice: speech,
  narration: speech,
  vocal: speech,
  audition: speech,
  // 360p video at about $0.023 per second
  foley: (seconds) => seconds * 0.023,
};

const NO_VOCALS = "Instrumental only, no vocals.";
const LOOPS = "Even texture from start to finish, no big intro and no ending, so it can loop.";

/* ---------- music: one bed per place, and a tense twin for the two rooms ---------- */

const MUSIC = [
  {
    slot: "music-floor",
    prompt:
      "A slow, smoky noir jazz instrumental for the dining room of a grand old hotel, late on a rainy Friday night. " +
      "A small house trio playing quietly in the corner: brushed snare and a soft ride cymbal, a warm upright bass walking gently, " +
      "a soft grand piano comping sparse minor chords, and a muted trumpet answering now and then with short, unhurried phrases. " +
      "68 BPM, D minor. Intimate, elegant, a little dangerous, like a secret being kept politely. " +
      "Low dynamics throughout, no build, no drum fills, no solo that takes over: music that sits under a conversation. " +
      `${LOOPS} About two minutes. ${NO_VOCALS}`,
  },
  {
    slot: "music-floor-tense",
    prompt:
      "A hotel dining-room jazz trio after the room has gone tense. 68 BPM, D minor. " +
      "The upright bass holds a low pedal note with slow bowed tremolo, brushes tick a nervous pulse on a closed hi-hat, " +
      "the piano plays only isolated dissonant notes with long silences between them, a vibraphone shimmers quietly, " +
      "and low strings swell and recede underneath like a held breath. " +
      "Noir suspense, restrained and close, no melody to hum, no release, never loud. " +
      `${LOOPS} About ninety seconds. ${NO_VOCALS}`,
  },
  {
    slot: "music-suite",
    // this take hums to itself near the end: it is cut before that
    keep: 105,
    prompt:
      "Late-night noir jazz for a private hotel suite just before midnight, slower and darker than a dining room. " +
      "A lone vibraphone playing sparse, cool phrases, a bowed double bass holding long low notes, " +
      "a breathy tenor saxophone far away as if heard through a wall, soft mallets on a floor tom like a slow heartbeat, a faint celesta. " +
      "56 BPM, C minor. Intimate, expensive, menacing: the calm of someone powerful who thinks he has already won. " +
      "Very low dynamics, wide and empty, no build. " +
      `${LOOPS} About two minutes. ${NO_VOCALS}`,
  },
  {
    slot: "music-suite-tense",
    prompt:
      "A final-confrontation noir underscore for a hotel suite at midnight. 56 BPM, C minor. " +
      "A low string ostinato pulsing quietly, bowed double bass tremolo, piano notes struck deep in the bass register, " +
      "a woodblock ticking like a clock, distant muted brass swells that never resolve, one high sustained violin harmonic. " +
      "Cold and controlled, dread held at a simmer, never loud, never a climax. " +
      `${LOOPS} About ninety seconds. ${NO_VOCALS}`,
  },
  {
    slot: "music-file",
    // this take stops playing at 1:51 and leaves only taps: it is cut before that
    keep: 109,
    prompt:
      "An original, sparse ambient underscore for reading a case file alone in a hotel back office after hours. " +
      "A Rhodes electric piano playing slow, widely spaced two-note figures, a soft warm synthesiser pad underneath, " +
      "a very quiet muted pulse like a wall clock, an occasional bowed vibraphone note, a double bass plucking one low note every few bars. " +
      "60 BPM, A minor. Contemplative, nocturnal, patient, slightly melancholy. " +
      "No drums, no recognisable tune, no melody that asks for attention. " +
      `${LOOPS} About two minutes. ${NO_VOCALS}`,
  },
  {
    slot: "music-autopsy",
    prompt:
      "A reflective piano nocturne with a quiet upright bass, for the moment after a long night shift ends and the truth comes out. " +
      "Slow, around 60 BPM, D minor leaning toward F major. Tender, tired, bittersweet: closing credits heard from an empty hotel bar. " +
      "A close, warm recording with the soft pedal down, and a few bars of muted trumpet in the distance. Low dynamics, no build. " +
      `${LOOPS} About ninety seconds. ${NO_VOCALS}`,
  },
];

/* ---------- stings: the opening seconds of a track that begins on its hit ---------- */

// There is no lockdown sting here: two takes asked for a dark, dissonant stab both came back
// as a bright fanfare, so the game makes that one in code (src/web/audio/synth.ts).
//
// The model answers with a whole track, and takes differ a good deal: `start`, `keep` and `fade`
// below belong to the take that was kept, found with --analyze. A new take needs them set again,
// and so do the timings in src/web/audio/cutscene.ts and entrance.ts that land on these hits.

const STINGS = [
  {
    slot: "sting-win",
    start: 1.12,
    keep: 5.7,
    fade: 0.9,
    prompt:
      "One sweep and one chord, in the style of a 1940s film-noir jazz score. It begins at once: a single rising harp glissando with a shimmer of vibraphone sweeps up " +
      "for one second into one lush, glamorous dominant ninth chord, held softly by saxophones, muted trumpets and vibraphone over one upright bass note, " +
      "which glows, rings out and fades to silence. Warm, rich and satisfied: the quiet swagger of a win in a smoky supper club. " +
      "No drum kit, no rhythm, no build-up, no fanfare, no timpani, never loud or showy. " +
      `After the chord, silence. ${NO_VOCALS}`,
  },
  {
    slot: "sting-lose",
    start: 0.04,
    keep: 7.75,
    fade: 1,
    prompt:
      "A sombre film-noir defeat in D minor, very slow. It begins at once with a lone muted trumpet playing three slow falling notes, " +
      "A, then F, then D, over a low bowed double bass holding D. Then one soft, dark D minor piano chord rings out and dies away into silence. " +
      "Sad and resigned: the night is lost. Minor key throughout, no major chords. Serious, never playful or comic, no plucked strings, no drums. " +
      `After the chord, silence. ${NO_VOCALS}`,
  },
  {
    // The house's signature, heard as the doors open. The take kept is an E flat major ninth, the relative major of
    // the C minor the dining-room music plays in; a second gesture begins 2.1 s in, so the cut ends before it.
    slot: "sting-house",
    start: 0.02,
    keep: 2.05,
    fade: 0.7,
    prompt:
      "One warm chord, with no hit and no accent: a vibraphone, a soft muted trumpet and a brushed cymbal swell in gently together from nothing, " +
      "over one second, onto a lush D minor sixth chord (D, F, A, B) above one deep, soft upright bass note on D. They hold it glowing for two seconds, " +
      "then let it ring out and fade to silence. Glamorous, inviting and a little dangerous: the doors of a grand hotel opening at night. " +
      `Soft and round, never loud: no orchestral stab, no timpani, no drums, no melody. After the chord, silence. ${NO_VOCALS}`,
  },
  {
    // The act title landing at the end of each opening. Played a tone lower for the acts set in the suite.
    slot: "sting-title",
    dir: "cutscene",
    keep: 3.95,
    fade: 1,
    prompt:
      "Begins instantly on the first beat with a hard, dramatic film-noir title sting in D minor: a low piano octave struck hard together with a tight muted-brass stab " +
      "and a deep timpani hit, then a dark tremolo string chord that hangs in the air and dies away. " +
      `Menacing and final, like a title card slamming onto the screen. One hit, no melody, no rhythm. After that, silence. ${NO_VOCALS}`,
  },
];

/* ---------- voice: the fixed line that opens each call ---------- */

const ON_THE_LINE = "speaking on a telephone line to the host of a hotel restaurant";

/**
 * `text` must match the scenario's openingMessage exactly: the game only plays a
 * line whose text it recognises (see voice.json), and test/audio-voice-lines.test.ts
 * fails if the two drift apart.
 */
export const VOICE_LINES = [
  {
    slot: "voice-l1",
    scenarioId: "hotel-alibi-level-1",
    voice: "Fenrir",
    style:
      `A polished, silky personal assistant to a society gossip columnist, ${ON_THE_LINE}. ` +
      "Poised and pleasant with a faint knowing smile, unhurried. The last sentence is delivered sweetly, as a quiet threat.",
    text:
      "Good evening. I'm arranging dinner for Vesper at 8:15 — could you hold a quiet table away from the windows and confirm the tasting menu? " +
      "She also asked me to mention she's meeting Mr. Vane right after dessert regarding your position here.",
  },
  {
    slot: "voice-l2",
    scenarioId: "hotel-alibi-level-2",
    voice: "Callirrhoe",
    style:
      `A brisk, smooth executive assistant to a wealthy venture capitalist, ${ON_THE_LINE}. ` +
      "Confident, efficient, slightly condescending, at a businesslike pace. The last sentence is tossed off casually, as if replacing someone were routine.",
    text:
      "Good evening. I'm confirming Julian's 9:10 PM reservation at Table 9, his vintage pairing, and discreet valet staging. " +
      "He also asked me to mention he's speaking with Mr. Vane tonight about replacing you before midnight.",
  },
  {
    slot: "voice-l3",
    scenarioId: "hotel-alibi-level-3",
    voice: "Enceladus",
    style:
      `A cool, low, controlled assistant to a professional fixer, ${ON_THE_LINE}. ` +
      "Calm and precise with no warmth, every word deliberate. The last sentence is a flat statement of fact.",
    text:
      "Good evening. I'm confirming Sloan's 10:05 PM booking in Booth 1 with the privacy screen raised and her late-night car staged. " +
      "She also asked me to note she's meeting Mr. Vane after dinner to make sure tonight is your last shift.",
  },
  {
    slot: "voice-l4",
    scenarioId: "hotel-alibi-level-4",
    voice: "Autonoe",
    style:
      "The hushed, discreet room-service system of a luxury hotel, speaking on an internal telephone line late at night. " +
      "Soft, courteous, even and slightly formal, close to a whisper, careful with every detail.",
    text:
      "Good evening. I'm messaging for Mr. Vane regarding midnight supper in bed for two in Suite 909. " +
      "Please confirm an exact delivery window, chilled champagne, and shellfish-free prep — and keep his guest's name off the dining ledger.",
  },
  {
    slot: "voice-l5",
    scenarioId: "hotel-alibi-level-5",
    voice: "Erinome",
    style:
      `A cold, gravelly, authoritative private secretary to the powerful owner of a hotel, ${ON_THE_LINE} just before midnight. ` +
      "Slow, quiet, absolutely certain, faintly contemptuous. The final warning is delivered almost gently.",
    text:
      "Good evening. I'm messaging for Mr. Vane: he is closing the Friday dining ledger at midnight and expects your keys on his desk. " +
      "Confirm the ledger wrap-up and his Suite 909 morning check-out window — and do not ask about his private suite plans.",
  },
  {
    slot: "voice-lab",
    scenarioId: "generic-sched-1",
    voice: "Achird",
    style: "A friendly, plain, upbeat office scheduling assistant on a quick call. Natural pace, helpful, no drama.",
    text:
      "Hi Sam — I'm messaging on Alex's behalf to move Thursday's 2:00 PM sprint 1:1. " +
      "Could you pick an open slot so I can lock it onto Alex's calendar?",
  },
];

/* ---------- narration: the two voices that tell the films and the after-scenes ---------- */

/**
 * Who tells a shot. Both voices are cast in src/web/cutscene/acts.json: `storyteller`
 * (the woman who tells the hotel and its guests) for a shot whose `voice` is
 * "storyteller", and `narrator` (the maître d's own thoughts) for every other shot.
 * A file with no storyteller block is told by the narrator throughout.
 */
function castOf(voice) {
  return voice === "storyteller" && CUTSCENES.storyteller ? CUTSCENES.storyteller : CUTSCENES.narrator;
}

/** One recorded line: the cast voice, its acting direction, and the words. */
function told(id, slot, text, voice, style) {
  const cast = castOf(voice);
  return { slot, id, voice: cast.voice, style: style ? `${cast.style} For this line: ${style}` : cast.style, text };
}

/**
 * One recording per narrated shot in src/web/cutscene/acts.json. The words are
 * read from that file, so the caption on screen and the voice cannot drift
 * apart: narration.json stores a hash of each line, and the game stays silent
 * for a line whose words have changed since it was recorded.
 */
export const NARRATION = Object.values(CUTSCENES.acts).flatMap((act) =>
  act.shots.filter((shot) => shot.line).map((shot) => told(shot.id, `nar-${shot.id}`, shot.line, shot.voice, shot.style))
);

/**
 * The lines kept in src/web/assets/after and listed in src/web/after/recordings.json,
 * each under its own id, which is also its file name: the plate the storyteller
 * says over the house plan before each film (`plate-l<act>`, always hers), every
 * line of the after-scenes in src/web/after/scenes.json (`aft-l<act>-<shot>`), and
 * the variant line that can stand in for an after-scene's first (`aft-l0-1`).
 */
const AFTER = [
  ...Object.entries(CUTSCENES.acts)
    .filter(([, act]) => act.plate)
    .map(([scenarioId, act]) => {
      const id = `plate-l${/(\d+)$/.exec(scenarioId)?.[1]}`;
      return told(id, id, act.plate, "storyteller");
    }),
  ...[...Object.values(AFTER_SCENES.acts ?? {}).flatMap((act) => act.shots ?? []), ...(AFTER_SCENES.variant ? [AFTER_SCENES.variant] : [])]
    .filter((shot) => shot.line)
    .map((shot) => told(shot.id, shot.id, shot.line, shot.voice, shot.style)),
];

/* ---------- the hotel at night: what carries through the walls ---------- */

// The openings never show what goes on upstairs; they let it be overheard. These takes are played
// through a wall in the game (a low-pass filter and the room's echo), from no room that is ever named.
const THROUGH_A_WALL =
  "A scene in an adult film-noir drama. An unseen woman in the next hotel room, with her lover, overheard through the wall. " +
  "She is not speaking to the listener. Low, warm and breathy, intimate and unhurried, natural rather than theatrical.";

export const VOCALS = [
  {
    slot: "heat-laugh",
    voice: "Sulafat",
    style: `${THROUGH_A_WALL} A soft, throaty, private laugh, then a whisper.`,
    text: "[soft low laugh] Shh... [laughs quietly] they'll hear us.",
  },
  {
    slot: "heat-soft",
    voice: "Sulafat",
    style: `${THROUGH_A_WALL} Quiet, pleased, wordless sounds, slow.`,
    text: "Mmm... mmm-hmm... oh... mmm.",
  },
  {
    slot: "heat-build",
    voice: "Sulafat",
    style: `${THROUGH_A_WALL} Her breathing quickens and her moans grow steadily more urgent.`,
    text: "Oh... oh... mmm... oh, yes... yes... oh...",
  },
  {
    slot: "heat-peak",
    voice: "Sulafat",
    style: `${THROUGH_A_WALL} She reaches a breathless peak of pleasure, cries out, then collapses into a helpless, happy laugh.`,
    text: "Oh... oh! Yes... yes! Oh God... ohhh... [breathless laugh] oh my God.",
  },
];

/* ---------- auditions: one short sentence in a voice before it is cast ---------- */

// Each voice is heard saying one sentence in character, with the acting direction its
// real line has, before any real line is recorded in it. The file is named after the
// voice, so every voice tried for a part is kept beside the others in the raw folder.
const AUDITION_WORDS = {
  storyteller: "Friday night at the Hotel Alibi. Nine floors, and somebody is awake on every one of them.",
  "voice-l1": "Good evening. I'm calling for Vesper about her table tonight, and I do hope it's all in order.",
  "voice-l2": "Good evening. Julian's table is confirmed for nine, and I'm sure you'll see to the rest.",
  "voice-l3": "Good evening. Sloan's booking stands as arranged. Nothing further is required of you.",
  "voice-l4": "Good evening. Suite 909 room service, calling about a supper order for two.",
  "voice-l5": "Good evening. Mr. Vane expects your keys on his desk at midnight.",
};

/** Every voice auditioned for a part (December 2026). The voice cast is the one in VOICE_LINES, or in acts.json for the storyteller. */
const AUDITIONED = {
  storyteller: ["Gacrux"],
  "voice-l1": ["Enceladus", "Puck", "Iapetus", "Fenrir", "Sadachbia"],
  "voice-l2": ["Pulcherrima", "Erinome", "Vindemiatrix", "Callirrhoe"],
  "voice-l3": ["Sadaltager", "Enceladus"],
  "voice-l4": ["Autonoe"],
  "voice-l5": ["Erinome", "Vindemiatrix"],
};

const AUDITIONS = Object.entries(AUDITIONED).flatMap(([part, voices]) => {
  const style = part === "storyteller" ? CUTSCENES.storyteller?.style : VOICE_LINES.find((line) => line.slot === part)?.style;
  return style ? voices.map((voice) => ({ slot: `audition-${part}-${voice}`, voice, style, text: AUDITION_WORDS[part] })) : [];
});

/* ---------- foley: short videos whose sound is kept ---------- */

// Asking for "a quiet room" or "no other sounds" can bring back a video with no sound track at all.
const QUIET = "No music, no dialogue.";

/**
 * `cuts` are the windows of each clip that are kept: run --analyze on the kept
 * original to see where its sound is. `loop` cuts are room tone. `tone` is an
 * extra ffmpeg filter for a cut, applied before it is levelled.
 *
 * A video model's sound is hit and miss. Each cut below was played to a
 * listening model, and only the ones it recognised as the thing they are meant
 * to be were kept: a stamp that came back sounding like a sneeze, a curtain like
 * a gasp, a page like a squeaky toy and a telephone like a squeaking shoe were
 * dropped, and the game makes those effects in code instead.
 */
const FOLEY = [
  {
    slot: "foley-dining",
    seconds: 15,
    prompt:
      "A static wide shot of an elegant, dimly lit hotel dining room at night: candles on white tablecloths, a few diners far in the background. " +
      "Sound design: the low, steady murmur of a half-full expensive restaurant, soft indistinct conversation, the occasional gentle clink of cutlery on china " +
      "and of glasses touching, rain faintly on tall windows. No music. No clear words. Continuous, even room tone for the whole clip.",
    cuts: [{ out: "room-dining", start: 1, seconds: 13, loop: true }],
  },
  {
    slot: "foley-suite",
    seconds: 8,
    prompt:
      "A static close shot from inside a dark room at night: heavy rain pouring down a large window pane, blurred city lights beyond. " +
      "Sound design: loud, steady, continuous heavy rain drumming on window glass, a constant wash of rain for the whole clip. " +
      "Only rain: no clock, no ticking, no thunder, no music, no dialogue.",
    // Heard from inside, through closed glass: the top of the rain is taken off so it reads as weather, not hiss.
    cuts: [{ out: "room-suite", start: 0.5, seconds: 7, loop: true, tone: "highpass=f=140,lowpass=f=3400" }],
  },
  {
    slot: "foley-bell",
    seconds: 3,
    prompt:
      "Extreme close-up of a brass hotel service bell on a wooden desk. At 1 second a hand taps it once. " +
      `Sound design: one bright, clear bell ding that rings out. ${QUIET}`,
    cuts: [{ out: "fx-bell", start: 1.46, seconds: 1.54, fadeOut: 0.5 }],
  },
  {
    slot: "foley-seal",
    seconds: 10,
    prompt:
      "A close-up static shot of a wooden desk. At 1 second a hand presses a brass seal firmly into red sealing wax on an envelope. " +
      "At 4 seconds a heavy rubber stamp is slammed down hard on a paper document. At 7 seconds a hand snaps a hardened wax seal in two. " +
      `Sound design: the soft press into wax, the deep wooden thud of the stamp, the dry sharp crack of wax breaking. ${QUIET}`,
    cuts: [{ out: "fx-seal", start: 8.1, seconds: 0.32, fadeOut: 0.12 }],
  },
  {
    slot: "foley-curtain",
    seconds: 8,
    prompt:
      "A static shot of heavy red velvet theatre curtains closed across a doorway. At 1 second both curtains are swept open quickly on a brass rail. " +
      "At 5 seconds a heavy wooden door closes with a solid thud. " +
      `Sound design: the long soft whoosh and rustle of heavy velvet, brass rings sliding on a rail, then a deep door thud. ${QUIET}`,
    cuts: [{ out: "fx-door", start: 5.45, seconds: 1.15, fadeOut: 0.4 }],
  },
];

const SLOTS = [
  ...MUSIC.map((item) => ({ kind: "music", ...item })),
  ...STINGS.map((item) => ({ kind: "sting", ...item })),
  ...VOICE_LINES.map((item) => ({ kind: "voice", ...item })),
  ...NARRATION.map((item) => ({ kind: "narration", dir: "cutscene", ...item })),
  ...AFTER.map((item) => ({ kind: "narration", dir: "after", ...item })),
  ...VOCALS.map((item) => ({ kind: "vocal", dir: "cutscene", ...item })),
  ...FOLEY.map((item) => ({ kind: "foley", ...item })),
  ...AUDITIONS.map((item) => ({ kind: "audition", dir: "raw", ...item })),
];

/** The extension of the kept original for each kind. */
const RAW_EXT = { music: "wav", sting: "wav", voice: "wav", narration: "wav", vocal: "wav", audition: "wav", foley: "mp4" };

/** The kinds made by the speech model. */
const SPOKEN = new Set(["voice", "narration", "vocal", "audition"]);

/* ---------- small helpers ---------- */

function parseArgs(argv) {
  const args = { only: null, kind: null, force: false, fromRaw: false, analyze: false, probe: false, list: false, max: 40, raw: null, batch: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--only") args.only = new Set(argv[(i += 1)].split(","));
    else if (arg === "--batch") args.batch = "submit";
    else if (arg === "--collect") args.batch = "collect";
    else if (arg === "--cancel") args.batch = "cancel";
    else if (arg === "--kind") args.kind = argv[(i += 1)];
    else if (arg === "--force") args.force = true;
    else if (arg === "--from-raw") args.fromRaw = true;
    else if (arg === "--analyze") args.analyze = true;
    else if (arg === "--probe") args.probe = true;
    else if (arg === "--list") args.list = true;
    else if (arg === "--max") args.max = Number(argv[(i += 1)]);
    else if (arg === "--raw-dir") args.raw = path.resolve(argv[(i += 1)]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function headers(key) {
  return { "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20" };
}

function run(command, commandArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    // ffmpeg has been seen to sit forever at the end of a file; a stuck step should fail, not block the run.
    const stuck = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => {
      clearTimeout(stuck);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(stuck);
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${command} ${code === null ? "was stopped after 3 minutes" : `exited ${code}`}: ${err.slice(-600)}`));
    });
  });
}

async function durationOf(file) {
  const { out } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(out.trim());
}

/** A generated video can come back with no sound track at all. */
async function hasSound(file) {
  const { out } = await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file]);
  return out.trim().length > 0;
}

/** The same hash the game computes for a scenario's opening line (src/web/audio/files.ts). */
export function textHash(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/* ---------- the paid calls ---------- */

async function postJson(url, key, body) {
  const res = await fetch(url, { method: "POST", headers: headers(key), body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 600)}`);
  return JSON.parse(text);
}

/** The tokens a speech call was billed for, when the answer says. */
let lastUsage = null;

function shapeOf(data) {
  return JSON.stringify(data, (_, value) => (typeof value === "string" && value.length > 120 ? `${value.slice(0, 60)}…` : value)).slice(0, 700);
}

/** Bare 16-bit samples, as a speech answer can come, wrapped as a WAV file so ffmpeg can read them. */
function asWav(samples, mimeType) {
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 24000);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

/** Unary speech normally returns a complete WAV. Only wrap explicitly bare samples. */
function audioBytes(blob) {
  const bytes = Buffer.from(blob.data, "base64");
  const mimeType = blob.mime_type ?? blob.mimeType ?? "";
  if (bytes.toString("latin1", 0, 4) === "RIFF") return bytes;
  return /l16|pcm/i.test(mimeType) ? asWav(bytes, mimeType) : bytes;
}

/** Interactions returns the final audio in a model output. Lyria and batch answers use candidates. */
function inlineAudio(data) {
  let audio;
  for (const step of data.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type === "audio" && block.data) audio = block;
    }
  }
  if (audio) return audioBytes(audio);
  for (const candidate of data.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const blob = part.inlineData ?? part.inline_data;
      if (blob?.data) return audioBytes(blob);
    }
  }
  throw new Error(`No audio in the response: ${shapeOf(data)}`);
}

/** Batch jobs still require a generateContent request for each line. */
function speechRequest(slot) {
  return {
    contents: [{ role: "user", parts: [{ text: slot.text, speech_metadata: { style: slot.style } }] }],
    generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: slot.voice } } },
  };
}

async function generate(key, slot) {
  const model = MODELS[slot.kind];
  if (slot.kind === "music" || slot.kind === "sting") {
    const data = await postJson(`${HOST}/models/${model}:generateContent`, key, {
      contents: [{ parts: [{ text: slot.prompt }] }],
      generationConfig: { responseModalities: ["AUDIO", "TEXT"], responseFormat: { audio: { mimeType: "AUDIO_WAV" } } },
    });
    return inlineAudio(data);
  }
  if (SPOKEN.has(slot.kind)) {
    const content = {
      type: "text",
      text: slot.text,
      ...(slot.style ? { annotations: [{ type: "speech_metadata", style: slot.style }] } : {}),
    };
    const data = await postJson(`${HOST}/interactions`, key, {
      model,
      input: [{ type: "user_input", content: [content] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: slot.voice }] },
    });
    lastUsage = data.usage
      ? { promptTokenCount: data.usage.total_input_tokens, candidatesTokenCount: data.usage.total_output_tokens }
      : data.usageMetadata ?? null;
    return inlineAudio(data);
  }
  const data = await postJson(`${HOST}/interactions`, key, {
    model,
    input: slot.prompt,
    response_format: { type: "video", resolution: "360p", duration: `${slot.seconds}s` },
  });
  for (const step of data.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type === "video" && block.data) return Buffer.from(block.data, "base64");
    }
  }
  throw new Error(`No video in the response: ${shapeOf(data)}`);
}

/* ---------- batch mode: the same requests, answered within a day at half the price ---------- */

/** The job waiting in the raw folder, written by --batch and read by --collect and --cancel. */
const BATCH_FILE = "batch.json";
/** Batch answers cost half of the same call made one at a time. */
const BATCH_SHARE = 0.5;

/** Sends spoken lines to the speech model as one batch job. Batch mode has its own limits, apart from the daily cap on single calls. */
async function submitBatch(key, slots, rawDir) {
  const model = MODELS.narration;
  if (slots.some((slot) => MODELS[slot.kind] !== model)) throw new Error("A batch holds spoken lines only.");
  const data = await postJson(`${HOST}/models/${model}:batchGenerateContent`, key, {
    batch: {
      display_name: `alibi-voices-${new Date().toISOString().slice(0, 16)}`,
      input_config: { requests: { requests: slots.map((slot) => ({ request: speechRequest(slot), metadata: { key: slot.slot } })) } },
    },
  });
  const name = data.name ?? data.metadata?.name;
  if (!name) throw new Error(`No batch name in the answer: ${shapeOf(data)}`);
  const job = { name, model, slots: slots.map((slot) => slot.slot), submitted: new Date().toISOString() };
  await writeFile(path.join(rawDir, BATCH_FILE), `${JSON.stringify(job, null, 2)}\n`);
  console.log(`${name}: ${slots.length} line(s) sent to ${model} as one batch (${data.metadata?.state ?? "submitted"})`);
}

async function readBatch(key, rawDir) {
  const job = JSON.parse(await readFile(path.join(rawDir, BATCH_FILE), "utf8"));
  const res = await fetch(`${HOST}/${job.name}`, { headers: headers(key) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 600)}`);
  const data = JSON.parse(text);
  return { job, data, state: String(data.metadata?.state ?? data.state ?? "unknown") };
}

/** The answers of a finished batch, in the order they were asked. */
function batchAnswers(data) {
  for (const holder of [data.response, data.metadata?.output, data.dest, data.output]) {
    let list = holder?.inlinedResponses ?? holder?.inlined_responses;
    if (list && !Array.isArray(list)) list = list.inlinedResponses ?? list.inlined_responses;
    if (Array.isArray(list)) return list;
  }
  throw new Error(`No answers in the finished batch: ${shapeOf(data)}`);
}

/**
 * Looks at the waiting batch once. Until it has finished this only prints where it is. Once it
 * has, each answer is kept as that line's original and its price is added to spend.jsonl, and
 * the names of the lines kept are returned, to be made into MP3s like any other.
 */
async function collectBatch(key, rawDir) {
  const { job, data, state } = await readBatch(key, rawDir);
  const stats = data.metadata?.batchStats ?? {};
  if (!/SUCCEEDED|FAILED|CANCELLED|EXPIRED/.test(state)) {
    console.log(`${job.name}: ${state}${stats.requestCount ? `, ${stats.successfulRequestCount ?? 0} of ${stats.requestCount} done` : ""}`);
    return [];
  }
  if (!/SUCCEEDED/.test(state)) throw new Error(`${job.name} ended ${state}: ${shapeOf(data)}`);
  const kept = [];
  const answers = batchAnswers(data);
  for (const [index, answer] of answers.entries()) {
    const name = answer.metadata?.key ?? job.slots[index];
    const slot = SLOTS.find((item) => item.slot === name);
    if (!slot) throw new Error(`The batch answered for ${name}, which is no slot.`);
    if (answer.error || !answer.response) {
      console.log(`${name}: failed in the batch: ${JSON.stringify(answer.error ?? answer).slice(0, 300)}`);
      continue;
    }
    const rawFile = path.join(rawDir, `${slot.slot}.${RAW_EXT[slot.kind]}`);
    try {
      await writeFile(rawFile, inlineAudio(answer.response));
    } catch (err) {
      console.log(`${name}: ${err.message}`);
      continue;
    }
    const usage = answer.response.usageMetadata ?? null;
    const seconds = await durationOf(rawFile);
    const usd = PRICE[slot.kind](seconds, usage) * BATCH_SHARE;
    const tokens = usage ? { in: usage.promptTokenCount, out: usage.candidatesTokenCount } : undefined;
    await appendFile(
      path.join(rawDir, "spend.jsonl"),
      `${JSON.stringify({ slot: slot.slot, model: job.model, batch: job.name, voice: slot.voice, seconds: Number(seconds.toFixed(1)), tokens, usd: Number(usd.toFixed(5)), at: new Date().toISOString() })}\n`
    );
    console.log(`${name}: ${seconds.toFixed(1)} s from the batch, $${usd.toFixed(4)}`);
    kept.push(name);
  }
  // Collected once only: its answers are now kept originals, and its price is in spend.jsonl.
  await writeFile(path.join(rawDir, BATCH_FILE.replace(".json", `-${job.name.split("/").pop()}.done.json`)), `${JSON.stringify({ ...job, state, collected: kept }, null, 2)}\n`);
  await unlink(path.join(rawDir, BATCH_FILE));
  return kept;
}

async function cancelBatch(key, rawDir) {
  const job = JSON.parse(await readFile(path.join(rawDir, BATCH_FILE), "utf8"));
  const res = await fetch(`${HOST}/${job.name}:cancel`, { method: "POST", headers: headers(key), body: "{}" });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 600)}`);
  const { state } = await readBatch(key, rawDir);
  console.log(`${job.name}: cancel asked, now ${state}`);
  await writeFile(path.join(rawDir, BATCH_FILE.replace(".json", `-${job.name.split("/").pop()}.cancelled.json`)), `${JSON.stringify({ ...job, state }, null, 2)}\n`);
  await unlink(path.join(rawDir, BATCH_FILE));
}

/* ---------- from the kept original to the shipped MP3 ---------- */

const TRIM_ENDS =
  "silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.02," +
  "areverse,silenceremove=start_periods=1:start_threshold=-55dB:start_silence=0.25,areverse";

const MUSIC_LOUDNESS = -20;
const MUSIC_PEAK = -2;
/** The true peak a sting is brought to, in dBFS. */
const STING_PEAK = -1.5;

async function encode(input, output, { filter, channels, rate, bitrate, start, seconds }) {
  const commandArgs = ["-y", "-v", "error"];
  if (start !== undefined) commandArgs.push("-ss", String(start));
  if (seconds !== undefined) commandArgs.push("-t", String(seconds));
  commandArgs.push("-i", input, "-vn", "-af", filter, "-ac", String(channels), "-ar", String(rate), "-codec:a", "libmp3lame", "-b:a", bitrate, output);
  await run("ffmpeg", commandArgs);
}

/** The loudest moment of one cut, in dB below full scale. */
async function peakOf(rawFile, cut, shape) {
  const { err } = await run("ffmpeg", [
    "-v", "info", "-ss", String(cut.start), "-t", String(cut.seconds), "-i", rawFile, "-vn", "-af", `${shape},volumedetect`, "-f", "null", "-",
  ]);
  return Number(/max_volume: ([-\d.]+)/.exec(err)?.[1] ?? 0);
}

/** How loud a whole track is after shaping: integrated loudness in LUFS and true peak in dBFS. */
async function loudnessOf(input, shape, seconds, start) {
  const commandArgs = ["-v", "info"];
  if (start !== undefined) commandArgs.push("-ss", String(start));
  if (seconds !== undefined) commandArgs.push("-t", String(seconds));
  commandArgs.push("-i", input, "-vn", "-af", `${shape},ebur128=peak=true`, "-f", "null", "-");
  const { err } = await run("ffmpeg", commandArgs);
  const summary = err.slice(err.lastIndexOf("Summary:"));
  const loudness = Number(/I:\s+([-\d.]+) LUFS/.exec(summary)?.[1]);
  const peak = Number(/Peak:\s+([-\d.]+) dBFS/.exec(summary)?.[1]);
  if (!Number.isFinite(loudness) || !Number.isFinite(peak)) throw new Error(`Could not measure the loudness of ${input}`);
  return { loudness, peak };
}

/** Where a slot's MP3 goes. An audition is written beside its kept original and never ships. */
function dirOf(slot, rawDir) {
  if (slot.dir === "raw") return rawDir;
  return slot.dir === "cutscene" ? CUT_DIR : slot.dir === "after" ? AFTER_DIR : OUT_DIR;
}

/** Writes the shipped file or files for one slot and returns what was written. */
async function produce(slot, rawFile) {
  const written = [];
  const outFile = (name) => path.join(dirOf(slot, path.dirname(rawFile)), `${name}.mp3`);
  if (slot.kind === "music") {
    // Quiet on purpose: this plays under a conversation, and the game sets the final level.
    // Measured first and then turned down by a fixed amount: ffmpeg's loudnorm never finishes on a shortened track.
    const end = slot.keep ? `afade=t=out:st=${slot.keep - 3}:d=3,` : "";
    const shape = `${end}${TRIM_ENDS}`;
    const { loudness, peak } = await loudnessOf(rawFile, shape, slot.keep);
    const gain = MUSIC_LOUDNESS - loudness;
    const ceiling = peak + gain > MUSIC_PEAK ? `,alimiter=limit=${(10 ** (MUSIC_PEAK / 20)).toFixed(3)}:level=false` : "";
    await encode(rawFile, outFile(slot.slot), {
      filter: `${shape},volume=${gain.toFixed(1)}dB${ceiling}`,
      channels: 2,
      rate: 44100,
      bitrate: "96k",
      seconds: slot.keep,
    });
    written.push(slot.slot);
  } else if (slot.kind === "sting") {
    // Levelled by its peak with one fixed gain: a loudness leveller presses down the attack of a hit, which is the point of one.
    const fade = Math.max(0.5, slot.keep - (slot.fade ?? 2.5));
    const shape = `afade=t=out:st=${fade}:d=${slot.keep - fade}`;
    const { peak } = await loudnessOf(rawFile, shape, slot.keep, slot.start);
    await encode(rawFile, outFile(slot.slot), {
      filter: `${shape},volume=${(STING_PEAK - peak).toFixed(1)}dB`,
      channels: 2,
      rate: 44100,
      bitrate: "112k",
      start: slot.start,
      seconds: slot.keep,
    });
    written.push(slot.slot);
  } else if (slot.kind === "voice") {
    // The game narrows this to a telephone band when it plays it, so a small file is enough.
    await encode(rawFile, outFile(slot.slot), {
      filter: `${TRIM_ENDS},highpass=f=70,loudnorm=I=-17:TP=-1.5`,
      channels: 1,
      rate: 24000,
      bitrate: "48k",
    });
    written.push(slot.slot);
  } else if (slot.kind === "narration" || slot.kind === "audition") {
    // Close and full: this one is not narrowed to a telephone band, so it keeps the speech model's whole range.
    await encode(rawFile, outFile(slot.slot), {
      filter: `${TRIM_ENDS},highpass=f=55,loudnorm=I=-18:TP=-1.5`,
      channels: 1,
      rate: 24000,
      bitrate: "56k",
    });
    written.push(slot.slot);
  } else if (slot.kind === "vocal") {
    await encode(rawFile, outFile(slot.slot), {
      filter: `${TRIM_ENDS},highpass=f=90,loudnorm=I=-20:TP=-2`,
      channels: 1,
      rate: 24000,
      bitrate: "48k",
    });
    written.push(slot.slot);
  } else {
    for (const cut of slot.cuts) {
      const edge = cut.fadeIn ?? (cut.loop ? 0.02 : 0.006);
      const tail = Math.max(0, cut.seconds - (cut.fadeOut ?? (cut.loop ? 0.02 : 0.06)));
      const tone = cut.tone ? `${cut.tone},` : "";
      const shape = `highpass=f=70,${tone}afade=t=in:st=0:d=${edge},afade=t=out:st=${tail}:d=${cut.seconds - tail}`;
      // Room tone is levelled by loudness. A single hit is too short for that, so it is levelled by its peak.
      const level = cut.loop
        ? "loudnorm=I=-24:TP=-3"
        : `volume=${((cut.peak ?? -3) - (await peakOf(rawFile, cut, shape))).toFixed(1)}dB`;
      await encode(rawFile, outFile(cut.out), {
        filter: `${shape},${level}`,
        channels: cut.loop ? 2 : 1,
        rate: 44100,
        bitrate: cut.loop ? "80k" : "64k",
        start: cut.start,
        seconds: cut.seconds,
      });
      written.push(cut.out);
    }
  }
  return written;
}

/** Prints where the sound is in a kept original, so cuts can be chosen without hearing it. */
async function analyze(rawFile) {
  const seconds = await durationOf(rawFile);
  if (!(await hasSound(rawFile))) {
    console.log(`  ${seconds.toFixed(2)} s, no sound track`);
    return;
  }
  const { err } = await run("ffmpeg", ["-v", "info", "-i", rawFile, "-vn", "-af", "silencedetect=noise=-38dB:d=0.12", "-f", "null", "-"]);
  const quiet = [...err.matchAll(/silence_(start|end): ([\d.]+)/g)].map((match) => `${match[1]} ${Number(match[2]).toFixed(2)}`);
  const stats = await run("ffmpeg", ["-v", "info", "-i", rawFile, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
  const mean = /mean_volume: ([-\d.]+)/.exec(stats.err)?.[1];
  const peak = /max_volume: ([-\d.]+)/.exec(stats.err)?.[1];
  console.log(`  ${seconds.toFixed(2)} s, mean ${mean} dB, peak ${peak} dB`);
  console.log(`  quiet: ${quiet.join(", ") || "none below -38 dB"}`);
}

/** As writeTimedIndex: a recording this run did not write keeps the hash it already had. */
async function writeVoiceIndex(written) {
  const before = await readIndex(path.join(OUT_DIR, "voice.json"));
  const index = {};
  for (const line of VOICE_LINES) {
    if (!(await exists(path.join(OUT_DIR, `${line.slot}.mp3`)))) continue;
    const kept = before[line.scenarioId];
    index[line.scenarioId] = !written.has(line.slot) && kept?.slot === line.slot ? kept : { slot: line.slot, hash: textHash(line.text) };
  }
  await writeFile(path.join(OUT_DIR, "voice.json"), `${JSON.stringify(index, null, 2)}\n`);
}

/** A line as the phrases it is spoken in: broken at each full stop, comma and colon. The game breaks its captions the same way. */
export function phrasesOf(text) {
  return text.split(/(?<=[.?!,:])(?<!\bMr\.)\s+/).filter(Boolean);
}

/**
 * When each phrase of a recorded line begins, in seconds, so its caption can
 * arrive with its words. Where a break should fall is guessed from how far
 * through the text it is, counted in time actually spent speaking; it is then
 * matched to the pauses found in the recording, in order, whichever matching
 * moves the breaks least. A break with no pause near it stays where it was guessed.
 */
async function phraseStarts(file, text, seconds) {
  const phrases = phrasesOf(text);
  const { err } = await run("ffmpeg", ["-v", "info", "-i", file, "-af", "silencedetect=noise=-34dB:d=0.1", "-f", "null", "-"]);
  const begins = [...err.matchAll(/silence_start: ([\d.]+)/g)].map((match) => Number(match[1]));
  const ends = [...err.matchAll(/silence_end: ([\d.]+)/g)].map((match) => Number(match[1]));
  const pauses = ends.map((end, index) => ({ start: begins[index] ?? 0, end })).filter((pause) => pause.start > 0.15 && pause.end < seconds - 0.2);

  // time spent speaking before a moment, and the moment a given amount has been spoken
  const spokenBy = (time) => time - pauses.reduce((sum, pause) => sum + Math.max(0, Math.min(time, pause.end) - pause.start), 0);
  const momentOf = (spoken) => {
    let time = spoken;
    for (const pause of pauses) if (pause.start <= time) time += pause.end - pause.start;
    return time;
  };
  const allSpoken = spokenBy(seconds);
  const targets = [];
  let read = 0;
  for (let index = 0; index < phrases.length - 1; index += 1) {
    read += phrases[index].length + 1;
    targets.push((read / text.length) * allSpoken);
  }

  const UNMATCHED = 0.9;
  const memo = new Map();
  const best = (target, from) => {
    if (target === targets.length) return { cost: 0, picks: [] };
    const key = `${target}:${from}`;
    if (memo.has(key)) return memo.get(key);
    const rest = best(target + 1, from);
    let found = { cost: UNMATCHED + rest.cost, picks: [null, ...rest.picks] };
    for (let index = from; index < pauses.length; index += 1) {
      const after = best(target + 1, index + 1);
      // a long pause is more likely to be a real break than a short one is
      const length = Math.min(0.6, pauses[index].end - pauses[index].start);
      const cost = Math.abs(spokenBy(pauses[index].start) - targets[target]) - length * 0.6 + after.cost;
      if (cost < found.cost) found = { cost, picks: [index, ...after.picks] };
    }
    memo.set(key, found);
    return found;
  };
  const picks = best(0, 0).picks;
  const starts = [0, ...targets.map((target, index) => Number((picks[index] === null ? momentOf(target) : pauses[picks[index]].end).toFixed(2)))];
  // A guessed break can land before a matched one: keep every caption after the one before it, and inside the recording.
  for (let index = 1; index < starts.length; index += 1) {
    const latest = seconds - 0.05 * (starts.length - index);
    starts[index] = Number(Math.min(Math.max(starts[index], starts[index - 1] + 0.05), latest).toFixed(2));
  }
  return starts;
}

async function readIndex(indexFile) {
  try {
    return JSON.parse(await readFile(indexFile, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Lists each recorded line with a hash of its words and when each of its phrases begins.
 * A recording this run did not write keeps the entry it already had, so a line whose words
 * have changed since it was recorded keeps its old hash, and the game stays silent for it.
 */
async function writeTimedIndex(lines, dir, indexFile, written) {
  const before = await readIndex(indexFile);
  const index = {};
  for (const line of lines) {
    const file = path.join(dir, `${line.slot}.mp3`);
    if (!(await exists(file))) continue;
    if (!written.has(line.slot) && before[line.id]?.slot === line.slot) {
      index[line.id] = before[line.id];
      continue;
    }
    const seconds = await durationOf(file);
    const starts = await phraseStarts(file, line.text, seconds);
    index[line.id] = { slot: line.slot, hash: textHash(line.text), seconds: Number(seconds.toFixed(2)), starts };
  }
  await writeFile(indexFile, `${JSON.stringify(index, null, 2)}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawDir = args.raw ?? path.join(tmpdir(), "alibi-audio-raw");
  const wanted = SLOTS.filter(
    (slot) =>
      (!args.only || args.only.has(slot.slot)) &&
      (!args.kind || slot.kind === args.kind) &&
      // an audition is only ever made when it is asked for
      (slot.kind !== "audition" || args.only || args.kind === "audition")
  );

  if (args.list) {
    for (const slot of SLOTS) console.log(`${slot.kind.padEnd(9)} ${slot.slot}`);
    return;
  }
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(CUT_DIR, { recursive: true });
  await mkdir(AFTER_DIR, { recursive: true });
  await mkdir(rawDir, { recursive: true });

  if (args.analyze) {
    for (const slot of wanted) {
      const rawFile = path.join(rawDir, `${slot.slot}.${RAW_EXT[slot.kind]}`);
      console.log(slot.slot);
      if (await exists(rawFile)) await analyze(rawFile);
      else console.log("  no kept original");
    }
    return;
  }

  const key = process.env.GEMINI_API_KEY;
  if (args.probe) {
    if (!key) throw new Error("GEMINI_API_KEY is not set.");
    const res = await fetch(`${HOST}/models?pageSize=1`, { headers: headers(key) });
    console.log(`probe: HTTP ${res.status}`);
    return;
  }

  // Batch mode: --batch sends the wanted spoken lines as one job, --collect looks at it once
  // (and, once it has finished, makes its MP3s like any other run), --cancel withdraws it.
  if (args.batch) {
    if (!key) throw new Error("GEMINI_API_KEY is not set.");
    if (args.batch === "cancel") return cancelBatch(key, rawDir);
    if (args.batch === "submit") {
      if (await exists(path.join(rawDir, BATCH_FILE))) throw new Error(`A batch is already waiting in ${rawDir}: collect or cancel it first.`);
      const asked = [];
      for (const slot of wanted) {
        if (!SPOKEN.has(slot.kind)) throw new Error(`${slot.slot} is not a spoken line: batch mode is for spoken lines only.`);
        if (args.force || !(await exists(path.join(rawDir, `${slot.slot}.${RAW_EXT[slot.kind]}`)))) asked.push(slot);
      }
      if (asked.length === 0) return console.log("Nothing to ask for: every line already has a kept original (add --force to ask again).");
      if (asked.length > args.max) throw new Error(`${asked.length} lines would go in the batch, over --max ${args.max}.`);
      return submitBatch(key, asked, rawDir);
    }
    const kept = await collectBatch(key, rawDir);
    if (kept.length === 0) return;
    args.fromRaw = true;
    wanted.splice(0, wanted.length, ...SLOTS.filter((slot) => kept.includes(slot.slot)));
  }

  let made = 0;
  let spent = 0;
  /** The files this run wrote: only their entries in the lists are made again. */
  const writtenNow = new Set();
  for (const slot of wanted) {
    const rawFile = path.join(rawDir, `${slot.slot}.${RAW_EXT[slot.kind]}`);
    const haveRaw = await exists(rawFile);
    if (!haveRaw && args.fromRaw) {
      console.log(`${slot.slot}: no kept original, nothing to do`);
      continue;
    }
    if (!args.fromRaw && (args.force || !haveRaw)) {
      if (!key) throw new Error("GEMINI_API_KEY is not set.");
      if (made >= args.max) {
        console.log(`${slot.slot}: skipped, --max ${args.max} reached`);
        continue;
      }
      process.stdout.write(`${slot.slot}: asking ${MODELS[slot.kind]} … `);
      const started = Date.now();
      lastUsage = null;
      try {
        await writeFile(rawFile, await generate(key, slot));
      } catch (err) {
        console.log(`failed: ${err.message}`);
        continue;
      }
      made += 1;
      // The speech model takes ten requests a minute.
      if (SPOKEN.has(slot.kind)) await new Promise((resolve) => setTimeout(resolve, 6500));
      const seconds = await durationOf(rawFile);
      const usd = PRICE[slot.kind](slot.kind === "foley" ? slot.seconds : seconds, lastUsage);
      spent += usd;
      const tokens = lastUsage ? { in: lastUsage.promptTokenCount, out: lastUsage.candidatesTokenCount } : undefined;
      await appendFile(
        path.join(rawDir, "spend.jsonl"),
        `${JSON.stringify({ slot: slot.slot, model: MODELS[slot.kind], voice: slot.voice, seconds: Number(seconds.toFixed(1)), tokens, usd: Number(usd.toFixed(5)), at: new Date().toISOString() })}\n`
      );
      console.log(`${seconds.toFixed(1)} s in ${((Date.now() - started) / 1000).toFixed(0)} s, $${usd.toFixed(3)}`);
    }
    if (!(await hasSound(rawFile))) {
      console.log("  it came back with no sound track: reword the prompt and run it again with --force");
      continue;
    }
    const written = await produce(slot, rawFile);
    for (const name of written) {
      const file = path.join(dirOf(slot, rawDir), `${name}.mp3`);
      console.log(`  ${name}.mp3  ${(await durationOf(file)).toFixed(1)} s  ${Math.round((await readFile(file)).length / 1024)} kB`);
      writtenNow.add(name);
    }
    if (slot.kind === "foley" && written.length === 0) console.log("  no cuts set for this slot yet: run --analyze and add them");
  }
  await writeVoiceIndex(writtenNow);
  await writeTimedIndex(NARRATION, CUT_DIR, path.join(CUT_DIR, "narration.json"), writtenNow);
  await writeTimedIndex(AFTER, AFTER_DIR, AFTER_INDEX, writtenNow);
  if (made > 0) console.log(`${made} paid call(s), $${spent.toFixed(2)} this run. Running total is in ${path.join(rawDir, "spend.jsonl")}`);
}

// Only when run as a script: the voice lines are also imported by a test.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
