# Hayate Desktop

[Download the latest Linux x86_64 AppImage](https://github.com/hayate-agent/desktop/releases/latest/download/Hayate-x86_64.AppImage). Save it in a writable directory, mark it executable in file properties (or `chmod +x Hayate-x86_64.AppImage`) and open it. This is a standalone application, not an archive. Requires a graphical Linux desktop with Electron system libraries and FUSE or `--appimage-extract-and-run`. The local agent and Node runtime are included; no model weights or accounts are included.

Use Settings → Models & providers to connect to a local OpenAI-compatible endpoint, a subscription via the Pi browser flow, or a gateway. The gateway needs its full API base URL, typically ending in `/v1`. Choose Hayate servers for remote chat by pairing code or password. `--server=https://your-server.example` opens remote-only mode; add `--local` to start the local runtime as well. Local dictation uses FFmpeg and whisper-cli; set `HAYATE_WHISPER_MODEL` to an existing ggml model.

## Apple Silicon

Download the `Hayate-<version>-arm64.dmg` release, open it and drag Hayate to Applications. Use a writable installation (for instance `~/Applications`), not the mounted disk image, for automatic replacement. Starting with 0.2.1 the app checks the selected release source, verifies the DMG checksum, Developer ID and Gatekeeper assessment, and offers a restart. Before replacing the app it verifies the embedded bundle ID, team and version again. The previous application is retained in a hidden `.hayate-update-*` directory beside the installation.

`npm run pack:mac` creates an ad-hoc preview. A trusted macOS signing host runs `python3 sign-mac.py <preview.dmg> --sha256 <approved-digest> --out <private-output-dir>` using `MAC_SIGN_IDENTITY`, `MAC_SIGN_KEYCHAIN`, `MAC_SIGN_PASSWORD_FILE`, `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID`. This signs nested code, submits to Apple, staples the accepted ticket, checks the DMG and mounted app with Gatekeeper and generates the companion `.dmg.sha256` file. No signing credentials belong in the repository or the ordinary build job.

## Updates

The AppImage checks GitHub on startup and every six hours. In Settings → Updates, choose Custom and enter the HTTPS repository URL of a GitHub or Forgejo mirror (not an API URL). For private repositories supply a read-only token; it is encrypted using the OS keyring. Switching repositories does not forward the old token. Custom mirrors must carry signed Hayate releases. A newer stable version is automatically downloaded beside the application and checked against its Ed25519-signed manifest, including size and SHA-256. Only confirming Restart replaces the executable; Later keeps the running version. A backup remains as `.previous`. To roll back, quit and rename that file over the AppImage. Profiles stay in Electron user data.

## Release automation

The two hosts build independently. Forgejo runs `.forgejo/workflows/linux.yml`. The audited source publisher excludes private CI files and preserves the separately administered [GitHub release workflow](https://github.com/hayate-agent/desktop/blob/eb86988af22b3a4cb590eb4607ab4fa058baac3c/.github/workflows/build.yml) (workflow blob `2ee21c4538f15f66685788ae21cdcde11ea99bcc`). It runs on public main after source sync, builds and tests the AppImage with read-only permissions, then uses a separate release job to invoke `node release.mjs` with GitHub's API URL, scoped token and dedicated signing secret. Neither host needs the other host's signing key.

## Builds

From sibling desktop, webui, core and plugins checkouts with Node 22.19+, curl, Git and squashfs-tools, run `npm ci --allow-remote=root`, `node --test updates.test.mjs` and `npm run pack:linux`. The result is `dist/Hayate-x86_64.AppImage`. The SDK archive and AppImage runtime are pinned by integrity. For a smoke test with a display and Playwright installed in the WebUI checkout: `HAYATE_TEST_EXE="$PWD/dist/Hayate-x86_64.AppImage" node desktop.integration.mjs`. Each main build publishes a release for a new package.json version. Published versions are immutable: bump the version before shipping another build. Release assets are the AppImage, `update.json` and `SHA256SUMS`.
