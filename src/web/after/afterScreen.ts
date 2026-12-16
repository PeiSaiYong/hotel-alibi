import { screen } from "../lib/lazy";

/** The scene after a win is fetched the first time an act is won, with its words, recordings and styles. */
export const afterScene = screen(() => import("./AfterScene").then((module) => module.AfterScene));
