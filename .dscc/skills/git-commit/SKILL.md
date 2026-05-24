---
name: git-commit
description: Generate conventional commit messages from staged changes
tags: git, commit, conventional
---

# Git Commit Skill

Generate well-structured conventional commit messages from staged changes.

## Process

1. Run `git diff --cached --stat` to see what's staged
2. Run `git diff --cached` to read the actual changes
3. Analyze the changes and determine the commit type
4. Write a commit message following the format below

## Commit Format

```
<type>(<scope>): <subject>

<body>

<footer>
```

### Types
- `feat` — new feature
- `fix` — bug fix
- `refactor` — code change that neither fixes a bug nor adds a feature
- `perf` — performance improvement
- `docs` — documentation only
- `test` — adding or fixing tests
- `chore` — build, CI, deps, or tooling changes
- `style` — formatting, semicolons, etc (no logic change)

### Rules
- Subject line: imperative mood, lowercase, no period, max 72 chars
- Body: explain WHAT and WHY (not HOW), wrap at 72 chars
- Scope: the module/area affected (e.g., `auth`, `api`, `tui`)
- If multiple logical changes are staged, suggest splitting into separate commits
- Breaking changes: add `BREAKING CHANGE:` in footer

## Example

```
feat(skills): add progressive disclosure skill system

Implement SKILL.md-based skill discovery with three-level loading:
- Level 1: frontmatter metadata in system prompt
- Level 2: full content via load_skill tool
- Level 3: supporting files via read_skill_file

Discovery scans .dscc/skills/, .agents/skills/, skills/,
.claude/skills/ (workspace) and ~/.dscc/skills/ (global).
```
