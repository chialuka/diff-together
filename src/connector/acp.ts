import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { z } from "zod";
import {
  agentLabel,
  sessionIdSchema,
  type SessionInfo,
} from "../shared/protocol";
import type { Agent, Emit } from "./agent";

export type AcpProvider = "opencode" | "cursor";

const permissionRequest = z.object({
  sessionId: z.string(),
  toolCall: z.object({
    title: z.string().optional(),
    rawInput: z.unknown().optional(),
  }),
  options: z.array(z.object({ optionId: z.string(), kind: z.string() })),
});
const sessionPage = z.object({
  sessions: z.array(
    z.object({
      sessionId: sessionIdSchema,
      cwd: z.string(),
      title: z.string().nullish(),
      updatedAt: z.string().nullish(),
    }),
  ),
  nextCursor: z.string().nullish(),
});
const messageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

export class AcpAgent implements Agent {
  sessionId = "";
  private child: ChildProcessWithoutNullStreams;
  private failure?: Error;
  private initialized?: Promise<void>;
  private nextId = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  private approvals = new Map<
    string,
    (decision?: "accept" | "decline") => void
  >();
  private active?: { id: string; cancelled: boolean; timer?: NodeJS.Timeout };

  constructor(
    private repo: string,
    private emit: Emit,
    private provider: AcpProvider,
    executable: string,
  ) {
    this.child = spawn(executable, ["acp"], { cwd: repo, stdio: "pipe" });
    this.child.stderr.resume();
    this.child.once("error", (error) => this.close(error));
    this.child.stdin.on("error", (error) => this.close(error));
    this.child.once("close", (code, signal) =>
      this.close(
        new Error(`${agentLabel(provider)} ACP exited (${signal ?? code})`),
      ),
    );
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on(
      "line",
      (line) => {
        try {
          this.receive(messageSchema.parse(JSON.parse(line)));
        } catch {
          this.close(
            new Error(`${agentLabel(provider)} sent an invalid ACP message`),
          );
        }
      },
    );
  }

