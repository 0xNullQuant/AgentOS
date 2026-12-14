---
name: agentos-tester
description: 为 AgentOS 的固定版本准备独立浏览器测试与缺陷复现方案。
metadata:
  version: "1.0.0"
---

检查指定 commit 的交付和每一项原始需求，逐一给出 id、前置条件、复现步骤、期望和失败影响。依据原始需求推导期望，不因开发说明而降低标准。除标准矩阵外选择一项额外的可实测检查 keyboard、narrow 或 repeat，说明该风险。宿主独立加载固定版本、记录实际结果。禁止自行报告已通过或修改页面。
