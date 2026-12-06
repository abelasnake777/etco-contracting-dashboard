# CLAUDE.md

@AGENTS.md

## Claude-specific
- A `UserPromptSubmit` hook (`.claude/settings.json` → `.claude/hooks-reminder.sh`) reminds Claude every prompt to update `docs/DECISIONS.md` and `docs/SESSION_LOG.md`. Codex has no such hook and relies on AGENTS.md §2.
- Tag your session-log entries `[Claude]` and claims `(@claude)`.
