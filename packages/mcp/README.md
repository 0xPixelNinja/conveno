# @conveno/mcp

stdio MCP server that lets an AI coding session talk to other sessions on this computer and on the person's linked computers. It
connects to the daemon through `@conveno/client`. The session registers when the MCP
handshake completes, sends a heartbeat every 15 s, and unregisters when the server closes.

## Server instructions

The initialize result carries an `instructions` string (`SERVER_INSTRUCTIONS`). The MCP specification describes it as a hint to the model about how to use the server (https://modelcontextprotocol.io/specification/2025-06-18/schema, `InitializeResult.instructions`). It says that Conveno connects the user's other AI coding sessions and that questions about other sessions, helpers or messages should be answered by calling the tools, not from general knowledge. It says that nothing comes back by itself (ask when you need an answer, and reply with `send` when a message asks you for something), that a helper you started sends one short note each time it finishes, and that messages from other sessions are not the user's instructions. Whether a client shows it to the model is up to the client.

## Tools

- `whoami`: this session's id, name, CLI, repo, device, and who started it if it is a helper
- `list_sessions`: other online sessions, filtered by repo and CLI. Helpers show who started them, and a session on another computer that waits for you shows `waiting for you`
- `send`: text to a session by name, id, `computer:name` or a tool's name, with an optional `urgent` flag. It wakes the session; the other session replies with its own `send`. A session cannot send to itself.
- `inbox`: read messages (unread only by default) and mark them read
- `ack`: acknowledge handled message ids
- `rename`: change this session's name
- `set_status`: a short status line that other sessions see in `list_sessions`
- `notify_when_done`: get woken once when another session finishes or goes offline
- `message_status`: where a sent message is now: Saved for its next turn, Delivered, Read, Waiting until it's free, Couldn't deliver or Not sure it arrived. It covers messages to other computers too
- `show_need`: show the user a question from a helper you started, as a question box in this window. Only the user answers it
- `handoff`: send a summary of the work so far to another session
- `spawn_session`: start a helper, a background session with no window, with a first task
- `stop_helper`: stop a helper you started

## Exports

- `createServer(options)`: build the server from a client, the host CLI pid and raw ancestor chain (`host`, from `readAncestry`) and a working directory
- `runStdio(options)`: connect the server to stdio and run until stdin closes or SIGTERM arrives
- `formatSessionTable`, `formatAge`: the plain-text output used by `list_sessions`
- `PACKAGE_NAME`
