import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
}));

import worker, { SECURITY_HEADERS, withSecurityHeaders } from "../src/worker/index";
import type { Env } from "../src/worker/env";

function createMockEnv(assetsFetchImpl?: (request: Request) => Promise<Response>): Env {
  return {
    ASSETS: {
      fetch:
        assetsFetchImpl ??
        (async () =>
          new Response("<html><body>ok</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          })),
    } as unknown as Fetcher,
    BUDGET_GUARD: {
      idFromName: () => "budget-id",
      get: () => ({
        getStatus: async () => ({ demoMode: true }),
      }),
    } as unknown as Env["BUDGET_GUARD"],
    GAME_SESSION: {
      idFromName: () => "session-id",
      get: () => ({}),
    } as unknown as Env["GAME_SESSION"],
    DAILY_BUDGET_USD: "5.00",
    MAX_TURNS_PER_SESSION: "7",
    MODEL_ID: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  };
}

describe("HTTP security headers on Worker API and static assets", () => {
  it("attaches all baseline security headers and cache-control: no-store to /api/scenarios", async () => {
    const env = createMockEnv();
    const res = await worker.fetch(new Request("http://127.0.0.1/api/scenarios"), env);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers.get(header)).toBe(value);
    }
  });

  it("attaches security headers and cache-control: no-store on API error responses (400 and 404)", async () => {
    const env = createMockEnv();

    const badReq = await worker.fetch(
      new Request("http://127.0.0.1/api/session/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(badReq.status).toBe(400);
    expect(badReq.headers.get("cache-control")).toBe("no-store");
    expect(badReq.headers.get("x-content-type-options")).toBe("nosniff");
    expect(badReq.headers.get("x-frame-options")).toBe("DENY");
    expect(badReq.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(badReq.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );

    const notFound = await worker.fetch(new Request("http://127.0.0.1/api/does-not-exist"), env);
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("cache-control")).toBe("no-store");
    expect(notFound.headers.get("x-frame-options")).toBe("DENY");
    expect(notFound.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("applies missing security headers on env.ASSETS.fetch fallback without overwriting existing CSP", async () => {
    const staticCsp = "default-src 'self'; script-src 'self'; frame-ancestors 'none'";
    const env = createMockEnv(async () =>
      new Response("<!doctype html><html></html>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "Content-Security-Policy": staticCsp,
        },
      }),
    );

    const res = await worker.fetch(new Request("http://127.0.0.1/"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(staticCsp);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("withSecurityHeaders clones headers and fills all missing baseline headers", () => {
    const original = new Response("ok", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
    const hardened = withSecurityHeaders(original);

    expect(original.headers.has("x-frame-options")).toBe(false);
    expect(hardened.headers.get("content-type")).toBe("text/plain");
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      expect(hardened.headers.get(header)).toBe(value);
    }
  });

  it("defines public/_headers with strict CSP and keeps index.html and game.html free of inline scripts", () => {
    const headersFile = readFileSync(resolve(process.cwd(), "public/_headers"), "utf8");
    expect(headersFile).toContain("X-Content-Type-Options: nosniff");
    expect(headersFile).toContain("X-Frame-Options: DENY");
    expect(headersFile).toContain("Referrer-Policy: strict-origin-when-cross-origin");
    expect(headersFile).toContain("Permissions-Policy:");
    expect(headersFile).toContain("Content-Security-Policy:");
    expect(headersFile).toContain("default-src 'self'");
    expect(headersFile).toContain("script-src 'self'");
    expect(headersFile).toContain("frame-ancestors 'none'");
    expect(headersFile).not.toContain("'unsafe-eval'");
    expect(headersFile).not.toMatch(/Content-Security-Policy:[^\n]*\*/);

    const landingHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    expect(landingHtml).toContain('<script type="module" src="/src/landing/main.ts"></script>');
    expect(landingHtml).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]*?\S[\s\S]*?<\/script>/);
    expect(landingHtml).not.toContain("chatgpt.site");
    expect(landingHtml).not.toContain("__CF$cv$params");
    expect(landingHtml).not.toContain("/cdn-cgi/challenge-platform");
    expect(existsSync(resolve(process.cwd(), "public/taste/landing.js"))).toBe(true);

    const gameHtml = readFileSync(resolve(process.cwd(), "game.html"), "utf8");
    expect(gameHtml).toContain('<script type="module" src="/src/web/main.tsx"></script>');
    expect(gameHtml).toContain('rel="canonical" href="https://alibi.devinpei.com/game"');
    expect(gameHtml).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]*?\S[\s\S]*?<\/script>/);

    const landingTs = readFileSync(resolve(process.cwd(), "src/landing/main.ts"), "utf8");
    const landingCss = readFileSync(resolve(process.cwd(), "src/landing/landing.css"), "utf8");
    for (const fileText of [landingHtml, gameHtml, landingTs, landingCss]) {
      expect(fileText).not.toContain("\u2014");
    }
    expect(landingCss).not.toContain("transition: all");
  });

  it("redirects /play and /app to /game (preserving query) and /how-it-works to / with security headers", async () => {
    const budgetGet = vi.fn();
    const assetsFetch = vi.fn(async () =>
      new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const env: Env = {
      ...createMockEnv(assetsFetch),
      BUDGET_GUARD: {
        idFromName: () => "budget-id",
        get: budgetGet,
      } as unknown as Env["BUDGET_GUARD"],
    };

    for (const [path, expectedLocation] of [
      ["/play", "https://alibi.devinpei.com/game"],
      ["/play/?quiet=1", "https://alibi.devinpei.com/game?quiet=1"],
      ["/app", "https://alibi.devinpei.com/game"],
      ["/app/", "https://alibi.devinpei.com/game"],
      ["/how-it-works", "https://alibi.devinpei.com/"],
      ["/how-it-works.html", "https://alibi.devinpei.com/"],
    ] as const) {
      const res = await worker.fetch(new Request(`https://alibi.devinpei.com${path}`), env);
      expect(res.status, path).toBe(302);
      expect(res.headers.get("location"), path).toBe(expectedLocation);
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
    }

    for (const path of ["/", "/game"]) {
      const res = await worker.fetch(new Request(`https://alibi.devinpei.com${path}`), env);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
    expect(assetsFetch).toHaveBeenCalledTimes(2);
    expect(budgetGet).not.toHaveBeenCalled();
  });

  it("ships spotlight Open Graph / Twitter Card metadata, og-card.png, robots.txt, and cache headers", () => {
    const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    expect(indexHtml).toContain("<title>Hotel Alibi</title>");
    expect(indexHtml).toContain('rel="canonical" href="https://alibi.devinpei.com/"');
    expect(indexHtml).toContain('property="og:title" content="Hotel Alibi"');
    expect(indexHtml).toContain('property="og:description"');
    expect(indexHtml).toContain('property="og:image" content="https://alibi.devinpei.com/og-card.png"');
    expect(indexHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(indexHtml).not.toContain("Sex, Lies");

    const gateSrc = readFileSync(resolve(process.cwd(), "src/web/components/R21Gate.tsx"), "utf8");
    expect(gateSrc).toContain('"Hotel Alibi"');
    expect(gateSrc).not.toContain("Sex, Lies");
    expect(gateSrc).not.toContain("Calendar Invites");

    const ogCard = readFileSync(resolve(process.cwd(), "public/og-card.png"));
    expect(ogCard.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(ogCard.byteLength).toBeLessThan(500_000);

    const robotsTxt = readFileSync(resolve(process.cwd(), "public/robots.txt"), "utf8");
    expect(robotsTxt).toContain("User-agent: *");
    expect(robotsTxt).toContain("Allow: /");

    const headersFile = readFileSync(resolve(process.cwd(), "public/_headers"), "utf8");
    expect(headersFile).toContain("/og-card.png");
    expect(headersFile).toContain("/robots.txt");
    expect(headersFile).toContain("/taste/*");
  });

  it("ships Hotel Alibi Art Deco brass key favicon assets and cache headers", () => {
    const faviconSvg = readFileSync(resolve(process.cwd(), "public/favicon.svg"), "utf8");
    expect(faviconSvg).toContain("#090e10");
    expect(faviconSvg).toContain("#edcb8c");
    expect(faviconSvg).toContain("M22 2 34 14 22 26 10 14Z");
    expect(faviconSvg).not.toContain("#d2413a");

    const faviconIco = readFileSync(resolve(process.cwd(), "public/favicon.ico"));
    expect(faviconIco.subarray(0, 6).toString("hex")).toBe("000001000300");

    const appleTouchIcon = readFileSync(resolve(process.cwd(), "public/apple-touch-icon.png"));
    expect(appleTouchIcon.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    const headersFile = readFileSync(resolve(process.cwd(), "public/_headers"), "utf8");
    expect(headersFile).toContain("/favicon.ico");
    expect(headersFile).toContain("/favicon.svg");
    expect(headersFile).toContain("/apple-touch-icon.png");
  });
});
