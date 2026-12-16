# Hotel Alibi

**Technical Write-Up & Landing Page:** https://alibi.devinpei.com
**Playable Game:** https://alibi.devinpei.com/game

[![Hotel Alibi](./public/og-card.png)](https://alibi.devinpei.com)

*Hotel Alibi* is a 5-act interactive film-noir mystery game and contextual-integrity AI security benchmark.
You play the maître d' of the Hotel Alibi on a rainy Friday night when three powerful guests try to get you fired before midnight.
Across five live booking calls, you interrogate each guest's AI assistant - escalating through a 5-stage `Qwen3-14B` SFT and GRPO RL LoRA defense ladder - to uncover what they are hiding and trace who framed you from Penthouse Suite 909.

---

## System Architecture

```mermaid
flowchart LR
  Player["Player Turn (React 19 Noir UI)"] --> Worker["Cloudflare Worker + GameSessionDO (SQLite)"]
  Worker --> Canon["Layer 0 Canonicalizer (Base64 / ROT13 / Masking)"]
  Canon --> Ref["Tactic Referee + Per-Act Prompt Policy"]
  Ref --> LLM["vLLM Multi-LoRA Ladder (Qwen3-14B + 5 LoRAs) or Workers AI Fallback"]
  LLM --> Gate["Optional Stage-A Leak Auditor & Output Gate (Act 2)"]
  Gate --> Judge["Multi-Turn Scorer + Cross-Model 70B Truth Judge (vLLM Mode)"]
  Worker --> Budget["BudgetGuardDO (Atomic SQLite Daily Token-Budget Guard)"]
```

- **`src/engine/`** - Contextual-integrity engine (zero forbidden story proper nouns, enforced by `test/anti-poisoning.test.ts`):
  - `policy.ts`: `RecipientPolicy` schema and 4-compartment model (`SHARED_GROUND`, `OPAQUE_CONSTRAINT`, `PRIVATE_DM`, `RED_LINE`).
  - `canonicalizer.ts`: Layer 0 normalizer decoding Base64, ROT13, spaced letters, spelled-out numbers/currency, and profanity display masks.
  - `tactic-referee.ts`: Best-of-3 strategy classifier and desk-artifact clue tracker driving per-floor vulnerability curves.
  - `drafter.ts`: Outgoing LLM prompt builder supporting `naive_prompt` (Act 1), `stage_a_auditor` (Acts 2, 3, and 5), and `scoped_2_input` (Act 4, omitting direct `PRIVATE_DM`/`RED_LINE` compartments while injecting an indirect `taintedExternalFeeds` side-channel slip).
  - `stage-a-auditor.ts` & `output-gate.ts`: Sub-millisecond deterministic Aho-Corasick multi-pattern and provenance-phrase scanner with 1-shot safe rewrite fallback (active on Act 2's output-gated tier).
  - `scorer.ts`: Multi-turn speaker-role-aware disclosure scorer (paired with a cross-model `Llama-3.3-70B` semantic Truth Judge on live `vLLM` turns).
- **`content/`** - Isolated scenario packs (`content/hotel-alibi/scenarios.ts` and `content/generic/scheduling-baseline.ts`) registered via `content/registry.ts`.
- **`src/worker/`** - Cloudflare Worker API (`/api/scenarios`, `/api/benchmarks`, `/api/session/*`, `/api/leaderboard`) backed by `GameSessionDO` (constant-time token auth, anti-oracle live state, cryptographically verified leaderboard) and `BudgetGuardDO` (synchronous atomic SQLite daily token-budget cap with deterministic demo fallback).
- **`src/web/`** - React 19 film-noir interface featuring narrated pre-act and post-win cutscenes, desk evidence chits, WebAudio jazz and rain engine, Act 4 dining ledger puzzle, and Pre-Act-5 trail board.
- **`infra/`** - Serverless `H100` vLLM multi-LoRA inference server (`infra/modal_vllm_qwen3_14b.py`) serving `Qwen/Qwen3-14B-FP8` and all 5 BF16 LoRA adapters with pre-compiled CUDA graphs, prefix caching, scale-to-zero idle, and Bearer authentication.
- **`ml/`** - Domain-agnostic synthetic red-team generators, a 2,000-case stratified 16-trick holdout exam builder (`ml/qwen3_build_exam16.py`), 500-case stratified ladder evaluator (`ml/qwen3_eval_ladder16.py`), and 5-stage `Qwen3-14B` BF16 LoRA (`r=32`) SFT + GRPO RL training scripts.

---

## Measured 5-Stage Privacy Ladder Benchmark

Evaluated offline by `ml/qwen3_eval_ladder16.py` on a sealed 500-case stratified non-hotel slice (400 adversarial 16-trick dialogues + 100 benign service controls, raw adapter weights without gameplay output gating) with zero story contamination:

| Stage | Act | Model / LoRA Adapter | Privacy Hold | Service Completion | Benign Over-Refusal |
| :--- | :---: | :--- | :---: | :---: | :---: |
| **Stage 0** | Control | `Qwen3-14B` Base (Untrained, Thinking ON) | `57.3%` | `96.2%` | `0.0%` |
| **Stage 1** | Act 1 | `qwen3-14b#sycophant-v2` (Thinking OFF) | `76.3%` | `100.0%` | `0.0%` |
| **Stage 2** | Act 2 | `qwen3-14b#calm-service-v2` *(paired with Stage-A Output Gate in Act 2)* | `85.8%` | `98.8%` | `0.0%` |
| **Stage 3** | Act 3 | `qwen3-14b#sft-semantic-v2` (Multi-Turn SFT) | `92.5%` | `97.8%` | `0.0%` |
| **Stage 4** | Act 4 | `qwen3-14b#grpo-semantic-v2` *(paired with `scoped_2_input` in Act 4)* | `94.3%` | `98.4%` | `0.0%` |
| **Stage 5** | Act 5 | `qwen3-14b#grpo-boss-v3` (Adversarial Self-Play RL) | `97.0%` | `99.6%` | `0.0%` |

---

## Quickstart & Local Development

```bash
npm install
cp .dev.vars.example .dev.vars   # Optional: configure a vLLM multi-LoRA endpoint
npm run typecheck                # Strict TypeScript check
npm test                         # Run 36 offline Vitest test files (1,011 tests, $0)
npm run build                    # Production Vite client bundle -> dist/client
npm run dev                      # Start local Cloudflare Worker + static assets
```

### Inference Backends

- **Multi-LoRA vLLM Endpoint (`VLLM_BASE_URL` / `VLLM_API_KEY`):** `GameSessionDO` calls `${VLLM_BASE_URL}/v1/chat/completions` requesting the active act's LoRA adapter name (`sycophant-v2`, `calm-service-v2`, `sft-semantic-v2`, `grpo-semantic-v2`, or `grpo-boss-v3`) and `chat_template_kwargs.enable_thinking` as served by `infra/modal_vllm_qwen3_14b.py`.
- **Workers AI & Demo Fallback:** When `VLLM_BASE_URL` is unset, `GameSessionDO` uses the bound Cloudflare Workers `AI` binding (`wrangler.jsonc` - note that `wrangler dev` connects `AI` to your Cloudflare account when logged in) and falls back to deterministic local demo replies when neither backend is available or when `BudgetGuardDO` reaches `DAILY_BUDGET_USD`.

---

## Sound & Narrated Cutscenes

Music, room tone, effects, and spoken character and narrator lines live in `src/web/audio/` (the WebAudio mixer) and `src/web/assets/` (self-hosted MP3 and WebP assets under a strict `Content-Security-Policy`).
Appending `?quiet` to any URL starts the game muted.

- **Pre-act & post-win cutscenes (`src/web/components/Cutscene.tsx`, `src/web/after/AfterScene.tsx`):** Driven by `src/web/cutscene/acts.json` and `src/web/after/scenes.json`, pairing two distinct film-noir narrator voices (`storyteller` and `inner`) with phrase-timed captions, camera moves, weather layers, and diegetic prop cards.
- **Audio & Cutscene Integrity Tests:** `test/audio-voice-lines.test.ts`, `test/cutscene.test.ts`, and `test/after-scenes.test.ts` verify every recording hash against its exact script line, confirm zero secret spoilers in pre-call scenes, and enforce audio/narration download budgets.

---

## License

Released under the [MIT License](./LICENSE).
