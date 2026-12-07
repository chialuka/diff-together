import { CONNECTOR_SERVER } from "../shared/connector-distribution";
import { z } from "zod";
import { readFileSync, mkdirSync, realpathSync } from "node:fs";
import { resolve, join, basename } from "node:path";
import { homedir } from "node:os";
import {
  type Connection,
  connectionSchema,
  connectionPath,
  loadConnection,
  saveConnection,
  validateServer,
  pairConnector,
} from "./pairing";
import { AcpAgent } from "./acp";
import { ClaudeAgent } from "./claude";
import { accessSync, constants } from "node:fs";
import { delimiter } from "node:path";
import { resolveCodexExecutable } from "./codex-executable";
import { pickSession } from "./session-picker";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import { CodexAgent, DemoAgent, type Agent, type Emit } from "./agent";
import {
  agentProviders,
  agentLabel,
  sessionIdSchema,
  commandSchema,
  type AgentEvent,
} from "../shared/protocol";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    server: { type: "string", default: CONNECTOR_SERVER },
    "state-dir": { type: "string" },
    pair: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
    repo: { type: "string" },
    room: { type: "string" },
    demo: { type: "boolean", default: false },
    codex: { type: "string" },
    agent: { type: "string", default: "codex" },
    claude: { type: "string" },
    opencode: { type: "string" },
    cursor: { type: "string" },
    session: { type: "string" },
    "new-session": { type: "boolean", default: false },
    "list-sessions": { type: "boolean", default: false },
  },
});
if (
  values.help ||
  (positionals.length > 0 &&
    (positionals[0] !== "connect" || positionals.length > 1))
) {
  console.log(
    "Usage: diff-together-connector [connect] [--repo /path/repo] [--server URL] [--room ROOM_UUID] [--agent codex|claude|opencode|cursor] [--session ID | --new-session] [--list-sessions] [--demo] [--pair] [--codex PATH | --claude PATH | --opencode PATH | --cursor PATH] [--config /path/connection.json]",
  );
  process.exit(values.help ? 0 : 1);
}
const provider = agentProviders.find((candidate) => candidate === values.agent);
if (!provider)
  throw new Error(`--agent must be one of: ${agentProviders.join(", ")}`);
if (values.session && values["new-session"])
  throw new Error("Choose --session or --new-session");
if (
  values.session &&
  !(
    provider === "opencode" || provider === "cursor"
      ? sessionIdSchema
      : z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)
  ).safeParse(values.session).success
)
  throw new Error(
    "--session must be a valid session ID for the selected agent",
  );
if (values.room && !z.string().uuid().safeParse(values.room).success)
  throw new Error("--room must be a room UUID");
const adapter = values.demo ? "demo" : provider;
const promptForSession =
  adapter !== "demo" &&
  Boolean(values.room) &&
  !values.config &&
  !values["list-sessions"] &&
  !values.session &&
  !values["new-session"];
