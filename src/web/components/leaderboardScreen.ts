import { screen } from "../lib/lazy";

/** The leaderboard is fetched the first time it is asked for, from the home page or from the game. */
export const leaderboard = screen(() => import("./Leaderboard").then((module) => module.Leaderboard));
