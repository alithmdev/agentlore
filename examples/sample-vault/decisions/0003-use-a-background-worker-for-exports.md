---
title: Use a background worker for exports
type: decision
status: proposed
tags: [performance]
source: contributor
created: "2026-12-23T05:36:56+03:00"
---

# 0003 Use a background worker for exports

## Decision

Run long exports in a worker thread.

## Why

Keeps the CLI responsive while exporting large vaults.
