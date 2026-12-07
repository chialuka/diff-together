import {
  sendInvitationEmail,
  emailInviteLink,
  EmailDeliveryError,
} from "./email-invites";
import {
  developmentTunnelOrigin,
  developmentTunnelHost,
} from "../shared/dev-hosts";
import { z } from "zod";
export { Pairing } from "./pairing";
import { DurableObject } from "cloudflare:workers";
import {
  TYPING_TTL_MS,
  type TypingParticipant,
  pairingCodeSchema,
  actionSchema,
  authSchema,
  connectorSchema,
  adapterSchema,
  currentRun,
  MAX_MESSAGES,
  name,
  publicView,
  requireHost,
  type State,
  type Identity,
  type ConnectorCommand,
} from "../shared/protocol";
const token = () => crypto.randomUUID() + crypto.randomUUID();
async function hash(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
function loopback(host: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(host);
}
function validOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const a = new URL(origin),
    b = new URL(request.url);
  return (
    a.origin === b.origin ||
    (loopback(a.hostname) && loopback(b.hostname)) ||
    (a.origin === developmentTunnelOrigin &&
      (b.hostname === developmentTunnelHost || loopback(b.hostname)))
  );
}
export default {
  async fetch(request: Request, env: Env) {
    try {
      const url = new URL(request.url);
      if (!validOrigin(request))
        return json({ error: "Origin not allowed" }, 403);
      if (url.pathname === "/api/health") return json({ ok: true });
      if (url.pathname === "/api/rooms" && request.method === "POST") {
        const body = await boundedJson(request);
        const hostName = name.parse(body.name);
        const id = crypto.randomUUID();
        return json(
          await env.ROOMS.getByName(id).initialize(id, hostName),
          201,
        );
      }
      if (url.pathname === "/api/pairings" && request.method === "POST") {
        const input = z
          .object({
            repository: name,
            roomId: z.string().uuid().optional(),
            adapter: adapterSchema,
          })
          .parse(await boundedJson(request));
        const deviceSecret = token(),
          secretHash = await hash(deviceSecret);
        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        for (let attempt = 0; attempt < 5; attempt++) {
          const bytes = crypto.getRandomValues(new Uint8Array(8));
          const code = Array.from(bytes, (b) => alphabet[b & 31]).join("");
          if (
            await env.PAIRINGS.getByName(code).create(
              secretHash,
              input.repository,
              input.adapter,
              input.roomId,
            )
          )
            return json(
              {
                code: code.slice(0, 4) + "-" + code.slice(4),
                deviceSecret,
                expiresIn: 600,
              },
              201,
            );
        }
        return json(
          { error: "Unable to issue a pairing code. Try again." },
          503,
        );
      }
      const pairing = url.pathname.match(
        /^\/api\/pairings\/([A-Za-z2-9-]+)\/(poll|confirm)$/,
      );
      if (pairing && request.method === "POST") {
        const code = pairingCodeSchema.parse(pairing[1]);
        const input = z
          .object({ deviceSecret: z.string().min(32).max(200) })
          .parse(await boundedJson(request));
        const secretHash = await hash(input.deviceSecret),
          device = env.PAIRINGS.getByName(code);
        if (pairing[2] === "confirm")
          return (await device.confirm(secretHash))
            ? json({ ok: true })
            : json({ error: "Pairing confirmation refused" }, 403);
        const result = await device.poll(secretHash);
        if (result.status === "forbidden")
          return json({ error: "Invalid device secret" }, 403);
        return json(result);
      }
      const match = url.pathname.match(
        /^\/api\/rooms\/([\w-]+)\/(socket|join)$/,
      );
      if (match) return await env.ROOMS.getByName(match[1]).fetch(request);
      return json({ error: "Not found" }, 404);
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "Request failed" },
        400,
      );
    }
  },
} satisfies ExportedHandler<Env>;
async function boundedJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) throw new Error("Missing body");
  const reader = request.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 16000) {
      await reader.cancel();
      throw new Error("Request too large");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.length;
  }
  return JSON.parse(new TextDecoder().decode(all));
}
interface Attachment {
  identityId?: string;
  role?: string;
  connectedAt: number;
  lastSeen?: number;
  typing?: { channel: "team" | "agent"; expiresAt: number };
}
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS received (id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS pair_attempts (id INTEGER PRIMARY KEY, window INTEGER, attempts INTEGER); CREATE TABLE IF NOT EXISTS email_invites (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, status TEXT NOT NULL, message TEXT, created_at INTEGER NOT NULL);",
    );
  }
  load(): State | undefined {
    const row = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM room WHERE id=1")
      .toArray()[0];
    return row ? JSON.parse(row.data) : undefined;
  }
  save(s: State) {
    this.ctx.storage.sql.exec(
      "INSERT INTO room(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      JSON.stringify(s),
    );
  }
  async initialize(id: string, hostName: string) {
    if (this.load()) throw new Error("Room exists");
    const hostToken = token(),
      connectorToken = token();
    const [hostHash, connectorHash] = await Promise.all([
      hash(hostToken),
      hash(connectorToken),
    ]);
    if (this.load()) throw new Error("Room exists");
    const host = {
      id: crypto.randomUUID(),
      name: hostName,
      role: "host" as const,
    };
    this.save({
      id,
      title: "Pairing room",
      seq: 0,
      participants: [host],
      messages: [],
      runs: [],
      approvals: [],
      connectorOnline: false,
      identities: [
        { ...host, tokenHash: hostHash },
        {
          id: crypto.randomUUID(),
          name: "Host connector",
          role: "connector",
          tokenHash: connectorHash,
        },
      ],
      invites: [],
    });
    return { roomId: id, hostToken, connectorToken };
  }
  async fetch(request: Request) {
    if (!this.load()) return json({ error: "Room not found" }, 404);
    if (
      new URL(request.url).pathname.endsWith("/join") &&
      request.method === "POST"
    ) {
      const body = await boundedJson(request);
      if (typeof body.token !== "string" || body.token.length > 200)
        return json({ error: "Invalid invitation" }, 403);
      const inviteHash = await hash(body.token),
        guestToken = token(),
        guestHash = await hash(guestToken);
      const s = this.load()!;
      const invite = s.invites.find(
        (i) => i.hash === inviteHash && i.expiresAt > Date.now(),
      );
      if (!invite)
        return json({ error: "Invitation expired or already used" }, 403);
      if (s.participants.length >= 10)
        return json({ error: "Room is full" }, 409);
      const guest = {
        id: crypto.randomUUID(),
        name: invite.name,
        role: "guest" as const,
      };
      s.invites = s.invites.filter((i) => i !== invite);
      s.participants.push(guest);
      s.identities.push({ ...guest, tokenHash: guestHash });
      this.publish(s);
      return json({ roomId: s.id, guestToken });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected WebSocket", { status: 426 });
    if (this.ctx.getWebSockets().length >= 30)
      return json({ error: "Too many connections" }, 429);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({
      connectedAt: Date.now(),
    } satisfies Attachment);
    await this.ctx.storage.setAlarm(Date.now() + 15000);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  identity(ws: WebSocket, s: State) {
    const a = ws.deserializeAttachment() as Attachment;
    return s.identities.find((i) => i.id === a.identityId && !i.revoked);
  }
  send(ws: WebSocket, value: unknown) {
    try {
      ws.send(JSON.stringify(value));
    } catch {
      ws.close(1011, "Connection failed");
    }
  }
  publish(s: State) {
    s.seq++;
    this.save(s);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === WebSocket.OPEN && this.identity(ws, s))
        this.send(ws, { type: "snapshot", view: publicView(s) });
    }
  }
  broadcastTyping(s: State) {
    const people = new Map<string, TypingParticipant>();
    for (const ws of this.ctx.getWebSockets()) {
      const who = this.identity(ws, s),
        typing = (ws.deserializeAttachment() as Attachment).typing;
      if (
        ws.readyState !== WebSocket.OPEN ||
        !who ||
        who.role === "connector" ||
        !typing ||
        typing.expiresAt <= Date.now()
      )
        continue;
      const key = `${who.id}:${typing.channel}`,
        previous = people.get(key);
      if (!previous || previous.expiresAt < typing.expiresAt)
        people.set(key, { participantId: who.id, name: who.name, ...typing });
    }
    for (const ws of this.ctx.getWebSockets()) {
      const who = this.identity(ws, s);
      if (who && who.role !== "connector" && ws.readyState === WebSocket.OPEN)
        this.send(ws, {
          type: "typing",
          participants: [...people.values()].filter(
            (p) => p.participantId !== who.id,
          ),
        });
    }
  }
  clearTyping(ws: WebSocket, s: State, channel?: "team" | "agent") {
    const a = ws.deserializeAttachment() as Attachment;
    if (a.typing && (!channel || a.typing.channel === channel)) {
      delete a.typing;
      ws.serializeAttachment(a);
      this.broadcastTyping(s);
    }
  }
  connector(s: State) {
    return this.ctx
      .getWebSockets()
      .find((ws) => this.identity(ws, s)?.role === "connector");
  }
  command(s: State, cmd: ConnectorCommand) {
    const ws = this.connector(s);
    if (ws) this.send(ws, cmd);
  }
  dispatch(s: State) {
    if (!s.connectorOnline || currentRun(s)) return;
    const next = s.runs.find((r) => r.status === "queued");
    if (!next) return;
    next.status = "running";
    this.publish(s);
    this.command(s, {
      type: "run",
      runId: next.id,
      text: next.prompt,
      author: next.author,
    });
  }
  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    try {
      if (typeof data !== "string" || data.length > 150000)
        throw new Error("Message too large");
      const raw = JSON.parse(data);
      let s = this.load()!;
      let who = this.identity(ws, s);
      if (!who) {
        const input = authSchema.parse(raw);
        const digest = await hash(input.token);
        s = this.load()!;
        who = s.identities.find((i) => i.tokenHash === digest && !i.revoked);
        if (!who) {
          ws.close(1008, "Invalid session");
          return;
        }
        if (who.role === "connector" && this.connector(s)) {
          ws.close(1008, "A connector is already attached");
          return;
        }
        ws.serializeAttachment({
          identityId: who.id,
          role: who.role,
          connectedAt: Date.now(),
        } satisfies Attachment);
        this.send(ws, {
          type: "welcome",
          identity: { id: who.id, role: who.role, name: who.name },
          emailDelivery: who.role === "host" ? this.env.EMAIL_MODE : undefined,
        });
        this.send(ws, { type: "snapshot", view: publicView(s) });
        this.broadcastTyping(s);
        return;
      }
      const attachment = ws.deserializeAttachment() as Attachment;
      ws.serializeAttachment({ ...attachment, lastSeen: Date.now() });
      if (raw.type === "ping") {
        this.send(ws, { type: "pong" });
        return;
      }
      if (who.role === "connector") {
        const input = connectorSchema.parse(raw);
        if (input.type === "ready") {
          s.connectorOnline = true;
          s.adapter = input.adapter;
          s.session = input.session;
          const run = currentRun(s);
          if (run)
            run.status = input.activeRunId === run.id ? "running" : "unknown";
          this.publish(s);
          this.dispatch(s);
          return;
        }
        if (
          this.ctx.storage.sql
            .exec("SELECT id FROM received WHERE id=?", input.id)
            .toArray().length
        ) {
          this.send(ws, { type: "ack", id: input.id });
          return;
        }
        const run = s.runs.find((r) => r.id === input.runId);
        if (!run || !["running", "unknown"].includes(run.status))
          throw new Error("Run is not active");
        const e = input.event;
        const previous = {
          output: run.output,
          activities: run.activities,
          diff: run.diff,
        };
        if (e.kind === "delta")
          run.output = (run.output + e.text).slice(0, 100000);
        if (e.kind === "activity")
          run.activities = [...run.activities, e.text].slice(-20);
        if (e.kind === "diff") run.diff = e.text;
        if (
          e.kind === "approval" &&
          !s.approvals.some((a) => a.id === e.approvalId)
        ) {
          if (s.approvals.length >= 16)
            throw new Error("Too many pending approvals; interrupt this run.");
          s.approvals.push({ id: e.approvalId, runId: run.id, text: e.text });
        }
        if (e.kind === "approvalClosed")
          s.approvals = s.approvals.filter((a) => a.id !== e.approvalId);
        if (e.kind === "done") {
          run.status = e.status;
          run.error = e.error;
          s.approvals = s.approvals.filter((a) => a.runId !== run.id);
        }
        if (
          ["delta", "activity", "diff"].includes(e.kind) &&
          JSON.stringify(s).length > 240000
        ) {
          Object.assign(run, previous);
          run.truncated = true;
        }
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            "INSERT INTO received(id) VALUES(?)",
            input.id,
          );
          this.save(s);
        });
        this.publish(s);
        this.send(ws, { type: "ack", id: input.id });
        this.dispatch(s);
        return;
      }
      const input = actionSchema.parse(raw);
      if (input.type === "typing") {
        const a = ws.deserializeAttachment() as Attachment;
        if (input.active) {
          if (input.channel === "agent" && !s.connectorOnline) return;
          // Ignore bursts; normal clients refresh at most once per 1.5 seconds.
          if (
            a.typing?.channel === input.channel &&
            a.typing.expiresAt > Date.now() + TYPING_TTL_MS - 500
          )
            return;
          a.typing = {
            channel: input.channel,
            expiresAt: Date.now() + TYPING_TTL_MS,
          };
          ws.serializeAttachment(a);
          this.broadcastTyping(s);
        } else this.clearTyping(ws, s, input.channel);
        return;
      }
      if (input.type === "pair") {
        requireHost(who);
        if (this.connector(s) || currentRun(s))
          throw new Error(
            "Stop the current connector and resolve any active run before pairing another agent.",
          );
        const window = Math.floor(Date.now() / 60000);
        this.ctx.storage.sql.exec(
          "INSERT INTO pair_attempts(id,window,attempts) VALUES(1,?,1) ON CONFLICT(id) DO UPDATE SET window=excluded.window, attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END",
          window,
        );
        const attempts = this.ctx.storage.sql
          .exec<{ attempts: number }>(
            "SELECT attempts FROM pair_attempts WHERE id=1",
          )
          .one().attempts;
        if (attempts > 5)
          throw new Error("Too many pairing attempts. Try again in a minute.");
        if (
          s.identities.filter((i) => i.role === "connector" && !i.revoked)
            .length >= 8
        )
          throw new Error("Connector limit reached for this room.");
        const connectorToken = token(),
          tokenHash = await hash(connectorToken),
          identityId = crypto.randomUUID();
        s = this.load()!;
        if (this.connector(s) || currentRun(s))
          throw new Error("Another connector is already attached.");
        s.identities.push({
          id: identityId,
          role: "connector",
          name: "Paired connector",
          tokenHash,
        });
        this.save(s);
        try {
          const device = await this.env.PAIRINGS.getByName(input.code).approve(
            s.id,
            connectorToken,
          );
          this.send(ws, {
            type: "paired",
            repository: device.repository,
            adapter: device.adapter,
          });
        } catch (error) {
          const latest = this.load()!;
          latest.identities = latest.identities.filter(
            (i) => i.id !== identityId,
          );
          this.save(latest);
          throw error;
        }
        return;
      }
      if (input.type === "invite" && input.email) {
        requireHost(who);
        if (!input.id || !input.origin)
          throw new Error(
            "Email invitations require a request ID and public app address.",
          );
        const existing = this.ctx.storage.sql
          .exec<{ status: string; message: string | null }>(
            "SELECT status,message FROM email_invites WHERE id=?",
            input.id,
          )
          .toArray()[0];
        if (existing) {
          this.send(ws, {
            type: "emailInvite",
            id: input.id,
            email: input.email,
            status: existing.status,
            message:
              existing.message ??
              "This invitation is already being processed; it will not be sent twice.",
          });
          return;
        }
        const value = token(),
          digest = await hash(value);
        const now = Date.now();
        if (
          this.ctx.storage.sql
            .exec(
              "SELECT id FROM email_invites WHERE created_at>?",
              now - 60000,
            )
            .toArray().length >= 5
        )
          throw new Error("Too many email invitations. Try again in a minute.");
        if (
          this.ctx.storage.sql
            .exec(
              "SELECT id FROM email_invites WHERE recipient=? AND created_at>? AND status IN (?,?,?)",
              input.email,
              now - 60000,
              "pending",
              "accepted",
              "preview",
            )
            .toArray().length
        )
          throw new Error(
            "An invitation was just sent to this address. Wait a minute before sending another.",
          );
        const link = emailInviteLink(
          input.origin,
          this.env.PUBLIC_APP_ORIGIN,
          s.id,
          value,
        );
        s = this.load()!;
        s.invites = s.invites.filter((i) => i.expiresAt > now);
        if (s.invites.length >= 10)
          throw new Error("Too many pending invitations");
        s.invites.push({
          hash: digest,
          name: input.name,
          expiresAt: now + 15 * 60 * 1000,
        });
        this.ctx.storage.transactionSync(() => {
          this.save(s);
          this.ctx.storage.sql.exec(
            "INSERT INTO email_invites(id,recipient,status,created_at) VALUES(?,?,?,?)",
            input.id!,
            input.email!,
            "pending",
            now,
          );
        });
        this.publish(s);
        try {
          const result = await sendInvitationEmail(this.env, {
            email: input.email,
            guestName: input.name,
            hostName: who.name,
            link,
            roomId: s.id,
            requestId: input.id,
          });
          const message =
            result.status === "preview"
              ? "Email preview created. No email was sent."
              : "Invitation accepted by the email service.";
          this.ctx.storage.sql.exec(
            "UPDATE email_invites SET status=?,message=? WHERE id=?",
            result.status,
            message,
            input.id,
          );
          this.send(ws, {
            type: "invite",
            token: value,
            name: input.name,
            email: input.email,
            delivery: result.status,
            message,
            preview: result.status === "preview" ? result.preview : undefined,
          });
        } catch (error) {
          const message =
            error instanceof EmailDeliveryError
              ? error.message
              : "Email could not be sent. Copy the invitation link instead.";
          this.ctx.storage.sql.exec(
            "UPDATE email_invites SET status=?,message=? WHERE id=?",
            "failed",
            message,
            input.id,
          );
          this.send(ws, {
            type: "invite",
            token: value,
            name: input.name,
            email: input.email,
            delivery: "failed",
            message,
          });
        }
        return;
      }
      if (input.type === "message") {
        if (s.messages.some((m) => m.id === input.id)) return;
        if (input.mode === "ask" && !s.connectorOnline)
          throw new Error("Connect an agent before sending requests.");
        if (s.messages.length >= MAX_MESSAGES)
          throw new Error("Pilot room limit reached. Start a new room.");
        this.clearTyping(ws, s, input.mode === "ask" ? "agent" : "team");
        s.messages.push({
          id: input.id,
          authorId: who.id,
          author: who.name,
          text: input.text,
          mode: input.mode,
          createdAt: Date.now(),
        });
        if (input.mode === "ask")
          s.runs.push({
            id: crypto.randomUUID(),
            messageId: input.id,
            authorId: who.id,
            author: who.name,
            prompt: input.text,
            status: "queued",
            output: "",
            activities: [],
            diff: "",
          });
        if (JSON.stringify(s).length > 240000)
          throw new Error("Room history limit reached. Start a new room.");
      } else if (input.type === "cancel") {
        const run = s.runs.find((r) => r.id === input.runId);
        if (
          !run ||
          run.status !== "queued" ||
          (run.authorId !== who.id && who.role !== "host")
        )
          throw new Error("Cannot cancel this request");
        run.status = "interrupted";
      } else {
        requireHost(who);
        if (input.type === "invite") {
          const value = token(),
            digest = await hash(value);
          s = this.load()!;
          s.invites = s.invites.filter((i) => i.expiresAt > Date.now());
          if (s.invites.length >= 10)
            throw new Error("Too many pending invitations");
          s.invites.push({
            hash: digest,
            name: input.name,
            expiresAt: Date.now() + 15 * 60 * 1000,
          });
          this.send(ws, { type: "invite", token: value, name: input.name });
        }
        if (input.type === "interrupt") {
          const run = currentRun(s);
          if (run) this.command(s, { type: "interrupt", runId: run.id });
        }
        if (input.type === "resolve") {
          if (s.connectorOnline)
            throw new Error(
              "Stop the connector before resolving uncertain execution.",
            );
          const run = s.runs.find((r) => r.id === input.runId);
          if (run?.status === "unknown") {
            run.status = "failed";
            run.error =
              "Host closed uncertain execution. Inspect local changes before resubmitting.";
            s.approvals = s.approvals.filter((a) => a.runId !== run.id);
          }
        }
        if (input.type === "approval") {
          const a = s.approvals.find(
            (a) => a.id === input.approvalId && !a.decision,
          );
          if (
            !a ||
            !s.connectorOnline ||
            s.runs.find((r) => r.id === a.runId)?.status !== "running"
          )
            throw new Error("Approval is no longer actionable");
          a.decision = input.decision;
          this.save(s);
          this.command(s, {
            type: "approval",
            runId: a.runId,
            approvalId: a.id,
            decision: input.decision,
          });
        }
        if (input.type === "revoke") {
          const target = s.identities.find(
            (i) => i.id === input.participantId && i.role === "guest",
          );
          if (target) {
            target.revoked = true;
            s.participants.find((p) => p.id === target.id)!.revoked = true;
            for (const peer of this.ctx.getWebSockets()) {
              if (
                (peer.deserializeAttachment() as Attachment).identityId ===
                target.id
              )
                peer.close(1008, "Access revoked");
            }
          }
        }
      }
      this.publish(s);
      this.broadcastTyping(s);
      this.dispatch(s);
    } catch (error) {
      this.send(ws, {
        type: "error",
        message: error instanceof Error ? error.message : "Invalid message",
      });
    }
  }
  webSocketClose(ws: WebSocket, code: number) {
    const s = this.load();
    if (!s) return;
    const who = this.identity(ws, s);
    this.clearTyping(ws, s);
    // 1005 and 1006 describe a received close and cannot be sent on the wire.
    ws.close(code === 1005 || code === 1006 ? 1000 : code);
    if (
      who?.role === "connector" &&
      !this.ctx
        .getWebSockets()
        .some(
          (peer) =>
            peer !== ws &&
            peer.readyState === WebSocket.OPEN &&
            this.identity(peer, s)?.role === "connector",
        )
    ) {
      s.connectorOnline = false;
      const run = currentRun(s);
      if (run) run.status = "unknown";
      this.publish(s);
    }
  }
  webSocketError(ws: WebSocket) {
    this.webSocketClose(ws, 1011);
  }
  async alarm() {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment;
      if (!a.identityId && Date.now() - a.connectedAt >= 14000)
        ws.close(1008, "Authentication timeout");
      else if (
        a.identityId &&
        Date.now() - (a.lastSeen ?? a.connectedAt) > 45000
      )
        this.webSocketClose(ws, 1001);
    }
    if (this.ctx.getWebSockets().length)
      await this.ctx.storage.setAlarm(Date.now() + 15000);
  }
}
