/** Writes docs/api/openapi.json (`npm -C packages/api run openapi`). */
import { writeFileSync } from "node:fs";
import { openApiDocument } from "../src/index";

const file = new URL("../../../docs/api/openapi.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(openApiDocument(), null, 2)}\n`);
