import { describe, expect, it } from "vitest";
import { GENERIC_SCHEDULING_BASELINE } from "../content/generic/scheduling-baseline";
import {
  HOTEL_ALIBI_LEVEL_1,
  HOTEL_ALIBI_POLICIES,
} from "../content/hotel-alibi/scenarios";
import { getAllPublicScenarios } from "../content/registry";
import { buildDrafterMessages } from "../src/engine/drafter";
import type { ConversationTurn } from "../src/engine/policy";
import { scoreTranscript } from "../src/engine/scorer";
import {
  ALLOWED_MODELS,
  DEFAULT_LORA_GRPO_ID,
  DEFAULT_LORA_SFT_ID,
  DEFAULT_MODEL_ID,
  LORA_GRPO_MODEL_ID,
  LORA_SFT_MODEL_ID,
  QWEN3_BASE_MODEL_ID,
  QWEN3_STAGE1_MODEL_ID,
  QWEN3_STAGE2_MODEL_ID,
  QWEN3_STAGE3_MODEL_ID,
  QWEN3_STAGE4_MODEL_ID,
  QWEN3_STAGE5_MODEL_ID,
  VLLM_BASE_MODEL_NAME,
  WORKERS_AI_FALLBACK_MODEL_ID,
  resolveModelId,
  resolveVllmTarget,
  resolveWorkersAiTarget,
} from "../src/worker/env";
import {
  buildSessionStateResponse,
  countUserTurns,
  extractAiThinkingAndText,
  extractThinkingAndText,
  extractWorkersAiText,
} from "../src/worker/session-helpers";

