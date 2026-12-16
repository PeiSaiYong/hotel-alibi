import { screen } from "../lib/lazy";

/** The house plan, fetched after the first page: its file and `plan.css` come with it. */
export const planScreen = screen(() => import("./PlanScreen").then((module) => module.PlanScreen));
