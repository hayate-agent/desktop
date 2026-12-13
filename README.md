# Hayate Desktop

Linux x64: extract the archive, run `./Hayate/hayate` for the integrated local agent, or `./Hayate/hayate --server=https://your-server.example` for an isolated remote window. Combine `--local` with one or more `--server=` flags to open both. Run `./Hayate/hayate-agent` for the standalone terminal. The desktop uses its own profile in the Electron user data directory. No model or cloud credential is included.

Build from sibling `desktop`, `webui`, `core`, `plugins` checkouts with Node 22.19+ and Git. From this directory use `npm ci --allow-remote=root` and `npm run pack:linux`. The result is `dist/hayate-linux-x64.tar.gz`. The SDK archive is pinned by commit and lockfile integrity. Use matching WebUI and Plugins releases with the private desktop gateway. For development, build WebUI and Core first, then `npm start` and `node desktop.integration.mjs` with a display. Cross-origin sign-in redirects are not supported by the remote window yet.
