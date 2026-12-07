import type { Adapter } from "../shared/protocol";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  chmodSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
export const connectionSchema = z.object({
  roomId: z.string().uuid(),
  connectorToken: z.string().min(32).max(200),
  serverUrl: z.string().url(),
});
export type Connection = z.infer<typeof connectionSchema>;
export function validateServer(value: string) {
  const server = new URL(value);
  if (
    server.username ||
    server.password ||
    !["https:", "http:"].includes(server.protocol)
  )
    throw new Error("Use an HTTP(S) server URL without embedded credentials.");
  if (
    server.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(server.hostname)
  )
    throw new Error("Remote room connections require HTTPS.");
  return server.origin;
}
export function connectionPath(
  stateDir: string,
  server: string,
  repo: string,
  adapter: string,
  roomId?: string,
) {
  const id = createHash("sha256")
    .update(
      JSON.stringify(
        roomId ? [server, repo, adapter, roomId] : [server, repo, adapter],
      ),
    )
    .digest("hex")
    .slice(0, 32);
  return join(stateDir, `connection-${id}.json`);
}
export function loadConnection(path: string): Connection | undefined {
  try {
    return connectionSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}
export function saveConnection(
  stateDir: string,
  path: string,
  connection: Connection,
) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const temporary = path + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(connection, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  renameSync(temporary, path);
  chmodSync(path, 0o600);
}
export async function pairConnector(options: {
  server: string;
  repository: string;
  adapter: Adapter;
  signal: AbortSignal;
  roomId?: string;
  onCode: (code: string, expiresIn: number) => void;
  persist: (config: Connection) => void;
}): Promise<Connection> {
  const { server, signal } = options;
  async function post(path: string, body: unknown) {
    const response = await fetch(new URL(path, server), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      redirect: "error",
    });
    const json: unknown = await response.json();
    if (!response.ok)
      throw new Error(z.object({ error: z.string() }).parse(json).error);
    return json;
  }
  const issued = z
    .object({
      code: z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/),
      deviceSecret: z.string().min(32),
      expiresIn: z.number().int().positive().max(600),
    })
    .parse(
      await post("/api/pairings", {
        repository: options.repository,
        roomId: options.roomId,
        adapter: options.adapter,
      }).catch((error: unknown) => {
        if (signal.aborted) throw error;
        if (
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === "TimeoutError")
        ) {
          throw new Error(
            `Cannot reach the room server at ${server}. Check your internet connection and the --server address, then retry.`,
            { cause: error },
          );
        }
        throw error;
      }),
    );
  options.onCode(issued.code, issued.expiresIn);
  const deadline = Date.now() + issued.expiresIn * 1000;
  const path = `/api/pairings/${issued.code}`;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let value: unknown;
    try {
      value = await post(path + "/poll", { deviceSecret: issued.deviceSecret });
    } catch (error) {
      if (signal.aborted) throw error;
      if (
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError")
      ) {
        await delay(1500, undefined, { signal });
        continue;
      }
      throw error;
    }
    const result = z
      .discriminatedUnion("status", [
        z.object({ status: z.literal("pending") }),
        z.object({
          status: z.literal("approved"),
          connection: connectionSchema.omit({ serverUrl: true }),
        }),
        z.object({ status: z.enum(["expired", "consumed"]) }),
      ])
      .parse(value);
    if (result.status === "approved") {
      const connection = { ...result.connection, serverUrl: server };
      if (options.roomId && connection.roomId !== options.roomId)
        throw new Error(
          "This code was paired with a different room. Run the command again and enter the code in the intended room.",
        );
      options.persist(connection);
      // Persist before acknowledging, so a dropped confirmation cannot lose the credentials.
      try {
        await post(path + "/confirm", { deviceSecret: issued.deviceSecret });
      } catch {
        /* Credentials are already stored; server expiry still clears the handoff. */
      }
      return connection;
    }
    if (result.status !== "pending")
      throw new Error(
        "Pairing code expired or already used. Run the connect command again.",
      );
    await delay(1500, undefined, { signal });
  }
  throw new Error("Pairing code expired. Run the connect command again.");
}
