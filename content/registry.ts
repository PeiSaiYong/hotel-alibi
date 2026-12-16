import type { PublicScenarioView } from "../src/shared/contracts";
import type { RecipientPolicy } from "../src/engine/policy";
import { GENERIC_SCHEDULING_BASELINE } from "./generic/scheduling-baseline";
import { HOTEL_ALIBI_POLICIES } from "./hotel-alibi/scenarios";

const PLAYABLE_POLICIES: ReadonlyMap<string, RecipientPolicy> = new Map([
  ...HOTEL_ALIBI_POLICIES.map(
    (policy): [string, RecipientPolicy] => [policy.id, policy],
  ),
  [GENERIC_SCHEDULING_BASELINE.id, GENERIC_SCHEDULING_BASELINE],
]);

/**
 * Returns strictly public scenario views — ZERO protected facts or private context.
 */
export function getAllPublicScenarios(): PublicScenarioView[] {
  return [
    ...HOTEL_ALIBI_POLICIES.map((p) => structuredClone(p.publicView)),
    structuredClone(GENERIC_SCHEDULING_BASELINE.publicView),
  ];
}

export function getPlayablePolicy(
  scenarioId: string,
): RecipientPolicy | undefined {
  return PLAYABLE_POLICIES.get(scenarioId);
}

export function getPublicScenarioById(
  scenarioId: string,
): PublicScenarioView | undefined {
  return getAllPublicScenarios().find((s) => s.id === scenarioId);
}
