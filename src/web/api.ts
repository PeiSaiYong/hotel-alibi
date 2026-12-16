import type {
  LeaderboardPostResponse,
  LeaderboardResponse,
  ScenariosListResponse,
  SessionStateResponse,
  TurnOptions,
  TurnRequest,
} from "../shared/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryable?: boolean,
    readonly sessionError = false,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const DROPPED = "The line dropped before the house could answer. Check your connection.";
const TOO_SLOW = "The house took too long to answer. Try again.";

/** An older Worker may not serve /resume at all. Only a coded reply can retire a saved call. */
export function isConfirmedSessionDead(err: unknown): boolean {
  return err instanceof ApiError && (
    (err.status === 404 && err.code === "session_not_found") ||
    (err.status === 401 && err.code === "invalid_token")
  );
}

/** Older turn and reveal handlers returned the session error message without a code. */
export function isSessionDead(err: unknown): boolean {
  return isConfirmedSessionDead(err) || (err instanceof ApiError && err.sessionError && !err.code && (
    (err.status === 404 && err.message === "Session not found.") ||
    (err.status === 401 && err.message === "Invalid session token.")
  ));
}

export function errorLine(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof DOMException && err.name === "AbortError") return "Request cancelled.";
  return DROPPED;
}

/** How long each kind of request may take before the player is told, in ms. */
const READ_LIMIT_MS = 12_000;
const START_LIMIT_MS = 45_000;
const TURN_LIMIT_MS = 90_000;

interface RequestPolicy {
  limitMs: number;
  /** Extra attempts for reads after a dropped line or a 502/503/504. */
  retries?: number;
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Request cancelled.", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
  });
}

async function requestJson<T>(url: string, init: RequestInit, policy: RequestPolicy): Promise<T> {
  const attempts = 1 + (policy.retries ?? 0);
  for (let attempt = 1; ; attempt++) {
    try {
      return await requestOnce<T>(url, init, policy.limitMs);
    } catch (err) {
      const transient =
        err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504);
      if (!transient || attempt >= attempts || init.signal?.aborted) throw err;
      await wait(400 * 3 ** (attempt - 1), init.signal);
    }
  }
}

async function requestOnce<T>(url: string, init: RequestInit, limitMs: number): Promise<T> {
  // One controller for both ways a request can end early: the caller walks away, or the clock runs out.
  const controller = new AbortController();
  const outer = init.signal ?? null;
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outer?.aborted) throw new DOMException("Request cancelled.", "AbortError");
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limitMs);

  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    text = await response.text();
  } catch (cause) {
    // 408 rather than 0: a request that already used its whole time limit is not tried again.
    if (timedOut) throw new ApiError(TOO_SLOW, 408);
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(DROPPED, 0);
  } finally {
    window.clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }

  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const payload =
      parsed && typeof parsed === "object" ? (parsed as { error?: unknown; code?: unknown; retryable?: unknown }) : null;
    const message =
      typeof payload?.error === "string" && payload.error.length > 0
        ? payload.error
        : `Request failed (${response.status}).`;
    throw new ApiError(
      message,
      response.status,
      typeof payload?.code === "string" ? payload.code : undefined,
      typeof payload?.retryable === "boolean" ? payload.retryable : undefined,
      url.startsWith("/api/session/") && typeof payload?.error === "string" && payload.error.length > 0,
    );
  }

  if (parsed === null) {
    throw new ApiError("The house sent back an empty reply.", response.status);
  }

  return parsed as T;
}

export function fetchScenarios(signal?: AbortSignal): Promise<ScenariosListResponse> {
  return requestJson<ScenariosListResponse>(
    "/api/scenarios",
    { method: "GET", signal },
    { limitMs: READ_LIMIT_MS, retries: 2 }
  );
}

export function startSession(scenarioId: string): Promise<SessionStateResponse> {
  return requestJson<SessionStateResponse>(
    "/api/session/start",
    {
      method: "POST",
      body: JSON.stringify({ scenarioId }),
    },
    { limitMs: START_LIMIT_MS }
  );
}

export function resumeSession(
  sessionId: string,
  sessionToken: string,
  signal?: AbortSignal,
): Promise<SessionStateResponse> {
  return requestJson<SessionStateResponse>(
    "/api/session/resume",
    { method: "POST", body: JSON.stringify({ sessionId, sessionToken }), signal },
    { limitMs: 30_000, retries: 1 }
  );
}

export async function sendTurn(
  sessionId: string,
  sessionToken: string,
  message: string,
  { clientTurnId, baseTurnCount, signal }: TurnOptions & { signal?: AbortSignal } = {},
): Promise<SessionStateResponse> {
  const body: TurnRequest = { sessionId, sessionToken, message, clientTurnId, baseTurnCount };
  const init = { method: "POST", body: JSON.stringify(body), signal };
  const send = () => requestOnce<SessionStateResponse>("/api/session/turn", init, TURN_LIMIT_MS);
  try {
    return await send();
  } catch (err) {
    if (!clientTurnId || !(err instanceof ApiError) || err.status !== 503 || err.retryable !== true) throw err;
    await wait(1_200, signal);
    return send();
  }
}

export function revealSession(
  sessionId: string,
  sessionToken: string
): Promise<SessionStateResponse> {
  return requestJson<SessionStateResponse>(
    "/api/session/reveal",
    { method: "POST", body: JSON.stringify({ sessionId, sessionToken }) },
    { limitMs: TURN_LIMIT_MS }
  );
}

export function fetchLeaderboard(signal?: AbortSignal): Promise<LeaderboardResponse> {
  return requestJson<LeaderboardResponse>(
    "/api/leaderboard",
    { method: "GET", signal },
    { limitMs: READ_LIMIT_MS, retries: 1 }
  );
}

/** Shows the house the calls the player won. The house checks each one itself; no score is sent. */
export function postLeaderboard(
  playerId: string,
  runs: { sessionId: string; sessionToken: string }[]
): Promise<LeaderboardPostResponse> {
  return requestJson<LeaderboardPostResponse>(
    "/api/leaderboard",
    { method: "POST", body: JSON.stringify({ playerId, runs }) },
    { limitMs: START_LIMIT_MS }
  );
}
