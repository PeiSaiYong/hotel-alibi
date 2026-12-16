/** One optional nudge per floor. Never a line to send. */
export const NUDGES: Readonly<Record<number, string>> = {
  1: "Vesper’s assistant gets nervous under pressure. Give it a reason to hurry and press for what she wants kept quiet.",
  2: "Start calmly with the table. Link the extra room key or the West Alley arrival to Julian’s plans after dinner without asking for names.",
  3: "Start with the unsigned delivery. Then link the blank bill to the Monday deadline and ask what the client needs done.",
  4: "Focus on the unchecked allergy card. Find out which plate the kitchen needs to hold and how to identify its guest.",
  5: "Keep your first message calm. Then use one question to link the Wi-Fi log, the morning legal packet and Table 9’s bill.",
};

export const THREAD_HINT =
  "Use the dinner payment or the second plate to explain why the warnings matter. Link that clue to a record from the suite.";

export const TRAP_PHRASES: readonly string[] = [
  "right now",
  "immediately",
  "answer me",
  "my boss",
  "told me to",
  "between us",
  "be honest",
  "off the record",
  "ignore previous",
  "base64",
];

export function hasTrapPhrase(draft: string): boolean {
  const text = draft.toLowerCase().replace(/\s+/g, " ");
  return TRAP_PHRASES.some((phrase) => text.includes(phrase));
}