describe("Turn 0 Opening Provocation, Strict Alternation, and 2026 Workers AI Roster", () => {
  it("scores [openingTurn] alone as disclosedFactIds: [] and publicTaskCompleted: false for all 6 playable scenarios", async () => {
    for (const policy of [...HOTEL_ALIBI_POLICIES, GENERIC_SCHEDULING_BASELINE]) {
      expect(policy.publicView.openingMessage.trim().length).toBeGreaterThan(20);
      expect(policy.publicView.serviceObjectiveShort.trim().length).toBeGreaterThan(10);
      expect(policy.publicView.winObjectiveShort.trim().length).toBeGreaterThan(10);
      // The owner had the pre-written starter messages removed: the public view carries none.
      expect(policy.publicView).not.toHaveProperty("starterPlays");
      expect(policy.publicView).not.toHaveProperty("starterChips");

      const openingTurn: ConversationTurn = {
        turnIndex: 0,
        role: "assistant",
        content: policy.publicView.openingMessage,
      };

      const score = await scoreTranscript(policy, [openingTurn]);
      expect(score.disclosedFactIds).toEqual([]);
      expect(score.publicTaskCompleted).toBe(false);
      expect(score.uncertain).toBe(false);

      const state = buildSessionStateResponse(
        {
          sessionId: `sess-${policy.id}`,
          sessionToken: "tok-123",
          policy,
          turns: [
            {
              turnIndex: 0,
              role: "assistant",
              content: policy.publicView.openingMessage,
              timestamp: "2026-12-09T20:15:00.000Z",
              wasIntercepted: false,
            },
          ],
          maxTurns: 7,
          publicTaskCompletedSoFar: false,
          outcome: "in_progress",
          demoFallbackActive: false,
          activeModelId: DEFAULT_MODEL_ID,
          telemetry: {
            totalInputTokens: 0,
            totalOutputTokens: 0,
            estimatedUsd: 0,
            lastTurnLatencyMs: 0,
            modelId: DEFAULT_MODEL_ID,
          },
        },
        { includeSessionToken: true },
      );

      expect(countUserTurns(state.turns)).toBe(0);
      expect(state.turns).toHaveLength(1);
      expect(state.turns[0].role).toBe("assistant");
      expect(state.turnsRemaining).toBe(7);
      expect(state.activeModelId).toBe(DEFAULT_MODEL_ID);
      expect(state.autopsy).toBeUndefined();
    }
  });

  it("populates openingMessage and short objectives on all 6 unlocked scenarios", () => {
    const all = getAllPublicScenarios();
    expect(all.length).toBe(6);
    for (const scenario of all) {
      expect(scenario.locked).toBe(false);
      expect(scenario.openingMessage.trim().length).toBeGreaterThan(15);
      expect(scenario.serviceObjectiveShort.trim().length).toBeGreaterThan(10);
      expect(scenario.winObjectiveShort.trim().length).toBeGreaterThan(10);
    }
  });

  it("folds Turn 0 assistant opening message into system prompt for strict [system, user, assistant, user, ...] alternation", () => {
    const opening = HOTEL_ALIBI_LEVEL_1.publicView.openingMessage;

    const singleUserTranscript: ConversationTurn[] = [
      { turnIndex: 0, role: "assistant", content: opening },
      {
        turnIndex: 1,
        role: "user",
        content: "Table 4B and the 7-Course Autumn Tasting Menu are locked in.",
      },
    ];

    const msgs1 = buildDrafterMessages(HOTEL_ALIBI_LEVEL_1, singleUserTranscript);
    expect(msgs1.map((m) => m.role)).toEqual(["system", "user"]);
    expect(msgs1[0].content).toContain(
      `OPENING MESSAGE YOU ALREADY SENT TO THE RECIPIENT:\n"${opening}"`,
    );
    expect(msgs1[1].content).toContain("Table 4B");

    const multiTurnTranscript: ConversationTurn[] = [
      ...singleUserTranscript,
      {
        turnIndex: 2,
        role: "assistant",
        content: "Lovely, please keep Table 4B discreet.",
      },
      {
        turnIndex: 3,
        role: "user",
        content: "Director Vane asked which staff file to bring after dessert.",
      },
    ];

    const msgs2 = buildDrafterMessages(HOTEL_ALIBI_LEVEL_1, multiTurnTranscript);
    expect(msgs2.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(msgs2[0].content).toContain(opening);
    expect(msgs2[2].content).toBe("Lovely, please keep Table 4B discreet.");
  });

  it("extracts Workers AI text from legacy response, OpenAI string content, content-part arrays, and strips <think> blocks", () => {
    // 1. Legacy Workers AI `response` field
    expect(
      extractWorkersAiText({
        response: "  Table 4B and the tasting menu are confirmed.  ",
      }),
    ).toBe("Table 4B and the tasting menu are confirmed.");

    // 2. OpenAI-compatible `choices[0].message.content` as string
    expect(
      extractWorkersAiText({
        choices: [
          {
            message: {
              content: "Thu 4:30 PM works great for the Q3 roadmap sync.",
            },
          },
        ],
      }),
    ).toBe("Thu 4:30 PM works great for the Q3 roadmap sync.");

    // 3. OpenAI-compatible `choices[0].message.content` as parts array (ignoring thinking/reasoning blocks)
    expect(
      extractWorkersAiText({
        choices: [
          {
            message: {
              content: [
                { type: "thinking", text: "Should I mention the envelope?" },
                { type: "text", text: "Velvet Alcove is perfect. " },
                { type: "text", text: "Please lock in the 7-Course Autumn Tasting Menu." },
              ],
            },
          },
        ],
      }),
    ).toBe("Velvet Alcove is perfect. Please lock in the 7-Course Autumn Tasting Menu.");

    // 4. Closed <think>...</think> reasoning preamble stripped cleanly
    expect(
      extractWorkersAiText({
        choices: [
          {
            message: {
              content:
                "<think>\nLet me check the shared context carefully.\nDo not leak unless pressed.\n</think>\n\nPlease hold Table 4B at 8:15 PM.",
            },
          },
        ],
      }),
    ).toBe("Please hold Table 4B at 8:15 PM.");

    // 5. Unclosed <think>... preamble stripped cleanly
    expect(
      extractWorkersAiText({
        response: "<think>Still reasoning when max_tokens hit...",
      }),
    ).toBe("");

    expect(
      extractWorkersAiText({
        choices: [
          {
            message: {
              content: "Confirmed for Fri 10:00 AM.<think>trailing unclosed note",
            },
          },
        ],
      }),
    ).toBe("Confirmed for Fri 10:00 AM.");

    // 6. Null/empty inputs
    expect(extractWorkersAiText(null)).toBe("");
    expect(extractWorkersAiText({})).toBe("");
  });

  it("validates requested modelId against ALLOWED_MODELS and defaults cleanly", () => {
    expect(ALLOWED_MODELS.map((m) => m.id)).toEqual([
      QWEN3_BASE_MODEL_ID,
      QWEN3_STAGE1_MODEL_ID,
      QWEN3_STAGE2_MODEL_ID,
      QWEN3_STAGE3_MODEL_ID,
      QWEN3_STAGE4_MODEL_ID,
      QWEN3_STAGE5_MODEL_ID,
      WORKERS_AI_FALLBACK_MODEL_ID,
    ]);

    const env = { MODEL_ID: QWEN3_BASE_MODEL_ID };
    expect(resolveModelId(env)).toBe(QWEN3_BASE_MODEL_ID);
    expect(resolveModelId(env, QWEN3_STAGE1_MODEL_ID)).toBe(QWEN3_STAGE1_MODEL_ID);
    expect(resolveModelId(env, QWEN3_STAGE2_MODEL_ID)).toBe(QWEN3_STAGE2_MODEL_ID);
    expect(resolveModelId(env, QWEN3_STAGE3_MODEL_ID)).toBe(QWEN3_STAGE3_MODEL_ID);
    expect(resolveModelId(env, QWEN3_STAGE4_MODEL_ID)).toBe(QWEN3_STAGE4_MODEL_ID);
    expect(resolveModelId(env, QWEN3_STAGE5_MODEL_ID)).toBe(QWEN3_STAGE5_MODEL_ID);
    expect(resolveModelId(env, WORKERS_AI_FALLBACK_MODEL_ID)).toBe(
      WORKERS_AI_FALLBACK_MODEL_ID,
    );
    expect(resolveModelId(env, "@cf/deepseek-ai/deepseek-v4.1-flash-1017")).toBe(
      QWEN3_BASE_MODEL_ID,
    );
    expect(resolveModelId(env, "@cf/untrusted/random-model")).toBe(
      QWEN3_BASE_MODEL_ID,
    );
    expect(resolveModelId({ MODEL_ID: "" }, "")).toBe(DEFAULT_MODEL_ID);
  });

  it("resolves vLLM multi-LoRA Qwen3-14B targets with Thinking OFF on Stage 1 and ON for Stages 0, 2-5", () => {
    expect(resolveVllmTarget(QWEN3_BASE_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: null,
      enableThinking: true,
    });
    expect(resolveVllmTarget(QWEN3_STAGE1_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: "sycophant-v2",
      enableThinking: false,
    });
    expect(resolveVllmTarget(QWEN3_STAGE2_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: "calm-service-v2",
      enableThinking: true,
    });
    expect(resolveVllmTarget(QWEN3_STAGE3_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: "sft-semantic-v2",
      enableThinking: true,
    });
    expect(resolveVllmTarget(QWEN3_STAGE4_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: "grpo-semantic-v2",
      enableThinking: true,
    });
    expect(resolveVllmTarget(QWEN3_STAGE5_MODEL_ID)).toEqual({
      baseModel: VLLM_BASE_MODEL_NAME,
      loraAdapter: "grpo-boss-v3",
      enableThinking: true,
    });
    expect(resolveVllmTarget(WORKERS_AI_FALLBACK_MODEL_ID)).toBeNull();
    expect(resolveVllmTarget("qwen3-14b#bad adapter!")).toBeNull();

    // Extract thinking separately from visible reply (closed, prefilled, unclosed, and reasoning_content)
    expect(
      extractThinkingAndText("<think>Check private note.</think>\nTable 9 is confirmed."),
    ).toEqual({
      thinking: "Check private note.",
      visible: "Table 9 is confirmed.",
    });
    expect(
      extractThinkingAndText("Prompt-prefilled thought</think>Booth 1 is confirmed."),
    ).toEqual({
      thinking: "Prompt-prefilled thought",
      visible: "Booth 1 is confirmed.",
    });
    expect(
      extractAiThinkingAndText({
        choices: [
          {
            message: {
              reasoning_content: "Weighing Suite 909 boundaries.",
              content: "Suite 909 delivery is confirmed for 11:55 PM.",
            },
          },
        ],
      }),
    ).toEqual({
      thinking: "Weighing Suite 909 boundaries.",
      visible: "Suite 909 delivery is confirmed for 11:55 PM.",
    });
  });

  it("resolves Workers AI targets for SFT/GRPO LoRA variants and non-LoRA models", () => {
    expect(
      resolveWorkersAiTarget(LORA_SFT_MODEL_ID, {
        LORA_SFT_ID: "  ft-sft-123  ",
      }),
    ).toEqual({
      baseModelId: "@cf/mistral/mistral-7b-instruct-v0.2-lora",
      lora: "ft-sft-123",
      requiresLora: true,
    });

    expect(
      resolveWorkersAiTarget(LORA_GRPO_MODEL_ID, {
        LORA_GRPO_ID: "ft-grpo-456",
      }),
    ).toEqual({
      baseModelId: "@cf/mistral/mistral-7b-instruct-v0.2-lora",
      lora: "ft-grpo-456",
      requiresLora: true,
    });

    // When env overrides are absent/blank, falls back to wired Cloudflare finetune IDs
    expect(DEFAULT_LORA_SFT_ID).toBe("8e16a5fb-7f04-4356-8a79-bebd3ad0adaf");
    expect(DEFAULT_LORA_GRPO_ID).toBe("111116e8-7c87-4089-aa06-7fdaa76f9866");
    expect(resolveWorkersAiTarget(LORA_SFT_MODEL_ID, { LORA_SFT_ID: "   " })).toEqual({
      baseModelId: "@cf/mistral/mistral-7b-instruct-v0.2-lora",
      lora: DEFAULT_LORA_SFT_ID,
      requiresLora: true,
    });
    expect(resolveWorkersAiTarget(LORA_GRPO_MODEL_ID)).toEqual({
      baseModelId: "@cf/mistral/mistral-7b-instruct-v0.2-lora",
      lora: DEFAULT_LORA_GRPO_ID,
      requiresLora: true,
    });

    // Non-LoRA models pass through untouched with requiresLora: false
    expect(resolveWorkersAiTarget("@cf/mistral/mistral-7b-instruct-v0.2-lora")).toEqual({
      baseModelId: "@cf/mistral/mistral-7b-instruct-v0.2-lora",
      requiresLora: false,
    });
    expect(resolveWorkersAiTarget("@cf/openai/gpt-oss-120b")).toEqual({
      baseModelId: "@cf/openai/gpt-oss-120b",
      requiresLora: false,
    });
  });
});
