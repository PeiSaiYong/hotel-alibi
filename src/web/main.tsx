import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { exposeImages } from "./lib/images";
import { Root } from "./Root";
// Only what the home page needs. The game brings its own stylesheets (see App.tsx).
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/gate.css";

exposeImages();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root mount element #root not found.");
}

createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </StrictMode>
);
