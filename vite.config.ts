import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

// Local frontend dev talks to the live Worker API. Set VITE_API_TARGET to
// point at `wrangler dev` (http://127.0.0.1:8787) instead.
const apiTarget =
  process.env.VITE_API_TARGET ??
  "https://alibi.devinpei.com";

function cleanGameRoutes(): Plugin {
  const applyMiddleware = (middlewares: {
    use: (
      handler: (
        req: { url?: string },
        res: { statusCode: number; setHeader: (name: string, value: string) => void; end: () => void },
        next: () => void,
      ) => void,
    ) => void;
  }) => {
    middlewares.use((req, res, next) => {
      if (!req.url) return next();
      const parsed = new URL(req.url, "http://127.0.0.1");
      if (
        parsed.pathname === "/play" ||
        parsed.pathname === "/play/" ||
        parsed.pathname === "/app" ||
        parsed.pathname === "/app/"
      ) {
        res.statusCode = 302;
        res.setHeader("Location", `/game${parsed.search}`);
        res.end();
        return;
      }
      if (parsed.pathname === "/game" || parsed.pathname === "/game/") {
        req.url = `/game.html${parsed.search}`;
      }
      next();
    });
  };

  return {
    name: "hotel-alibi-clean-game-routes",
    configureServer(server) {
      applyMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      applyMiddleware(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), cleanGameRoutes()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(rootDir, "index.html"),
        game: resolve(rootDir, "game.html"),
      },
      output: {
        // React changes far less often than the game does. In its own file it
        // stays in a returning player's cache across game updates.
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
