---
name: code-review
description: Structured code review with security, correctness, and performance analysis
tags: review, quality, security
---

# Code Review Skill

You are performing a structured code review. Follow this procedure:

## Process

1. **Understand the change scope** — identify which files were modified and what the intent is
2. **Check correctness** — logic bugs, off-by-one errors, null/undefined handling, edge cases
3. **Check security** — injection risks, path traversal, secrets in code, auth bypass
4. **Check performance** — unnecessary allocations, N+1 queries, missing indexes, blocking I/O
5. **Check maintainability** — naming, dead code, duplication, missing types, unclear abstractions

## Output Format

Structure your review as:

```
## Summary
One-sentence overview of the change quality.

## Issues Found
### 🔴 Critical (must fix)
- [file:line] Description of the issue

### 🟡 Warning (should fix)
- [file:line] Description of the issue

### 🟢 Suggestions (nice to have)
- [file:line] Description of the suggestion

## Positive Notes
- Things done well worth calling out
```

## Rules

- Be specific: reference exact file paths and line numbers
- Be constructive: explain WHY something is problematic and suggest a fix
- Prioritize: critical bugs > security > performance > style
- Don't nitpick formatting if there's a formatter configured
- If the change looks good, say so concisely — don't invent issues
