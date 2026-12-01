import { writeFileSync } from "node:fs";
import { buildIndex, PATHS } from "./design-lib.mjs";
writeFileSync(PATHS.index, buildIndex());
console.log(`Wrote ${PATHS.index}`);