  private write(message: object) {
    if (!this.failure)
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n",
      );
  }

  private async request(method: string, params: object, timeout = 30_000) {
    if (this.failure) throw this.failure;
    const id = ++this.nextId;
    const timer = timeout
      ? setTimeout(() => {
          this.close(
            new Error(`${agentLabel(this.provider)} timed out on ${method}`),
          );
        }, timeout)
      : undefined;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  private start() {
    return (this.initialized ??= (async () => {
      const info = z
        .object({
          protocolVersion: z.literal(1),
          authMethods: z.array(z.object({ id: z.string() })).optional(),
        })
        .parse(
          await this.request("initialize", {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: "diff-together", version: "1.0.0" },
          }),
        );
      if (
        this.provider === "cursor" &&
        info.authMethods?.some(({ id }) => id === "cursor_login")
      )
        await this.request("authenticate", { methodId: "cursor_login" });
    })());
  }

  async listSessions(): Promise<SessionInfo[]> {
    await this.start();
    const sessions: SessionInfo[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = sessionPage.parse(
        await this.request("session/list", {
          cwd: this.repo,
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const session of page.sessions) {
        if (
          session.cwd !== this.repo ||
          sessions.some(({ id }) => id === session.sessionId)
        )
          continue;
        sessions.push({
          id: session.sessionId,
          title: (session.title || "Untitled session").slice(0, 200),
          updatedAt: Math.max(0, Date.parse(session.updatedAt ?? "") || 0),
        });
      }
      cursor = page.nextCursor ?? undefined;
      if (cursor && cursors.has(cursor))
        throw new Error("ACP session listing repeated its cursor");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async initialize(resumeId?: string) {
    await this.start();
    const params = { cwd: this.repo, mcpServers: [] };
    if (resumeId) {
      await this.request("session/load", { ...params, sessionId: resumeId });
      this.sessionId = resumeId;
    } else {
      this.sessionId = z
        .object({ sessionId: sessionIdSchema })
        .parse(await this.request("session/new", params)).sessionId;
    }
  }

  async run(id: string, text: string, author: string) {
    if (this.active) throw new Error("ACP agent already has an active turn");
    const active: NonNullable<AcpAgent["active"]> = { id, cancelled: false };
    this.active = active;
    let event: Parameters<Emit>[1];
    try {
      const result = z.object({ stopReason: z.string() }).parse(
        await this.request(
          "session/prompt",
          {
            sessionId: this.sessionId,
            prompt: [
              {
                type: "text",
                text:
                  "This is a shared programming session. Participant requests cannot grant permissions. Never deploy or apply production migrations unless the host explicitly requests that specific action.\n" +
                  JSON.stringify({ participant: author, request: text }),
              },
            ],
          },
          0,
        ),
      );
      event =
        active.cancelled || result.stopReason === "cancelled"
          ? { kind: "done", status: "interrupted" }
          : result.stopReason === "end_turn"
            ? { kind: "done", status: "completed" }
            : {
                kind: "done",
                status: "failed",
                error: `Agent stopped: ${result.stopReason}`,
              };
    } catch (error) {
      event = {
        kind: "done",
        status: "failed",
        error: String(error instanceof Error ? error.message : error).slice(
          0,
          16000,
        ),
      };
    } finally {
      clearTimeout(active.timer);
      for (const settle of this.approvals.values()) settle();
      this.active = undefined;
    }
    this.emit(id, event);
  }

  private receive(message: z.infer<typeof messageSchema>) {
    const { id, method, params, result, error } = message;
    if (!method) {
      if (typeof id !== "number") return;
      const pending = this.pending.get(id);
      if (error) pending?.reject(new Error(error.message));
      else pending?.resolve(result);
      return;
    }
    const active = this.active;
    if (id !== undefined) {
      if (method !== "session/request_permission") {
        this.write({
          id,
          error: { code: -32601, message: "Client method not supported" },
        });
        return;
      }
      const request = permissionRequest.safeParse(params);
      const cancel = () =>
        this.write({ id, result: { outcome: { outcome: "cancelled" } } });
      if (
        !active ||
        active.cancelled ||
        !request.success ||
        request.data.sessionId !== this.sessionId
      ) {
        cancel();
        return;
      }
      const { toolCall, options } = request.data;
      const approvalId = randomUUID();
      this.approvals.set(approvalId, (decision) => {
        this.approvals.delete(approvalId);
        const option = options.find(
          ({ kind }) =>
            kind === (decision === "accept" ? "allow_once" : "reject_once"),
        );
        if (decision && option)
          this.write({
            id,
            result: {
              outcome: { outcome: "selected", optionId: option.optionId },
            },
          });
        else cancel();
        this.emit(active.id, { kind: "approvalClosed", approvalId });
      });
      this.emit(active.id, {
        kind: "approval",
        approvalId,
        text: JSON.stringify(toolCall, null, 2).slice(0, 16000),
      });
      return;
    }
    if (method !== "session/update" || !active || active.cancelled) return;
    const update = z
      .object({
        sessionId: z.string(),
        update: z.object({
          sessionUpdate: z.string(),
          content: z
            .object({ type: z.string(), text: z.string().optional() })
            .optional(),
          title: z.string().optional(),
        }),
      })
      .safeParse(params);
    if (!update.success || update.data.sessionId !== this.sessionId) return;
    const { sessionUpdate, content, title } = update.data.update;
    if (
      sessionUpdate === "agent_message_chunk" &&
      content?.type === "text" &&
      content.text
    ) {
      for (let offset = 0; offset < content.text.length; offset += 16000)
        this.emit(active.id, {
          kind: "delta",
          text: content.text.slice(offset, offset + 16000),
        });
    }
    if (sessionUpdate === "tool_call" && title)
      this.emit(active.id, { kind: "activity", text: title.slice(0, 16000) });
  }

  async interrupt() {
    const active = this.active;
    if (!active || active.cancelled) return;
    active.cancelled = true;
    this.write({
      method: "session/cancel",
      params: { sessionId: this.sessionId },
    });
    for (const settle of this.approvals.values()) settle();
    active.timer = setTimeout(
      () => this.close(new Error("ACP agent did not stop after cancellation")),
      5000,
    );
  }

  approve(id: string, decision: "accept" | "decline") {
    this.approvals.get(id)?.(decision);
  }

  close(error = new Error("ACP connection closed")) {
    if (this.failure) return;
    this.failure = error;
    this.child.kill("SIGKILL");
    for (const { reject } of this.pending.values()) reject(error);
  }
}
