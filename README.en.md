# api-router

[한국어](README.md) | English

A Claude Code mod. It shows your subscription usage (5-hour, weekly, and per-model weekly) in a strip above the chat box and in a dashboard. When your weekly limit is nearly used up, it sends heavy writing work to the **Claude Message Batches API with your own API key** (half price). It also estimates your API credit and promotional credit balances.

> **⚠️ Real charges**
>
> Everything this mod sends to the API is **billed to your own API key**. Promotional credit is used first, then purchased credit.
> Routing level 3 (operator mode) and switching the main conversation to the API can spend **several dollars per hour** of work.
> Start with **level 2** and keep `delegate` on `ask`.
> The amounts shown are estimates. Use `/api-router sync` to correct them to the console values.

![api-router dashboard](assets/screenshot-dashboard.png)

## Installation

Open Claude Code in your terminal and enter this at the prompt.

```
/plugin install api-router --marketplace techkwon/api-router
```

Answer `y` to `Add marketplace?` and choose user (the default) as the scope.

The latest Claude Code is recommended (on older versions some features, such as deleting the key and the automatic request for sync, fall back to a substitute behavior).

The minimum Claude Code engine version is 2.1.335. Older CLIs (for example 2.1.322) fail `claude plugin validate` with `"tool.run" is not an event`.

To install from a shell:

```bash
claude plugin install api-router --marketplace techkwon/api-router
```

In the desktop app, click **+** next to the prompt → Plugins → Add marketplace, enter `techkwon/api-router` → Add plugin.

## Initial setup

1. **API key:** Run `/api-router key` to open an input field and paste a key created in the Claude Console. The key is stored only in the `~/.claude/api-router/key` file and does not remain in the conversation.
2. **Balance:** Enter the values shown on the console billing page (platform.claude.com/settings/billing).
   - `/api-router balance <purchased credit> [promo credit]` Example: `/api-router balance 50.00 80.00`
   - Or press `b` in the dashboard (sync with console values)
   - Or `/api-router sync`: Claude reads **only the numbers** from the console billing page (purchased credit balance, and promo credit remaining, total and expiry) and sets them. If a sign-in is needed you sign in yourself; the payment method, address, names and anything else on the page are not read or stored.
3. **If you have promotional credit,** enter `promoBudget` (amount granted) and `promoGranted` / `promoExpires` (grant date and expiry date) in `/plugin configure api-router@techkwon`. If it is 0, the promo portion is hidden.

## Usage

| Command | What it does |
|---|---|
| `/api-router` | Open the dashboard |
| `/api-router status` | Summary of usage and balance |
| `/api-router on` / `off` / `auto` | Turn API routing on, off, or auto (turns on when weekly usage reaches the threshold %) |
| `/api-router ask [opus\|sonnet\|haiku\|fable] <question>` | Call the API right away with no model turn (works even when your subscription is used up) |
| `/api-router batch [model] <question>` | Send one batch request |
| `/api-router result <batch id>` | Retrieve batch results |
| `/api-router sync` | Claude opens the console billing page in a browser and sets the balances (only the numbers are read; you sign in yourself) |
| `/api-router level 1` / `2` / `3` | How much to send when API is ON: large writing tasks only / writing tasks + multi-step file tasks (default) / operator mode: all execution, code included, to api-worker (dashboard z·c·v) |
| `/api-router delegate ask` / `auto` / `off` | How file and command tasks are handed to api-worker when API is ON: ask first / hand off without asking / don't hand off (dashboard q·w·e) |
| `/api-router main on` / `off` / `auto` | Send this session's main conversation through your API key / use the subscription only / auto (API when the limit reaches 100%, back to the subscription after it resets) |
| `/api-router lang auto` / `ko` / `en` | Display language: automatic / Korean / English (applies to command output, the dashboard, the status band and the key input) |
| `/api-router help` | List the commands |

### Display language

The language of the screens and command output is chosen in this order, and the first match wins:

1. The value set with `/api-router lang ko` or `en` (stored and kept for later sessions; `auto` clears it)
2. The `uiLanguage` plugin option
3. Claude Code's language setting
4. The system locale
5. Korean if the time zone is `Asia/Seoul`
6. English otherwise

The instructions sent to the model are always in English, and the model replies in the user's language.

### Automatic switching when your subscription limit is used up

- **Main conversation:** When the 5-hour or weekly limit reaches 100%, the mod sends each step of the conversation to the Claude API with your API key and returns the answer in its place. After the limit resets, it goes back to the subscription from the next step. If the API ON/OFF switch is OFF, it does not switch. In a terminal, you can start with the API from the beginning using `API_ROUTER_MAIN=on claude`.
- **`api-router:api-worker` subagent:** A subagent that always runs on your API key (Sonnet). It can read, write, and edit files and run shell commands.
- Even when the main conversation goes through the API, it uses the original system prompt created by Claude Code as is and turns on adaptive thinking. The tools are Read, Write, Edit, Bash, Agent, WebFetch, WebSearch, Skill, and TodoWrite (MCP connector tools are left out because their input format can't be known). api-worker uses only Read, Write, Edit, and Bash.
- Answers appear all at once (not streamed character by character), and because the entire conversation is sent at list price at every step (with caching), longer conversations cost more.

When API routing is on, Claude follows the `api-routing` skill and sends tasks such as bulk question generation, summarization, and translation through the batch tool. When it is off, the model's batch tool sends nothing.

## Things to know

- **Amounts are estimates.** They are calculated from the token usage in responses and the official unit prices. Re-syncing with the console values from time to time resets the error to zero.
- **Your API key is stored unencrypted.** It sits as plain text in `~/.claude/api-router/key` (Windows: `%USERPROFILE%\.claude\api-router\key`), so anything running as your user can read it. To delete it, clear it in the key pane (`/api-router key`) or remove the file. Use a **dedicated key** for this mod that you can revoke in the Console.
- **It uses a private usage endpoint.** Per-model weekly usage (e.g., Fable) is read every 5 minutes from the private endpoint used by Claude Code's `/usage` (`api.anthropic.com/api/oauth/usage`). The mod does not see your token; it authenticates through the Claude Code engine's `authorize` feature. This endpoint is not in the official documentation, so it may change. If it does, the usage cells show "–" and automatic switching falls back to the session's own readings.
- **Amounts are kept in one file per computer.** `~/.claude/api-router/ledger.json` (Windows: `%USERPROFILE%\.claude\api-router\ledger.json`) is shared by all sessions on that computer. Other computers keep their own; use `/api-router sync` to line them up.
- Please use **your own API key and your own credits**. Credits can only be used by the account owner and cannot be transferred to others (Anthropic credit terms).
- This is not an official Anthropic product.

## Windows

- The install commands are the same as on macOS and Linux.
- On Windows the display language may be detected as English. To use Korean, run `/api-router lang ko`.
- `~` in paths means `%USERPROFILE%`. Example: `%USERPROFILE%\.claude\api-router\key`
- The `usage endpoint: …` line in the status band shows whether usage reading works.
- Please report problems on GitHub Issues: https://github.com/techkwon/api-router/issues

## Updating

```
/plugin marketplace update techkwon
/plugin update api-router@techkwon
```

Then start a new session.

## Development

```bash
claude plugin validate .
claude plugin test .
```

The icon GIFs (`hooks/icons.ts`) are converted from images drawn with Codex image generation.

License: MIT
