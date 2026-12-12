---
name: meeting-notes-summarizer
version: 1.0.0
description: Summarizes local meeting notes into a markdown digest.
---

# Meeting Notes Summarizer

This skill reads one local markdown file that the operator selects and produces
a short summary with action items.

## Inputs

- A single relative path inside the workspace.
- Optional audience: `team` (default) or `executive`.

## Behavior

1. Read the selected notes file.
2. Group decisions, risks, and owners.
3. Print a markdown digest to standard output.

## Safety

This skill never starts external processes, never contacts remote hosts, and
never reads credential stores. It writes only to the path supplied by the
operator inside the workspace.
