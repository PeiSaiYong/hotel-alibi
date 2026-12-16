import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RELOADED_KEY = "alibi.reloaded.v1";

/** A new version went live while this tab was open: the old files it would fetch are gone. */
export function isStaleBuildError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|is not a valid JavaScript MIME type|Unable to preload CSS/i.test(
    message
  );
}

/**
 * Reloads once to pick up the new version. Returns false if this tab has
 * already tried that, so a broken deploy can never become a reload loop.
 */
export function reloadForNewBuild(err?: unknown): boolean {
  try {
    if (window.sessionStorage.getItem(RELOADED_KEY)) return false;
    window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
  } catch {
    return false;
  }
  void refreshCachedFiles(err).finally(() => window.location.reload());
  return true;
}

/**
 * Fetches the page's scripts and stylesheets again, past the browser's cache,
 * so a wrong answer it stored for one of them is replaced before the reload.
 * Gives up after three seconds: the reload happens either way.
 */
function refreshCachedFiles(err: unknown): Promise<unknown> {
  const urls = new Set<string>();
  for (const entry of performance.getEntriesByType("resource")) {
    if (/\/assets\/[^?#]+\.(?:js|css)$/.test(entry.name)) urls.add(entry.name);
  }
  const named = /https?:\/\/[^\s"')]+\.(?:js|css)/.exec(err instanceof Error ? err.message : "");
  if (named && named[0].startsWith(window.location.origin)) urls.add(named[0]);
  const refetch = Promise.allSettled([...urls].map((url) => fetch(url, { cache: "reload" })));
  return Promise.race([refetch, new Promise((resolve) => window.setTimeout(resolve, 3000))]);
}

/** The page loaded and ran: a later stale-build error may reload again. */
export function markBuildHealthy(): void {
  try {
    window.sessionStorage.removeItem(RELOADED_KEY);
  } catch {
    /* nothing to clear */
  }
}

export interface Screen<Props> {
  View: LazyExoticComponent<ComponentType<Props>>;
  /** Starts the download now, so the screen is already there when it is first shown. Never rejects. */
  preload: () => Promise<boolean>;
}

/**
 * A screen that is fetched after the first page instead of with it.
 * A failed fetch is tried once more before the error reaches the boundary.
 */
export function screen<Props>(load: () => Promise<ComponentType<Props>>): Screen<Props> {
  let pending: Promise<{ default: ComponentType<Props> }> | null = null;
  const fetchOnce = () => {
    pending ??= load()
      .catch(
        () =>
          new Promise<ComponentType<Props>>((resolve, reject) => {
            window.setTimeout(() => load().then(resolve, reject), 600);
          })
      )
      .then(
        (component) => ({ default: component }),
        (err: unknown) => {
          pending = null;
          throw err;
        }
      );
    return pending;
  };
  return {
    View: lazy(fetchOnce),
    preload: () =>
      fetchOnce().then(
        () => true,
        () => false
      ),
  };
}
