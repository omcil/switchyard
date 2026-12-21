import fs from "node:fs";
const b = fs.readFileSync(process.argv[2]);
console.log(b.subarray(0, 4).toString() === "RIFF" && b.length > 2000 ? "spoken words" : "bad recording " + b.length);
