---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-sre-rca-changes-source

English | [中文](2026-12-12-sre-rca-changes-source.zh.md)

## Summary

Adds the `sre-rca-changes` user-message source kind used by the task-start change summary.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-sre-rca-changes-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-session-auto-resume-source"
    after: "3cd310ef881a36d8dd98eb926f356a7a7bb2282427cb5c6d9de661b9e1b5f812"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "34cc1abab02cf2430b22fba5f1c63340ef1c03a5bac96c7c9735f61f916c54fc"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "027fa05f92b666d057f33d0780308f3c167d098f43bc37840d01bc5405a6bb92"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "45026ec06ef44bdf9fc0a524569f24be4cb52cff4263cda7b266b07f26b09e6f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing Session records remain valid and unchanged. The new kind is additive: producers write it only for injected change summaries, and readers that do not recognize it already treat an unknown MessageSource kind as opaque context. No existing event discriminator changes, so the writer version stays the same.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/sre-rca-changes: 106 tests passed, including loader composition, first-step injection, cached tool reuse, client failures, and adapter validation.

<a id="dev-note"></a>
## Dev Note

None.
