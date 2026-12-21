import { main } from "./cdp.mjs";
const p = await main();
void p.send("Runtime.evaluate", { expression: `window.__TAURI_INTERNALS__.invoke("rpc",{method:"quit",params:{}})` }).catch(() => 0);
setTimeout(() => process.exit(0), 300);
