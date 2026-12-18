# Seamless Accounts

## Account order

Open **Accounts → Add account**. Choose a Claude or Codex subscription or API key.
Give it a short name. Use the browser sign-in flow for a plan or paste a key in the
masked field. Repeat for each account. Tap a key to manage it. A Codex card's
**Details** lets you reconnect that login or remove an added subscription.

The arrows change priority immediately. New keys start last. A key above a plan
can be billed first. In the auto-switch settings, enable resume and **Use account
order across providers**. Turn on **Include paid keys in account order** to allow
separately metered usage. Both choices are off on a fresh installation.

New interactive chats can follow this list or use a manual selection. In a chat,
use the account button above the message box. Changing credentials reopens that
session. A provider change shares recent history with the new provider, which
can read previous messages and tool results, and sends a continuation. A chat
can remember a different model and reasoning setting for each provider.

On confirmed limits, automatic routing tries eligible accounts in list order.
A waiting chat is checked every minute, including after a plugin reload.
A new message, manual switch, held queue or archived chat stops the retry.
Existing chats stay on their selected billing source until another switch.

## Usage

Select **Details** for each subscription's reset times and spend breakdown.
Claude reports monthly extra usage when available. Codex shows spend limits and
remaining credits for each login. Check the provider's dashboard for API charges.

## Claude subscription profiles

Each account is a `~/.claude-<name>` profile directory, the kind `CLAUDE_CONFIG_DIR=... claude
login` creates. Claude chats in a workspace open through a link to their account's config dir,
which shares history, settings, skills and plugins with `~/.claude` and keeps only its own login.
Switching repoints that link, so open chats keep their history and use the new account from
their next message. Configuration and history are never touched. The only cost is Anthropic's
prompt cache, which belongs to one account, so the first message after a switch is processed
uncached once. That is why the plugin moves a busy chat only when it must and returns to a
higher-priority account after the workspace has been quiet for an hour.

Before any login is replaced, it is saved back into its own profile, including any token Claude
Code renewed while it was in use, so switching back never needs a new sign-in. A live login with
no profile gets one automatically.

## Projects and workspaces

Use a Claude card's menu to limit a subscription to certain projects. The **Claude
accounts** workspace control narrows those choices for one workspace. These rules
apply to Claude subscription profiles. Only allow mixed routing for work that can
be shared with all configured destinations.

## Requirements

Paseo 0.21.5 needs local TCP access and the selected CLIs on the daemon.
Use file-based credentials. Existing Claude profiles and host logins are detected.

## Data and permissions

Use a trusted Paseo connection for account setup. The plugin stores credentials
in private files under the daemon user's home, including the original CLI homes
and `~/.local/share/seamless-claude-accounts`. The host reads Claude usage from
Anthropic, the default Codex usage report from Paseo and added Codex usage from
ChatGPT. Account names, usage and status go to the app. Waiting turns are saved
as identifiers with their cooldowns. Any process running as the daemon user can
read the files. Only install trusted plugins and tools.
