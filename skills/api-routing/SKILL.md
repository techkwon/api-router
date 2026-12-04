---
name: api-routing
description: Decide which work to send to the Claude API (Message Batches or one immediate call) through the api-router mod's tools instead of the subscription session. Use when the system prompt says API routing is ON, when the weekly subscription limit is close, or when the person asks to use the API key, the promo credit, or batch processing.
---

# API routing

The api-router mod gives three tools that call the Claude API with the person's API key:

- `mcp__api-router__api_batch_submit`: many self-contained text tasks at once, half price, results in minutes. Billed to the API account and the kind of usage its promo credit covers.
- `mcp__api-router__api_batch_result`: fetch a batch's results by `batch_id`.
- `mcp__api-router__api_ask`: one immediate call at standard price. It may draw on purchased credit rather than promo credit, so prefer a batch when waiting a few minutes is fine.

## Route to the API

- Bulk generation: many quiz items, rubric rows, feedback drafts, translations, rewrites.
- Summaries or analysis of text you can paste into the prompt in full.
- Long drafts (handouts, lesson text) that need no tools, files or this conversation's state.

Split the work into items with stable ids, put every fact the model needs into each prompt (the API model sees nothing of this session), and keep the shared instructions in `system`.

## Keep in the session

- Anything that reads or edits files, runs commands, browses, or uses other tools.
- Short answers and back-and-forth with the person.
- Work that depends on context you could not paste in full.

## After sending

Tell the person the batch id and that you will check it. Call `api_batch_result` before you need the text; if it is still running, do other work and check again. Review the returned text before using it, and say that the cost shown is an estimate.

Never print or echo the API key. If a tool says the key file is missing, tell the person the path it named and ask them to put the key there.

## When the subscription is used up

The model cannot run then, so these tools cannot be called. The person can still reach the API with commands that need no model turn:

- `/api-router ask [opus|sonnet|haiku|fable] <prompt>`: one immediate call (purchased credit).
- `/api-router batch [model] <prompt>`: one batch item (promo credit first); it prints the batch id.
- `/api-router result <batch id>`: the batch's text once it has ended.

Mention these when the weekly limit is close to 100%.
