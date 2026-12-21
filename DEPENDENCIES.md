# Dependencies

Versions are from the lock files, 2026-12-20. Nothing here is a service, and nothing is downloaded when the app runs.

## Shipped in the program

| Part | Version | License | Used for |
|---|---|---|---|
| tauri | 2.13.1 | Apache-2.0 or MIT | Window, tray and the link between window and Rust |
| tauri-plugin-dialog | 2.9.0 | Apache-2.0 or MIT | File and folder pickers |
| tauri-plugin-single-instance | 2.5.5 | Apache-2.0 or MIT | A second start opens the running window |
| webview2-com, windows | 0.39.1, 0.62.2 | MIT; MIT or Apache-2.0 | Screenshots, notifications, folder watch, job objects, Recycle Bin, voice typing |
| portable-pty | 0.9.0 | MIT | Real terminals |
| keyring | 3.6.3 | MIT or Apache-2.0 | API keys in Windows Credential Manager |
| ureq | 3.6.0 | MIT or Apache-2.0 | HTTP to model servers |
| rustls, ring, rcgen | 0.23.49, 0.17.14, 0.14.12 | Apache-2.0, ISC or MIT | TLS and the certificate for phone access |
| qrcode | 0.14.1 | MIT or Apache-2.0 | The pairing code |
| serde, serde_json, base64, chrono | 1.0.230, 1.0.157, 0.22.1, 0.4.46 | MIT or Apache-2.0 | JSON, encoding, dates |
| react, react-dom | 19.3.1 | MIT | Interface |
| @tauri-apps/api | 2.13.0 | Apache-2.0 or MIT | Calls from the window |
| @xterm/xterm, addon-fit, addon-search | 6.0.0, 0.11.0, 0.16.0 | MIT | Terminal display, loaded with the first terminal |

With everything they need in turn, that is 274 Rust crates (including ones that only run during the build) and 7 npm packages. All have permissive licenses, except five small crates under MPL-2.0, used unchanged through Tauri. Their license texts are in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), which goes with every copy of the program.

## Only for building

| Part | Version | License |
|---|---|---|
| tauri-build, @tauri-apps/cli | 2.8.1, 2.13.1 | Apache-2.0 or MIT |
| vite, @vitejs/plugin-react | 8.4.4, 6.3.1 | MIT |
| typescript, @types/react, @types/react-dom | 7.1.2, 19.3.4, 19.3.0 | Apache-2.0; MIT |
| NSIS | 3.13 | zlib. Tauri downloads it the first time an installer is built |

## Used if you have it, never bundled

| Program | For |
|---|---|
| WebView2 runtime | Drawing the window. Part of Windows 11; the installer fetches it if it is missing |
| Git | Changes, undo of an agent's work, separate copies |
| Agent programs, Ollama, LM Studio | The agents themselves |
| Edge | Only for the phone tests |

## Left out on purpose

A canvas library, component and animation libraries, a Markdown package, a code editor package, an HTTP server framework, an async runtime of its own, SQLite and a speech model. Small modules in `src/` and `src-tauri/src/` do those jobs, or Windows does.
