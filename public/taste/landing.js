// Load only the Taste Skill modules used by the landing page.
// Navigation and tab state belong to the existing site.
import "./motion/motion.js";
import { ready } from "./moments/moments.js";
import fx from "./effects/fx.js";
import { grounds } from "./ui/ui.js";

await Promise.all([document.fonts.ready, ready, grounds(document, fx)]);
document.documentElement.dataset.ready = "1";
