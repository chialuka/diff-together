import { spawn } from "node:child_process";
const port = 5199,
  origin = `http://127.0.0.1:${port}`;
const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--bypass-lock",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
  ],
  {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NO_COLOR: "1",
      DIFF_TOGETHER_EMAIL_MODE: "preview",
    },
  },
);
let logs = "";
server.stdout.on("data", (b) => (logs += b));
server.stderr.on("data", (b) => (logs += b));
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(logs);
    try {
      const r = await fetch(`${origin}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error(`Test server did not start:\n${logs}`);
  const tests = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--test",
      "tests/adapter.test.ts",
      "tests/acp.test.ts",
      "tests/connections.test.ts",
      "tests/email-invites.test.ts",
      "tests/invitation.test.ts",
      "tests/codex-executable.test.ts",
      "tests/pairing-client.test.ts",
      "tests/room.test.ts",
    ],
    { stdio: "inherit", env: { ...process.env, TEST_ORIGIN: origin } },
  );
  const code = await new Promise((resolve) => tests.on("exit", resolve));
  process.exitCode = code ?? 1;
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
}
