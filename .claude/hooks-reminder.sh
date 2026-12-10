#!/usr/bin/env bash
# UserPromptSubmit hook: reminds Claude to keep the project's memory docs current.
cat <<'JSON'
{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"PROJECT RULE (ETCO dashboard): (1) If this prompt states a new decision, answer, rule or change of mind, record it in docs/DECISIONS.md (new numbered entry, dated, superseding any old one) and update docs/SPEC.md if the spec changes. (2) Before ending your turn, append one entry to docs/SESSION_LOG.md: date/time, what the user asked, what you did, files changed, open items. (3) Keep docs/PROGRESS.md checkboxes in sync with the work actually done. (4) ALWAYS: if this prompt successfully completed a task, verify it, then git commit and git push to origin before ending the turn (Decision #48). (5) If decisions.txt (repo root, the user's notes) has changed (git status), commit and push it this turn (Decision #60)."}}
JSON