if (promptForSession && !(process.stdin.isTTY && process.stdout.isTTY)) {
  console.error(
    "Use --new-session or --session ID when running without an interactive terminal.",
  );
  process.exit(1);
}
let executable: string | undefined;
try {
  if (adapter === "codex") executable = resolveCodexExecutable(values.codex);
  else if (adapter !== "demo") {
    const names = adapter === "cursor" ? ["cursor-agent", "agent"] : [adapter];
    const override = values[adapter];
    const directories = [
      ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
      join(homedir(), ".local", "bin"),
      join(homedir(), ".opencode", "bin"),
    ];
    const candidates = override
      ? [resolve(override)]
      : directories.flatMap((directory) =>
          names.map((name) => resolve(directory, name)),
        );
    executable = candidates.find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!executable)
      throw new Error(
        `${agentLabel(adapter)} CLI not found. Install it or use --${adapter} PATH.`,
      );
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Agent executable not found.",
  );
  process.exit(1);
}
const repo = realpathSync(values.repo ?? process.cwd());
function createAgent(emit: Emit) {
  switch (adapter) {
    case "demo":
      return new DemoAgent(emit);
    case "codex":
      return new CodexAgent(repo, emit, executable);
    case "claude":
      return new ClaudeAgent(repo, emit, executable!);
    default:
      return new AcpAgent(repo, emit, adapter, executable!);
  }
}
async function listSessions() {
  const listing = createAgent(() => {});
  try {
    if (listing instanceof DemoAgent)
      throw new Error("Demo has no saved sessions");
    return await listing.listSessions();
  } finally {
    listing.close();
  }
}
if (values["list-sessions"]) {
  if (adapter === "demo") throw new Error("Demo has no saved sessions");
  console.log(JSON.stringify(await listSessions(), null, 2));
  process.exit(0);
}
let chosenSession: string | undefined;
if (promptForSession) {
  try {
    const selection = await pickSession(listSessions);
    if (selection === null) {
      console.log("Connection canceled.");
      process.exit(130);
    }
    chosenSession = selection;
  } catch (error) {
    console.error(
      "Could not list sessions:",
      error instanceof Error ? error.message : error,
    );
    process.exit(1);
  }
}
const stateDir = resolve(
  values["state-dir"] ?? join(homedir(), ".config", "diff-together"),
);
let selectedConfig: Connection | undefined;
if (values.config) {
  selectedConfig = connectionSchema.parse(
    JSON.parse(readFileSync(resolve(values.config), "utf8")),
  );
  selectedConfig.serverUrl = validateServer(selectedConfig.serverUrl);
} else {
  const serverUrl = validateServer(values.server!);
  const path = connectionPath(stateDir, serverUrl, repo, adapter, values.room);
  selectedConfig = values.pair ? undefined : loadConnection(path);
  if (selectedConfig && selectedConfig.serverUrl !== serverUrl)
    throw new Error(
      "Stored connection does not match the requested server. Reconnect with --pair.",
    );
  if (!selectedConfig) {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
      selectedConfig = await pairConnector({
        server: serverUrl,
        repository: basename(repo) || "Workspace",
        adapter,
        signal: abort.signal,
        roomId: values.room,
        onCode: (code, expiresIn) => {
          console.log(`Pairing code: ${code}`);
          console.log(
            `Open ${serverUrl}${values.room ? `/connections/${values.room}` : "/connections"}, choose Connect agent, and enter this code. Expires in ${Math.round(expiresIn / 60)} minutes.`,
          );
        },
        persist: (connection) => saveConnection(stateDir, path, connection),
      });
      console.log("Paired. Opening agent session…");
    } catch (error) {
      console.error(
        abort.signal.aborted
          ? "Pairing canceled."
          : error instanceof Error
            ? error.message
            : "Pairing failed",
      );
      process.exit(abort.signal.aborted ? 130 : 1);
    } finally {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
  } else
    console.log(
      "Using saved connection. Pass --pair to connect to another room.",
    );
}
const config = connectionSchema.parse(selectedConfig);
const server = new URL(config.serverUrl);
const local = values.config
  ? join(repo, ".community")
  : join(stateDir, "journals");
mkdirSync(local, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(local, `${config.roomId}.sqlite`));
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,status TEXT); CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,data TEXT); CREATE TABLE IF NOT EXISTS sessions(key TEXT PRIMARY KEY,id TEXT);",
);
let socket: WebSocket | undefined,
  authenticated = false,
  stopping = false,
  activeRunId: string | null = null,
  retry: NodeJS.Timeout | undefined;
