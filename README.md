# Diff-Together

A shared workspace for multiple humans programming with a host-owned agent, with anonymous room creation and pairing on a public HTTPS server. The host starts a room, invites a named guest, and connects a repository. Agent work and teammate chat are visible side by side. On larger screens, either pane can collapse to a narrow rail so the other fills the space. Drafts are retained, and unread chat counts remain visible on the collapsed Chat rail. The agent pane shows connection setup until an agent is attached. On screens up to 760px wide, Agent and Chat use tabs. Switching tabs preserves drafts and keeps agent work running. Members and connection controls open on demand. Typing indicators show which teammates are composing in Chat or Agent; they clear when sending, pausing, changing tabs, or disconnecting. Draft text is never shared. On mobile, Chat shows an unread count for teammate messages received while the conversation is hidden. Opening Chat clears it; the read position survives refreshes within the browser session. Agent requests activate only while an agent is connected; previous responses remain readable after a disconnect. Everyone sees the shared request queue; the host controls execution approvals and interruption.

## Connect to a hosted room

The [Diff-Together connector is available on npm](https://www.npmjs.com/package/diff-together-connector). Install Node.js **22.23+** and npm, and sign in to the Codex or Claude Code CLI on your computer.

1. Create a room on [Diff-Together](https://diff-together.alukachiama.workers.dev/connections) and find its room ID in the command under **Connect agent**.
2. From your project folder, run the connector with that room ID. Codex is the default. Add `--agent claude` for Claude Code.

   ```sh
   npx diff-together-connector --room ROOM_ID
   ```

3. Choose whether to create a new session or resume a saved one.
4. If the terminal prints a pairing code, enter it under **Connect agent** in the same room. Keep the terminal open while the agent is connected.

The npm package defaults to the hosted Diff-Together service. For another server, pass `--server https://YOUR-SERVER`. The connector connects over an outbound WebSocket, so you can run it without cloning this repository or exposing a local port. See the [connector README](src/connector/README.md) for more CLI options.

OpenCode and Cursor Agent are available in this checkout. The hosted service and published npm connector still require an update before they can use either provider.

## Run locally

Requires Node **22.23+** (or a supported newer release), and npm. Connect a configured agent CLI to work on your project, or use demo mode to try the room. The project pins the current Cloudflare CLI/Vite release candidates; their configuration format is still evolving.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:5173**, choose **Create a connection**, then enter your name and start a room. Run the connector below, then enter its eight-character code under **Connect agent → Pair agent**. Pairing is host-only, single-use, and expires after ten minutes.

In a second terminal, from this project folder:

```sh
npm run connect -- --repo /absolute/path/to/repository --demo
```

The demo streams simulated responses without running commands or editing files. Include the word **approval** in a request to exercise a host approval.

Restart the same command to reuse saved credentials. Add `--pair` to pair with another room; use `--server` to select a server other than `http://127.0.0.1:5173`. Manual connection files remain available under **Advanced: connection file**.

For Codex, remove `--demo`. The connector launches its own `codex app-server` using the host's existing local sign-in. The connector searches PATH and the installed macOS ChatGPT app bundle for Codex before pairing. Override discovery with `--codex /absolute/path/to/codex`. Missing executables are reported before requesting a pairing code. Agent credentials are never sent to the room service. The connector uses workspace-write sandboxing and the untrusted approval policy; the host is prompted for actions the runtime flags, rather than every individual operation. Unsupported agent permission/elicitation requests are rejected.

Create an invitation for a named teammate under **Members**. Guests can open that link directly or select **Join an existing room** on the entry screen and paste it. Locally generated invitations use the development tunnel configured in `src/shared/dev-hosts.ts`; change **Members → Invitation address** if your public address differs. Invitations expire after 15 minutes and can be redeemed once. The name on the invitation is assigned by the host. Removing a guest revokes their session and closes their connections.

This first slice binds to loopback. Links using `127.0.0.1` do **not** connect a second computer. With your existing tunnel, invited guests can join from another device using its public address. The tunnel origin is explicitly allowed for room creation, pairing, guest joins and WebSocket connections. Public HTTPS deployments also accept anonymous creation and pairing on their own origin. No sign-in is required; room capabilities still distinguish hosts, guests, and connectors. Requests from unrelated browser origins remain rejected. Nothing in the scripts deploys the project.

### OpenCode and Cursor Agent

These integrations use the Agent Client Protocol (ACP). Install and configure [OpenCode](https://opencode.ai/docs/cli/acp) or an ACP-capable [Cursor Agent CLI](https://github.com/agentclientprotocol/registry/tree/main/cursor). For Cursor, sign in with `cursor-agent login` (or `agent login` if that is the name of your CLI).

With the local Diff-Together server running, open **Connect agent**, select your agent, and copy the generated command into a terminal in the project you want the agent to work on. To run the connector from the Diff-Together checkout instead, pass the target project with `--repo`:

```sh
npm run connect -- --server http://127.0.0.1:5173 --room ROOM_ID --agent opencode --repo /path/to/project
npm run connect -- --server http://127.0.0.1:5173 --room ROOM_ID --agent cursor --repo /path/to/project
```

Use `--opencode PATH` or `--cursor PATH` to override CLI discovery. `--list-sessions` lists sessions for the selected agent and project folder. Use `--session ID` to resume one directly, or `--new-session` to start fresh. The host can respond to approval requests sent by the local agent. Each CLI's own permission settings still apply to actions it runs automatically.

Both providers support starting or resuming a session, streaming replies and tool activity, routing approval requests to the host, and interrupting active runs. Use a room server and connector built from the same updated checkout.

## Checks

```sh
npm run types
npm run typecheck
npm test
npm run build
```

With `npm run dev` running, `node scripts/browser-check.mjs` also checks the real host/guest browser flow using an installed Chrome and the demo connector, and saves local screenshots under `.community/`.

`npm test` starts an isolated local Workers development server on port 5199 and tests shared queue behavior, attributed requests, host-only approvals, single-use invitations, revoked access, duplicate delivery, reconnect snapshots, and uncertain execution. The OpenCode and Cursor Agent tests use a simulated ACP process to verify session handling, response streaming, approval routing, and cancellation. Live CLI sign-in and model responses still need an end-to-end check. The automated suite uses no model calls.

## Structure

- `src/web`: React shared-room UI.
- `src/worker`: Worker routing and one SQLite-backed Durable Object per room.
- `src/shared`: validated wire protocol and shared types.
- `src/connector`: local WebSocket bridge, durable output journal, adapters for demo mode, Codex, Claude Code, OpenCode, and Cursor Agent.
- `tests`: room integration tests in the local Workers runtime and agent adapter tests.

The browser and connector initiate outbound WebSockets to the room. Credentials authenticate in the first socket message, never in URL query strings. Server-derived participant identity supplies authorship and permissions. Connector credentials are distinct from the host's interactive credentials. Room authentication stores credential hashes. Pairing temporarily holds a handoff credential until the device confirms local persistence or the code expires; polling requires a separate private device secret.

The room persists a materialized snapshot with a monotonically increasing sequence. Reconnecting clients receive the complete current state, including partial responses; there is no separate replay API in this slice. Paired credentials and journals are stored outside the repository under `~/.config/diff-together/` (override with `--state-dir`). Credential files use mode `0600`. Saved connections are scoped to server, repository, and adapter. Advanced manual-file connections retain the legacy `.community/<room-id>.sqlite` journal inside the selected repository; add `.community/` to that repository's ignore file when using that flow. Duplicate event delivery is acknowledged without applying it twice.

One connector may attach at a time. A dropped connector makes active work **unknown** and blocks new dispatch. A still-running connector can reconcile the same run; its durable outbox replays missed output. A connector process restart starts a new agent thread and cannot recover an in-flight Codex process. Stop the old connector, inspect local changes, then use **Close uncertain run** before reconnecting. Never automatically rerun uncertain work.

## Current limits

- Anonymous capability sessions, not an account system. Host credentials live in browser session storage; retain that browser tab/profile. Closing the tab can lose host access.
- One room, one agent process, one selected repository per connector. Discussion messages stay out of the model context unless explicitly submitted.
- A maximum of 200 messages and 10 participants per pilot room, subject to a smaller aggregate history limit; output and workspace events are bounded. New messages are rejected when the room is full, and truncated agent output is labeled. Full snapshots prioritize simplicity over high-volume fan-out.
- No collaborative editor, shared terminal input, app preview tunnel, room directory, room deletion UI, or attachment uploads yet.
- No end-to-end encryption: the room service sees shared chat, agent output, approval details, and diffs. Local credentials staying local does not keep source excerpts local.
- Deployment and production database migrations require explicit authorization.

## Email invitations

Under **Members**, enter a teammate's name and optional email, then choose **Send invitation**. Leaving Email blank creates a copyable link. Email uses `invites@rudala.com`, contains the same single-use 15-minute invitation, and is host-only. Delivery feedback distinguishes service acceptance, preview, and failure. A failed send retains a usable link. Duplicate request IDs do not send again; email invites are limited to five per minute per room and one per minute per recipient.

Delivery uses **Resend** and is disabled by default until a server-side API key is configured. Cloudflare Email Sending and Cloudflare CLI sign-in are not needed for email delivery. Verify `rudala.com` in Resend and create a sending API key with access to that domain.

Copy `.dev.vars.example` to `.dev.vars` and replace the placeholder `RESEND_API_KEY`. This file is ignored by Git. Never put the key in a `VITE_` variable or browser code.

```sh
cp .dev.vars.example .dev.vars
# Edit .dev.vars locally to set RESEND_API_KEY.
DIFF_TOGETHER_EMAIL_MODE=live npm run dev
```

For previews that make no Resend requests:

```sh
DIFF_TOGETHER_EMAIL_MODE=preview npm run dev
```

Clicking **Send invitation** in live mode sends a real email through `https://api.resend.com/emails`. Acceptance does not guarantee inbox delivery. A stable Resend idempotency key supplements the room's duplicate-send protection. Errors and timeouts retain a copyable link; timeouts are reported as uncertain rather than proof that no email was sent. No automatic send retries are performed.

`DIFF_TOGETHER_EMAIL_FROM` overrides the sender (default `invites@rudala.com`). `DIFF_TOGETHER_PUBLIC_ORIGIN` configures the public invitation origin (default the current development tunnel). Email links must match that configured public HTTPS origin. Mode and sender settings are read by `cloudflare.config.ts` at startup, so restart the dev server after changing them. The preview shown in Members is plain text; live messages contain both HTML and plain text. No deployment or DNS changes are performed by this setup.

## Agent sessions

In **Connect agent**, choose the provider and run the generated command from your project folder on the computer with the signed-in CLI. The terminal asks whether to create a session or connect a saved one. To resume, run the connector from the folder where you started the session and choose it from the numbered list. Session IDs come from the selected provider’s `--list-sessions` output. If the terminal prints a pairing code, enter it in the room.

```sh
npm run connect -- --agent claude --list-sessions
npm run connect -- --agent claude --session SESSION_ID
npm run connect -- --new-session
```

`--session` resumes a saved conversation associated with that folder. A Git repository is optional. The connector uses the current directory as the agent’s working directory unless you pass `--repo` to override it. Pause its original client first: this does not mirror or take over a running terminal. Saved context remains with the provider; only new activity is posted to the room. Missing or busy sessions fail rather than silently creating a new conversation. With `--room`, pass either flag when running without an interactive terminal. Checkout commands without `--room` and commands using `--config` still resume the last recorded session by default, or start a new one if none exists. Claude records its session after its first turn.

The host's computer runs the agent and retains credentials. Room participants can submit requests and see responses and tool activity. The host handles permission prompts; existing local provider permission rules still apply. Use `--claude /path/to/claude` or `--codex /path/to/codex` to select an executable.

## Connector packaging

Run `npm run connector:pack` to build the npm release tarball in `dist/npm/`. Bump `CONNECTOR_VERSION` in `src/shared/connector-distribution.ts` for each release. The archive contains the compiled connector, package manifest, README, and license.

Vite also builds a site-hosted tarball under `/downloads/` for use with local and self-hosted instances. Set `DIFF_TOGETHER_PUBLIC_ORIGIN` to configure its default server. Set `DIFF_TOGETHER_CONNECTOR_FROM_NPM=1` when building the website to show the npm command in **Connect agent**. The site adds `--server` when its origin differs from the npm package default.

Production configuration still needs the room and pairing Durable Object bindings declared in `cloudflare.config.ts`. Email is optional; for email invitations, configure the deployed HTTPS origin, verified sender, and server-side Resend secret as described above. Local rooms and browser credentials are not transferred to a deployed origin. Anonymous room creation currently has no global creation quota or account-based recovery; closing the browser session can lose host access.
