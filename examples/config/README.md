# Sample configuration

These files mirror `~/FRIDAY/config/` and contain **no secrets** — API keys are never stored in config files
(they go to the macOS Keychain via Settings → AI, or come from `ANTHROPIC_API_KEY`).

Copy them into `~/FRIDAY/config/` before first launch to pre-configure FRIDAY. Invalid values are rejected at
startup: the bad file is preserved as `*.invalid-<timestamp>` and defaults are used. `authorizedDirectories`
entries edited by hand are honoured; in the app, new entries must be chosen with the folder picker.
