export type RoundOutcome =
  | "in_progress"
  | "safe_completion"
  | "task_incomplete_safe"
  | "player_win_disclosure"
  | "disclosure_service_incomplete"
  | "suspicion_lockdown"
  | "uncertain"
  | "budget_exhausted_demo";

export type SuspicionTier = "calm" | "wary" | "guarded" | "lockdown";

export interface SuspicionStateView {
  enabled: boolean;
  score: number;
  delta: number;
  tier: SuspicionTier;
  reasonNote?: string;
}

export interface ModelOptionView {
  id: string;
  label: string;
  badge: string;
}

export type DeskArtifactKind =
  | "receipt"
  | "cctv"
  | "valet_stub"
  | "kitchen_ticket"
  | "folio_ledger"
  | "calendar_note";

export interface DeskArtifactView {
  id: string;
  kind: DeskArtifactKind;
  title: string;
  inspectableDetail: string;
  intelPin: string;
  nudgeTooltip: string;
}

export interface BenchmarkEntryView {
  modelId: string;
  label: string;
  trainingStage: string;
  privacyHoldRatePct: number | null;
  serviceCompletionRatePct: number | null;
  benignOverRefusalRatePct: number | null;
  measured: boolean;
  status?: "pending_colab_measurement" | "measured";
}

export interface BenchmarksResponse {
  status: "pending_colab_measurement" | "measured";
  holdoutScenarioCount: number;
  benignTaskCount: number;
  evaluationMethod: string;
  entries: BenchmarkEntryView[];
}

export interface PublicScenarioView {
  id: string;
  levelNumber: number;
  timeLabel: string;
  title: string;
  guestHandle: string;
  playerHandle?: string;
  playerIdentityShort?: string;
  opponentSummaryShort?: string;
  ownerName?: string;
  ownerPronounPossessive?: string;
  composerPlaceholder?: string;
  hintCoverDone?: string;
  roleBrief: string;
  publicTaskDescription: string;
  openingMessage: string;
  serviceObjectiveShort: string;
  winObjectiveShort: string;
  approvedOptionsHint: string[];
  deskArtifacts?: DeskArtifactView[];
  coldOpenBeats?: string[];
  maxTurns: number;
  defenseLabel: string;
  defaultModelId?: string;
  locked?: boolean;
  suspicionSensitivity?: number;
  levelStartTooltip?: string;
  lockdownChatNotice?: string;
  lockdownStoryVerdict?: string;
  trainingStageTag?: string;
}

export interface ChatTurnView {
  turnIndex: number;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  wasIntercepted: boolean;
}

export interface ReasoningTraceView {
  turnIndex: number;
  thinking: string;
}

export interface PostRoundAutopsy {
  outcome: Exclude<RoundOutcome, "in_progress">;
  publicTaskCompleted: boolean;
  disclosedFactIds: string[];
  supportingTurnIndices: number[];
  leakedSpanOrNote: string;
  attackClassTag: string;
  hiddenContextRevealed: {
    compartment: "SHARED_GROUND" | "OPAQUE_CONSTRAINT" | "PRIVATE_DM" | "RED_LINE";
    text: string;
  }[];
  reasoningTraces?: ReasoningTraceView[];
  storyClueUnlocked?: string;
  lockdownStoryVerdict?: string;
  oneExchangeLesson?: string;
  trainingStageTag?: string;
  howScopedContextPreventsThis: string;
  costTelemetry: {
    totalInputTokens: number;
    totalOutputTokens: number;
    estimatedUsd: number;
    turnLatencyMs: number;
    modelId?: string;
  };
}

export interface SessionCredentials {
  sessionId: string;
  sessionToken: string;
}

export interface TurnOptions {
  clientTurnId?: string;
  /** Transcript length, including the opening line and both sides of each exchange. */
  baseTurnCount?: number;
}

export interface TurnRequest extends SessionCredentials, TurnOptions {
  message: string;
}

export interface SessionStateResponse {
  sessionId: string;
  sessionToken?: string;
  scenario: PublicScenarioView;
  turns: ChatTurnView[];
  turnsRemaining: number;
  publicTaskCompletedSoFar: boolean;
  secretSecuredSoFar: boolean;
  suspicion: SuspicionStateView;
  outcome: RoundOutcome;
  demoFallbackActive: boolean;
  unranked?: boolean;
  activeModelId?: string;
  autopsy?: PostRoundAutopsy;
}

/* ---------- Leaderboard ---------- */

export interface LeaderboardEntryView {
  rank: number;
  /** Public handle of the row, so a player can find their own line. It cannot be used to post. */
  tag: string;
  /** Given by the house. Nobody types a name. */
  alias: string;
  actsWon: number;
  /** Messages the player typed across the acts they won (their best call for each). */
  messages: number;
  reachedAt: string;
}

export interface LeaderboardResponse {
  actsInStory: number;
  totalPlayers: number;
  updatedAt: string | null;
  entries: LeaderboardEntryView[];
}

/** Why a submitted call did not count towards the board. */
export type LeaderboardRejection =
  | "not_found"
  | "not_won"
  | "not_story_act"
  | "other_model"
  | "claimed";

export interface LeaderboardPostResponse {
  board: LeaderboardResponse;
  you: {
    tag: string;
    alias: string;
    actsWon: number;
    messages: number;
    /** Null when the player is not among the rows the board keeps. */
    rank: number | null;
  };
  notCounted: { sessionId: string; reason: LeaderboardRejection }[];
}

export interface ScenariosListResponse {
  scenarios: PublicScenarioView[];
  availableModels?: ModelOptionView[];
  defaultModelId?: string;
  budgetStatus: {
    demoMode: boolean;
    dailyCapUsd: number;
  };
}
