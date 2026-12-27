# ThreadTail

In web chats like Claude, ChatGPT, or Grok, you can open a new thread, casually mention something from yesterday, and the assistant naturally picks it up. In local multi-session workflows, every new chat starts cold.

**ThreadTail brings that lightweight, low-friction cross-chat continuity to Kettu.**

Finished debugging a slow Redis query or a CSV encoding bug a couple of days ago? Start a new chat in the same project and just talk naturally—no digging through history, memorizing titles, or curating a memory database:

> The CSV export broke again—can we check how we fixed it?

On the **first message** of a new chat, ThreadTail checks recent conversations in the same project locally and attaches lightweight pointers (up to two by default: title, session ID, and an optional one-line summary on strong matches). If an earlier topic comes up **mid-chat**, it can add one new title and ID per regular message. When nothing matches, ThreadTail stays quiet. Whichever agent you use, it can look up the original chat through Kettu only when details matter.

> **Privacy notice (where your past chats go)**  
> ThreadTail runs **only on projects you explicitly select** (none are selected on install). Once enabled, **past conversation data can be sent to two models**:
> 1. **Sent to Kettu’s light (small) model:** With **Write summaries** on (default), titles and redacted excerpts of idle past chats in selected projects are sent to your configured light model to create one-line summaries and local matching keywords. This may use an external provider and incur charges. Turn off **Write summaries** before selecting projects if you want titles only and zero light-model calls.
> 2. **Sent to the current chat’s model:** First messages and manual recall can include titles, IDs, and available summaries; automatic follow-ups send one title and ID only. If the agent checks details through Kettu, **the original past turns also enter the current model’s context**.
>
> The original chat’s model, your light model, and the current chat’s model may belong to **different providers**, and data already sent cannot be recalled. **Do not select confidential projects or projects containing sensitive client/business data.**

## How it complements Kettu’s built-in Memory

- **Kettu Memory:** For durable preferences, project rules, and long-term facts.
- **ThreadTail:** For **effortless short-term continuity** across recent chats in the same project. It never reads or modifies Kettu’s Memory, requires no manual saving, and automatically forgets old hints after 14 days by default.

## Natural by default, shortcuts when you want them

Most of the time, just chat as usual. Common cues when you want more control:

| Goal | Example |
|---|---|
| Mention earlier work naturally | `The CSV export broke again—can we check how we fixed it?` |
| Ask for status on recent work | Start with `How is Redis going?` (checks the last 7 days first, then other retained matches, titles and IDs only) |
| Pick up your latest task in a new chat | Start with `Continue` to find the most recent idle chat within 7 days |
| Resume by date or topic | `Resume yesterday’s Redis chat` or `Continue “CSV export”` |
| Return to a topic mid-chat | `Resume the Redis discussion` (adds one new title and ID if not already hinted here) |
| Revisit an earlier suggestion | Send `[recall] Continue “CSV export”` on any regular turn |
| Search wider or by date | `[recall] yesterday` (use `[recall]` alone to widen recall) |
| Stop automatic recall in this chat, keep recording | `Don't use previous chats` (explicit `[recall]` remains available) |
| Keep this chat off the record | `[no-memory] Start fresh` (skips hints and summaries for this chat) |

> - **Semantic paraphrase matching currently supports Chinese only** (and works best with summaries and keywords enabled). English words and technical names match literally.
> - **Cross-agent hints & reading original turns:** When a matched chat came from a different agent, the hint labels its source agent. Reading original turns by ID (`read_session_history`) requires **Kettu’s built-in MCP** to be enabled for the target agent; if Kettu’s built-in MCP is disabled for an agent, it still sees titles, source labels, and available summaries, but cannot fetch the original conversation.
> - **Local matching before summaries are ready:** For recent chats still within the 15-minute idle wait or paused by the daily summary limit, ThreadTail keeps a small set of redacted topical terms in memory only during the current Kettu run for local first-turn and `[recall]` matching—**never written to storage, never sent to a model, and never attached as excerpts** (titles and IDs only). They clear once a summary is written, cleared, or forgotten.
> - **Suggest history during a chat** is on by default when **Match the topic** is enabled. A bare “continue” or semantic similarity alone won’t trigger a follow-up. Turning off follow-ups keeps `[recall]` available; turning off **Chat recall** disables all hints.
> - Automatic follow-ups match titles only. Pausing the current task skips just that message. Initial and manual hints with IDs, including instructions, have an 800-character budget for up to two matches. Each additional match adds 180 characters, up to 1,340 for five. The optional list of older titles is separate.
> - Recall triggers on regular messages sent while the agent is idle—instructions added during an active turn do not trigger recall, and sent hints cannot be withdrawn.
> - Enabling **Only when words match** overrides `[recall]`’s wider search. Chats marked with `[no-memory]` (or `[临时]`) are also skipped during later backfill; Kettu still keeps the chat.

## Getting started

> **Early testers** — Kettu treats the old `recent-sessions` ZIP and the new `threadtail` ZIP as separate installations. When changing packages or installation sources, disable the old copy before enabling the new one. Check your settings to avoid duplicate hints and summary charges. Settings and notes may not carry over.

Requires **Kettu 0.1.109** or later. No project is selected on first install, so nothing is read, sent, or attached until you opt in.

**Before selecting projects in ThreadTail, check Kettu Settings › Agents › Model for lightweight tasks.** Kettu may select a model automatically—verify its availability, account, and pricing first. To control costs, choose **A specific model** and pick an inexpensive light model; if unsure, turn off **Write summaries** before saving.

