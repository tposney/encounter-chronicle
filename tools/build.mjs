// Bundles src/ into dist/encounter-chronicle.js and copies the module's static files (module.json, styles, lang, templates)
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, existsSync } from "node:fs";
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
await build({ entryPoints: ["src/chronicle.ts"], bundle: true, format: "esm", target: "es2022", sourcemap: true, outfile: "dist/encounter-chronicle.js", logLevel: "warning" });
for (const dir of ["styles", "lang", "templates"]) if (existsSync(`module/${dir}`)) cpSync(`module/${dir}`, `dist/${dir}`, { recursive: true });
cpSync("module/module.json", "dist/module.json");
cpSync("LICENSE", "dist/LICENSE");
console.log("dist/ built");
