# ThreadTail

In web chats like Claude, ChatGPT, or Grok, you can open a new thread, casually mention something from yesterday, and the assistant naturally picks it up. In local multi-session workflows, every new chat starts cold.

**ThreadTail brings that lightweight, low-friction cross-chat continuity to Kettu.**

Finished debugging a slow Redis query or a CSV encoding bug a couple of days ago? Start a new chat in the same project and just talk naturally—no digging through history, memorizing titles, or curating a memory database:

> The CSV export broke again—can we check how we fixed it?

On the **first message** of a new chat, ThreadTail checks recent conversations in the same project locally and attaches lightweight pointers (title, session ID, and an optional one-line summary on strong matches). Your agent can look up the original chat through Kettu only when details matter—and when nothing matches, ThreadTail stays quiet.

> **Privacy notice (where your past chats go)**  
> ThreadTail runs **only on projects you explicitly select** (none are selected on install). Once enabled, **past conversation data can be sent to two models**:
> 1. **Sent to Kettu’s light (small) model:** With **Write summaries** on (default), titles and redacted excerpts of idle past chats in selected projects are sent to your configured light model to create one-line summaries and local matching keywords. This may use an external provider and incur charges. Turn off **Write summaries** before selecting projects if you want titles only and zero light-model calls.
> 2. **Sent to the new chat’s model:** When your first message matches an earlier chat, that chat’s title, ID, and available summary are attached and sent to the **model running your new chat**. If the agent decides to inspect details via Kettu’s session history tool, **the original past conversation turns are also sent into the new chat’s model context**.
>
> The original chat’s model, your light model, and the new chat’s model may belong to **different providers**, and data already sent cannot be recalled. **Do not select confidential projects or projects containing sensitive client/business data.**

## How it complements Kettu’s built-in Memory

- **Kettu Memory** is for durable preferences, project rules, and long-term facts.
- **ThreadTail** is for **effortless short-term continuity** across recent chats in the same project. It never reads or modifies Kettu’s Memory, requires no manual saving, and automatically forgets old hints after 14 days by default.

## Natural by default, shortcuts when you want them

Most of the time, just chat as usual. Optional cues work on the first message when you want tighter control:

| Goal | Try as your first message |
|---|---|
| Mention earlier work naturally | `The CSV export broke again—can we check how we fixed it?` |
| Pick up your latest task | `Continue` (finds the most recent idle chat within 7 days) |
| Resume by date or topic | `Resume yesterday’s Redis chat` or `Continue “CSV export”` |
| Search wider or by date | `[recall] yesterday` (use `[recall]` alone to widen recall) |
| Skip prior context once (still record this chat) | `Don't use previous chats` |
| Keep this chat off the record | `[no-memory] Start fresh` (skips hints and summaries for this chat) |

> - **Semantic paraphrase matching currently supports Chinese only** (and works best with summaries and keywords enabled). English words and technical names match literally.
> - Hints are attached **only to the first message** (up to two with IDs by default). Hints may be stale or imperfect; your current message always takes precedence.
> - Enabling **Only when words match** overrides `[recall]`’s wider search. Chats prefixed with `[no-memory]` (or `[临时]`) are also skipped during later backfill; Kettu still keeps the chat.

## Getting started

Requires **Kettu 0.1.109** or later. No project is selected on first install, so nothing is read, sent, or attached until you opt in.

**Before adding a project folder, check Kettu Settings › Agents › Model for lightweight tasks.** Kettu may select a model automatically. Verify availability, account and pricing. To manage costs, choose **A specific model** and select a low-cost model. If unsure, turn off **Write summaries** before saving.

1. Open the **ThreadTail** plugin page, review the privacy & model data flow, select the projects you want, and save.
2. **Automatic light-model summaries (on by default):** Saving your selection sends titles and redacted excerpts of recent idle chats in selected projects to Kettu’s configured light model (up to 5 per project and 30 requests/day by default), which may use an external provider and incur charges.
3. **Prefer titles only (never send past chats to the light model)?** Turn off **Write summaries** in plugin settings before selecting projects. Only matched titles and IDs will be sent to the new chat’s model (though the agent may still read the original chat through Kettu if needed).

