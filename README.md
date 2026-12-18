<div align="center">

# Seamless Accounts for Paseo

**Choose Claude Code or Codex, on a subscription or an API key, in the same Paseo chat.**

[![CI](https://github.com/ChoqueCastroLD/paseo-seamless-claude-accounts/actions/workflows/ci.yml/badge.svg)](https://github.com/ChoqueCastroLD/paseo-seamless-claude-accounts/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Paseo](https://img.shields.io/badge/paseo-%E2%89%A50.21.5-6f42c1)](https://paseo.sh)
[![Platforms](https://img.shields.io/badge/platforms-Linux%20%7C%20macOS*-lightgrey)](#requirements)

<img src="assets/accounts.png" alt="The Claude accounts screen: five numbered accounts with 5-hour and 7-day usage meters, two of them in use" width="900">

</div>

---

## Table of contents

- [Why](#why)
- [Features](#features)
- [Screenshots](#screenshots)
- [Requirements](#requirements)
- [Installation](#installation)
- [Usage](#usage)
- [Switch this chat](#switch-this-chat)
- [Add an API key](#add-an-api-key)
- [Usage and credits](#usage-and-credits)
- [Priority and projects](#priority-and-projects)
- [Cost of a switch](#cost-of-a-switch)
- [Automatic switching](#automatic-switching)
- [How it works](#how-it-works)
- [Security](#security)
- [Limitations](#limitations)
- [Development](#development)
- [Acknowledgements](#acknowledgements)
- [License](#license)

## Why

When a Claude account runs out of its 5-hour or weekly allowance, every chat on it stops. The
usual fixes cost you context: log out and back in, restart each chat under another
`CLAUDE_CONFIG_DIR`, or hand the work over to a fresh session.

This plugin gives every workspace a link to its account's config dir and repoints that link to
switch. Claude Code follows the link on its next request, so running chats change account with
their history intact and nothing restarts. When a chat hits its limit, the plugin can switch for
you and tell the chat to carry on.

## Features

- **Per-chat provider and billing.** Move between Claude Code and Codex with a handoff, or
  change credentials on the same model without sending a message.
- **Claude subscription rotation.** Open chats on the workspace's plan follow its account
  link on their next turn. Each additional Codex login or API key has a separate CLI profile.
- **One account order.** Stack any mix of Claude plans, Codex logins and keys. Move entries
  up or down from Accounts. New keys start last. A key moved higher can incur charges earlier.
- **Accounts per project and per workspace.** Keep a work account for the work project only, or
  pick the accounts of a single workspace from its header. Everything is allowed by default, so
  new and quickly created workspaces just work. Open chats follow every change immediately.
- **Automatic failover.** When a chat stops with _"You've hit your session limit"_ (or its weekly,
  Opus, Sonnet or Fable limit), the plugin checks the next eligible account in order.
  Ordered routing retries a waiting chat once capacity returns.
- **Preemptive thresholds.** Optionally switch before the limit, when the 5-hour window reaches
  one percentage or the 7-day window reaches another, whichever comes first.
- **Live usage meters.** Each account shows its 5-hour and 7-day usage, the weekly allowance of
  each model that has one (such as Fable), and when each window resets. Plans without a 5-hour
  limit, like Ultra with a verified account, read "no limit" there. The last reading of an idle
  account is kept, so you still see where it stood.
- **Add accounts from Paseo.** Name a profile and follow the Claude or Codex sign-in flow.
  Add, replace and remove API keys from the same screen.
- **Tokens never go stale.** Claude Code rotates refresh tokens while an account is live. The
  plugin saves them back into that account's profile, so switching back never needs a new login.
- **No account is ever lost.** A live login without a profile is saved into one before anything
  replaces it.
- **Everywhere in Paseo.** A sidebar row with the active account and its 5-hour usage (7-day on plans without a 5-hour limit), a full screen,
  a settings page, `⌘K` entries for every account, and `/account <name>` (or `/cuenta`) in the
  composer. Each automatic switch leaves a note in the chats it touched.
- **English and Spanish**, following the device language or a setting.
- **Desktop, web and mobile.** Built from React Native primitives and the host theme.

## Screenshots

### Accounts on mobile

These examples use sample data. The middle screen shows the billing warning that appears
when automatic key use is enabled and a key comes before a subscription.

<table>
  <tr>
    <td width="33%"><img src="assets/phone-add-account.png" alt="Add a Claude or Codex subscription or API key"></td>
    <td width="33%"><img src="assets/phone-priority.png" alt="Reorder seven accounts with a warning about paid priority"></td>
    <td width="33%"><img src="assets/phone-manage-key.png" alt="Replace or remove a saved Claude API key"></td>
  </tr>
</table>

### Claude subscription controls

The original Claude screens below use sample accounts and projects.

<table>
  <tr>
    <td width="50%"><img src="assets/workspace.png" alt="The Claude accounts button in a workspace header, choosing which accounts that workspace may use"></td>
    <td width="50%"><img src="assets/projects.png" alt="Limiting an account to selected projects"></td>
  </tr>
  <tr>
    <td align="center"><sub>Pick the accounts of one workspace from its header</sub></td>
    <td align="center"><sub>Limit an account to some projects</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/actions.png" alt="The actions of an account: move in the priority order, where to use it, rename"></td>
    <td width="50%">
      <img src="assets/phone-accounts.png" alt="The accounts screen on a phone" width="49%">
      <img src="assets/phone-sidebar.png" alt="The sidebar on a phone, showing the active account and its 5-hour usage" width="49%">
    </td>
  </tr>
  <tr>
    <td align="center"><sub>Reorder, restrict or rename an account</sub></td>
    <td align="center"><sub>The same screen and sidebar row on a phone</sub></td>
  </tr>
</table>

## Requirements

- Paseo 0.21.5 with plugins enabled. Cross-provider moves and Codex usage use the daemon’s
  installed client, local credential and loopback TCP listener. This adapter depends on the
  host version.
- The CLI for each provider you want to use. Existing host sign-ins are discovered automatically.
  Each added Codex subscription uses a private file-based home.
- Linux or macOS with file-based credentials. The profile switcher cannot manage macOS
  Keychain logins. Use the standard Anthropic and OpenAI providers for key mode.
- Node.js 22.18 or later for the key helper and tests.

## Installation

Install the plugin from the upstream repository on the daemon machine.

```sh
paseo plugin add git:ChoqueCastroLD/paseo-seamless-claude-accounts
```

To install a local checkout instead, run the following commands.

```sh
git clone https://github.com/ChoqueCastroLD/paseo-seamless-claude-accounts.git
cd paseo-seamless-claude-accounts
paseo plugin install "$PWD"
```

Run `paseo plugin ls` to check that the plugin is running. It keeps the
`seamless-claude-accounts` ID and existing Claude settings.

## Usage

Open **Accounts** from the sidebar or command center. The workspace header and
`/account` manage Claude subscription profiles.

| Action                        | Where                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------- |
| Switch account                | **Use first** on a card, `⌘K` → _Use: you@example.com_, or `/account work`       |
| Add an account                | **Add account**, select the provider and billing source, then follow the prompts |
| Renew an expired sign-in      | **Sign in again** on the card                                                    |
| Change the priority order     | **Account order** → up or down arrows. Longer lists have a move-to-top button.   |
| Limit an account to projects  | **⋯** on a card → **Where to use it…**                                           |
| Choose a workspace's accounts | **Claude accounts** in the workspace header (the workspace menu on phones)       |
| Rename or remove a profile    | **⋯** on a card                                                                  |
| Configure automatic switching | **Settings → Plugins → Seamless Accounts**, or the summary card on the screen    |

`/account` without an argument reports the active account. The argument matches a profile name
or the start of an email address.

Profiles you already have are found automatically: any `~/.claude-<name>` directory created with

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude login
```

shows up as the account `work`.

## Switch this chat

Select the **Claude · Plan** or **Codex · Plan** button above the message box. Choose
the provider and billing source, then confirm. Wait for pending work, permissions and
queued messages to finish first. The command shortcuts perform the same actions immediately.

| Target                        | Command             |
| ----------------------------- | ------------------- |
| Claude workspace subscription | `/route claude`     |
| Native Codex subscription     | `/route codex`      |
| Claude API key                | `/route claude-key` |
| Codex API key                 | `/route codex-key`  |

**Change billing** reopens the same provider session and preserves the local transcript.
It sends no new prompt. The next turn uses the new credentials.

**Switch and continue** sends one continuation request on the destination provider,
which can incur costs. Paseo keeps the same chat and workspace, starts a new provider
session and includes recent context. When you return, the plugin asks for the last
model and explicit reasoning level used there. Permissions follow the destination.
The new provider may read previous messages and tool results via the chat-scoped
`earlier_chat` tool or the host's existing transcript tool. Only switch if you can
share that history with the target provider. Private reasoning, active processes
and provider caches do not transfer. Check the timeline before retrying a failed handoff.

## Add an API key

In **Accounts → Add account**, choose Claude or Codex under API keys. Enter a
short name and paste the secret into the masked field. Select **Save**. The provider
checks the key on first use. Tap a key in the list to replace it or remove it. Switch
any chats using a key away from it before removing it. Reopen sessions to pick up
a replaced key. The optional terminal helper still manages the original unnamed keys.

For subscriptions, use **Add account** and choose a provider. Claude gives you a
link and a code to paste back. For Codex, copy the device code and open the sign-in
page. The form closes after approval. **Details** on a Codex card lets you reconnect
that specific login or remove an added account. Host sign-in stays separate.

## Usage and credits

**Accounts** shows each Claude profile's monthly extra use, cap and remaining amount
when reported. Arithmetic uses the integer amounts and decimal precision supplied by
the API. A missing cap stays unknown. Extra usage and model allowances are independent
of the five-hour and weekly thresholds. The reading time tells you how old the numbers are.

The host Codex card uses Paseo's native report. Added accounts read the same usage fields
with their own login. Cards show the remaining balance. Select **Details** for resets,
spend caps and amounts used. Display rounding leaves the underlying numbers unchanged. API key charges belong to the provider's billing dashboard.

## Priority and projects

Each Claude workspace uses the first account in the list that it may use and that
still has allowance left; when that account runs out its workspaces move to the next one, and when
an earlier account frees up they move back. **Use first** on a card puts that account at the top.
The order starts with the account already in use, so installing the plugin changes nothing.

**Every account is allowed everywhere by default.** You narrow that in two places:

| Where                                                  | What it sets                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| **⋯ → Where to use it…** on an account card            | The projects that may use the account. Projects created later still start with every account. |
| The **Claude accounts** button in a workspace's header | The accounts this one workspace may use, or **Same as the project** (the default).            |

A new workspace follows its project, so one created in a hurry, or by an agent through the SDK,
needs no extra step and never breaks a flow: in a new project it may use every account, and in a
project you restricted it follows that project's rule. Pick its accounts from the header button
before sending the first message to start it on the right one. Rules that would leave a workspace
no account at all are ignored. Accounts you limited to some projects are kept away from chats
outside any project, and from your terminal, while an unrestricted account exists.

Every change applies to open chats without restarting them. Each workspace's chats use a link as
their config dir, and switching the workspace's account repoints the link. Claude Code keeps its
token in memory and checks the login file again at the start of each turn, so a chat uses the new
account from its next message.

## Cost of a switch

This section covers Claude subscription rotation. Conversations, `settings.json`, skills, plugins
and `CLAUDE.md` live in `~/.claude`, which every account's config dir links to; each account dir
only keeps its own login and its own copy of `~/.claude.json`, refreshed from yours whenever the
account is put to use.

Nothing is re-read either: every message already sends the whole conversation. What a switch
changes is Anthropic's prompt cache, which belongs to one account. The first message a chat sends
on its new account processes its context uncached, once, against that account's allowance; after
that it is cached again. No plugin can carry a cache between accounts.

So the plugin only switches a busy chat when it must:

| Switch                            | When it happens                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| An account hits its limit         | At once: the chat cannot continue otherwise.                                                                              |
| **Use first**                     | At once: your choice.                                                                                                     |
| Back to a higher-priority account | Once the workspace's chats have been quiet for an hour, when Claude Code's cache has expired and switching costs nothing. |
| Before the limit (thresholds)     | At once, if you turn it on. Off by default for this reason.                                                               |

## Automatic switching

In Accounts, tap the auto-switch summary. Enable automatic switching, resume and
**Use account order across providers** to follow the mixed list. Enable **Include paid keys in
account order** to allow metered charges. Both additional switches start off on a new install.

New interactive drafts have a **Use account order** choice. Manual choices override it for
that draft. Existing chats keep their current provider and billing until you switch or a limit
is reached. On a confirmed limit, the plugin tries eligible accounts from the top, skipping
blocked logins. A higher key can be billed before a plan. The plugin avoids promoting a lower
key past a subscription with unknown usage. Claude workspace restrictions apply to Claude
subscriptions. Provider handoffs share history, so only enable them for work that can be shared.

A handoff sends one continuation. A second limit on a new destination can advance again.
A chat waiting for capacity is checked every minute and after a new login or key. To stop a
pending retry, send a new message, change accounts or turn off resume. Reopening the plugin
rechecks the last turn, queue and chat status before resuming. An automatic key selection
remains in effect for that conversation until another switch. Switch back manually to stop
metered billing on the next turn.

The following settings govern Claude subscription rotation.

| Setting                             | Default         | Effect                                                                                                                            |
| ----------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Switch when a chat hits its limit   | On              | Moves that chat's project to the next account in priority order. Accounts that hit a limit are skipped until their window resets. |
| Resume the chats that stopped       | On              | Sends the resume prompt to each chat that stopped at the limit, once per failed turn in ordered mode.                             |
| Resume prompt                       | `continue`      | The message sent to resume a chat.                                                                                                |
| Switch before the limit             | Off             | Checks the active account on a timer.                                                                                             |
| 5-hour window threshold             | 90%             | Switches when the session window reaches this. _Only at the limit_ turns it off.                                                  |
| 7-day window threshold              | 95%             | Switches when the weekly window reaches this. _Only at the limit_ turns it off.                                                   |
| Go back to higher-priority accounts | On              | Switches back to an account earlier in the list once it frees up.                                                                 |
| Check usage every                   | 3 minutes       | How often the thresholds and the priority order are checked.                                                                      |
| Language                            | Device language | English or Spanish.                                                                                                               |

A preemptive switch only lands on an account that is below both thresholds, so two accounts
never trade places on every check. If no account is ready, the plugin posts a notice.
Automatic waiting and retries require ordered routing in a foreground workspace.

Limit detection reads the notice Claude Code prints in place of an answer. It only matches a
short message that ends the turn, so a reply that merely talks about limits never triggers it.

## How it works

```text
workspace chats ──► lanes/<workspace>  link, repointed in one rename on a switch
                          │
                          ├──► ~/.claude                 the account in use outside workspaces
                          └──► accounts/<name>           every other account
                                  ├── .credentials.json  its own login
                                  ├── .claude.json       its own copy of your settings file
                                  └── everything else    links into ~/.claude
```

1. **Profiles** are directories named `~/.claude-<name>`, each with its own
   `.credentials.json` and `.claude.json`, exactly what `CLAUDE_CONFIG_DIR=… claude login`
   leaves behind. They hold each account's login while it is not in use.
2. **Config dirs.** Every account in use gets one. The account in use outside workspaces lives in
   `~/.claude` itself; any other lives in `~/.local/share/seamless-claude-accounts/accounts/<name>`,
   which links to every entry of `~/.claude` (history, settings, skills, plugins) except the
   login and the refresh lock.
3. **Workspaces** open their Claude chats with `CLAUDE_CONFIG_DIR` set to a link under
   `~/.local/share/seamless-claude-accounts/lanes/`, through a Paseo `agent.open.before` hook.
   A switch repoints the link with a temporary link and a rename. Claude Code resolves it on
   every request, so open chats move on their next message.
4. **The login in `~/.claude`** changes when the account in use outside workspaces does. The
   chosen profile's credentials are written over `~/.claude/.credentials.json` with a temporary
   file and a rename, so no reader sees half a file, and its `oauthAccount` block goes into
   `~/.claude.json` so Claude Code shows the right address.
5. **Before any login is replaced**, it is saved back into the profile that owns it, matched by
   account and organization. A token is only copied forward in time, never over a newer one.
6. **One account, one login file.** All chats on an account share one credential file and one
   refresh lock, as Claude Code expects, so a token renewal in one chat never invalidates
   another.
7. **Usage** comes from the same endpoint Claude Code's `/usage` reads, with each account's own
   token. Readings are cached for a minute and a refusal backs off for ten.
8. **Failover** listens to Paseo's `agent.turn.after` hook. The first chat to hit a limit
   switches; chats that hit it in the same moment follow that switch instead of starting another.

`CLAUDE_CONFIG_DIR` set on the daemon is respected: that directory is then the live one. A chat
started with its own `CLAUDE_CONFIG_DIR` is left alone.

## Security

- Use a trusted Paseo connection. When you add an account, the app passes your API key or
  Claude authorization code to the daemon, or shows a one-time Codex device code. Stored keys
  and account tokens stay out of the app. The daemon stores them in private files on disk.
- The plugin reads Claude usage and profile data from `api.anthropic.com`. It reads the
  default Codex usage report through Paseo and requests usage for each additional Codex
  login from `chatgpt.com/backend-api/wham/usage` using that login's own token.
- Moving a chat across providers shares recent context and gives the destination access to
  earlier messages and tool results. Automatic handoffs and automatic use of paid keys each
  require explicit opt-in. Claude project rules only restrict Claude subscriptions.
- One account's tokens are never written into another account's profile. Whose a login is comes
  from the refresh token last seen there, else from Anthropic, else from the account block in the
  settings; when none can tell, nothing is copied. A login the plugin cannot place is copied to
  `~/.local/share/seamless-claude-accounts/trash` before anything replaces it.
- Every file written is owner-only: credentials and settings `0600`, new profiles `0700`. A
  replaced file never ends up with a looser mode than it had.
- Writes are atomic and serialized. Profile names are validated on the daemon before they touch
  the file system.
- Removing a Claude subscription moves its profile to
  `~/.local/share/seamless-claude-accounts/trash`. Removing an API key or a named Codex
  login deletes the corresponding local credential file. Switch affected chats away first.
- The CLIs handle token renewal. The plugin saves renewed Claude logins to their profiles.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Limitations

- **Claude subscription profiles follow workspaces.** Provider and API billing choices are per chat.
- **Chats opened before their workspace had a link** (before 1.4, or before the plugin was
  installed) are reopened once, automatically, the first time they are idle: Paseo resumes the same
  conversation and the session opens through its workspace link. Chats with a turn running or a
  permission pending are left until they are idle.
- **Paseo has no plugin hook in the new-workspace form**, so the account picker lives in the
  workspace header, available the moment the workspace exists.
- **A rare race with token renewal.** If Claude Code renews the old token in the same instant,
  its write can win. The plugin detects this and reports it; switching again fixes it.
- **macOS Keychain logins are not supported.** The plugin reads and writes the credential file.
- **A model's weekly limit counts for the whole account.** Accounts follow workspaces, not models,
  so when a chat runs out of its Fable allowance the workspace moves to another account until that
  allowance resets, even though other models could still run there. Model allowances do not
  trigger the preemptive thresholds.
- **Auto-resume replays nothing.** The resume prompt is a new message; attachments and tool
  effects of the stopped turn are not repeated.

## Development

```sh
npm install
npm run check        # typecheck, lint, formatting and tests
paseo plugin reload seamless-claude-accounts
paseo plugin logs seamless-claude-accounts
```

| Path                          | Runs in           | Contents                                                                          |
| ----------------------------- | ----------------- | --------------------------------------------------------------------------------- |
| `index.server.ts`, `server/`  | Daemon subprocess | Profile store, usage reader, login flow, failover                                 |
| `index.client.tsx`, `client/` | Paseo app         | Screen, settings, sidebar, dialogs, timeline note, strings                        |
| `shared/`                     | Both              | RPC contracts, settings schema, name and usage helpers                            |
| `tests/`                      | Node test runner  | Unit and integration tests against temporary home directories and a fake `claude` |

The tests never touch your real `~/.claude`. They run with Node's built-in test runner and type
stripping, so there are no test dependencies.

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Acknowledgements

This project started as a fork of
[kostilal/paseo-claude-accounts](https://github.com/kostilal/paseo-claude-accounts), which
switches accounts by giving each one its own config directory. That design restarts chats on
every switch; this plugin was rewritten around config dirs reached through links that can be
repointed under running chats, and shares no source code with it. The idea, and the details of the usage endpoint, are owed to that project.

## License

[MIT](LICENSE)
