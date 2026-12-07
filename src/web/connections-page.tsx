import React, { useEffect, useState } from "react";
import { z } from "zod";
import {
  loadConnections,
  rememberConnection,
  type Credentials,
} from "./connections";
import { parseInvitation } from "../shared/invitation";
import { SiteHeader } from "./landing-page";
async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(z.object({ error: z.string() }).parse(result).error);
  return result;
}
export function ConnectionsPage() {
  const [connections] = useState(() => {
    const saved = loadConnections().connections;
    sessionStorage.setItem("community.connections", JSON.stringify(saved));
    return saved;
  });
  const [mode, setMode] = useState(
    new URLSearchParams(location.search).get("mode") === "join" ||
      location.hash.startsWith("#join/")
      ? "join"
      : "create",
  );
  const [name, setName] = useState("");
  const [link, setLink] = useState(
    location.hash.startsWith("#join/") ? location.href : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function open(c: Credentials) {
    rememberConnection(c);
    sessionStorage.setItem("community.session", JSON.stringify(c));
    location.assign(`/connections/${c.roomId}`);
  }
  async function join(invitationLink: string) {
    setBusy(true);
    setError("");
    try {
      const invitation = parseInvitation(invitationLink);
      const result = z
        .object({ roomId: z.string(), guestToken: z.string() })
        .parse(
          await post(`/api/rooms/${invitation.roomId}/join`, {
            token: invitation.token,
          }),
        );
      const c = { roomId: result.roomId, token: result.guestToken };
      rememberConnection(c);
      sessionStorage.setItem("community.session", JSON.stringify(c));
      location.replace(`/connections/${c.roomId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  useEffect(() => {
    document.title = "Your connections · Diff-Together";
    if (location.hash.startsWith("#join/")) void join(location.href);
  }, []);
  async function create() {
    setBusy(true);
    setError("");
    try {
      const r = z
        .object({
          roomId: z.string(),
          hostToken: z.string(),
          connectorToken: z.string(),
        })
        .parse(await post("/api/rooms", { name }));
      open({
        roomId: r.roomId,
        token: r.hostToken,
        connectorToken: r.connectorToken,
        name: name.trim() + "’s room",
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <>
      <SiteHeader />
      <main className="connections-page">
        <div className="connections-heading">
          <p className="eyebrow">YOUR WORKSPACES</p>
          <h1>Your connections</h1>
          <p>
            Open a conversation or start a new room for another agent and
            project.
          </p>
        </div>
        <div className="connections-layout">
          <section aria-label="Saved connections">
            {connections.length ? (
              <div className="connection-list">
                {connections.map((c) => (
                  <a
                    className="connection-card nav-link"
                    key={c.roomId}
                    href={`/connections/${c.roomId}`}
                  >
                    <b>{c.name || `Room ${c.roomId.slice(0, 8)}`}</b>
                    <span>
                      {c.connectorToken ? "Hosted by you" : "Shared with you"} ·{" "}
                      {c.roomId.slice(0, 8)}
                    </span>
                    <span>Open conversation →</span>
                  </a>
                ))}
              </div>
            ) : (
              <div className="connections-empty">
                <span aria-hidden="true">✳</span>
                <h2>Your first connection starts here.</h2>
                <p>
                  Create a room to connect your coding agent, or join a teammate
                  using their invitation link. Each room has its own agent
                  workspace and team chat.
                </p>
              </div>
            )}
            <p className="muted">
              Connections are saved in this browser tab’s session. Keep your
              invitation or connection file for access from elsewhere.
            </p>
          </section>
          <section className="connection-setup" aria-labelledby="setup-heading">
            <h2 id="setup-heading">
              {mode === "join" ? "Join room" : "Create room"}
            </h2>
            <p>
              {mode === "join"
                ? "Paste the private invitation link your host shared with you."
                : "Start a shared workspace. Connect your agent and invite your team inside the room."}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (mode === "join") void join(link);
                else void create();
              }}
            >
              {mode === "join" ? (
                <>
                  <label htmlFor="join-link">Invitation link</label>
                  <input
                    id="join-link"
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    required
                    disabled={busy}
                    placeholder="Paste the link from your host"
                    autoComplete="off"
                  />
                </>
              ) : (
                <>
                  <label htmlFor="host-name">Your name</label>
                  <input
                    id="host-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    disabled={busy}
                    maxLength={60}
                    autoComplete="name"
                  />
                </>
              )}
              <button
                className="primary"
                disabled={busy || !(mode === "join" ? link : name).trim()}
              >
                {busy
                  ? mode === "join"
                    ? "Joining…"
                    : "Creating…"
                  : mode === "join"
                    ? "Join room"
                    : "Create room"}
              </button>
            </form>
            <button
              className="text-button entry-switch"
              disabled={busy}
              onClick={() => {
                const next = mode === "join" ? "create" : "join";
                history.replaceState(null, "", `/connections?mode=${next}`);
                setMode(next);
                setError("");
              }}
            >
              {mode === "join" ? "Create a new room" : "Join an existing room"}
            </button>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
