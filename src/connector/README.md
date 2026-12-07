# Diff-Together Connector

Connect a local Codex, Claude Code, OpenCode, or Cursor Agent session to a [Diff-Together room](https://diff-together.alukachiama.workers.dev/connections). Room participants can submit requests and follow new responses and tool activity. The agent runs on your computer using your local credentials, and you handle approval requests.

## Connect to a room

You’ll need Node.js 22.23 or newer, npm, and a configured local agent CLI. For OpenCode, configure a model provider in an ACP-capable CLI. For Cursor Agent, use an ACP-capable CLI and sign in with `cursor-agent login` or `agent login`, depending on the executable name.

1. Open your room in Diff-Together and choose **Connect agent** to find the room ID in the connection command.
2. From your project folder, run the connector with your room ID. Codex is the default.

   ```sh
   npx diff-together-connector --room ROOM_ID
   ```

   Add `--agent claude` for Claude Code. The published npm connector and hosted room service still require an update for OpenCode and Cursor Agent. To use either from source, run the room server locally and choose the agent under **Connect agent**, or run the connector from the Diff-Together checkout.

   ```sh
   npm run connect -- --server http://127.0.0.1:5173 --room ROOM_ID --repo /path/to/project --agent opencode
   npm run connect -- --server http://127.0.0.1:5173 --room ROOM_ID --repo /path/to/project --agent cursor
   ```

3. Choose **Create a new session** or **Connect an existing session**. To resume, run the connector from the folder where you started the session, pause the original client, and select the session from the list.
4. If the connector prints a pairing code, enter it in **Connect agent** in the same room. The connector reuses saved pairing credentials on later runs.
5. Once connected, keep the terminal open. Press Ctrl+C to disconnect.

Both ACP integrations support session handling, response streaming, host approval requests, and interruption. Automated tests verify these flows with a simulated CLI. Live sign-in and model responses still need an end-to-end check.

## CLI options

| Option | What it does |
| --- | --- |
| `--opencode PATH`, `--cursor PATH` | Use a specific OpenCode or Cursor Agent CLI executable. |
| `--new-session` | Start a fresh agent session without the menu. |
| `--session SESSION_ID` | Resume a specific saved session without the menu. |
| `--list-sessions` | List saved sessions for the current folder and agent as JSON. |
| `--repo PATH` | Use a different project folder. |
| `--server URL` | Connect to a different Diff-Together server. |
| `--help` | Show the available options. |

For scripts that pass `--room`, use either `--new-session` or `--session SESSION_ID` to skip the terminal menu.

For source code and issue reports, visit the [Diff-Together repository](https://github.com/chialuka/diff-together).
