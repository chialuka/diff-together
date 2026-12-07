import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AcpAgent, type AcpProvider } from "../src/connector/acp";
import {
  agentEventSchema,
  connectorSchema,
  type AgentEvent,
} from "../src/shared/protocol";

for (const provider of ["opencode", "cursor"] satisfies AcpProvider[]) {
  test(
    `${provider} connects, streams, routes approvals and cancels`,
    { timeout: 5000 },
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "diff-together-acp-test-"));
      const executable = join(cwd, provider);
      writeFileSync(
        executable,
        `#!/bin/sh\nexec '${process.execPath}' '${resolve("tests/fake-acp.mjs")}'\n`,
        { mode: 0o700 },
      );
      const events: AgentEvent[] = [];
      const agent = new AcpAgent(
        cwd,
        (_id, event) => {
          events.push(agentEventSchema.parse(event));
        },
        provider,
        executable,
      );
      try {
        assert.deepEqual(
          (await agent.listSessions()).map(({ id }) => id),
          ["ses_fixture"],
        );
        await agent.initialize(
          provider === "opencode" ? "ses_fixture" : undefined,
        );
        assert.equal(agent.sessionId, "ses_fixture");
        assert.ok(
          connectorSchema.safeParse({
            type: "ready",
            activeRunId: null,
            adapter: provider,
            session: { id: agent.sessionId, mode: "resume" },
          }).success,
        );
        for (const decision of ["accept", "decline", "cancel"] as const) {
          events.length = 0;
          const run = agent.run(crypto.randomUUID(), "Test request", "Guest");
          for (let retry = 0; events.length === 0 && retry < 100; retry++)
            await new Promise((resolve) => setTimeout(resolve, 5));
          const [approval] = events;
          assert.ok(approval?.kind === "approval");
          if (decision === "cancel") {
            await agent.interrupt();
          } else {
            agent.approve(approval.approvalId, decision);
            agent.approve(approval.approvalId, "decline");
          }
          await run;
          assert.deepEqual(events[1], {
            kind: "approvalClosed",
            approvalId: approval.approvalId,
          });
          if (decision !== "cancel")
            assert.deepEqual(events[2], {
              kind: "delta",
              text: decision === "accept" ? "once" : "no",
            });
          assert.deepEqual(events.at(-1), {
            kind: "done",
            status: decision === "cancel" ? "interrupted" : "completed",
          });
        }
      } finally {
        agent.close();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
