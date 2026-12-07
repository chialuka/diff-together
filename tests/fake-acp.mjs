import { createInterface } from "node:readline";
const sessionId = "ses_fixture";
const send = (message) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
let promptId;
let authenticated = false;
for await (const message of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(message);
  const reply = (value) => send({ id, result: value });
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, authMethods: [{ id: "cursor_login" }] });
      break;
    case "authenticate":
      authenticated = params.methodId === "cursor_login";
      reply({});
      break;
    case "session/list":
      reply({
        sessions: [
          { sessionId, cwd: params.cwd, title: "Saved chat" },
          { sessionId: "ses_other", cwd: "/other", title: "Other chat" },
        ],
      });
      break;
    case "session/new":
      if (!authenticated) throw new Error("Expected Cursor authentication");
      reply({ sessionId });
      break;
    case "session/load":
      if (params.sessionId !== sessionId) throw new Error("Unexpected session");
      reply({});
      break;
    case "session/prompt":
      promptId = id;
      send({
        id: "approval-request",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { title: "Run tool" },
          options: [
            { kind: "allow_always", optionId: "always" },
            { kind: "allow_once", optionId: "once" },
            { kind: "reject_once", optionId: "no" },
          ],
        },
      });
      break;
    case "session/cancel":
      send({ id: promptId, result: { stopReason: "cancelled" } });
      promptId = undefined;
      break;
    default:
      if (id === "approval-request" && promptId !== undefined) {
        send({
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: result.outcome.optionId },
            },
          },
        });
        send({ id: promptId, result: { stopReason: "end_turn" } });
        promptId = undefined;
      }
  }
}
