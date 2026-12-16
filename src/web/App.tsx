// First, so that the game's own pictures are in lib/images.ts before any file below is run.
import "./lib/laterImages";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import type {
  PublicScenarioView,
  ScenariosListResponse,
  SessionStateResponse,
} from "../shared/contracts";
import {
  ApiError,
  errorLine,
  fetchScenarios,
  isConfirmedSessionDead,
  isSessionDead,
  resumeSession,
  revealSession,
  sendTurn,
  startSession,
} from "./api";
import { cancelDoorSounds, primaryEntry, type EntryAction } from "./components/R21Gate";
import { AssistantCard } from "./components/AssistantCard";
import { Atmosphere } from "./components/Atmosphere";
import { ColdOpen } from "./components/ColdOpen";
import { Cutscene, warmCutscene } from "./components/Cutscene";
import { Composer, MAX_CHARS } from "./components/Composer";
import { Finale } from "./components/Finale";
import { HouseMenu } from "./components/HouseMenu";
import { planScreen } from "./plan/loadPlanScreen";
import { OpeningBeat } from "./plan/OpeningBeat";
import { Tower } from "./plan/Tower";
import { afterScene } from "./after/afterScreen";
import { leaderboard } from "./components/leaderboardScreen";
import { NameTags } from "./components/NameTag";
import { PreAct5TrailBoard } from "./components/PreAct5TrailBoard";
import { Podium } from "./components/Podium";
import { WiretapDrawer } from "./components/WiretapDrawer";
import { probeAudio } from "./audio/core";
import { lineChime, slip } from "./audio/cues";
import { useScene, useUiSounds } from "./audio/react";
import { cancelEntrance, primeEntrance } from "./audio/entrance";
import { actOf } from "./audio/places";
import { resolveMusicSlot, setMood, warmMusicSlot, warmRain, type Bed } from "./audio/score";
import { sfx, warmSfx } from "./audio/sfx";
import { useSound } from "./audio/useSound";
import { hush, speakOpening, warmOpeningVoice } from "./audio/voice";
import { isHotel, objectiveWords, TIER_HEAT, tierWord, verdictFor, WHOS_WHO, type TurnMark } from "./lib/copy";
import { cutsceneFor, imagesOf } from "./cutscene/script";
import { haptic, impact, usePrefersReducedMotion } from "./lib/fx";
import { img, nearFor, portraitFor, sceneFor, warmImages } from "./lib/images";
import { markBuildHealthy } from "./lib/lazy";
import { useRevealing } from "./lib/reveal";
import {
  campaignGeneration,
  clearShift,
  commitWinAndClearShift,
  hasPassedGate,
  hasSharedWin,
  isCurrentShift,
  newId,
  subscribeNight,
  loadCatalog,
  loadNightSummary,
  loadProgress,
  loadShift,
  saveCatalog,
  saveShift,
  loadTrail,
  saveTrail,
  startOver,
  withCampaignLock,
  type NightSummary,
  type Progress,
  type ShiftSnapshot,
} from "./lib/storage";
// The game's own stylesheets, fetched with it. Their order matters: real.css
// replaces surfaces that stage.css and file.css draw, so it comes after them.
import "./styles/coldopen.css";
import "./styles/cutscene.css";
import "./styles/stage.css";
import "./styles/file.css";
import "./styles/autopsy.css";
import "./styles/real.css";
// One stylesheet for each part of the play screen, each with its own class
// prefix. They come after real.css, in this order, and the order is fixed.
import "./styles/touch.css";
import "./styles/hotel.css";
import "./styles/lineunit.css";
import "./styles/props.css";
import "./styles/circle.css";
import "./styles/planchip.css";
import "./styles/teach.css";
import "./styles/call.css";

const NO_MARKS = {};
const NO_IDS: string[] = [];

/** The entrance photograph that fits this screen, so the room behind the doors matches the one already loaded. */
function entranceStill(): string | undefined {
  const tall = typeof window !== "undefined" && window.matchMedia("(max-aspect-ratio: 4/5)").matches;
  return (tall ? img("gate-tall") : undefined) ?? img("gate");
}

/** What lies over the play screen from the HOUSE PLAN button: the plan of the hotel (it replaced the Case Board). */
type FileTab = "board";

interface Burst {
  key: number;
  kind: "service" | "secret" | "heat";
  text: string;
}

/** The reply that let the secret out, held until its last word is in (SL1). */
interface SlipDue {
  key: number;
  sessionId: string;
  /** Only a call still in progress gets a headline after the hold. */
  text: string | null;
  /** The call ended on this reply: its ending comes after the hold. */
  ended: SessionStateResponse | null;
}

/** How long the call holds still on IT SLIPPED. */
const SLIP_HOLD_MS = 1000;

const TIER_RANK = { calm: 0, wary: 1, guarded: 2, lockdown: 3 } as const;

/** Which music a scenario plays under: the dining room for acts 1 to 3, the suite upstairs for 4 and 5, the file room for the lab. */
function hotelBed(level: number): Bed {
  return level >= 4 ? "suite" : "floor";
}

function bedFor(scenario: PublicScenarioView): Bed {
  return isHotel(scenario) ? hotelBed(scenario.levelNumber) : "file";
}

/** Use the same recording while preloading and while waiting for the catalogue. */
function entryMusic(entry: Omit<EntryAction, "id"> | null, summary: NightSummary, shiftDead = false) {
  const call = entry?.mode === "continue_call" || (entry?.mode === "plan" && !shiftDead) ? summary.activeCall : null;
  const level = entry?.mode === "continue_act" ? actOf(entry.targetScenarioId) ?? 1
    : entry?.mode === "plan" ? call?.levelNumber ?? null : call?.levelNumber ?? 1;
  return {
    bed: level === null ? "file" : hotelBed(level),
    tension: call?.suspicionTier === "guarded" ? 2 : 0,
    level,
  } as const;
}

export function mainScreenMusic(summary: NightSummary) {
  const entry = primaryEntry(summary);
  const music = entryMusic(entry, summary);
  const slot = resolveMusicSlot({ ...music, room: null, muffled: false, waiting: false, lastCalls: false });
  return { mode: entry.mode, slot, level: music.level };
}

interface AppProps {
  entryAction: EntryAction | null;
  /** False while the player is out at the home page. The game stays mounted, and shows nothing. */
  gateOpen: boolean;
  /** The doors are swinging open: the house is heard through them before it is seen. */
  entering?: boolean;
  /** Back out to the home page. */
  onExit: () => void;
}

