# ThreadTail Full Guide

This page holds the complete reference for recall rules, manual summary batches, privacy limits, and permissions. For the concise overview, see the [Marketplace listing README](../plugin/README.md) or [repository home](../README.md).

## All Cues & Behavior Details

| Goal | Example |
|---|---|
| Mention earlier work naturally | `The CSV export broke again—can we check how we fixed it?` |
| Ask for status on recent work | Start with `How is Redis going?` (checks last 7 days first, then other retained matches; titles and IDs only) |
| Pick up your latest task in a new chat | Start with `Continue` to find the most recent idle chat within 7 days |
| Resume by date or topic | `Resume yesterday’s Redis chat` or `Continue “CSV export”` |
| Return to a topic mid-chat | `Resume the Redis discussion` (adds one new title and ID by default if not already hinted here) |
| Revisit an earlier suggestion | Send `[recall] Continue “CSV export”` on any regular turn |
| Search wider or by date | `[recall] yesterday` (use `[recall]` alone to widen recall) |
| Stop automatic recall in this chat, keep recording | `Don't use previous chats` (explicit `[recall]` remains available) |
| Keep this chat off the record | `[no-memory] Start fresh` (skips hints and summaries for this chat) |

### Boundaries & Details

For long Chinese questions that share only scattered characters with a past chat, ThreadTail checks the title and compares other candidates before suggesting it. If the enabled engine is busy, times out or fails to start, only matches supported by shared terms can appear. Weak matches show only a title and ID. Paraphrases may be missed in these cases. Use `[recall]` to search explicitly.

- **Chinese-only semantic matching & two modes:** Semantic paraphrase matching currently supports Chinese only (best with summaries and keywords enabled); English words and technical names match literally. The native build bundles an optional **23 MB on-device Chinese semantic model** (off by default at 0 extra RAM, switchable anytime on the home page): when enabled (~50 MB RAM while active), it scores Chinese first turns locally for stronger paraphrase and title-only recall. Scoring Chinese follow-ups requires a separate opt-in. The engine makes no network calls and stores note vectors locally. The worker exits after 5 idle minutes following a query, 30 seconds after a background run, or 2 minutes after repeated runs. Supported on **Linux (x64/arm64)**, **Apple Silicon macOS 14+**, and **Windows (x64)**; Intel Macs automatically use classic pure-JS mode. On macOS, first launch may require allowing the app once in **System Settings › Privacy & Security**, then clicking retry on the home page.
- **When context helps.** Automatic hints usually stay quiet for self-contained calculations, bare mentions and invented examples. Asking to follow an agreed template while generating sample values can still bring back the template. Requests to omit history take priority and may suppress a whole message when the scope is unclear.
- **Similar sources.** Automatic recall checks unit identifiers, product releases and similar titles. Name both subjects when comparing records. Enhanced matching checks for a separate reason to add a second semantic result and keeps conclusions intact in matching summaries.
- **Cross-agent hints & reading original turns:** Matched chats from another agent label their source agent. Reading original turns by ID (`read_session_history`) requires **Kettu’s built-in MCP** to be enabled for the target agent; when off, the agent still sees titles, source labels, and available summaries, but cannot fetch original turns.
- **Local matching before summaries are ready:** For recent chats still within the 15-minute idle wait or paused by the daily limit, ThreadTail keeps a small set of redacted topical terms in memory only during the current Kettu run for local first-turn and `[recall]` matching—never persisted to disk, never sent to a model, and never attached as excerpts (titles and IDs only). They clear once a summary is written, cleared, or forgotten.
- **Mid-chat follow-ups:** On by default when **Match the topic** is enabled, matching titles first; when summaries are enabled and a turn aligns with a chat’s title with multiple independent matches in its up-to-date summary, it can also supply one title and ID (by default without a summary, always without generated keywords or temporary cues). A bare “continue” or semantic similarity alone will not trigger a follow-up; pausing the current task skips just that message. If the first turn showed only an unconfirmed weak title guess, one explicit back-reference mid-chat can still confirm it. Turning off follow-ups keeps `[recall]` available; turning off **Chat recall** disables all hints.
- **Detailed follow-ups in enhanced mode** (native package only, off by default) requires follow-ups, local enhancement and both summary settings, with strict matching off. Once a Chinese follow-up matches an unseen title, the local engine can check its title and current summary. Strong matches may include summaries. A question covering two subjects may include a second independently supported source, up to two in total and within your hint limit. This check uses no raw history, generated keywords or temporary cues. For a question about optimization trade-offs, a single tentative title match can yield a title and ID only if the same specific phrase occurs in its current summary and the local engine confirms the match. Low confidence or a timeout keeps the default behavior.
- **Hint character budgets:** Initial and manual hints with IDs (including instructions) have an 800-character budget for up to two matches; each additional match adds 180 characters, up to 1,340 for five. Optional older title lists are counted separately.
- **Trigger timing:** Recall triggers only on regular messages sent while the agent is idle; instructions added mid-turn do not trigger recall, and sent hints cannot be withdrawn.
- **Strict literal mode & exclusion:** Enabling **Only when words match** overrides `[recall]`’s wider search. Chats marked `[no-memory]` (or `[临时]`) are also skipped during later backfill; Kettu still keeps the chat.

