---
title: Use SQLite for local storage
type: decision
status: accepted
tags: [storage]
source: maintainer
created: "2026-12-23T05:36:56+03:00"
---

# 0001 Use SQLite for local storage

## Decision

Store the app's local data in SQLite.

## Why

Zero setup for users, one file, and it ships with the runtime.

## Alternatives considered

JSON files (slow to query), a hosted database (needs network).
