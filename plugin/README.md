In web chats, mentioning yesterday’s work just carries over; in local multi-session workflows, every new thread starts cold. **ThreadTail brings lightweight, low-friction cross-chat continuity to Kettu**—matching recent chats in the same project locally with no memory database to maintain.

### Key Highlights

- **First-turn & mid-chat recall:** New chats get up to 2 lightweight project pointers on the first message (title, ID, and a one-line summary on strong matches). Bring up an earlier topic mid-chat to add 1 new title and ID—or stay silent when nothing matches.
- **Cross-agent handoff:** Works across all agents in the same project and labels the source agent whenever a match comes from a different agent. Details are read on demand through Kettu instead of dumping transcripts into context.
- **Zero memory DB:** Focuses on short-term continuity (auto-forgets after 14 days by default) and never reads or modifies Kettu’s built-in Memory. Recent chats still awaiting a summary also match locally in memory so you can switch right away.
- **On-device matching:** Built-in Chinese semantic matching plus literal matching for English and technical identifiers—all computed locally with no external search backend.
- **Opt-in & cost-controlled:** No project is selected on install. Turn off **Write summaries** for titles-only matching (zero light-model calls), or exclude any chat with `[no-memory]`.

### Natural Ways to Use It

| Goal | Example |
|---|---|
| Mention earlier work | `The CSV export broke again—can we check how we fixed it?` |
| Check progress | `How is Redis going?` |
| Pick up recent work | `Continue` or `Resume yesterday’s Redis chat` |
| Return to a topic mid-chat | `Resume the Redis discussion` |
| Search wider or by date | `[recall] yesterday` (any regular turn) |
| Exclude a chat | `[no-memory] Start fresh` (`Don't use previous chats` mutes auto-recall only) |

### Before You Turn It On

- **Check your light model:** Requires Kettu `>= 0.1.109`. Check **Kettu Settings › Agents › Model for lightweight tasks** for availability and pricing before selecting projects, or disable **Write summaries** for titles only.
- **Built-in Kettu MCP for details:** Reading original turns by ID (`read_session_history`) requires Kettu’s built-in MCP to be enabled for the target agent; when off, the agent still sees titles, source labels, and available summaries.
- **Language note:** Semantic matching currently supports Chinese only; English words and technical names match literally.

### Privacy & Data Flow

- Runs **only in selected projects** with **no** network, file-system, or command-execution permissions (`sessions.content` is scoped strictly to selected projects).
- Past chats flow to up to two models: (1) with summaries on, titles and redacted excerpts go to your light model (keywords stay local); (2) matched titles, IDs, and available summaries go to the current model, plus original turns if the agent reads details.
- Providers may differ and sent data cannot be recalled. Automated redaction cannot catch names or business secrets—**do not select confidential projects**. Local notes are unencrypted and can be cleared anytime.

Full manual/over-limit summary rules, retention internals, and permissions: [Full Guide on GitHub](https://github.com/hsjgsjs/ThreadTail/blob/main/docs/GUIDE.md) · [Feedback](https://github.com/hsjgsjs/ThreadTail/issues/new/choose) · [Security](https://github.com/hsjgsjs/ThreadTail/blob/main/SECURITY.md).