When you delete a Kettu chat, ThreadTail checks for its removal on opening the plugin page or at the next background wake (normally every 10 minutes). Once confirmed, it removes the title, summary and keywords locally. Archived chats stay out of hints and their notes follow your retention settings. Cleanup uses no model calls.

At any time, you can forget a single note, clear all generated summaries and keywords, or deselect a project to delete its notes. Requests already sent cannot be recalled.

## Manual summaries

To control initial usage, leave **Write summaries** on and set **Summaries for earlier sessions** to **0** before selecting projects and saving. Chats with new turns can still be summarized automatically after they go idle.

- **Fill missing summaries** works through retained sessions, newest first. With multiple projects, expand one to fill only its gaps. Batches skip existing summaries and sessions already judged to need no summary.
- **Fill latest 5** appears when there are more than five candidates. It works toward five summaries across selected projects, moving to older candidates when a chat is active, unavailable, temporary or too short. The page reports checks, requests, summaries and reasons for skipping. A batch makes at most five requests. If a model returns no summary and candidates remain, you can confirm another batch for just the shortfall.
- **Summarize now** or **Regenerate summary** in a row’s menu bypasses the 15-minute wait. Running, archived and temporary chats are skipped. A rewrite that yields no usable result keeps the previous summary.
- **Cost and control**. The confirmation shows the maximum requests for this batch and the remaining daily allowance. Each session may send its title and redacted excerpts to the light model once per batch. Large batches can incur substantial charges depending on your model, usage and provider. Both manual and automatic requests count toward daily usage. **Stop this batch** prevents new requests in this batch. Calls already sent may still be billed. Unfinished manual work does not roll over to the next day.
- **One-batch exception**. You can stay within your remaining allowance or choose an action marked **over limit**. The confirmation shows the maximum requests for the batch, the number within quota and the maximum extra requests. Approval applies only to this selection. It never raises the setting or authorizes automatic overages. Dispatched requests count even on failure. Usage resets daily. Provider limits still apply.

## Privacy, data flow, and permissions

- **Two model data flows for past chats:**
  1. **Background summarization:** When **Write summaries** is on, titles, redacted user prompts, recent assistant reply excerpts (and visible `/compact` summaries) from selected projects are sent to your configured **light (small) model**. Generated keywords stay local for matching and are never attached to prompts.
  2. **New-chat recall:** On a first-message match, older titles, IDs, and available summaries are attached and sent to the **new session’s model**. If the agent calls Kettu’s history tool to verify details, **the referenced past conversation turns also enter the new session’s model context**.
- **Cross-provider exposure:** You may switch models or providers across chats (e.g. Provider A in the old chat, Provider B as your light model, Provider C in the new chat). Past chat excerpts or hints sent to a provider may be retained under that provider’s policies and cannot be recalled.
- **Redaction limits & local storage:** Before sending or storing, automated rules try to mask common keys, tokens, Basic auth headers, cookies, emails, and Chinese phone/ID numbers, but **cannot detect names, companies, client data, business secrets, or custom credentials—keep confidential projects unselected**. Notes are stored in **plain text** (unencrypted) in local Kettu plugin storage for 14 days and up to 30 per project by default; some session IDs are retained to prevent duplicate processing or re-import.

| Permission | Purpose |
|---|---|
| `sessions.summary` | List projects and verify titles, project membership, activity, and archive status |
| `sessions.content` | Read excerpts from selected projects to send to your light model for summaries (permission spans all chats; project boundaries are enforced by the script) |
| `models.ask` | Send redacted excerpts to your configured light (small) model for one-line summaries and local keywords |
| `prompt.attach` | Attach prior-chat hints to the first message (sent to the new session’s model) |
| `background` | Check idle chats and prune expired notes every 10 minutes |

ThreadTail requests **no** direct network, file-system, or command-execution permissions. The lookup table at the end of the script holds static Chinese character vectors for local matching; see `THIRD_PARTY_NOTICES.txt` for model source and MIT license details.
