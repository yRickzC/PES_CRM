import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

function backendEnv() {
  try {
    const portSettings = readFileSync(new URL("../Backend/.env", import.meta.url), "utf8")
      .split(/\r?\n/)
      .filter((line) => /^\s*(?:export\s+)?(?:BACKEND_PORT|PORT)\s*=/.test(line))
      .join("\n");
    return parseEnv(portSettings);
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

const backend = backendEnv();
const port = process.env.BACKEND_PORT ?? backend.BACKEND_PORT ?? process.env.PORT ?? backend.PORT ?? "3001";
const proxy = { "/api": { target: `http://127.0.0.1:${port}`, changeOrigin: true } };

export default defineConfig({
  vite: {
    plugins: [tailwindcss()],
    server: { proxy },
    preview: { proxy },
  },
});
