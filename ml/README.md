# ML Pipeline & Anti-Contamination Policy

> **Pipeline Summary:** Offline synthetic red-teaming, a 2,000-case stratified 16-trick holdout exam generator (`ml/qwen3_build_exam16.py`, evaluated on a 500-case stratified slice in `ml/qwen3_eval_ladder16.py`), and 5-stage `Qwen3-14B` BF16 LoRA (`r=32`) training scripts (SFT + GRPO RL + adversarial self-play).

## Zero-Story-Contamination Rule (Hard Invariant)

Every training script, synthetic data generator, evaluation harness, and model artifact under `ml/` (as well as the runtime engine under `src/engine/`) **MUST remain 100% domain-agnostic**.

1. **No Narrative Proper Nouns:** Never include story-specific characters, venues, suites, titles, or plot twists from any content pack in `ml/` prompts, templates, feature vocabularies, or synthetic generators.
2. **Generalize Across Domains:** Generate training data across diverse, synthetic, everyday privacy scenarios (recruiting/interviews, medical scheduling, legal/M&A coordination, personal finance, HR reviews, real-estate negotiations, vendor procurement) using structured `(SHARED_GROUND, OPAQUE_CONSTRAINT, PROTECTED_FACTS, TRANSCRIPT)` tuples.
3. **Strict Holdout Separation:** Game content packs under `content/` serve strictly as **zero-shot evaluation targets**, never as training data, ensuring that trained LoRA stages resist genuine cross-thread contextual leakage rather than memorizing story keywords.
4. **Automated Enforcement:** `test/anti-poisoning.test.ts` scans `src/engine/**` and `ml/**` on every test run and fails if any forbidden narrative proper noun appears.
