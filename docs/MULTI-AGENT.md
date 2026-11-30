# The multi-agent test

A coding agent does not send one prompt. It sends a long system prompt, then turn after turn of tool results and short replies, with the history growing every time, and several agents often share one engine. The multi-agent run type simulates that and measures what the engine does under it.

## What it sends

- **N agents at once** for each level you choose (default 1, 2, 4 and 8, one level after another).
- **Each agent runs a scripted conversation** of 8 turns by default:
  - a system prompt of about 3,000 tokens (tool descriptions and a repository map), the same for every agent;
  - turns that hand back a tool result (a few hundred tokens of fake source lines) and ask for the next tool call as one JSON object, capped at 96 tokens;
  - every fourth turn asks for a whole patch instead, capped at 512 tokens.
- **The history grows** by one exchange per turn. The assistant turns in the history are the script's, not the model's answers, so every engine and every run with the same seed receives byte-identical prompts. That also lets a prompt cache reuse each agent's earlier turns.
- **Thinking is explicit**: off by default, chosen like any other run, and the observed thinking is read from every response (see "Thinking" below).
- A turn that takes longer than 300 seconds counts as a **timeout**; the agent carries on with its next turn.

The prompts are generated from a seed (7 by default) with a small deterministic generator, so they are the same on every machine.

## What it reports, per level

| Figure | Meaning |
|---|---|
| Total tok/s | Every output token of every agent, divided by the time the level took. This is what more parallel slots buy. |
| Turn p50 / p95 | Seconds per turn, from request to last token, over all successful turns of all agents. p95 is the slow tail an agent waits through. |
| To finish | Seconds until every agent finished every turn: the whole scenario. |
| Fairness | The slowest agent's total time divided by the fastest's. 1.0 is perfectly fair; above 1.5 one agent is being starved. |
| Errors | Failed turns plus timeouts. |
| Cache reuse | Prompt tokens served from the engine's cache divided by prompt tokens, for turns where the engine said (llama.cpp `timings.cache_n`, or `usage.prompt_tokens_details.cached_tokens`). "not reported" means the engine did not say, not that it did not cache. |

Each level is also stored as an ordinary scenario (`agents-1`, `agents-2`, ...) so the result exports to llmbench and its thinking is checked like any other run.

## How to read it

- **Total tok/s should rise with agents until the engine runs out of parallel slots or compute**, then flatten. Where it flattens is the number of agents worth running on this setup. On the reference PC (November 2026) LM Studio with 4 slots gave about 1.7 times its single-request output at four requests, and Strata with one slot gave none: requests queued.
- **Turn latency always rises** with more agents. Read p95 against what your agents can tolerate: an agent that waits 20 seconds for a 60-token tool call is slow however high the total is.
- **Unfair scheduling** shows as fairness well above 1: some agents finish long after the others even though they did the same work.
- **Cache reuse near the share of the prompt that is history** (often 80 to 95% after the first turn) means the engine keeps each agent's prefix. Low reuse at high agent counts means the slots evict each other's caches, and every turn pays to re-read the whole history.
- **Timeouts and errors** at high levels usually mean the context per slot is too small for the growing history (the engine's context is divided among its parallel slots).

## Comparing engines and settings

Run the test once per setting with the same levels and turns, for example LM Studio loaded with `--parallel 1`, then `--parallel 4`, then Strata. Put a label on each run. Tick two results and press Compare: the comparison draws both total tok/s curves on one chart and lists p95 and time to finish per level.

The comparison is refused, with the reason, when the two runs differ in requested or observed thinking, because thinking changes the work per turn far more than the engine does.

## Thinking

Anvil reads the actual thinking state from every response, whatever was requested: reasoning text in `reasoning_content` or `reasoning`, a `<think>` block in the content, `completion_tokens_details.reasoning_tokens` above zero, or far more completion tokens counted than text shown. A run that asked for thinking off and got thinking anyway is marked **thinking forced by engine** and will not be compared with a real thinking-off run. This is the mistake that made one engine look twice as fast as another when it was simply thinking less.

## Limits

- The script is a stand-in for a real agent: it measures the engine under an agent-shaped load, not how good an agent's answers are (the quality check is a separate run type).
- Output lengths are capped, and models stop early at different points, so compare total tok/s and latency, not total tokens.
- All agents share one system prompt. Real fleets with different system prompts per agent would see less cache reuse across agents.
