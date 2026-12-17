// npm run release, as midi-qol's: the module built, then package/module.json and package/<id>-v<version>.zip, the
// version package.json's (module.json's {{version}} filled). Commit package/ and run npm run tag: the tag starts
// .github/workflows/release.yml, which makes the v<version> release, gives its module.json to the line's release
// (latest-<line>, the manifest URL) and, for a line that isn't a beta, publishes the version to foundryvtt.com.
import fs from "node:fs";
import { execFileSync, execSync } from "node:child_process";

/** The module's manifest (its URLs fixed, its download naming v{{version}}) */
const MANIFEST = "module/module.json";
/** Run before packaging (null: nothing to build) */
const BUILD = "npm run build";
/** Where the module's files are, and which go in the zip */
const FROM = "dist";
const FILES = ["encounter-chronicle.js", "styles", "lang", "templates", "LICENSE"];
/** Left out of the zip */
const SKIP = [/\.map$/];

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
if (!/^\d+\.\d+\.\d+/.test(pkg.version ?? "")) throw new Error("package.json has no version");
const source = fs.readFileSync(MANIFEST, "utf8");
const mod = JSON.parse(source.replaceAll("{{version}}", pkg.version));
mod.version = pkg.version;
if (JSON.parse(source).version !== pkg.version) console.warn(`${MANIFEST} says version ${JSON.parse(source).version}; released as package.json's ${pkg.version}`);
const zip = `${mod.id}-v${pkg.version}.zip`;
if (!mod.download?.endsWith(`/v${pkg.version}/${zip}`)) throw new Error(`${MANIFEST}'s download is not .../v{{version}}/${mod.id}-v{{version}}.zip`);
if (BUILD) execSync(BUILD, { stdio: "inherit" });
const text = JSON.stringify(mod, null, 2) + "\n";
const stage = `package/${mod.id}`;
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
for (const part of FILES) {
  const from = `${FROM}/${part}`;
  if (!fs.existsSync(from)) throw new Error(`${from} is missing`);
  fs.cpSync(from, `${stage}/${part}`, { recursive: true, filter: (path) => !SKIP.some(pattern => pattern.test(path)) });
}
fs.writeFileSync(`${stage}/module.json`, text);
fs.writeFileSync("package/module.json", text);
fs.rmSync(`package/${zip}`, { force: true });
execFileSync("zip", ["-qr", `../${zip}`, "."], { cwd: stage });
fs.rmSync(stage, { recursive: true });
console.log(`package/module.json and package/${zip}: ${mod.id} ${pkg.version}. Commit them, then npm run tag.`);
