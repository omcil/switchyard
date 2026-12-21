// Stands in for a text editor: writes down which file it was asked to open.
import fs from "node:fs";
const [, , , file, out] = process.argv;
fs.writeFileSync(out, file);
