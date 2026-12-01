import { writeFileSync } from "node:fs";
import { buildTokensCss, PATHS } from "./design-lib.mjs";
writeFileSync(PATHS.tokensCss, buildTokensCss());
console.log(`Wrote ${PATHS.tokensCss}`);
