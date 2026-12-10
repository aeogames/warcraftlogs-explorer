// @ts-check
import { defineConfig } from "astro/config";

// On GitHub Pages the site lives at https://<owner>.github.io/<repo>/.
// The deploy workflow sets SITE_URL / BASE_PATH from actions/configure-pages; locally both default to root.
export default defineConfig({
  site: process.env.SITE_URL ?? "http://localhost:4321",
  base: process.env.BASE_PATH ?? "/",
  trailingSlash: "ignore",
});
