import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const publicDir = path.join(rootDir, "public");

const entries = [
  { in: "src/injected.ts", out: "injected.js" },
  { in: "src/content.ts", out: "content.js" },
  { in: "src/background.ts", out: "background.js" },
  { in: "src/popup.ts", out: "popup.js" },
  { in: "src/editor.ts", out: "editor.js" },
];

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

await cp(path.join(publicDir, "manifest.json"), path.join(distDir, "manifest.json"));
await cp(path.join(publicDir, "popup.html"), path.join(distDir, "popup.html"));
await cp(path.join(publicDir, "editor.html"), path.join(distDir, "editor.html"));

await Promise.all(
  entries.map((entry) =>
    build({
      entryPoints: [path.join(rootDir, entry.in)],
      outfile: path.join(distDir, entry.out),
      bundle: true,
      format: "iife",
      target: "chrome111",
      sourcemap: true,
    })
  )
);
