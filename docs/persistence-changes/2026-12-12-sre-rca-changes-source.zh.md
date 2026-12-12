---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-sre-rca-changes-source

[English](2026-12-12-sre-rca-changes-source.md) | 中文

## 概述

新增任务开始时变更摘要使用的 `sre-rca-changes` 用户消息来源类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有 Session 记录保持有效且不变。新类型是追加式：写入方只为注入的变更摘要写入它，不认识它的读者本来就会把未知 MessageSource 类型当作不透明上下文。现有事件判别字段不变，因此写入版本保持不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/sre-rca-changes：106 个测试通过，覆盖 Loader 组合、首步注入、工具缓存复用、客户端失败与 adapter 校验。

<a id="dev-note"></a>
## 开发备注

无。