## Getting Started & Early-Tester Upgrade

> **Early testers:** Kettu treats the old `recent-sessions` ZIP and the public `threadtail` ZIP as separate installations. Disable the old copy before enabling the new one and verify project/summary settings to avoid duplicate hints or charges. Settings and notes may not carry over.

Requires **Kettu 0.1.109** or later. No project is selected on first install.

1. Check **Kettu Settings › Agents › Model for lightweight tasks** before selecting projects; verify availability, account, and pricing, or pick a low-cost specific model.
2. Open the **ThreadTail** plugin page, review the data-flow notice, select your projects, and save.
3. With **Write summaries** on (default), saving backfills up to 5 recent idle chats per selected project (30 requests/day default). To use titles only with zero light-model calls, turn off **Write summaries** before selecting projects.

### Which Package to Install

Choose one package from [GitHub Releases](https://github.com/hsjgsjs/ThreadTail/releases). The filenames below correspond to this source revision. Both packages use the same internal name.

- **`threadtail-2.2.0-native.zip` (native build):** Asks for `native` in addition to the five basic permissions, to run the optional on-device model. This is also the build meant for the Marketplace.
- **`threadtail-1.9.9.zip` (classic build):** No `native` permission and no on-device model. Both packages use the same classic matching, summaries, and redaction.

The native build requires no new permissions when upgrading from 2.1.0. Kettu reuses the installed 2.1.0 engine if it is intact. When switching from classic to native, Kettu asks you to approve `native`. To stay on classic, install the classic ZIP and review your projects and settings.

### Expanding history

**Keep in each project** and **Forget after** determine which sessions are kept. **Summaries for earlier sessions** sets how many of the most recent retained sessions to check for missing summaries. To cover the latest 50 sessions, set both counts to 50 and allow enough days.

Increasing either retention limit rescans selected projects on the next background wake (normally every 10 minutes), preserving existing summaries. Projects saved without scan limits in older versions also get one rescan. Background work processes up to 5 sessions per wake across all projects. To start sooner, save the same project selection again. With summaries enabled, this can incur model charges immediately.

### Deletion & Cleanup

- Deleting a Kettu chat removes its local title, summary, and keywords when you open the plugin page or at the next background wake (normally every 10 minutes).
- Archived chats stay out of hints and follow retention settings. Cleanup makes no model calls.
- When enabled, the local worker fills missing vectors after summaries and on background wakes at no extra model cost. Up to 300 authorized note vectors survive restarts. Queries and vectors derived from temporary terms are never stored in this cache. Forgetting a note, clearing summaries, switching off a field, deselecting a project, expiry and confirmed deletion or migration remove affected vectors. Turning enhancement off clears the cache and stops the worker. Temporary read failures do not remove notes.
- You can forget any note, clear all summaries and keywords, or deselect a project at any time (requests already sent cannot be recalled).

## Manual Summaries & Cost Control

To control initial usage yourself, keep **Write summaries** on and set **Summaries for earlier sessions** to **0** before saving projects; chats with new turns will still summarize after going idle.

- **Fill missing summaries:** Processes retained sessions newest first across selected projects (or per project when expanded), skipping existing summaries and sessions judged not to need one.
- **Fill latest 5:** Works toward 5 summaries newest first, moving past active, unavailable, temporary, or too-short chats, reporting checks, requests, summaries, and skip reasons. Makes at most 5 requests per batch; if blank results leave a shortfall and candidates remain, you can confirm another batch for just the shortfall.
- **Summarize now / Regenerate summary:** Available per row; bypasses the 15-minute wait while still skipping active, archived, and temporary chats. A rewrite that yields no usable summary preserves the previous one.
- **Cost, stop, & one-batch overage:** Confirmations show the batch request cap and remaining daily quota. Manual and automatic calls share the daily counter. **Stop this batch** halts remaining requests, though sent calls may still bill and unfinished batches do not roll over. When quota runs short, actions marked **over limit** authorize extra requests for that single batch only without raising your daily setting.

## Privacy, Data Flow, & Permissions

- **Two model data flows:**
  1. **Background summarization:** Titles, redacted user prompts, recent assistant reply excerpts (and visible `/compact` summaries) from selected projects go to your configured light model; generated keywords stay local and are never attached to prompts.
  2. **Chat recall:** First messages and manual recall follow your hint/summary settings; follow-ups send one title and ID by default, or up to two with summaries if detailed follow-ups are enabled. If the agent checks details through Kettu, original past turns also enter the current model’s context.
- **Cross-provider exposure:** Original chat, light model, and current chat providers may differ, and sent data cannot be recalled.
- **Redaction & storage limits:** Automated rules mask common keys, tokens, Basic auth headers, cookies, emails, and Chinese phone/ID numbers, but **cannot detect names, companies, client data, business secrets, custom credentials, or keys pasted without a label such as `key:`—keep confidential projects unselected**. Notes are stored in plain text (unencrypted) for 14 days and up to 30 per project by default. To prevent duplicates and re-imports, ThreadTail stores opaque processed/excluded IDs, the 500 most recent muted chat IDs, and up to 1,500 receiving/suggested ID pairs (no prompt text).

| Permission | Purpose |
|---|---|
| `sessions.summary` | List projects and verify titles, source agent, project membership, activity, and archive status |
| `sessions.content` | Read excerpts from selected projects for light-model summaries (permission spans all chats; project boundaries are enforced by the script) |
| `models.ask` | Call your configured light model for one-line summaries and local keywords |
| `prompt.attach` | Attach initial, follow-up, and manual recall hints to the current chat |
| `background` | Check idle chats, prune expired notes, and clean up deleted chat notes every 10 minutes |
| `native` (native build only) | Run the optional 23 MB on-device Chinese semantic worker (off by default, no network requests, local note vector storage, exits on idle) |

The pure-JS build requests **no** direct network, file-system, or command-execution permissions; the native build requests only `native` in addition for the optional offline worker above. Static Chinese vector attribution and native third-party notices are in [THIRD_PARTY_NOTICES.txt](../plugin/THIRD_PARTY_NOTICES.txt) and [native/README.md](../native/README.md).

## Feedback & Security

- [Report a bug or suggest a feature](https://github.com/hsjgsjs/ThreadTail/issues/new/choose) (use fictional titles and prompts; never upload real chats, session IDs, screenshots, account details, or raw logs)
- [Privacy and security reports](../SECURITY.md)
