// Compiles the Foundry-free modules the unit tests import into tests/build/
import { build } from "esbuild";
import { rmSync } from "node:fs";
rmSync("tests/build", { recursive: true, force: true });
await build({ entryPoints: ["src/summarize.ts", "src/capture.ts", "src/combatRecord.ts"], bundle: true, format: "esm", target: "es2022", outdir: "tests/build", outExtension: { ".js": ".mjs" }, logLevel: "warning" });
