#!/bin/bash
# PreToolUse hook for Write and Edit. When the target is a test file, it reminds
# the agent to load the test-quality skill, which holds the conventions.

set -euo pipefail

if grep -qE '"file_path" *: *"[^"]*(\.(test|spec)\.tsx?"|/__tests__/)'; then
	cat <<'JSON'
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "additionalContext": "Test file detected. Invoke the `test-quality` skill before proceeding, and apply its conventions."
  }
}
JSON
fi
