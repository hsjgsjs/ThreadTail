Like ChatGPT’s *Reference chat history* or Claude’s *Reference past chats*, an assistant can naturally draw on recent conversations without you repeating all the background.

**ThreadTail brings lightweight, project-scoped chat referencing to Kettu.** Running quietly in the background, when a recent chat in the same project looks relevant, it slips your agent 1–2 lightweight pointers so it can fetch details on demand—and stays silent otherwise.

### What It Does

- **Quiet hints, low noise:** Chat normally—no manual saving. When a recent chat in the same project seems relevant, ThreadTail attaches 1–2 lightweight pointers (title, ID, and a one-line summary on strong matches). It does not search everything or guarantee matching a specific thread every time, and never dumps full transcripts into context.
- **Works across agents:** Recent chats from different agents in the same project can reference each other, labeling the source agent on cross-agent hints so your current agent can read original turns via Kettu when needed.
- **Short-term reference alongside Memory:** Keeps local hints for 14 days by default (including temporary in-memory matching for freshly finished chats awaiting a summary), never reads or edits Kettu Memory, and lets you forget or clear notes anytime.
- **On-device matching, opt-in per project:** Built-in Chinese semantic matching plus literal matching for English and technical names. Nothing is selected on install; turn off **Write summaries** for titles only (zero light-model calls).

### How to Use It

| Goal | Example |
|---|---|
| Mention a recent topic | `The CSV export broke again—can we check how we fixed it?` |
| Ask about recent progress | `How is Redis going?` |
| Pick up an earlier chat | `Continue` or `Resume yesterday’s Redis chat` |
| Refer to another thread mid-chat | `Resume the Redis discussion` |
| Search wider if not auto-matched | `[recall] yesterday` (any regular turn) |
| Skip referencing & recording | `[no-memory] Start fresh` (`Don't use previous chats` mutes auto-hints only) |

### Before You Turn It On

- **Check your light model:** Requires Kettu `>= 0.1.109`. Check **Kettu Settings › Agents › Model for lightweight tasks** for availability and pricing before selecting projects, or disable **Write summaries** for titles only.
- **Built-in Kettu MCP for original turns:** Reading original turns by ID (`read_session_history`) requires Kettu’s built-in MCP to be enabled for that agent; when off, the agent still sees titles, source labels, and available summaries.
- **Language note:** Semantic matching currently supports Chinese only; English words and technical names match literally.

### Privacy & Data Flow

- Runs **only in selected projects** with **no** network, file-system, or command-execution permissions (`sessions.content` is scoped strictly to selected projects).
- Past chats flow to up to two models: (1) with summaries on, titles and redacted excerpts go to your light model (keywords stay local); (2) matched titles, IDs, and available summaries go to the current model, plus original turns if the agent reads details.
- Providers may differ and sent data cannot be recalled. Automated redaction cannot catch names or business secrets—**do not select confidential projects**. Local notes are unencrypted and can be cleared anytime.

Full guide, manual/over-limit summary rules, and permissions: [Full Guide on GitHub](https://github.com/hsjgsjs/ThreadTail/blob/main/docs/GUIDE.md) · [Feedback](https://github.com/hsjgsjs/ThreadTail/issues/new/choose) · [Security](https://github.com/hsjgsjs/ThreadTail/blob/main/SECURITY.md).
