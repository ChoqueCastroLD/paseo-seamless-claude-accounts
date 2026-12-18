# Security policy

This plugin handles Claude and Codex OAuth credentials, optional API keys and the local Paseo credential.

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Please do not open a public issue. Use
[GitHub private vulnerability reporting](https://github.com/ChoqueCastroLD/paseo-seamless-claude-accounts/security/advisories/new)
with a description, the affected version and steps to reproduce. You should get an answer within
a week.

## What the plugin does with credentials

- Use a trusted, authenticated Paseo connection. The app sends a pasted key or Claude
  authorization code to the daemon. The app receives the Codex device code during setup.
  Keep those codes private. Stored secrets are never returned to the app by the plugin.
- Named Codex subscriptions use isolated CLI homes. The host sends each login's own
  access token to `https://chatgpt.com/backend-api/wham/usage` with redirects disabled.
  The default Codex login continues to use the native Paseo report.
- The waiting file holds turn and account identifiers, workspace references and cooldowns.
  It contains no messages or credentials.
- The plugin sends Claude usage and profile requests to `https://api.anthropic.com`, each with the access token of the
  account concerned: `GET /api/oauth/usage` for usage, and `GET /api/oauth/profile` to identify a
  login whose token changed. Answers are cached in memory; tokens are not.
- One account's tokens are never written into another account's profile. When the owner of a
  login cannot be established, nothing is copied, and a login about to be replaced is first saved
  to `~/.local/share/seamless-claude-accounts/trash` with mode `0600`.
- Credential and settings files are written atomically with mode `0600`; profile directories are
  created with mode `0700`.
- Refresh tokens are never redeemed by the plugin. Claude Code renews them, and the plugin copies
  the renewed login into its profile.

## Per-chat billing

- API keys entered in Accounts are sent directly to a host RPC. The optional helper accepts
  a hidden terminal prompt or standard input for the original key slots. The plugin stores
  unencrypted credentials in private files under `~/.local/share/seamless-claude-accounts/`
  in `keys/` and `profiles/<name>/`.
  Claude Code reads its key through a helper. Codex reads its own file-based `auth.json`.
  Automatic key use requires explicit opt-in. A key placed above a plan may be billed first.
- Subscription and API profiles share transcript directories, selected configuration and
  tools. Keep your daemon account, plugins, project settings, hooks and CLI binaries trusted.
  Another process running under the same user can read credentials. These directories
  separate logins and do not provide an OS sandbox.
- The plugin calls Paseo's installed SDK on loopback using the daemon's local credential
  to read native Codex usage and start provider handoffs. The app cannot supply an endpoint.
- A provider switch discloses recent context and makes prior chat text and tool results
  available to the new provider. Keep cross-provider failover disabled for sensitive chats.
  Switch API chats back to subscriptions before disabling or removing this plugin.

Paseo plugins are trusted, unsandboxed code. Review the source before installing it.
