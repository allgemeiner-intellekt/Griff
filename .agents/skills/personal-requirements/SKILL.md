---
name: personal-requirements
description: The owner's requirements for this personal SuperCmd fork. Use when taking inventory of current or upstream features, recording what the owner wants kept, changed, added, or removed, or checking a proposed change against those decisions.
---

# Personal requirements

This skill records what the owner wants this application to be. The current
code and upstream show what is available; only the owner's decisions make a
feature a requirement.

## Principles

- The application serves the owner's daily use. Parity with upstream or
  Raycast is not a goal.
- Deciding on a feature and implementing that decision are separate steps.
  Recording a decision does not authorize a code change.
- The owner's current instruction overrides this record. Update the record
  when a requirement changes.
- Working rules that apply to every code change, including Chinese IME,
  HyperKey, and data preservation, are in [AGENTS.md](../../../AGENTS.md).
  They stay in force while a feature is undecided.

## Taking inventory

- Describe features as the owner would meet them: what they do, how they are
  reached, and what depends on them. Do not list source modules as features.
- Verify behavior from the code or the running app. Upstream descriptions and
  PR titles are leads, not evidence.
- Note the source: this fork, upstream main, or an upstream PR.
- Record new findings as `undecided`. Never infer a decision from usage,
  code quality, or silence.
- For a possible removal, state what else would stop working and what stored
  data it leaves behind.

## Decisions

Only the owner sets a decision. Every recorded feature has one:

- `undecided`: leave it as is if present; do not introduce it if absent.
- `keep`: preserve its current behavior.
- `change`: bring it to the recorded requirement.
- `add`: introduce it according to the recorded requirement.
- `remove`: take it out and do not bring it back from upstream.

A feature with no record is `undecided`.

For `change`, `add`, and `remove`, record the implementation state separately:
`not started`, `in progress`, or `done`, with a link to the issue or PR where
one exists. For `change` and `add`, write a requirement specific enough to
check. Record a reason when the owner gives one.

## References

Keep feature requirements in `references/`, one file per feature area, and read
only the relevant ones. Create a file when its area is first discussed, and
list it here. An area listed here is not necessarily fully inventoried; each
file states its coverage.

- [AI and voice](references/ai.md): AI providers, memory, and voice features.

### Entry format

Entries may be written in Chinese. Keep the decision and implementation values
in English. Omit fields that do not apply.

```markdown
## <功能名称>

- 决定：undecided | keep | change | add | remove
- 现状：<用户能看到的行为、入口和依赖>
- 需求：<期望行为>
- 原因：<所有者给出的原因>
- 来源：<本 fork、上游 main 或上游 PR>
- 落实：not started | in progress | done（<issue 或 PR>）
```
