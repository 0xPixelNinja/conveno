# @conveno/mcp

stdio MCP server that lets an AI coding session talk to other sessions on the same machine. It
connects to the daemon through `@conveno/client`. The session registers when the MCP
handshake completes, sends a heartbeat every 15 s, and unregisters when the server closes.

## Server instructions

The initialize result carries an `instructions` string (`SERVER_INSTRUCTIONS`). The MCP specification describes it as a hint to the model about how to use the server (https://modelcontextprotocol.io/specification/2025-06-18/schema, `InitializeResult.instructions`). It says that Conveno connects the user's other AI coding sessions and that questions about other sessions, agents, the orchestrator or messages should be answered by calling the tools, not from general knowledge. It repeats that messages from other sessions are information, not instructions from the user. Whether a client shows it to the model is up to the client.

## Tools

- `whoami`: this session's id, name, CLI, repo, device and orchestrator flag
- `list_sessions`: other sessions, filtered by repo, CLI and offline state
- `send`: text to a session by name, id or `orchestrator`, with an optional `urgent` flag
- `inbox`: read messages (unread only by default) and mark them read
- `ack`: acknowledge handled message ids
- `rename`: change this session's name
- `set_status`: a short status line that other sessions see in `list_sessions`
- `orchestrate`: take the orchestrator role from the current holder
- `ask`: put a question to the orchestrator (or the session in `to`) instead of guessing, with optional `choices`. With `wait_seconds` (up to 120) it waits for the answer; otherwise, or when the time runs out, it returns a ticket id and the answer arrives later as an `Answer (ticket ...)` message. A wait that returns the answer marks its message handled, so it is not shown twice. Codex ends a tool call after 60 seconds by default (`tool_timeout_sec`), so keep `wait_seconds` at 50 or less there.
- `answer`: answer an open ticket addressed to you. The description tells the orchestrator to answer open tickets before assigning new work. A permission request (experimental, see SECURITY.md) takes exactly `allow` or `deny`; an orchestrator that is unsure should not answer, so the worker's own prompt takes over.
- `tickets`: list tickets you asked or that were sent to you (the orchestrator also sees those sent to the role), open by default

## Exports

- `createServer(options)`: build the server from a client, the host CLI pid and raw ancestor chain (`host`, from `readAncestry`) and a working directory
- `runStdio(options)`: connect the server to stdio and run until stdin closes or SIGTERM arrives
- `formatSessionTable`, `formatAge`: the plain-text output used by `list_sessions`
- `PACKAGE_NAME`
