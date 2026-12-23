# Agent instructions

This folder is a local Markdown knowledge base managed by **agentlore**.

At the start of a session:
1. Run `agentlore context` and read the output. It contains the rules, recent decisions and recent journal entries.
2. Before asking a question that may already be answered, run `agentlore search "<topic>"`.

While working:
- Save what you learn with `agentlore note "<title>" --body "<text>" --tags a,b`.
- Record choices with `agentlore decide "<title>" --why "<reason>"`.
- Record finished work with `agentlore log --source <agent> --done "<what>" --next "<next>"`.

Before finishing:
- Run `agentlore lint` and fix any errors it reports.