1. Open the **ThreadTail** plugin page, review the privacy & model data flow, select the projects you want, and save (first-time opt-in with summaries enabled prompts for confirmation).
2. **Automatic light-model summaries (on by default):** Saving your selection sends titles and redacted excerpts of recent idle chats in selected projects to Kettu’s configured light model (up to 5 per project and 30 requests/day by default), which may use an external provider and incur charges.
3. **Prefer titles only (never send past chats to the light model)?** Turn off **Write summaries** in plugin settings before selecting projects. Only matched titles and IDs will be sent to the current chat’s model (though the agent may still read the original chat through Kettu if details matter).

When you delete a Kettu chat, ThreadTail checks for its removal when you open the plugin page or at the next background wake (normally every 10 minutes), then removes its local title, summary, and keywords. Archived chats stay out of hints and their notes follow your retention settings. Cleanup makes no model calls.

At any time, you can forget a single note, clear all generated summaries and keywords, or deselect a project to delete its notes. Requests already sent cannot be recalled.

## Manual summaries

To control initial usage yourself, leave **Write summaries** on and set **Summaries for earlier sessions** to **0** before selecting projects and saving. Chats with new turns can still be summarized automatically after they go idle.

- **Fill missing summaries:** Processes retained sessions newest first. With multiple projects selected, expand one to fill only its gaps. Batches automatically skip existing summaries and sessions already judged to need no summary.
- **Fill latest 5:** Appears when more than five candidates exist. Works toward five summaries across selected projects, moving on to older candidates when a chat is active, unavailable, temporary, or too short. The page reports checks, requests, summaries, and skip reasons. A batch makes at most five requests; if the model returns no usable summary and candidates remain, you can confirm another batch for just the shortfall.
- **Summarize now / Regenerate summary:** Available in each row’s menu and bypasses the 15-minute wait while still skipping active, archived, and temporary chats. A rewrite that yields no usable result preserves the previous summary.
- **Cost and control:** Confirmations show the batch request cap and remaining daily allowance. Each session sends its title and redacted excerpts to the light model at most once per batch; large batches can incur substantial charges depending on your model, usage, and provider. Both manual and automatic requests count toward daily usage. **Stop this batch** prevents new requests in this batch, though calls already sent may still be billed and unfinished manual batches do not roll over to the next day.
- **One-batch exception:** When daily quota runs short, you can stay within remaining allowance or choose an action marked **over limit**. The confirmation lists the batch cap, in-quota requests, and maximum extra requests. Approval applies only to that batch—it never raises your setting or authorizes automatic overages. Dispatched requests count even on failure and reset daily; provider rate and usage limits still apply.

## Privacy, data flow, and permissions

- **Two model data flows for past chats:**
  1. **Background summarization:** When **Write summaries** is on, titles, redacted user prompts, recent assistant reply excerpts (and visible `/compact` summaries) from selected projects are sent to your configured **light (small) model**. Generated keywords stay local for matching and are never attached to prompts.
  2. **Chat recall:** First messages and manual recall respect your hint and summary settings; automatic follow-ups send one title and ID to the current model with no extra model call for matching. If the agent checks details through Kettu, **the original past turns also enter the current model’s context**.
- **Cross-provider exposure:** You may switch models or providers across chats (e.g., Provider A in the old chat, Provider B as your light model, Provider C in the new chat). Past excerpts, hints, or original turns sent to a provider may be retained under that provider’s policies and cannot be recalled.
- **Redaction limits, local storage, and dedup IDs:** Before sending or storing, automated rules try to mask common keys, tokens, Basic auth headers, cookies, emails, and Chinese phone/ID numbers, but **cannot detect names, companies, client data, business secrets, or custom credentials—keep confidential projects unselected**. Notes are stored in **plain text** (unencrypted) in local Kettu plugin storage for 14 days and up to 30 per project by default. To prevent duplicate hints or re-import, ThreadTail keeps opaque IDs for processed and excluded chats, the 500 most recently muted chat IDs and up to 1,500 pairs of receiving and suggested chat IDs (no prompt text is stored in these records).

| Permission | Purpose |
|---|---|
| `sessions.summary` | List projects and verify titles, project membership, activity, and archive status |
| `sessions.content` | Read excerpts from selected projects to send to your light model for summaries (permission spans all chats; project boundaries are enforced by the script) |
| `models.ask` | Send redacted excerpts to your configured light (small) model for one-line summaries and local keywords |
| `prompt.attach` | Send initial, follow-up, and manually requested hints to the current model |
| `background` | Check idle chats, prune expired notes, and clean up notes for deleted chats every 10 minutes |

ThreadTail requests **no** direct network, file-system, or command-execution permissions. The lookup table at the end of the script holds static Chinese character vectors for local matching; see `THIRD_PARTY_NOTICES.txt` for model source and MIT license details.

## Project and feedback

[Source on GitHub](https://github.com/hsjgsjs/ThreadTail) · [Report a bug or suggest a feature](https://github.com/hsjgsjs/ThreadTail/issues/new/choose) · [Privacy and security reports](https://github.com/hsjgsjs/ThreadTail/blob/main/SECURITY.md)

Use fictional titles and questions to reproduce an issue. Keep real conversations, session IDs, screenshots, account details and raw logs out of public issues.
