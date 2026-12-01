// The design system's gate. Run with `npm run check:system`.
// It checks the facts a script can check. A person reviews the rest (use_when, avoid_when, a11y).
import { existsSync, readFileSync } from "node:fs";
import { buildIndex, buildTokensCss, PATHS, readContracts, readTokens } from "./design-lib.mjs";

const problems = [];
const fail = (where, what) => problems.push(`${where}: ${what}`);
const read = (p) => readFileSync(p, "utf8");

// 1. Generated files are up to date.
if (!existsSync(PATHS.tokensCss) || read(PATHS.tokensCss) !== buildTokensCss()) fail(PATHS.tokensCss, "out of date. Run `npm run design:tokens`.");
if (!existsSync(PATHS.index) || read(PATHS.index) !== buildIndex()) fail(PATHS.index, "out of date. Run `npm run design:index`.");

const { all: tokens } = readTokens();
const css = read(PATHS.componentsCss);
const defined = new Set([...css.matchAll(/\.(lm-[a-z0-9_-]+)/g)].map((m) => m[1]));
const sources = [PATHS.componentsCss, ...PATHS.pages];

for (const file of sources) {
  const text = read(file);

  // 2. No raw colors or font names. Values come from tokens.
  const hex = [...new Set(text.match(/#[0-9A-Fa-f]{6}\b|#[0-9A-Fa-f]{3}\b(?![0-9A-Za-z_-])/g) ?? [])];
  if (hex.length) fail(file, `raw color ${hex.slice(0, 6).join(", ")}. Use a token from design/tokens.json.`);
  if (/Martian Mono|Instrument Sans/.test(text.replace(/<link[^>]*fonts\.googleapis[^>]*>/g, ""))) fail(file, "font family written by hand. Use var(--font-mono) or var(--font-ui).");

  // 3. Every token that is used exists. Names set on the element itself (like --meter-color) are local.
  const local = new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  for (const m of text.matchAll(/var\((--[a-z0-9-]+)(\s*,)?/g)) {
    // A var() with a fallback is a slot the markup fills in, not a token.
    if (!tokens[m[1]] && !local.has(m[1]) && !m[2]) fail(file, `unknown token ${m[1]}.`);
  }
}

// 4. Every lm- class a page uses is defined, and no page hand-builds a card.
for (const file of PATHS.pages) {
  const text = read(file);
  for (const m of text.matchAll(/class="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c.startsWith("lm-") && !defined.has(c)) fail(file, `class ${c} is not defined in ${PATHS.componentsCss}.`);
  }
  if (/style="[^"]*linear-gradient\(180deg, var\(--surface-card-top\)/.test(text)) fail(file, "a hand-built card. Use class lm-card (docs/design/components/card.md).");

  // 5. Accessibility basics.
  for (const m of text.matchAll(/<img\b[^>]*>/g)) if (!/\balt="[^"]+"/.test(m[0])) fail(file, `image with no alt text: ${m[0].slice(0, 70)}`);
  for (const m of text.matchAll(/<svg\b[^>]*>/g)) if (!/aria-hidden="true"/.test(m[0]) && !(/role="img"/.test(m[0]) && /aria-label="[^"]+"/.test(m[0]))) fail(file, `chart with no name. Add role="img" and aria-label, or aria-hidden: ${m[0].slice(0, 70)}`);
  for (const m of text.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) if (!m[1].replace(/<[^>]*>/g, "").trim() && !/aria-label="[^"]+"/.test(m[0])) fail(file, `button with no name: ${m[0].slice(0, 70)}`);
  for (const m of text.matchAll(/<(div|span)\b[^>]*\bonClick=/g)) fail(file, `a ${m[1]} with a click handler. Use a <button>.`);
}

// 6. Contracts match the code.
const contracts = readContracts();
const ids = new Set(contracts.map((c) => c.id));
const owned = new Set();
const REQUIRED = ["name", "status", "summary", "implementation", "classes", "usage", "use_when", "avoid_when", "a11y", "examples"];
for (const { file, data } of contracts) {
  for (const f of REQUIRED) if (data[f] === undefined || data[f] === null || data[f] === "") fail(file, `missing ${f}.`);
  if (!["proposed", "beta", "stable", "deprecated"].includes(data.status)) fail(file, `status "${data.status}" is not one of proposed, beta, stable, deprecated.`);
  if (data.implementation && !existsSync(data.implementation)) fail(file, `implementation ${data.implementation} does not exist.`);
  for (const c of data.classes ?? []) {
    owned.add(c);
    if (data.status !== "proposed" && !defined.has(c)) fail(file, `class ${c} is not defined in ${PATHS.componentsCss}.`);
  }
  for (const t of data.tokens ?? []) if (!tokens[t]) fail(file, `token ${t} is not in ${PATHS.tokens}.`);
  for (const e of data.examples ?? []) if (!existsSync(e)) fail(file, `example ${e} does not exist.`);
  for (const r of data.related ?? []) if (!ids.has(r)) fail(file, `related "${r}" has no contract.`);
  if (data.a11y && !Array.isArray(data.a11y.known_gaps)) fail(file, "a11y.known_gaps must be a list (empty if there are none).");
}
for (const c of defined) if (!owned.has(c)) fail(PATHS.componentsCss, `class ${c} has no contract. Add it to one, or write a proposed contract.`);

if (problems.length) {
  console.error(`check:system found ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check:system passed: ${Object.keys(tokens).length} tokens, ${contracts.length} contracts, ${defined.size} classes, ${sources.length} files.`);
