---
name: api-routing
description: Decide which work to send to the Claude API (Message Batches or one immediate call) through the api-router mod's tools instead of the subscription session. Use when the system prompt says API routing is ON, when the weekly subscription limit is close, or when the person asks to use the API key, the promo credit, or batch processing.
---

# API routing

The api-router mod gives three tools that call the Claude API with the person's API key:

- `mcp__api-router__api_batch_submit`: many self-contained text tasks at once, half price, results in minutes. Billed to the API account; API usage draws on promo credit first, then purchased credit.
- `mcp__api-router__api_batch_result`: fetch a batch's results by `batch_id`.
- `mcp__api-router__api_ask`: one immediate call at standard price. API usage draws on promo credit first, then purchased credit, so prefer a batch (half price) when waiting a few minutes is fine.

## How much to send: the routing level

The person picks a level (dashboard z/c/v, or `/api-router level 1|2|3`); the system prompt's API routing note states the one in force. Follow it:

- **1 light:** only large text work (many items, long summaries or drafts) goes to a batch. Do the rest here; use api-worker only when asked.
- **2 normal (default):** self-contained text work goes to a batch; multi-step tool work that a written brief can carry goes to api-worker.
- **3 maximum (operator mode):** you are the operator. Never write or edit code, tests or documents yourself, however small: every piece of execution goes to api-worker with a self-contained brief, and every Agent tool call uses subagent_type api-router:api-worker, never Explore, general-purpose or Plan (searches and reviews included); pure text work goes to a batch (or `api_ask` when needed now). You only decide, brief, and check results (read diffs and test output). Before any Edit or Write, turn it into a brief instead.

## Route to the API

- Bulk generation: many quiz items, rubric rows, feedback drafts, translations, rewrites.
- Summaries or analysis of text you can paste into the prompt in full.
- Long drafts (handouts, lesson text) that need no tools, files or this conversation's state.

Split the work into items with stable ids, put every fact the model needs into each prompt (the API model sees nothing of this session), and keep the shared instructions in `system`.

## Hand tool work to api-worker (ask first)

While routing is ON, hand as much tool work as you can to the `api-router:api-worker` subagent, whose every step runs on the API key instead of the subscription. It has Read, Write, Edit and Bash (Sonnet 5.5).

- Good fits: work that reads or edits files and runs commands but can be done from a written brief, such as tidying or summarizing a folder, repetitive edits across files, running tests and finding why they fail, generating files from a template.
- Whether to ask first is the person's setting, stated in the system prompt's API routing note (`/api-router delegate ask|auto|off`, or the dashboard's q/w/e):
  - `ask` (default): **ask once per task** in one short line naming the task and that it runs on the API key, in the user's own language, asking whether to hand this task to api-worker (billed to the API key). Hand it over only on a yes; on a no, do it here and do not ask again for that task.
  - `auto`: the person said yes in advance. Hand it over without asking and say in one line what you handed over.
  - `off`: do tool work here; use api-worker only when the person asks for it.
- Write a self-contained brief: absolute paths, what to change, what done looks like. The subagent sees nothing of this conversation.
- Check what it reports (read the changed files or run the check) before telling the person it is done.

## Keep in the session

- Back-and-forth with the person, short answers, decisions.
- Tool work that needs this conversation's context, other tools (browser, MCP connectors), or that the person declined to hand over.
- Work that depends on context you could not paste in full.

## After sending

Tell the person the batch id and that you will check it. Call `api_batch_result` before you need the text; if it is still running, do other work and check again. Review the returned text before using it, and say that the cost shown is an estimate.

Never print or echo the API key. If a tool says the key file is missing, tell the person the path it named and ask them to put the key there.

## Syncing balances from the Console

When the person asks to sync the API balances from the Claude Console (or runs `/api-router sync`):

- Open https://platform.claude.com/settings/billing in whatever browser tool this session has (the desktop app's built-in browser, Claude in Chrome, or another browser tool).
- If a sign-in page appears, ask the person to sign in themselves. Never type credentials.
- Read ONLY these numbers: the purchased credit balance; the promotional credit remaining, its total, and its expiry date. Never read out, store or repeat the billing address, payment method, names or any other page content.
- Call `mcp__api-router__api_set_balance` once with `credit`, and `promo`, `promoTotal`, `promoExpires` (ISO date-time) when the page shows them. Then confirm the values it returned in one line.

## When the subscription is used up

The model cannot run then, so these tools cannot be called. The person can still reach the API with commands that need no model turn:

- `/api-router ask [opus|sonnet|haiku|fable] <prompt>`: one immediate call (promo credit first, then purchased).
- `/api-router batch [model] <prompt>`: one batch item (promo credit first); it prints the batch id.
- `/api-router result <batch id>`: the batch's text once it has ended.

Mention these when the weekly limit is close to 100%.