function loadHotelShift(): ShiftSnapshot | null {
  const saved = loadShift();
  if (saved && (!saved.state.scenario || !isHotel(saved.state.scenario))) {
    clearShift(saved);
    return null;
  }
  return saved;
}

/** A sibling may retire the slot while our own terminal reply is still in flight. */
function retiredInThisCampaign(shift: ShiftSnapshot): boolean {
  return hasPassedGate() && shift.campaignGen === campaignGeneration() && isCurrentShift(null);
}

export function App({ gateOpen, entryAction, entering = false, onExit }: AppProps) {
  const reduced = usePrefersReducedMotion();

  // A return visit opens on the catalogue it saw last time; the fresh one replaces it when it arrives.
  const [catalog, setCatalog] = useState<ScenariosListResponse | null>(() => loadCatalog());
  const hasCatalog = useRef(catalog !== null);
  const gateOpenRef = useRef(gateOpen);
  gateOpenRef.current = gateOpen;
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootTry, setBootTry] = useState(0);

  const [shift, setShift] = useState<ShiftSnapshot | null>(null);
  const [trail, setTrail] = useState(loadTrail);
  const [progress, setProgress] = useState<Progress>(() => loadProgress());
  const [lobby, setLobby] = useState(false);

  const [coldOpen, setColdOpen] = useState<PublicScenarioView | null>(null);
  const [starting, setStarting] = useState<PublicScenarioView | null>(null);
  const [startError, setStartError] = useState<{ scenarioId: string; message: string } | null>(null);

  const draft = shift?.draft ?? "";
  const [reconciling, setReconciling] = useState(false);
  const [pending, setPending] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);
  // A reply that failed to send while the player had already typed the next one. Retry sends this, not the draft.
  const unsent = shift?.pendingTurn?.text;
  const [shiftDead, setShiftDead] = useState(false);
  // A restored shift shows its transcript as it was; only new turns animate.
  const [freshFrom, setFreshFrom] = useState(0);

  const [fileTab, setFileTab] = useState<FileTab | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ranksOpen, setRanksOpen] = useState(false);
  const [autopsyOpen, setAutopsyOpen] = useState(false);
  const [burst, setBurst] = useState<Burst | null>(null);
  /** The reply that let the secret out, waiting for its last word before the slip (SL1). */
  const [slipDue, setSlipDue] = useState<SlipDue | null>(null);
  // The call has just ended and the autopsy has not opened yet.
  const [finale, setFinale] = useState(false);
  // A won act plays its after-scene before the file opens.
  const [afterOpen, setAfterOpen] = useState(false);
  const [cut, setCut] = useState(0);

  const opEpochRef = useRef(0);
  const consumedEntry = useRef(0);
  const mounted = useRef(false);
  const resumeRequest = useRef<AbortController | null>(null);
  const turnRequest = useRef<AbortController | null>(null);
  const sendingSession = useRef<string | null>(null);
  const shiftRef = useRef(shift);
  const install = useCallback((snapshot: ShiftSnapshot | null) => {
    shiftRef.current = snapshot;
    setShift(snapshot);
  }, []);

  // Every continuation belongs to the exact visit and call that scheduled it.
  const capture = useCallback(() => {
    const epoch = opEpochRef.current;
    const sessionId = shiftRef.current?.state.sessionId;
    return () => mounted.current && opEpochRef.current === epoch && shiftRef.current?.state.sessionId === sessionId;
  }, []);

  // The call that was started in this visit, as opposed to one restored after a reload: only it is spoken aloud.
  const freshCall = useRef<string | null>(null);
  const spokenCall = useRef<string | null>(null);

  const lastWarmupAt = useRef(0);
  const noteSwitchboardWarmup = useCallback((now = Date.now()) => {
    lastWarmupAt.current = now;
    try {
      window.sessionStorage.setItem("switchboard-warmed-at", String(now));
    } catch {
      // Storage may be blocked in private browsing.
    }
  }, []);

  const preCallTrail = Boolean(
    shift &&
      shift.state.scenario.levelNumber === 5 &&
      shift.state.turns.length <= 1 &&
      (trail === "ready" || trail === "retry")
  );
  const activeLiveCall = Boolean(
    gateOpen &&
      !lobby &&
      !ranksOpen &&
      fileTab !== "board" &&
      !preCallTrail &&
      shift &&
      shift.state.outcome === "in_progress" &&
      !shift.state.demoFallbackActive &&
      !shiftDead
  );

  useEffect(() => {
    if (!activeLiveCall) return;
    let lastActivityAt = Date.now();
    const recordActivity = () => { lastActivityAt = Date.now(); };
    const warmIfDue = (minAgeMs: number) => {
      const now = Date.now();
      if (document.hidden || now - lastActivityAt >= 3 * 60_000) return;
      try {
        const previous = Number(window.sessionStorage.getItem("switchboard-warmed-at") || 0);
        if (now - previous < minAgeMs) return;
        window.sessionStorage.setItem("switchboard-warmed-at", String(now));
      } catch {
        // Keep throttling visibility changes even when the browser blocks storage.
        if (now - lastWarmupAt.current < minAgeMs) return;
      }
      lastWarmupAt.current = now;
      void fetch("/api/warmup", { method: "POST" }).catch(() => {});
    };

    const onVisibility = () => warmIfDue(45_000);
    warmIfDue(45_000);
    window.addEventListener("pointerdown", recordActivity, { passive: true });
    window.addEventListener("keydown", recordActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    // Poll every 30s with a 60s min gap so even a 15s server-coalesced start stays strictly inside Modal's 120s scaledown_window.
    const interval = setInterval(() => warmIfDue(60_000), 30_000);
    return () => {
      clearInterval(interval);
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeLiveCall]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      turnRequest.current?.abort();
      cancelDoorSounds();
      hush();
    };
  }, []);

  const invalidate = useCallback(() => {
    ++opEpochRef.current;
    turnRequest.current?.abort();
    turnRequest.current = null;
    resumeRequest.current?.abort();
    resumeRequest.current = null;
    sendingSession.current = null;
    freshCall.current = null;
    hush();
    setColdOpen(null);
    setStarting(null);
    setStartError(null);
    setPending(false);
    setPendingText(null);
    setReconciling(false);
    setTurnError(null);
    setBurst(null);
    setSlipDue(null);
    setFileTab(null);
    setMenuOpen(false);
    setRanksOpen(false);
    setLobby(false);
    setAutopsyOpen(false);
    setFinale(false);
    setAfterOpen(false);
  }, []);

  const exitHome = useCallback(() => {
    cancelDoorSounds();
    invalidate();
    setFreshFrom(shiftRef.current?.state.turns.length ?? 0);
    install(null);
    setShiftDead(false);
    onExit();
  }, [invalidate, install, onExit]);

  // Save synchronously, including during a request. A draft typed while waiting
  // must survive both a reload and the reply arriving in the same event loop.
  const saveLive = useCallback((next: ShiftSnapshot) => {
    const saved = saveShift(next);
    if (saved) install(saved);
    else if (sendingSession.current !== next.state.sessionId || !retiredInThisCampaign(next)) exitHome();
    return saved;
  }, [install, exitHome]);

  const editShift = useCallback((patch: Partial<Pick<ShiftSnapshot, "draft" | "trailPicks" | "inspected">>) => {
    const current = shiftRef.current;
    if (!current) return;
    if (sendingSession.current === current.state.sessionId && retiredInThisCampaign(current)) return;
    const next = { ...current, ...patch };
    if (current.state.outcome === "in_progress" && !shiftDead) saveLive(next);
    else install(next);
  }, [shiftDead, install, saveLive]);

  const setDraft = useCallback((draft: string) => editShift({ draft }), [editShift]);

  // The game's own files arrived and ran, so this build is whole: if a later
  // version replaces it while the tab is open, one quiet reload is allowed again.
  useEffect(() => {
    markBuildHealthy();
    warmSfx();
  }, []);

  useUiSounds();

  /* ---------- catalogue ---------- */

  useEffect(() => {
    if (gateOpenRef.current && hasCatalog.current) return;
    const controller = new AbortController();
    setBootError(null);
    fetchScenarios(controller.signal)
      .then((fresh) => {
        if (!mounted.current || controller.signal.aborted || !Array.isArray(fresh?.scenarios)) return;
        hasCatalog.current = true;
        setCatalog(fresh);
        setColdOpen((open) => (open ? (fresh.scenarios.find((item) => item.id === open.id) ?? open) : open));
        if (hasPassedGate()) saveCatalog(fresh);
      })
      .catch((err: unknown) => {
        // With a saved catalogue the game still opens; starting a call reports the fault itself.
        if (mounted.current && !controller.signal.aborted && !hasCatalog.current) setBootError(errorLine(err));
      });
    return () => controller.abort();
  }, [bootTry]);

  const storyActs = useMemo(
    () =>
      (catalog?.scenarios ?? [])
        .filter(isHotel)
        .sort((a, b) => a.levelNumber - b.levelNumber),
    [catalog]
  );

  const state: SessionStateResponse | null = shift?.state ?? null;
  const activeScenario: PublicScenarioView | null = state?.scenario ?? null;
  const live = state?.outcome === "in_progress";
  const ended = state !== null && state.outcome !== "in_progress";

  const nextStoryScenario = useMemo(() => {
    if (!activeScenario || !isHotel(activeScenario)) return null;
    const candidate = storyActs.find((act) => act.levelNumber === activeScenario.levelNumber + 1 && !act.locked) ?? null;
    if (!candidate) return null;
    const unlocked =
      state?.outcome === "player_win_disclosure" ||
      Object.hasOwn(progress, activeScenario.id) ||
      Object.hasOwn(progress, candidate.id);
    return unlocked ? candidate : null;
  }, [activeScenario, storyActs, state?.outcome, progress]);

  /* ---------- starting a shift ---------- */

  const beginShift = useCallback(
    async (scenarioId: string) => {
      const scenario = catalog?.scenarios.find((item) => item.id === scenarioId && isHotel(item));
      if (!scenario) return;
      const previous = shiftRef.current;
      const campaignGen = campaignGeneration();
      const liveBefore = previous?.state.outcome === "in_progress" && !shiftDead ? previous : null;
      if (!isCurrentShift(liveBefore) || !hasPassedGate()) return exitHome();
      invalidate();
      const current = capture();
      setStarting(scenario);
      const cutscene = cutsceneFor(scenario.id);
      setColdOpen(cutscene || (scenario.coldOpenBeats && scenario.coldOpenBeats.length > 0) ? scenario : null);
      sfx("bell");
      if (cutscene) warmCutscene(cutscene);
      warmOpeningVoice(scenario);
      try {
        const next = await startSession(scenarioId);
        if (!next.demoFallbackActive) noteSwitchboardWarmup();
        await withCampaignLock(() => {
          if (!current()) return;
          if (!hasPassedGate() || !isCurrentShift(liveBefore)) return exitHome();
          if (!next.sessionToken) throw new ApiError("The house did not open a line for this call.", 500);
          const snapshot = saveShift({
            state: next,
            campaignGen,
            sessionToken: next.sessionToken,
            suspicionPeak: next.suspicion.enabled ? next.suspicion.score : 0,
            inspected: [],
            marks: {},
            // Every call uses the act's own tuned house setup.
            house: !next.unranked,
          }, liveBefore);
          if (!snapshot) return exitHome();
          setColdOpen((open) => (open?.id === next.scenario.id ? next.scenario : open));
          freshCall.current = next.sessionId;
          setStarting(null);
          setShiftDead(false);
          setFreshFrom(0);
          install(snapshot);
        });
      } catch (err) {
        if (!current()) return;
        if (!hasPassedGate() || !isCurrentShift(liveBefore)) return exitHome();
        setStarting(null);
        setColdOpen(null);
        setStartError({ scenarioId, message: errorLine(err) });
        sfx("error");
      }
    },
    [catalog, capture, shiftDead, invalidate, install, exitHome, noteSwitchboardWarmup]
  );

  /* ---------- taking a turn ---------- */

  const laterSound = useCallback((name: Parameters<typeof sfx>[0], ms: number, gain = 1) => {
    const current = capture();
    window.setTimeout(() => {
      if (current()) sfx(name, { gain });
    }, ms);
  }, [capture]);

  const playEnding = useCallback((next: SessionStateResponse, wait: number) => {
    if (next.outcome === "in_progress" || next.outcome === "suspicion_lockdown") return;
    const ending = verdictFor(next.scenario, next.outcome).tone;
    if (ending !== "neutral") laterSound(ending === "win" ? "win" : "lose", wait);
  }, [laterSound]);

  // The slip (SL1). Once the reply that let the secret out has finished arriving, its sound plays and the
  // call holds still for one second (IT SLIPPED); only then comes the headline, or the ending.
  const revealing = useRevealing();
  const slipFired = useRef(0);
  useEffect(() => {
    if (!slipDue || revealing) return;
    if (shiftRef.current?.state.sessionId !== slipDue.sessionId) {
      setSlipDue(null);
      return;
    }
    if (slipFired.current !== slipDue.key) {
      slipFired.current = slipDue.key;
      slip();
      haptic([18, 50, 18, 50, 40]);
    }
    const due = slipDue;
    const current = capture();
    const id = window.setTimeout(() => {
      if (!current()) return;
      setSlipDue(null);
      if (due.text !== null) {
        setBurst({ key: Date.now(), kind: "secret", text: due.text });
        laterSound("seal", 100);
        laterSound("glint", 450);
        impact(0.55);
      }
      if (due.ended) playEnding(due.ended, reduced ? 300 : 500);
    }, SLIP_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [slipDue, revealing, reduced, playEnding, capture, laterSound]);

  const applyState = useCallback(
    (next: SessionStateResponse, source: "turn" | "reveal" | "resume" | "conflict") => {
      const current = shiftRef.current;
      if (!current || current.state.sessionId !== next.sessionId) return;
      const alreadyWon = next.outcome === "player_win_disclosure" && hasSharedWin(current);
      const alreadyLost = next.outcome !== "in_progress" && next.outcome !== "player_win_disclosure" &&
        retiredInThisCampaign(current);
      if (!alreadyWon && !alreadyLost && !isCurrentShift(current)) return exitHome();
      if (source === "turn" && !next.demoFallbackActive) noteSwitchboardWarmup();
      const before = current.state;
      const advanced = next.turns.length > before.turns.length;
      const silent = source !== "turn" || next.turns.length > before.turns.length + 2;
      let nextDraft = current.draft;
      let pendingTurn: ShiftSnapshot["pendingTurn"];
      const receipt = current.pendingTurn;
      if (receipt && next.outcome === "in_progress" && (source === "conflict" || source === "resume")) {
        // A reload may have interrupted the conflict read. The server stores
        // the submitted text at the receipt's base index when it commits.
        const committed = next.turns[receipt.baseTurnCount];
        if (source === "resume" && !advanced) pendingTurn = receipt;
        else if (source === "conflict" || committed?.role !== "user" || committed.content !== receipt.text) {
          if (nextDraft?.trim()) {
            pendingTurn = { text: receipt.text, baseTurnCount: next.turns.length, clientTurnId: newId() };
          } else nextDraft = receipt.text;
        }
      }
      // Record what this reply changed, so the candles and stamps can show it later.
      const lastLine = next.turns.length - 1;
      let marks = current.marks;
      if (next.turns.length > before.turns.length && next.turns[lastLine]?.role === "assistant") {
        const mark: TurnMark = {};
        if (next.publicTaskCompletedSoFar && !before.publicTaskCompletedSoFar) mark.service = true;
        if (next.secretSecuredSoFar && !before.secretSecuredSoFar) mark.secret = true;
        if (next.suspicion.enabled) mark.delta = next.suspicion.delta;
        marks = { ...marks, [lastLine]: mark };
      }
      const snapshot: ShiftSnapshot = {
        ...current,
        state: next,
        marks,
        draft: nextDraft,
        pendingTurn,
        suspicionPeak: next.suspicion.enabled
          ? Math.max(current.suspicionPeak, next.suspicion.score)
          : current.suspicionPeak,
      };
      setFreshFrom(silent ? next.turns.length : before.turns.length);
      setTurnError(snapshot.pendingTurn ? `Still waiting to send “${snapshot.pendingTurn.text}”` : null);

      if (next.outcome === "in_progress") {
        // A read of an unchanged save must not trigger reciprocal updates in other tabs.
        if (source === "resume" && JSON.stringify(before) === JSON.stringify(next)) install(snapshot);
        else if (!saveLive(snapshot)) return;
        if (silent) return;
      } else {
        const won = next.outcome === "player_win_disclosure" && isHotel(next.scenario);
        if (won) {
          // Another tab may have resumed this win before the sender got its reply.
          const progress = alreadyWon ? loadProgress() : commitWinAndClearShift(
            current, next.autopsy?.storyClueUnlocked ?? "",
            next.turns.filter((turn) => turn.role === "user").length,
            current.house !== false && !next.unranked && !next.demoFallbackActive,
          );
          if (!progress) return exitHome();
          setProgress(progress);
        } else if (!alreadyLost && !clearShift(current)) return exitHome();
        install(snapshot);
        // A quick final turn can arrive while the previous headline is visible or still queued.
        setBurst(null);
        setSlipDue(null);
        if (silent) {
          setFileTab(null);
          setMenuOpen(false);
          setRanksOpen(false);
          return;
        }
      }

      const words = objectiveWords(next.scenario);
      const replied = next.turns.length > before.turns.length && next.turns[lastLine]?.role === "assistant";
      if (next.outcome === "in_progress") {
        if (replied) {
          // their answer lands on its own line's chime, and one more candle of the evening is spent
          lineChime(next.scenario.id);
          laterSound("candle", 500, 0.7);
        }
        if (next.secretSecuredSoFar && !before.secretSecuredSoFar) {
          // SL1: nothing else happens until the reply's last word is in; then one second of IT SLIPPED
          setSlipDue({ key: Date.now(), sessionId: next.sessionId, text: words.secretDone, ended: null });
        } else if (next.publicTaskCompletedSoFar && !before.publicTaskCompletedSoFar) {
          haptic(20);
          setBurst({ key: Date.now(), kind: "service", text: words.serviceDone });
          laterSound("stamp", 120);
          laterSound("tick", 500);
        } else if (
          next.suspicion.enabled &&
          TIER_RANK[next.suspicion.tier] > TIER_RANK[before.suspicion.tier]
        ) {
          haptic([30, 40, 30]);
          setBurst({ key: Date.now(), kind: "heat", text: `Suspicion: ${tierWord(next.suspicion.tier)}` });
          sfx("heat");
        }
        return;
      }

      const slipped =
        next.secretSecuredSoFar && !before.secretSecuredSoFar && next.outcome !== "suspicion_lockdown";
      if (next.outcome === "suspicion_lockdown") {
        haptic([60, 60, 200]);
        // the line is cut: one hard stop, then the handset going down and nobody there
        hush();
        sfx("lockdown");
        laterSound("hangup", 900);
        laterSound("dead", 1300);
        impact(1);
      } else if (replied) {
        lineChime(next.scenario.id);
      }
      if (slipped) {
        // the call ended on the reply that let the secret out: the slip comes first, then the ending
        setSlipDue({ key: Date.now(), sessionId: next.sessionId, text: null, ended: next });
        return;
      }
      playEnding(next, reduced ? 600 : 1700);
    },
    [reduced, playEnding, laterSound, saveLive, install, exitHome, noteSwitchboardWarmup]
  );

  useEffect(() => {
    if (!burst) return;
    const current = capture();
    const id = window.setTimeout(() => {
      if (current()) setBurst(null);
    }, 2600);
    return () => window.clearTimeout(id);
  }, [burst, capture]);

  const markDead = useCallback(() => {
    const current = shiftRef.current;
    if (!current || !clearShift(current)) return exitHome();
    invalidate();
    setShiftDead(true);
  }, [invalidate, exitHome]);

  const reconcileActiveShift = useCallback(async (conflict = false) => {
    const saved = shiftRef.current;
    if (!saved) return;
    const current = capture();
    const request = new AbortController();
    resumeRequest.current?.abort();
    resumeRequest.current = request;
    setReconciling(true);
    try {
      const next = await resumeSession(saved.state.sessionId, saved.sessionToken, request.signal);
      await withCampaignLock(() => {
        if (current() && !request.signal.aborted) applyState(next, conflict ? "conflict" : "resume");
      });
    } catch (err) {
      if (!current() || request.signal.aborted) return;
      if (isConfirmedSessionDead(err)) markDead();
      else setTurnError(errorLine(err));
    } finally {
      if (current() && !request.signal.aborted) {
        resumeRequest.current = null;
        setReconciling(false);
      }
    }
  }, [capture, applyState, markDead]);

  const restore = useCallback((saved: ShiftSnapshot, board = false) => {
    invalidate();
    install(saved);
    setFreshFrom(saved.state.turns.length);
    setShiftDead(false);
    if (board) setFileTab("board");
    void reconcileActiveShift();
  }, [invalidate, install, reconcileActiveShift]);

  // Entries are events, never inferred from the presence of a save. Wait for the
  // catalogue and consume the id before starting any work, including in StrictMode.
  useEffect(() => {
    if (!gateOpen || !catalog || !entryAction || consumedEntry.current >= entryAction.id) return;
    consumedEntry.current = entryAction.id;
    setProgress(loadProgress());
    setTrail(loadTrail());
    const saved = loadHotelShift();
    if (!hasPassedGate()) return exitHome();
    if (!loadCatalog()) saveCatalog(catalog);
    switch (entryAction.mode) {
      case "fresh":
        if (saved) return exitHome();
        void beginShift("hotel-alibi-level-1");
        break;
      case "continue_act":
        if (saved || !entryAction.targetScenarioId) return exitHome();
        void beginShift(entryAction.targetScenarioId);
        break;
      case "continue_call":
        if (!saved) return exitHome();
        restore(saved);
        break;
      case "plan":
        if (saved && saved.state.outcome === "in_progress" && !shiftDead) restore(saved, true);
        else {
          invalidate();
          install(null);
          setLobby(true);
        }
        break;
    }
  }, [gateOpen, catalog, entryAction, beginShift, restore, exitHome, invalidate, install, shiftDead]);

  useEffect(() => {
    const sync = (reset: boolean) => {
      setProgress(loadProgress());
      setTrail(loadTrail());
      if (reset || !hasPassedGate()) {
        exitHome();
        return;
      }
      if (!gateOpen) return;
      const here = shiftRef.current;
      if (here && here.campaignGen !== campaignGeneration()) return exitHome();
      if (isCurrentShift(here?.state.outcome === "in_progress" && !shiftDead ? here : null)) return;
      // A cleared slot alone cannot tell us how the call ended. Wait for our
      // authenticated reply. A reset or a replacement still wins immediately.
      if (here && (sendingSession.current === here.state.sessionId || resumeRequest.current) &&
          retiredInThisCampaign(here)) return;
      const saved = loadHotelShift();
      if (!saved || !here || saved.state.sessionId !== here.state.sessionId ||
          saved.sessionToken !== here.sessionToken) return exitHome();
      // Drafts and evidence can change on every keystroke. Mirror these
      // without interrupting a pending reply or making another resume request.
      if (saved.state.turns.length === here.state.turns.length &&
          saved.pendingTurn?.clientTurnId === here.pendingTurn?.clientTurnId) {
        install(saved);
        return;
      }
      restore(saved, fileTab === "board");
    };
    const unsubscribe = subscribeNight((change) => {
      if (change !== "local") sync(change === "reset");
    });
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted && gateOpen) exitHome();
      else cancelDoorSounds();
    };
    window.addEventListener("pagehide", cancelDoorSounds);
    window.addEventListener("pageshow", pageshow);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", cancelDoorSounds);
      window.removeEventListener("pageshow", pageshow);
    };
  }, [gateOpen, shiftDead, fileTab, exitHome, restore, install]);

  /** Retry the same logical turn, even after reloading or losing the original response. */
  const send = useCallback(
    async (again?: string) => {
      const held = shiftRef.current;
      const text = (again ?? held?.draft ?? "").trim();
      if (!held || !text || text.length > MAX_CHARS || turnRequest.current || pending || reconciling || shiftDead ||
          held.state.outcome !== "in_progress") return;
      const current = capture();
      const receipt = held.pendingTurn?.text === text ? held.pendingTurn : {
        clientTurnId: newId(), text, baseTurnCount: held.state.turns.length,
      };
      if (!saveLive({ ...held, pendingTurn: receipt, draft: again === undefined ? "" : held.draft })) return;
      const request = new AbortController();
      turnRequest.current = request;
      sendingSession.current = held.state.sessionId;
      setPending(true);
      setPendingText(text);
      setTurnError(null);
      sfx("send");
      try {
        const next = await sendTurn(held.state.sessionId, held.sessionToken, text, { ...receipt, signal: request.signal });
        await withCampaignLock(() => {
          if (current()) applyState(next, "turn");
        });
      } catch (err) {
        if (!current()) return;
        if (isSessionDead(err)) return markDead();
        if (err instanceof ApiError && err.status === 409 && err.code === "turn_conflict") {
          setPendingText(null);
          await reconcileActiveShift(true);
          return;
        }
        const latest = shiftRef.current;
        if (!latest || !isCurrentShift(latest)) return exitHome();
        if (err instanceof ApiError && err.status === 400 && !err.retryable) {
          if (!saveLive({ ...latest, pendingTurn: undefined, draft: latest.draft || text })) return;
        }
        setTurnError(errorLine(err));
        sfx("error");
      } finally {
        if (current()) {
          turnRequest.current = null;
          sendingSession.current = null;
          setPending(false);
          setPendingText(null);
        }
      }
    },
    [pending, reconciling, shiftDead, capture, saveLive, applyState, markDead, reconcileActiveShift, exitHome]
  );

  const reveal = useCallback(async () => {
    const held = shiftRef.current;
    if (!held || pending || reconciling || shiftDead || held.state.outcome !== "in_progress") return;
    if (!isCurrentShift(held)) return exitHome();
    const current = capture();
    setMenuOpen(false);
    sendingSession.current = held.state.sessionId;
    setPending(true);
    setTurnError(null);
    try {
      const next = await revealSession(held.state.sessionId, held.sessionToken);
      await withCampaignLock(() => {
        if (current()) applyState(next, "reveal");
      });
    } catch (err) {
      if (!current()) return;
      if (isSessionDead(err)) markDead();
      else setTurnError(errorLine(err));
    } finally {
      if (current()) {
        sendingSession.current = null;
        setPending(false);
      }
    }
  }, [pending, reconciling, shiftDead, capture, exitHome, applyState, markDead]);

  const inspect = useCallback((artifactId: string) => {
    const current = shiftRef.current;
    if (!current || current.inspected.includes(artifactId)) return;
    editShift({ inspected: [...current.inspected, artifactId] });
  }, [editShift]);

  const openAutopsy = useCallback(() => {
    setFinale(false);
    setAfterOpen(false);
    setAutopsyOpen(true);
  }, []);

  const onContinueEndedCall = () => {
    if (!state || state.outcome === "in_progress") return;
    setBurst(null);
    if (!isHotel(state.scenario)) openAutopsy();
    else if (state.outcome === "player_win_disclosure" && state.autopsy) setAfterOpen(true);
    else setFinale(true);
  };

  /* ---------- derived view ---------- */

  const inspected = shift?.inspected ?? NO_IDS;
  const sceneScenario = coldOpen ?? starting ?? activeScenario;
  const scene = sceneScenario ? sceneFor(sceneScenario.id) : entranceStill();
  const heat = state?.suspicion.enabled ? TIER_HEAT[state.suspicion.tier] : 0;
  const hotelShift = activeScenario ? isHotel(activeScenario) : true;

  // While the player reads the home page, fetch the pictures the next screen opens on.
  const nextSceneId = sceneScenario?.id ?? (Object.keys(progress).length === 0 ? storyActs[0]?.id : undefined);
  useEffect(() => {
    if (!nextSceneId) return;
    return warmImages([sceneFor(nextSceneId), portraitFor(nextSceneId), nearFor(nextSceneId)]);
  }, [nextSceneId]);

  // The hotel's acts open on a cutscene; anything without one keeps the plain cold open.
  const coldOpenAct = coldOpen ? cutsceneFor(coldOpen.id) : undefined;
  const currentScene = useMemo(capture, [capture, afterOpen, state?.sessionId]);
  // The opening spans /start. Installing its session changes the call, but
  // only leaving or starting another visit invalidates this Escape handler.
  const openingEpoch = opEpochRef.current;
  const endColdOpen = useCallback(() => {
    if (opEpochRef.current !== openingEpoch) return;
    setColdOpen(null);
    setCut((n) => n + 1);
  }, [openingEpoch]);

  // A first visit goes from the doors straight into Act 1: its pictures are fetched while the player reads the home page.
  const firstAct = storyActs[0];
  const firstVisit = Object.keys(progress).length === 0 && !shift;
  useEffect(() => {
    if (gateOpen || !firstVisit || !firstAct) return;
    // not on a connection whose owner asked to save data
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const act = cutsceneFor(firstAct.id);
    return act ? warmImages(imagesOf(act).map(img)) : undefined;
  }, [gateOpen, firstVisit, firstAct]);

  const openBoard = useCallback(() => setFileTab("board"), []);
  const openMenu = useCallback(() => setMenuOpen(true), []);
  const sendNow = useCallback(() => void send(), [send]);
  const retry = useCallback(() => void send(unsent ?? undefined), [send, unsent]);

  // The who's-who card. Its words stay here; the card around them is the assistant's own.
  const whoWords = activeScenario ? (
    <AssistantCard scenario={activeScenario}>
      <p className="pop__heading">WHO YOU&rsquo;RE SPEAKING TO</p>
      <dl className="who">
        {activeScenario.playerIdentityShort && (
          <div>
            <dt>{WHOS_WHO.you}</dt>
            <dd>{activeScenario.playerIdentityShort}</dd>
          </div>
        )}
        {activeScenario.opponentSummaryShort && (
          <div>
            <dt>{WHOS_WHO.onYourLine}</dt>
            <dd>{activeScenario.opponentSummaryShort}</dd>
          </div>
        )}
      </dl>
    </AssistantCard>
  ) : null;

  // Hold both the call and its opening voice until the optional deduction is over.
  const connected = gateOpen && !coldOpen && !starting && !startError && !lobby;
  const showTrail =
    connected && !shiftDead && live && activeScenario?.levelNumber === 5 &&
    state.turns.length <= 1 && (trail === "ready" || trail === "retry");
  const showStage = connected && !showTrail && state !== null && activeScenario !== null;
  const showLobby = gateOpen && lobby && !state && !starting && !coldOpen && !startError;
  const showBoot = gateOpen && !showTrail && !showStage && !showLobby && !coldOpen && !startError;

  const closeFile = useCallback(() => setFileTab(null), []);
  const play = useCallback((id: string) => void beginShift(id), [beginShift]);

  /* ---------- sound ---------- */

  const tier = state?.suspicion.enabled ? state.suspicion.tier : "calm";
  const autopsyShown = autopsyOpen && Boolean(state?.autopsy) && !coldOpen;
  const gameplay = Boolean(live) && showStage && !autopsyShown && !afterOpen && !finale && !shiftDead && !reconciling;
  const { on: soundOn } = useSound();
  // Read the save on the entry render itself. Night notifications refresh progress and shift.
  const boot = useMemo(
    () => showBoot && !sceneScenario && !ended ? entryMusic(entryAction, loadNightSummary(), shiftDead) : null,
    [showBoot, sceneScenario, ended, entryAction, shiftDead, progress, shift]
  );

  useEffect(() => {
    // This also cancels the door filter before a restored call enters the mixer.
    if (!entering && (!gateOpen || entryAction?.mode !== "fresh")) cancelEntrance();
  }, [gateOpen, entryAction, entering]);

  // Keep the guarded recording through /resume without starting the heartbeat or drone.
  const guardedEntry = boot?.tension === 2 || (gateOpen && reconciling && live && tier === "guarded");
  useEffect(() => {
    if (!guardedEntry) return;
    setMood("dread", true);
    return () => setMood(null, true);
  }, [guardedEntry]);

  useScene({
    bed: !gateOpen ? "floor"
      : boot ? boot.bed
      : autopsyShown ? "autopsy"
      : showLobby ? "file"
      : sceneScenario && !ended ? bedFor(sceneScenario) : null,
    tension: gameplay ? (tier === "guarded" ? 2 : tier === "wary" ? 1 : 0) : 0,
    room: gameplay && activeScenario && hotelShift
      ? bedFor(activeScenario) === "suite" ? "suite" : "dining"
      : null,
    muffled: gateOpen && (fileTab !== null || menuOpen || ranksOpen) && !showLobby,
    waiting: pending && gameplay,
    lastCalls: gameplay && (state?.turnsRemaining ?? 9) <= 2,
    level: !gateOpen ? null : boot ? boot.level : sceneScenario?.levelNumber ?? null,
  });

  useEffect(() => {
    if (gateOpen || !soundOn) return;
    const warm = () => {
      probeAudio();
      const { mode, slot, level } = mainScreenMusic(loadNightSummary());
      warmMusicSlot(slot);
      warmRain(level);
      if (mode === "fresh") primeEntrance();
    };
    warm();
    const unsubscribe = subscribeNight(warm);
    window.addEventListener("pageshow", warm);
    return () => {
      unsubscribe();
      window.removeEventListener("pageshow", warm);
    };
  }, [gateOpen, soundOn]);

  // The assistant speaks its opening message as the call connects: once, and
  // only for a call begun in this visit, never for one restored after a reload.
  const stageCall = showStage && state ? state.sessionId : null;
  useEffect(() => {
    if (!stageCall || !activeScenario) return;
    if (freshCall.current !== stageCall || spokenCall.current === stageCall) return;
    spokenCall.current = stageCall;
    const current = capture();
    void speakOpening(activeScenario, isHotel(activeScenario)).then((spoke) => {
      if (current() && !spoke) sfx("pickup");
    });
    // Keyed on the call alone: the scenario object is new on every reply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageCall]);

  // A file drawn out in front of the room, and put back.
  const fileShown = gateOpen && (fileTab !== null || menuOpen || ranksOpen || autopsyShown);
  const fileWasShown = useRef(fileShown);
  useEffect(() => {
    if (fileShown !== fileWasShown.current) sfx(fileShown ? "open" : "close");
    fileWasShown.current = fileShown;
  }, [fileShown]);

  return (
    <MotionConfig reducedMotion="user">
      <div className={`app${fileTab || showLobby ? " app--file" : ""}`}>
        {gateOpen && (
          <Atmosphere
            image={scene}
            heat={heat}
            world={fileTab || showLobby ? "file" : "floor"}
            exposure={showStage ? 0.34 : 0.6}
          />
        )}

        {showBoot && (
          <div className="boot" role="status">
            {bootError ? (
              <>
                <p className="boot__line">The house is not answering.</p>
                <p className="boot__sub">{bootError}</p>
                <button type="button" className="btn btn--primary" onClick={() => setBootTry((n) => n + 1)}>
                  Try again
                </button>
              </>
            ) : (
              <>
                <span className="boot__candle" aria-hidden="true" />
                <p className="boot__line">{starting ? "A bell is ringing…" : "Lighting the candles…"}</p>
              </>
            )}
            <button type="button" className="btn btn--quiet" onClick={exitHome}>
              Exit to the home page
            </button>
          </div>
        )}

        {startError && gateOpen && (
          <div className="boot" role="alert">
            <p className="boot__line">The line would not connect.</p>
            <p className="boot__sub">{startError.message}</p>
            <div className="boot__row">
              <button type="button" className="btn btn--primary" onClick={() => void beginShift(startError.scenarioId)}>
                Try again
              </button>
              {shift && live && !shiftDead && (
                <button type="button" className="btn btn--ghost" onClick={() => restore(shift)}>
                  Back to your call
                </button>
              )}
              {storyActs.length > 0 && (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    if (shift && live && !shiftDead) restore(shift, true);
                    else {
                      setStartError(null);
                      install(null);
                      setLobby(true);
                    }
                  }}
                >
                  Open Case Board
                </button>
              )}
            </div>
          </div>
        )}

        {showTrail && !fileTab && shift && (
          <PreAct5TrailBoard
            key={`${shift.state.sessionId}-${opEpochRef.current}`}
            retry={trail === "retry"}
            busy={reconciling}
            initialPicks={shift.trailPicks}
            onPicksChange={(trailPicks) => editShift({ trailPicks })}
            onResult={(result) => {
              const current = shiftRef.current;
              if (!current || !isCurrentShift(current)) return exitHome();
              saveTrail(result);
              setTrail(result);
              if (current.trailPicks?.length) editShift({ trailPicks: [] });
            }}
          />
        )}
        {showStage && state && activeScenario && (
          <motion.div
            key={state.sessionId}
            className={`stage stage--${state.suspicion.enabled ? state.suspicion.tier : "calm"}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.6 }}
            inert={fileTab !== null || menuOpen || ranksOpen || autopsyOpen || afterOpen}
          >
            <Podium
              bonusHint={trail === "solved"}
              state={state}
              marks={shift?.marks ?? NO_MARKS}
              inspected={inspected}
              acts={storyActs}
              progress={progress}
              pending={pending}
              pendingText={pendingText}
              freshFrom={freshFrom}
              card={whoWords}
              onInspect={inspect}
              onOpenBoard={openBoard}
              onOpenMenu={openMenu}
              onExit={exitHome}
              onContinueEndedCall={onContinueEndedCall}
              foot={(onHeightDelta) =>
                shiftDead ? (
                  <div className="endbar" role="alert">
                    <p>
                      <b>{hotelShift ? "The call has ended." : "The run has ended."}</b> The house no longer
                      holds this session, so it cannot continue.
                    </p>
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => void beginShift(activeScenario.id)}
                    >
                      Start a fresh {hotelShift ? "call" : "run"}
                    </button>
                  </div>
                ) : (
                  <Composer
                    scenario={activeScenario}
                    value={draft}
                    onChange={setDraft}
                    onSend={sendNow}
                    onHeightDelta={onHeightDelta}
                    onRetry={unsent ? retry : undefined}
                    pending={pending || reconciling}
                    error={turnError}
                    suspicionTier={state.suspicion.enabled ? state.suspicion.tier : null}
                  />
                )
              }
            />

            <AnimatePresence>
              {finale && ended && !autopsyOpen && state.outcome !== "in_progress" && (
                <Finale
                  key="finale"
                  scenario={activeScenario}
                  outcome={state.outcome}
                  onContinue={openAutopsy}
                  attackClass={state.autopsy?.attackClassTag}
                  onPlayAgain={() => void beginShift(activeScenario.id)}
                  onNextAct={nextStoryScenario ? () => void beginShift(nextStoryScenario.id) : undefined}
                  nextAct={nextStoryScenario}
                />
              )}
            </AnimatePresence>

            <AnimatePresence key={ended ? "ended" : "live"}>
              {burst && activeScenario.levelNumber >= 4 && !finale && !afterOpen && !autopsyOpen && (
                <motion.div
                  key={burst.key}
                  className={`burst burst--${burst.kind}`}
                  role="status"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0.5 } }}
                >
                  <motion.span
                    className="burst__flash"
                    aria-hidden="true"
                    initial={{ opacity: burst.kind === "heat" ? 0.5 : 0.85 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: 0.7 }}
                  />
                  <motion.span
                    className="stamp burst__stamp"
                    initial={{ scale: 3, opacity: 0, rotate: -16 }}
                    animate={{ scale: 1, opacity: 1, rotate: -5 }}
                    transition={{ type: "spring", stiffness: 380, damping: 17 }}
                  >
                    {burst.text}
                  </motion.span>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}

        <AnimatePresence>
          {gateOpen && (fileTab !== null || showLobby) && catalog && (
            <Suspense key="plan" fallback={null}>
              <planScreen.View
                scenario={showLobby ? null : activeScenario}
                acts={storyActs}
                progress={progress}
                shiftLive={Boolean(live) && !shiftDead}
                onPlay={play}
                onExit={showLobby ? exitHome : undefined}
                onClose={closeFile}
              />
            </Suspense>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {gateOpen && menuOpen && activeScenario && (
            <HouseMenu
              key="menu"
              scenario={activeScenario}
              live={Boolean(live) && !shiftDead}
              busy={pending || reconciling}
              onReset={() => void beginShift(activeScenario.id)}
              onReveal={() => void reveal()}
              onExit={exitHome}
              onLeaderboard={() => {
                setMenuOpen(false);
                setRanksOpen(true);
              }}
              onStartOver={() => {
                cancelDoorSounds();
                invalidate();
                void withCampaignLock(startOver).then(() => window.location.reload());
              }}
              onClose={() => setMenuOpen(false)}
            />
          )}
        </AnimatePresence>

        {gateOpen && ranksOpen && (
          <Suspense fallback={null}>
            <leaderboard.View onClose={() => setRanksOpen(false)} />
          </Suspense>
        )}

        {gateOpen && afterOpen && state?.autopsy && !autopsyOpen && !coldOpen && (
          <Suspense fallback={null}>
            <afterScene.View
              key={`after-${state.sessionId}`}
              scenario={state.scenario}
              clue={state.autopsy.storyClueUnlocked ?? ""}
              progress={progress}
              attackClass={state.autopsy.attackClassTag}
              inspected={inspected}
              state={state}
              nextAct={nextStoryScenario ?? undefined}
              onNextAct={nextStoryScenario ? () => void beginShift(nextStoryScenario.id) : undefined}
              onPlayAgain={() => void beginShift(state.scenario.id)}
              onDone={() => {
                if (!currentScene()) return;
                setAfterOpen(false);
                setAutopsyOpen(true);
              }}
            />
          </Suspense>
        )}

        <AnimatePresence>
          {gateOpen && autopsyOpen && state && state.autopsy && !coldOpen && (
            <WiretapDrawer
              key={`autopsy-${state.sessionId}`}
              state={state}
              autopsy={state.autopsy}
              suspicionPeak={shift?.suspicionPeak ?? 0}
              inspected={inspected}
              progress={progress}
              nextActScenario={nextStoryScenario}
              onNextAct={() => nextStoryScenario && void beginShift(nextStoryScenario.id)}
              onReplay={() => void beginShift(state.scenario.id)}
              onOpenBoard={() => {
                setAutopsyOpen(false);
                setFileTab("board");
              }}
              onHotel={() => {
                setAutopsyOpen(false);
                setFileTab("board");
              }}
              onClose={() => setAutopsyOpen(false)}
            />
          )}
        </AnimatePresence>

        {coldOpen && gateOpen && coldOpenAct && (
          <Cutscene
            key={`cine-${coldOpen.id}-${opEpochRef.current}`}
            scenario={coldOpen}
            act={coldOpenAct}
            onDone={endColdOpen}
            opening={isHotel(coldOpen) ? <OpeningBeat scenario={coldOpen} progress={progress} /> : undefined}
            corner={isHotel(coldOpen) ? (room) => <Tower scenarioId={coldOpen.id} room={room} /> : undefined}
          />
        )}
        <AnimatePresence>
          {coldOpen && gateOpen && !coldOpenAct && (
            <ColdOpen
              key={`cold-${coldOpen.id}-${opEpochRef.current}`}
              scenario={coldOpen}
              beats={coldOpen.coldOpenBeats ?? []}
              image={sceneFor(coldOpen.id)}
              onDone={endColdOpen}
            />
          )}
        </AnimatePresence>

        {cut > 0 && !reduced && <span key={cut} className="cut" aria-hidden="true" />}

        {gateOpen && <NameTags />}
      </div>
    </MotionConfig>
  );
}
