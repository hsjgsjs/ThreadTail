Lightweight, project-scoped recent chat referencing for Kettu. ThreadTail runs quietly in the background: when a new or ongoing chat touches a recent thread in the same project, it slips your agent 1–2 pointers to fetch on demand—and stays quiet otherwise.

### What It Does

- **Quiet hints, low noise:** Attaches 1–2 pointers (title, ID, and a one-line summary on strong matches) only when relevant; never dumps full transcripts and does not guarantee matching every time.
- **Works across agents:** Recent chats from different agents in the same project can reference each other, labeling the source agent on cross-agent hints.
- **Short-term, separate from Memory:** Keeps up to 30 local notes per project for 14 days by default, never touches Kettu Memory, and can be cleared anytime.
- **Opt-in per project:** Nothing is selected on install; disable **Write summaries** for titles only (zero light-model calls). Semantic matching is Chinese-only; English and technical terms match literally.

Increasing the number of sessions or days to keep triggers a history scan at the next background wake or when you save your project selection. Projects saved without scan limits in older versions also get one scan. Existing summaries are preserved. New summaries may incur model charges if enabled.

### Quick Examples

| Goal | Example |
|---|---|
| Mention a recent topic | `The CSV export broke again—can we check how we fixed it?` |
| Reuse an earlier format | `Use our agreed Expo Badge field list to generate sample records.` |
| Compare two records | `How do Spring Expo and Autumn Expo count registrations?` |
| Ask status / resume | `How is Redis going?` / `Resume yesterday’s Redis chat` |
| Refer to a chat mid-thread | `Resume the Redis discussion` |
| Search wider on demand | `[recall] yesterday` (any regular turn) |
| Skip referencing / recording | `[no-memory] Start fresh` (`Don't use previous chats` mutes auto-hints only) |

### Before You Start & Privacy

- **Check your light model:** Requires Kettu `>= 0.1.109`. Review **Kettu Settings › Agents › Model for lightweight tasks** before selecting projects. Reading original turns by ID requires Kettu’s built-in MCP.
- **Data flow:** Runs only in selected projects. With summaries on, redacted excerpts go to your light model (keywords stay local); matched hints and any original turns the agent fetches go to the current model. Providers may differ and sent data cannot be recalled—**keep confidential projects unselected**.
- **Permissions:** No network, file-system, or command-execution permissions. Local notes are stored in plain text and can be forgotten or cleared anytime.

[Full Guide](https://github.com/hsjgsjs/ThreadTail/blob/main/docs/GUIDE.md) · [Feedback](https://github.com/hsjgsjs/ThreadTail/issues/new/choose) · [Security](https://github.com/hsjgsjs/ThreadTail/blob/main/SECURITY.md)
