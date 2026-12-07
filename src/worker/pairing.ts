import type { Adapter } from "../shared/protocol";
import { DurableObject } from "cloudflare:workers";
export const PAIRING_TTL = 10 * 60 * 1000;
interface PairingState {
  secretHash: string;
  expiresAt: number;
  status: "pending" | "approved" | "consumed";
  repository: string;
  roomId?: string;
  adapter: Adapter;
  connection?: { roomId: string; connectorToken: string };
}
export class Pairing extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS pairing (id INTEGER PRIMARY KEY, data TEXT NOT NULL)",
    );
  }
  private load(): PairingState | undefined {
    const row = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM pairing WHERE id=1")
      .toArray()[0];
    return row ? JSON.parse(row.data) : undefined;
  }
  private save(state: PairingState) {
    this.ctx.storage.sql.exec(
      "INSERT INTO pairing(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      JSON.stringify(state),
    );
  }
  async create(
    secretHash: string,
    repository: string,
    adapter: Adapter,
    roomId?: string,
  ) {
    if (this.load()) return false;
    const expiresAt = Date.now() + PAIRING_TTL;
    this.save({
      secretHash,
      repository,
      roomId,
      adapter,
      expiresAt,
      status: "pending",
    });
    await this.ctx.storage.setAlarm(expiresAt);
    return true;
  }
  approve(roomId: string, connectorToken: string) {
    const state = this.load();
    if (!state || state.expiresAt <= Date.now() || state.status !== "pending")
      throw new Error("Pairing code expired, already used, or not found.");
    if (state.roomId && state.roomId !== roomId)
      throw new Error("This pairing code belongs to a different room.");
    state.status = "approved";
    state.connection = { roomId, connectorToken };
    this.save(state);
    return { repository: state.repository, adapter: state.adapter };
  }
  poll(secretHash: string) {
    const state = this.load();
    if (!state || state.expiresAt <= Date.now())
      return { status: "expired" as const };
    if (state.secretHash !== secretHash)
      return { status: "forbidden" as const };
    return { status: state.status, connection: state.connection };
  }
  confirm(secretHash: string) {
    const state = this.load();
    if (!state || state.expiresAt <= Date.now()) return false;
    if (state.secretHash !== secretHash || state.status === "pending")
      return false;
    state.status = "consumed";
    delete state.connection;
    this.save(state);
    return true;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