const send = (value: unknown) => {
  if (authenticated && socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(value));
};
const emit = (runId: string, event: AgentEvent) => {
  const id = crypto.randomUUID(),
    value = { type: "event", id, runId, event };
  db.prepare("INSERT INTO outbox(id,data) VALUES(?,?)").run(
    id,
    JSON.stringify(value),
  );
  if (event.kind === "done") {
    if (!(agent instanceof DemoAgent) && agent.sessionId)
      db.prepare("INSERT OR REPLACE INTO sessions(key,id) VALUES(?,?)").run(
        adapter + repo,
        agent.sessionId,
      );
    db.prepare("UPDATE runs SET status=? WHERE id=?").run(event.status, runId);
    activeRunId = null;
  }
  send(value);
};
const agent = createAgent(emit);
let resumeId: string | undefined;
if (!(agent instanceof DemoAgent)) {
  resumeId =
    values.session ??
    chosenSession ??
    (values["new-session"] || promptForSession
      ? undefined
      : (db.prepare("SELECT id FROM sessions WHERE key=?").get(adapter + repo)
          ?.id as string | undefined));
  console.log(
    `${resumeId ? "Resuming " + resumeId : "Starting new session"} · ${adapter}`,
  );
  try {
    if (
      resumeId &&
      !(await agent.listSessions()).some(
        (s) => s.id === resumeId && !("busy" in s && s.busy),
      )
    )
      throw new Error(
        "Session not found in this repository or is busy. Use --list-sessions to check, or --new-session to start fresh.",
      );
    await agent.initialize(resumeId);
    if (agent.sessionId)
      db.prepare("INSERT OR REPLACE INTO sessions(key,id) VALUES(?,?)").run(
        adapter + repo,
        agent.sessionId,
      );
  } catch (error) {
    console.error(
      `Could not open agent session: ${error instanceof Error ? error.message : "Unknown startup error"}`,
    );
    agent.close();
    db.close();
    process.exit(1);
  }
}
function connect() {
  const url = new URL(`/api/rooms/${config.roomId}/socket`, server);
  url.protocol = server.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(url);
  socket.on("open", () =>
    socket!.send(
      JSON.stringify({ type: "auth", token: config.connectorToken }),
    ),
  );
  socket.on("message", (data) => {
    try {
      void receive(JSON.parse(String(data))).catch((e) =>
        console.error("Connector:", e.message),
      );
    } catch {
      console.error("Invalid room message; closing connection.");
      socket?.close(1008, "Invalid room message");
    }
  });
  socket.on("error", (e) => console.error("Room connection:", e.message));
  socket.on("close", (code) => {
    authenticated = false;
    if (stopping) return;
    if (code === 1008) {
      console.error(
        "Connector access refused. Stop any other connector, or reconnect with --pair.",
      );
      shutdown();
      return;
    }
    retry = setTimeout(connect, 2000);
  });
}
async function receive(msg: Record<string, unknown>) {
  if (msg.type === "welcome") {
    authenticated = true;
    // Replay durable output before reconciliation; completed output can settle an uncertain run.
    for (const row of db
      .prepare("SELECT data FROM outbox ORDER BY rowid")
      .all())
      send(JSON.parse(String(row.data)));
    send({
      type: "ready",
      activeRunId,
      adapter,
      ...(!(agent instanceof DemoAgent) && agent.sessionId
        ? {
            session: { id: agent.sessionId, mode: resumeId ? "resume" : "new" },
          }
        : {}),
    });
    console.log(`Connected to room ${config.roomId} · ${adapter} · ${repo}`);
    console.log("Keep this terminal open. Press Ctrl+C to disconnect.");
    return;
  }
  if (msg.type === "ack") {
    db.prepare("DELETE FROM outbox WHERE id=?").run(String(msg.id));
    return;
  }
  if (msg.type === "error") {
    console.error("Room:", msg.message);
    return;
  }
  const parsed = commandSchema.safeParse(msg);
  if (!parsed.success) return;
  const command = parsed.data;
  if (command.type === "run") {
    const seen = db
      .prepare("SELECT status FROM runs WHERE id=?")
      .get(command.runId);
    if (seen) {
      console.error("Duplicate or uncertain run refused:", command.runId);
      return;
    }
    if (activeRunId) throw new Error("Already running");
    db.prepare("INSERT INTO runs(id,status) VALUES(?,?)").run(
      command.runId,
      "started",
    );
    activeRunId = command.runId;
    try {
      await agent.run(command.runId, command.text, command.author);
    } catch (error) {
      emit(command.runId, {
        kind: "done",
        status: "failed",
        error: error instanceof Error ? error.message : "Agent failed",
      });
    }
    return;
  }
  if (command.type === "interrupt" && command.runId === activeRunId)
    await agent.interrupt();
  if (command.type === "approval" && command.runId === activeRunId)
    agent.approve(command.approvalId, command.decision);
}
const heartbeat = setInterval(() => send({ type: "ping" }), 10000);
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(retry);
  clearInterval(heartbeat);
  agent.close();
  socket?.close();
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 200);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
connect();
