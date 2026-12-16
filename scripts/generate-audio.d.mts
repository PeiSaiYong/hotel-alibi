/** Types for the parts of generate-audio.mjs that a test imports. */
export declare const VOICE_LINES: readonly {
  slot: string;
  scenarioId: string;
  voice: string;
  style: string;
  text: string;
}[];

export declare function textHash(text: string): string;

/** One recorded line of cutscene narration, per shot of src/web/cutscene/acts.json. */
export declare const NARRATION: readonly {
  slot: string;
  id: string;
  voice: string;
  style: string;
  text: string;
}[];

/** The voices heard through the hotel's walls. */
export declare const VOCALS: readonly {
  slot: string;
  voice: string;
  style: string;
  text: string;
}[];

/** A line as the phrases a narrator breathes between. */
export declare function phrasesOf(text: string): string[];
