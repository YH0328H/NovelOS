# NovelOS Phase 1-E desktop foundation

2026-11-19, Windows 11 Pro x64 build 26200. The desktop launches a single Tauri window pointed at an independently started loopback Vite server. It reuses the React shell and provides hash-based entry routes, native keyboard links with visible focus, an active route, and honest placeholders. API status is based on the typed canonical health response, not demo data.

- npm CLI 2.12.6, Rust Tauri 2.12.7 and tauri-build 2.7.6 are pinned. No existing npm versions changed. Cargo locked 427 external packages across targets. Added no JavaScript Tauri API dependency, plugins, shell/file permissions, remote IPC capability, sidecar manager, or installer. Direct Tauri components use Apache-2.0 OR MIT.
- Vite binds `127.0.0.1:1420` and sends the same development CSP as the Tauri configuration. The allowed connection targets are the local Vite/HMR origin and loopback API ports 8000 and 18000. Production CSP does not enable HTTP access. No release-mode connectivity is claimed.
- VS 2022 Build Tools v143 14.44.35207 and Windows SDK 10.0.26100.0 installation exited 0. WebView2 157.0.4341.60 was already installed. Project-local Rust 1.100.0 x86_64-pc-windows-msvc, Cargo 1.100.0 and rustup 1.29.3 were verified without changing global PATH. Initial Rust download stalled; resumed official byte ranges and verified the assembled SHA-256. A standalone compile failed with E0463 (no std/core); the completed rustup toolchain fixed it.

| Check | Result |
| --- | --- |
| `npm install` pinned CLI with `--ignore-scripts` | 0; 2 packages installed |
| `npx --no-install tauri info` | 0; WebView2, MSVC, Rust, Cargo and versions detected; external latest-version lookup timed out |
| `cargo generate-lockfile` | 0; committed lock used by subsequent commands |
| `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` | 0 |
| `cargo clippy --offline --locked --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings` | 0 |
| `cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` | 0 with completed Rust toolchain; actual x64 Windows executable built |
| `npm run lint`, `npm run format:check`, `npm run type-check`, `npm test`, `npm run contracts:check`, `npm run build` | Each 0; 2 tests passed, including the desktop permission boundary |

The stage commit includes desktop code, manifests, locks, Windows guide, and this evidence. Generated schemas and executable are ignored. Full registry advisory auditing was not run; npm audit would disclose the dependency inventory and was not authorized for transfer. This is not an assertion that dependencies have no vulnerabilities. Actual window and offline behavior are recorded in the final acceptance report.
