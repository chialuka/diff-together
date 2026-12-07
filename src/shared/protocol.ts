import { z } from "zod";
export const agentProviders = [
  "codex",
  "claude",
  "opencode",
  "cursor",
] as const;
export type AgentProvider = (typeof agentProviders)[number];
export const adapterSchema = z.enum(["demo", ...agentProviders]);
export type Adapter = z.infer<typeof adapterSchema>;
const agentLabels: Record<Adapter, string> = {
  demo: "Demo agent",
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  cursor: "Cursor Agent",
};
export function agentLabel(adapter: Adapter = "demo") {
  return agentLabels[adapter];
}
export const sessionIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);
export const sessionInfoSchema = z.object({
  id: sessionIdSchema,
  title: z.string().max(200),
  updatedAt: z.number().nonnegative(),
  busy: z.boolean().optional(),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;
export const selectedSessionSchema = z.object({
  id: sessionIdSchema,
  mode: z.enum(["new", "resume"]),
});
export const MAX_MESSAGES = 200;
export const TYPING_TTL_MS = 5000;
export interface TypingParticipant {
  participantId: string;
  name: string;
  channel: "team" | "agent";
  expiresAt: number;
}
export const text = z.string().trim().min(1).max(12000);
export const name = z.string().trim().min(1).max(60);
export const authSchema = z.object({
  type: z.literal("auth"),
  token: z.string().min(16).max(200),
});
export const pairingCodeSchema = z
  .string()
  .transform((s) => s.toUpperCase().replace(/[\s-]/g, ""))
  .pipe(
    z
      .string()
      .regex(/^[A-HJ-NP-Z2-9]{8}$/, "Enter the eight-character pairing code."),
  );
export const actionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    id: z.string().uuid(),
    text,
    mode: z.enum(["discuss", "ask"]),
  }),
  z.object({
    type: z.literal("typing"),
    channel: z.enum(["team", "agent"]),
    active: z.boolean(),
  }),
  z.object({
    type: z.literal("invite"),
    name,
    email: z.string().trim().email().max(254).optional(),
    id: z.string().uuid().optional(),
    origin: z.string().url().max(2048).optional(),
  }),
  z.object({ type: z.literal("pair"), code: pairingCodeSchema }),
  z.object({ type: z.literal("cancel"), runId: z.string().uuid() }),
  z.object({ type: z.literal("interrupt") }),
  z.object({ type: z.literal("resolve"), runId: z.string().uuid() }),
  z.object({
    type: z.literal("approval"),
    approvalId: z.string(),
    decision: z.enum(["accept", "decline"]),
  }),
  z.object({ type: z.literal("revoke"), participantId: z.string() }),
]);
export const agentEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delta"), text: z.string().max(16000) }),
  z.object({ kind: z.literal("activity"), text: z.string().max(16000) }),
  z.object({ kind: z.literal("diff"), text: z.string().max(100000) }),
  z.object({
    kind: z.literal("approval"),
    approvalId: z.string(),
    text: z.string().max(16000),
  }),
  z.object({ kind: z.literal("approvalClosed"), approvalId: z.string() }),
  z.object({
    kind: z.literal("done"),
    status: z.enum(["completed", "failed", "interrupted"]),
    error: z.string().max(16000).optional(),
  }),
]);
export const connectorSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    activeRunId: z.string().uuid().nullable(),
    adapter: adapterSchema,
    session: selectedSessionSchema.optional(),
  }),
  z.object({
    type: z.literal("event"),
    id: z.string().uuid(),
    runId: z.string().uuid(),
    event: agentEventSchema,
  }),
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type Action = z.infer<typeof actionSchema>;
export type Role = "host" | "guest" | "connector";
export interface Participant {
  id: string;
  name: string;
  role: "host" | "guest";
  revoked?: boolean;
}
export interface Message {
  id: string;
  authorId: string;
  author: string;
  text: string;
  mode: "discuss" | "ask";
  createdAt: number;
}
export interface Run {
  id: string;
  messageId: string;
  authorId: string;
  author: string;
  prompt: string;
  status:
    "queued" | "running" | "unknown" | "completed" | "failed" | "interrupted";
  output: string;
  activities: string[];
  diff: string;
  error?: string;
  truncated?: boolean;
}
export interface Approval {
  id: string;
  runId: string;
  text: string;
  decision?: "accept" | "decline";
}
export interface View {
  id: string;
  title: string;
  seq: number;
  participants: Participant[];
  messages: Message[];
  runs: Run[];
  approvals: Approval[];
  connectorOnline: boolean;
  adapter?: Adapter;
  session?: z.infer<typeof selectedSessionSchema>;
}
export interface Identity {
  id: string;
  role: Role;
  name: string;
  tokenHash: string;
  revoked?: boolean;
}
export interface State extends View {
  identities: Identity[];
  invites: { hash: string; name: string; expiresAt: number }[];
}
export const commandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run"),
    runId: z.string().uuid(),
    text,
    author: name,
  }),
  z.object({ type: z.literal("interrupt"), runId: z.string().uuid() }),
  z.object({
    type: z.literal("approval"),
    runId: z.string().uuid(),
    approvalId: z.string().max(200),
    decision: z.enum(["accept", "decline"]),
  }),
]);
export type ConnectorCommand = z.infer<typeof commandSchema>;
export function publicView(s: State): View {
  const { identities: _i, invites: _v, ...view } = s;
  return view;
}
export function currentRun(s: View) {
  return s.runs.find((r) => r.status === "running" || r.status === "unknown");
}
export function requireHost(who: { role: Role }) {
  if (who.role !== "host") throw new Error("Only the host can do that.");
}
