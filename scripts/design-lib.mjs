// Shared by the design scripts: read tokens and contracts, and build the files generated from them.
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";

export const PATHS = {
  tokens: "design/tokens.json",
  tokensCss: "dashboard/tokens.css",
  componentsCss: "dashboard/components.css",
  contracts: "docs/design/components",
  index: "docs/design/components/index.json",
  pages: ["dashboard/index.html", "dashboard/backtest.html", "dashboard/log.html"],
};

export function readTokens() {
  const json = JSON.parse(readFileSync(PATHS.tokens, "utf8"));
  const all = {};
  for (const g of json.groups) for (const [name, t] of Object.entries(g.tokens)) all[name] = t;
  return { json, all };
}

export function buildTokensCss() {
  const { json } = readTokens();
  const lines = ["/* Generated from design/tokens.json by `npm run design:tokens`. Do not edit. */", ":root {"];
  for (const g of json.groups) {
    lines.push(`  /* ${g.title} */`);
    for (const [name, t] of Object.entries(g.tokens)) lines.push(`  ${name}: ${t.value};`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

/** Every contract in the folder: the YAML header of each .md file that does not start with "_". */
export function readContracts() {
  return readdirSync(PATHS.contracts)
    .filter((f) => f.endsWith(".md") && !f.startsWith("_"))
    .sort()
    .map((file) => {
      const text = readFileSync(`${PATHS.contracts}/${file}`, "utf8");
      const m = text.match(/^---\n([\s\S]*?)\n---/);
      if (!m) throw new Error(`${file} has no contract header`);
      return { id: file.replace(/\.md$/, ""), file: `${PATHS.contracts}/${file}`, data: parse(m[1]) ?? {} };
    });
}

export function buildIndex() {
  const components = readContracts().map(({ id, file, data }) => ({
    id, name: data.name, status: data.status, summary: data.summary, implementation: data.implementation, doc: file, related: data.related ?? [],
  }));
  return `${JSON.stringify({ generated: "Do not edit. Run `npm run design:index`.", components }, null, 2)}\n`;
}
