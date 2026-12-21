// Where the app tests keep things, and how they start and stop their own copies of the app.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
const slash = (p) => p.replace(/\\/g, "/");
export const HERE = slash(import.meta.dirname);
export const ROOT = HERE.replace(/\/tests\/app$/, "");
/** The work folder. Nothing outside it is written, except where a test says so. */
export const S = (process.env.SWITCHYARD_TESTS ??= slash(tmpdir()) + "/switchyard-tests");
const built = `${process.env.CARGO_TARGET_DIR ? slash(process.env.CARGO_TARGET_DIR) : ROOT + "/src-tauri/target"}/release`;
export const EXE = (process.env.EXE ??= built + "/switchyard.exe");
export const SETUP = built + "/bundle/nsis/Switchyard_0.1.0_x64-setup.exe";
export const BASH = process.env.BASH_EXE || "C:/Program Files/Git/bin/bash.exe";
/** Runs start.sh or stop.sh for the copy with this debug port. */
export const script = (file, env = {}) => spawnSync(BASH, [`${HERE}/${file}`], { env: { ...process.env, ...env }, encoding: "utf8" });
