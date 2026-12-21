const a = process.argv.slice(2);
console.log(a.includes("--version") ? "agy 0.0 (stand-in)" : "plain answer to: " + a.at(-1).replaceAll("@", ""));
