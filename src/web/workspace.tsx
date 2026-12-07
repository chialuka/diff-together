import {
  connectorCommand,
  connectorServerFlag,
  CONNECTOR_DOWNLOAD,
} from "../shared/connector-distribution";
import { useUnreadChat } from "./use-unread-chat";
import { developmentTunnelOrigin, isLoopbackHost } from "../shared/dev-hosts";
import { invitationLink } from "../shared/invitation";
import { z } from "zod";
import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  agentLabel,
  agentProviders,
  type AgentProvider,
  type TypingParticipant,
  pairingCodeSchema,
  type Action,
  type View,
  type Run,
} from "../shared/protocol";
import "./styles.css";
import { type Credentials } from "./connections";
const compactQuery = "(max-width: 760px)";
function useCompactLayout() {
  const [compact, setCompact] = useState(
    () => window.matchMedia(compactQuery).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(compactQuery);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact;
}
export function Workspace({ credentials }: { credentials: Credentials }) {
  const compact = useCompactLayout();
  const [mobileTab, setMobileTab] = useState<"agent" | "team">("agent");
  const [collapsedPane, setCollapsedPane] = useState<"agent" | "team" | null>(
    null,
  );
  const paneFocusTarget = useRef<string | null>(null);
  const agentVisible = compact
    ? mobileTab === "agent"
    : collapsedPane !== "agent";
  const chatVisible = compact ? mobileTab === "team" : collapsedPane !== "team";
  function collapsePane(pane: "agent" | "team") {
    paneFocusTarget.current = `${pane}-expand`;
    setCollapsedPane(pane);
  }
  function expandPane(pane: "agent" | "team") {
    paneFocusTarget.current = `${pane}-collapse`;
    setCollapsedPane(null);
  }
  useEffect(() => {
    if (!compact && paneFocusTarget.current) {
      document.getElementById(paneFocusTarget.current)?.focus();
      paneFocusTarget.current = null;
    }
  }, [collapsedPane, compact]);
  const [view, setView] = useState<View | null>(null),
    [typers, setTypers] = useState<TypingParticipant[]>([]),
    [identity, setIdentity] = useState<{
      id: string;
      role: string;
      name: string;
    } | null>(null),
    [connection, setConnection] = useState("Connecting"),
    [pageVisible, setPageVisible] = useState(
      () => document.visibilityState === "visible",
    ),
    [error, setError] = useState(""),
    [inviteOrigin, setInviteOrigin] = useState(() =>
      isLoopbackHost(location.hostname)
        ? developmentTunnelOrigin
        : location.origin,
    ),
    [guestName, setGuestName] = useState(""),
    [guestEmail, setGuestEmail] = useState(""),
    [inviteBusy, setInviteBusy] = useState(false),
    [emailDelivery, setEmailDelivery] = useState("disabled"),
    [inviteStatus, setInviteStatus] = useState<{
      status: string;
      message: string;
    } | null>(null),
    [emailPreview, setEmailPreview] = useState<string | null>(null),
    [invite, setInvite] = useState(""),
    [notice, setNotice] = useState(""),
    [provider, setProvider] = useState<AgentProvider>("codex"),
    [pairingCode, setPairingCode] = useState(""),
    [pairingBusy, setPairingBusy] = useState(false),
    [panel, setPanel] = useState<"members" | "agent" | null>(null);
  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const unreadChat = useUnreadChat(
    view,
    identity?.id,
    pageVisible && panel === null && chatVisible,
  );
  useEffect(() => {
    document.title = unreadChat
      ? `(${unreadChat}) Diff-Together`
      : "Diff-Together · Shared workspace";
  }, [unreadChat]);
  const socket = useRef<WebSocket | null>(null);
  const inviteOriginRef = useRef(inviteOrigin);
  inviteOriginRef.current = inviteOrigin;
  const isHost = identity?.role === "host";
  useEffect(() => {
    if (!credentials) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      setConnection("Connecting");
      const ws = new WebSocket(
        `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/rooms/${credentials.roomId}/socket`,
      );
      socket.current = ws;
      ws.onopen = () =>
        ws.send(JSON.stringify({ type: "auth", token: credentials.token }));
      ws.onmessage = (event) => {
        if (disposed) return;
        const msg = JSON.parse(event.data);
        if (msg.type === "welcome") {
          setIdentity(msg.identity);
          setEmailDelivery(msg.emailDelivery ?? "disabled");
          setConnection("Connected");
          setError("");
        }
        if (msg.type === "snapshot") setView(msg.view);
        if (msg.type === "typing") setTypers(msg.participants);
        if (msg.type === "error") {
          setError(msg.message);
          setPairingBusy(false);
          setInviteBusy(false);
        }
        if (msg.type === "paired") {
          setPairingBusy(false);
          setPairingCode("");
          setPanel(null);
          setNotice(
            `Paired ${msg.repository}. Check your terminal for ${agentLabel(msg.adapter)} startup status.`,
          );
        }
        if (msg.type === "emailInvite") {
          setInviteBusy(false);
          setInviteStatus({ status: msg.status, message: msg.message });
        }
        if (msg.type === "invite") {
          setInviteBusy(false);
          setInviteStatus(
            msg.delivery
              ? { status: msg.delivery, message: msg.message }
              : null,
          );
          setEmailPreview(msg.preview?.text ?? null);
          setInvite(
            invitationLink(
              inviteOriginRef.current,
              credentials.roomId,
              msg.token,
            ),
          );
          if (msg.delivery !== "failed")
            setNotice(
              msg.delivery === "preview"
                ? "Email preview created. No email was sent."
                : msg.delivery === "accepted"
                  ? `Invitation queued for ${msg.email}.`
                  : `Invitation for ${msg.name} · expires in 15 minutes`,
            );
        }
      };
      ws.onclose = (event) => {
        if (disposed) return;
        setConnection("Disconnected");
        setTypers([]);
        setInviteBusy(false);
        if (event.code === 1008) {
          setError(event.reason || "Session access expired");
          return;
        }
        timer = setTimeout(connect, 1500);
      };
      ws.onerror = () => setConnection("Reconnecting");
    };
    connect();
    const heartbeat = setInterval(() => {
      if (socket.current?.readyState === WebSocket.OPEN)
        socket.current.send(JSON.stringify({ type: "ping" }));
    }, 10000);
    return () => {
      clearInterval(heartbeat);
      disposed = true;
      clearTimeout(timer);
      socket.current?.close();
    };
  }, [credentials]);
  useEffect(() => {
    if (!typers.length) return;
    const timer = setInterval(
      () =>
        setTypers((previous) =>
          previous.filter((p) => p.expiresAt > Date.now()),
        ),
      500,
    );
    return () => clearInterval(timer);
  }, [typers.length]);
  const notifyTyping = useCallback(
    (channel: "team" | "agent", active: boolean) => {
      if (
        connection === "Connected" &&
        socket.current?.readyState === WebSocket.OPEN
      )
        socket.current.send(
          JSON.stringify({ type: "typing", channel, active }),
        );
    },
    [connection],
  );
  const send = (action: Action) => {
    setError("");
    if (
      socket.current?.readyState !== WebSocket.OPEN ||
      connection !== "Connected"
    ) {
      setError("Reconnect before sending.");
      return false;
    }
    socket.current.send(JSON.stringify(action));
    return true;
  };
  function download() {
    if (!credentials?.connectorToken) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            roomId: credentials.roomId,
            connectorToken: credentials.connectorToken,
            serverUrl: location.origin,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "community-connection.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("Connection file downloaded. Keep it private.");
  }
  const fromNpm = process.env.DIFF_TOGETHER_CONNECTOR_FROM_NPM === "1";
  const command = `${connectorCommand(location.origin, fromNpm)}${provider === "codex" ? "" : ` --agent ${provider}`}`;
  const connectCommand = `${command}${connectorServerFlag(location.origin, fromNpm)} --room ${credentials.roomId}`;
  const active = view?.runs.find(
      (r) => r.status === "running" || r.status === "unknown",
    ),
    queued = view?.runs.filter((r) => r.status === "queued") ?? [];
  return (
    <div className="app">
      <header className="app-header">
        <a
          className="wordmark nav-link"
          href="/"
          aria-label="Diff-Together home"
        >
          <img
            className="brand-mark"
            src="/diff-together.svg"
            alt=""
            width="24"
            height="24"
          />
          <b>Diff-Together</b>
        </a>
        <span className="connection-status">
          <span
            className={`status-dot ${connection === "Connected" ? "online" : ""}`}
          />
          {credentials ? connection : "Not connected"}
        </span>
      </header>
      <main className="room">
        <div className="room-toolbar">
          <h1>
            <span className="room-symbol" aria-hidden="true">
              #
            </span>{" "}
            {credentials.name || `Room ${credentials.roomId.slice(0, 8)}`}
          </h1>
          <div>
            <a className="quiet nav-link" href="/connections">
              All connections
            </a>
            <button className="quiet" onClick={() => setPanel("members")}>
              Members (
              {view?.participants.filter((p) => !p.revoked).length ?? 1})
            </button>
          </div>
        </div>
        {compact && (
          <div
            className="mobile-tabs"
            role="tablist"
            aria-label="Room views"
            onKeyDown={(e) => {
              if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
                e.preventDefault();
                const next =
                  e.key === "Home"
                    ? "agent"
                    : e.key === "End"
                      ? "team"
                      : mobileTab === "agent"
                        ? "team"
                        : "agent";
                setMobileTab(next);
                document.getElementById(`${next}-tab`)?.focus();
              }
            }}
          >
            <button
              id="agent-tab"
              role="tab"
              aria-controls="agent-panel"
              aria-selected={mobileTab === "agent"}
              tabIndex={mobileTab === "agent" ? 0 : -1}
              onClick={() => setMobileTab("agent")}
            >
              Agent
              <span
                className={`status-dot ${view?.connectorOnline ? "online" : ""}`}
              />
            </button>
            <button
              id="team-tab"
              role="tab"
              aria-label={
                unreadChat
                  ? `Chat, ${unreadChat} unread ${unreadChat === 1 ? "message" : "messages"}`
                  : "Chat"
              }
              aria-controls="team-panel"
              aria-selected={mobileTab === "team"}
              tabIndex={mobileTab === "team" ? 0 : -1}
              onClick={() => setMobileTab("team")}
            >
              Chat
              {unreadChat > 0 && (
                <span className="unread-badge" aria-hidden="true">
                  {unreadChat > 99 ? "99+" : unreadChat}
                </span>
              )}
            </button>
          </div>
        )}
        <div
          className="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {unreadChat > 0
            ? `${unreadChat} unread chat ${unreadChat === 1 ? "message" : "messages"}`
            : ""}
        </div>
        <div
          className={`workspace-split ${!compact && collapsedPane ? `${collapsedPane}-collapsed` : ""}`}
        >
          {!compact && collapsedPane === "agent" && (
            <button
              id="agent-expand"
              className="collapsed-rail"
              aria-label="Expand agent"
              aria-expanded={false}
              aria-controls="agent-panel"
              onClick={() => expandPane("agent")}
              title="Expand agent"
            >
              <PaneIcon side="agent" />
              <span className="rail-label">Agent</span>
            </button>
          )}
          <section
            id="agent-panel"
            role={compact ? "tabpanel" : "region"}
            aria-labelledby={compact ? "agent-tab" : "agent-heading"}
            hidden={!agentVisible}
            className="workspace-panel"
          >
            <div className="pane-heading">
              <h2 id="agent-heading">Agent</h2>
              <span
                className={`status-dot ${view?.connectorOnline ? "online" : ""}`}
              />
              {!compact && (
                <button
                  id="agent-collapse"
                  className="pane-collapse"
                  aria-label="Collapse agent"
                  aria-expanded={true}
                  aria-controls="agent-panel"
                  onClick={() => collapsePane("agent")}
                  title="Collapse agent"
                >
                  <PaneIcon side="agent" />
                </button>
              )}
            </div>
            {!view?.connectorOnline && !view?.runs.length ? (
              <div className="connect-agent">
                <h2>Connect an agent</h2>
                <p>
                  {isHost
                    ? "Connect an agent from your computer. Everyone can submit requests and follow the work. You handle permission prompts."
                    : "Waiting for the host to connect an agent."}
                </p>
                {isHost && (
                  <button className="primary" onClick={() => setPanel("agent")}>
                    Connect agent
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="agent-toolbar">
                  <span>
                    {agentLabel(view?.adapter)} ·{" "}
                    {view?.connectorOnline ? "Connected" : "Disconnected"}
                  </span>
                  <div>
                    {queued.length > 0 && (
                      <details className="queue">
                        <summary>Queued ({queued.length})</summary>
                        {queued.map((r) => (
                          <div className="queue-item" key={r.id}>
                            <span>{r.prompt}</span>
                            {(isHost || r.authorId === identity?.id) && (
                              <button
                                className="text-button"
                                onClick={() =>
                                  send({ type: "cancel", runId: r.id })
                                }
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        ))}
                      </details>
                    )}
                    {isHost && (
                      <button
                        className="quiet"
                        onClick={() => setPanel("agent")}
                      >
                        Connection
                      </button>
                    )}
                    {active && isHost && (
                      <button
                        className="quiet"
                        onClick={() =>
                          send(
                            active.status === "unknown"
                              ? { type: "resolve", runId: active.id }
                              : { type: "interrupt" },
                          )
                        }
                      >
                        {active.status === "unknown"
                          ? "Close uncertain run"
                          : "Stop"}
                      </button>
                    )}
                  </div>
                </div>
                {active?.status === "unknown" && (
                  <p className="connection-banner">
                    Stop the connector and inspect local changes before closing
                    this run.
                  </p>
                )}
                <ConversationPane
                  key={credentials.roomId}
                  visible={agentVisible}
                  typers={typers}
                  notifyTyping={notifyTyping}
                  channel="agent"
                  view={view}
                  identityId={identity?.id}
                  isHost={isHost}
                  connected={connection === "Connected"}
                  send={send}
                />
              </>
            )}
          </section>
          <section
            id="team-panel"
            role={compact ? "tabpanel" : "region"}
            aria-labelledby={compact ? "team-tab" : "chat-heading"}
            hidden={!chatVisible}
            className="workspace-panel"
          >
            <div className="pane-heading">
              <h2 id="chat-heading">Chat</h2>
              {!compact && (
                <button
                  id="team-collapse"
                  className="pane-collapse"
                  aria-label="Collapse chat"
                  aria-expanded={true}
                  aria-controls="team-panel"
                  onClick={() => collapsePane("team")}
                  title="Collapse chat"
                >
                  <PaneIcon side="team" />
                </button>
              )}
            </div>
            <ConversationPane
              key={credentials.roomId}
              visible={chatVisible}
              typers={typers}
              notifyTyping={notifyTyping}
              channel="team"
              view={view}
              identityId={identity?.id}
              isHost={isHost}
              connected={connection === "Connected"}
              send={send}
            />
          </section>
          {!compact && collapsedPane === "team" && (
            <button
              id="team-expand"
              className="collapsed-rail"
              aria-label={
                unreadChat
                  ? `Expand chat, ${unreadChat} unread ${unreadChat === 1 ? "message" : "messages"}`
                  : "Expand chat"
              }
              aria-expanded={false}
              aria-controls="team-panel"
              onClick={() => expandPane("team")}
              title="Expand chat"
            >
              <PaneIcon side="team" />
              <span className="rail-label">Chat</span>
              {unreadChat > 0 && (
                <span className="unread-badge" aria-hidden="true">
                  {unreadChat > 99 ? "99+" : unreadChat}
                </span>
              )}
            </button>
          )}
        </div>
        {panel && (
          <RoomDialog
            title={panel === "members" ? "Members" : "Connect agent"}
            onClose={() => setPanel(null)}
          >
            {panel === "agent" ? (
              <>
                <p className="connection-intro">
                  Work with one coding agent, together. Your teammates can
                  submit requests and follow responses while you control
                  permissions.
                </p>
                <div className="connection-options">
                  <label>
                    Agent
                    <select
                      value={provider}
                      onChange={(e) =>
                        setProvider(e.target.value as AgentProvider)
                      }
                    >
                      {agentProviders.map((agent) => (
                        <option key={agent} value={agent}>
                          {agentLabel(agent)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <h3>1. Run the connector</h3>
                <p className="muted">
                  Open a terminal in your project folder and run this command.
                  Choose whether to start or resume a session in the terminal.
                  You’ll need Node.js 22.23 or newer and a configured{" "}
                  {agentLabel(provider)} CLI.
                </p>
                <pre className="setup-command">{connectCommand}</pre>
                <button
                  className="quiet"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(connectCommand)
                      .then(() =>
                        setNotice(
                          "Command copied. Run it from your project folder.",
                        ),
                      )
                      .catch(() =>
                        setNotice("Select and copy the command above."),
                      );
                  }}
                >
                  Copy connection command
                </button>
                <p className="muted">
                  The agent works on files on your computer using your
                  credentials. Credentials stay local. New responses, tool
                  activity and approval requests are shared with this room.
                </p>
                <p className="muted">
                  <a href={CONNECTOR_DOWNLOAD} download>
                    Download connector package
                  </a>{" "}
                  · Keep the terminal running while your agent is connected.
                </p>
                <h3>2. Pair with this room</h3>
                <form
                  className="pairing-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setError("");
                    const parsed = pairingCodeSchema.safeParse(pairingCode);
                    if (!parsed.success) {
                      setError(parsed.error.issues[0].message);
                      return;
                    }
                    setPairingBusy(true);
                    if (!send({ type: "pair", code: parsed.data }))
                      setPairingBusy(false);
                  }}
                >
                  <label htmlFor="pairing-code">Pairing code</label>
                  <p className="muted">
                    If your terminal shows a pairing code, enter it here.
                  </p>
                  <div>
                    <input
                      id="pairing-code"
                      value={pairingCode}
                      onChange={(e) =>
                        setPairingCode(e.target.value.toUpperCase())
                      }
                      placeholder="ABCD-EFGH"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      maxLength={12}
                      disabled={pairingBusy}
                    />
                    <button
                      className="primary"
                      disabled={
                        pairingBusy ||
                        !pairingCode.trim() ||
                        connection !== "Connected"
                      }
                    >
                      {pairingBusy ? "Pairing…" : "Pair agent"}
                    </button>
                  </div>
                  {error && (
                    <p className="error" role="alert">
                      {error}
                    </p>
                  )}
                </form>
                <details className="advanced-connection">
                  <summary>Advanced: connection file</summary>
                  <p className="muted">
                    Keep the connection file private and run the command from
                    your project folder.
                  </p>
                  <button className="quiet" onClick={download}>
                    Download connection file
                  </button>
                  <pre className="setup-command">
                    {command} --config ~/Downloads/community-connection.json
                  </pre>
                </details>
              </>
            ) : (
              <>
                {view?.participants
                  .filter((p) => !p.revoked)
                  .map((p) => (
                    <div className="person" key={p.id}>
                      <span className="avatar human">
                        {p.name[0].toUpperCase()}
                      </span>
                      <div>
                        <b>{p.name}</b>
                        <small>
                          {p.role}
                          {p.id === identity?.id ? " · you" : ""}
                        </small>
                      </div>
                      {isHost && p.role === "guest" && (
                        <button
                          className="text-button"
                          onClick={() =>
                            send({ type: "revoke", participantId: p.id })
                          }
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                {isHost && (
                  <form
                    className="invite-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      try {
                        invitationLink(
                          inviteOrigin,
                          credentials.roomId,
                          "validation",
                        );
                        setInvite("");
                        setInviteStatus(null);
                        setEmailPreview(null);
                        setInviteBusy(true);
                        if (
                          !send({
                            type: "invite",
                            id: crypto.randomUUID(),
                            name: guestName,
                            ...(guestEmail.trim()
                              ? {
                                  email: guestEmail.trim(),
                                  origin: inviteOrigin,
                                }
                              : {}),
                          })
                        )
                          setInviteBusy(false);
                      } catch (error) {
                        setError((error as Error).message);
                      }
                    }}
                  >
                    <details className="invite-address">
                      <summary>Invitation address</summary>
                      <label htmlFor="invite-origin">Public app address</label>
                      <input
                        id="invite-origin"
                        value={inviteOrigin}
                        onChange={(e) => {
                          setInviteOrigin(e.target.value);
                          setInvite("");
                        }}
                        type="url"
                        required
                      />
                      <small>
                        Use the tunnel address for teammates on another device.
                      </small>
                    </details>
                    <label htmlFor="guest-name">Invite a teammate</label>
                    <input
                      id="guest-name"
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      required
                      maxLength={60}
                      placeholder="Name"
                      disabled={inviteBusy}
                    />
                    <label htmlFor="guest-email">
                      Email <span className="muted">(optional)</span>
                    </label>
                    <input
                      id="guest-email"
                      type="email"
                      autoComplete="email"
                      value={guestEmail}
                      onChange={(e) => setGuestEmail(e.target.value)}
                      maxLength={254}
                      placeholder="teammate@example.com"
                      disabled={inviteBusy}
                    />
                    {guestEmail && emailDelivery !== "live" && (
                      <p className="muted email-mode">
                        {emailDelivery === "preview"
                          ? "Preview mode: no email will be sent."
                          : "Email delivery needs to be configured. A link will still be available."}
                      </p>
                    )}
                    <button
                      className="primary"
                      disabled={
                        inviteBusy ||
                        !guestName.trim() ||
                        connection !== "Connected"
                      }
                    >
                      {inviteBusy
                        ? "Creating invitation…"
                        : guestEmail.trim()
                          ? "Send invitation"
                          : "Create invitation"}
                    </button>
                    {error && (
                      <p className="error" role="alert">
                        {error}
                      </p>
                    )}
                  </form>
                )}
                {inviteStatus && (
                  <p
                    className={`invite-delivery ${inviteStatus.status === "failed" ? "error" : "muted"}`}
                    role="status"
                  >
                    {inviteStatus.message}
                  </p>
                )}
                {emailPreview && (
                  <details className="email-preview">
                    <summary>Preview email</summary>
                    <pre>{emailPreview}</pre>
                  </details>
                )}
                {invite && (
                  <div className="invite-result">
                    <input
                      aria-label="Invitation link"
                      value={invite}
                      readOnly
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      className="text-button"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(invite)
                          .then(() => setNotice("Invitation copied."))
                          .catch(() =>
                            setNotice("Select and copy the invitation link."),
                          );
                      }}
                    >
                      Copy link
                    </button>
                    <small>Single use · expires after 15 minutes</small>
                  </div>
                )}
              </>
            )}
          </RoomDialog>
        )}
        {error && panel !== "agent" && (
          <div className="toast error" role="alert">
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              ×
            </button>
          </div>
        )}
        {notice && (
          <div className="toast notice" role="status">
            <span>{notice}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setNotice("")}
            >
              ×
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
function PaneIcon({ side }: { side: "agent" | "team" }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d={side === "agent" ? "M7 4v12" : "M13 4v12"} />
    </svg>
  );
}
function RoomDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="dialog-title">
      <div className="dialog-heading">
        <h2 id="dialog-title">{title}</h2>
        <button className="quiet" aria-label="Close dialog" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
function ConversationPane({
  typers,
  notifyTyping,
  channel,
  view,
  identityId,
  isHost,
  connected,
  visible,
  send,
}: {
  typers: TypingParticipant[];
  notifyTyping: (channel: "team" | "agent", active: boolean) => void;
  channel: "team" | "agent";
  view: View | null;
  identityId?: string;
  isHost: boolean;
  connected: boolean;
  visible: boolean;
  send: (action: Action) => boolean;
}) {
  const [draft, setDraft] = useState("");
  const typingActive = useRef(false),
    lastTyping = useRef(0),
    typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopTyping = useCallback(() => {
    clearTimeout(typingTimer.current);
    if (typingActive.current) {
      typingActive.current = false;
      notifyTyping(channel, false);
    }
  }, [channel, notifyTyping]);
  function updateTyping(value: string) {
    if (!value.trim()) {
      stopTyping();
      return;
    }
    if (!typingActive.current || Date.now() - lastTyping.current > 1500) {
      notifyTyping(channel, true);
      lastTyping.current = Date.now();
      typingActive.current = true;
    }
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(stopTyping, 2000);
  }
  useEffect(() => () => stopTyping(), [stopTyping]);
  useEffect(() => {
    if (!visible || !connected) stopTyping();
  }, [visible, connected, stopTyping]);
  const typingNames = typers
    .filter((p) => p.channel === channel && p.participantId !== identityId)
    .map((p) => p.name);
  const timeline = useRef<HTMLDivElement>(null);
  const agent = channel === "agent";
  const messages =
    view?.messages.filter((m) => m.mode === (agent ? "ask" : "discuss")) ?? [];
  const agentOnline = connected && !!view?.connectorOnline;
  const enabled = connected && (!agent || agentOnline);
  const title = agent ? "Agent workspace" : "Teammate chat";
  useEffect(() => {
    const node = timeline.current;
    if (node && visible) node.scrollTop = node.scrollHeight;
  }, [
    messages.length,
    visible,
    agent ? view?.runs.map((r) => r.output.length).join() : null,
  ]);
  return (
    <section
      className={`conversation ${agent ? "agent-workspace" : "team-chat"}`}
      aria-label={title}
    >
      {agent && !agentOnline && messages.length > 0 && (
        <div className="connection-banner" role="status">
          Agent disconnected. Previous work is still available; new requests are
          paused.
        </div>
      )}
      <div className="timeline" ref={timeline}>
        {messages.map((m) => (
          <React.Fragment key={m.id}>
            <article
              className={`message ${m.authorId === identityId ? "own" : ""}`}
            >
              <div className="avatar human">
                {m.author.slice(0, 1).toUpperCase()}
              </div>
              <div className="message-body">
                <div className="message-meta">
                  <b>{m.author}</b>
                  <span>
                    {m.authorId === identityId ? "you" : ""}
                    {agent ? " · request" : ""}
                  </span>
                  <time>
                    {new Date(m.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
                <p>{m.text}</p>
              </div>
            </article>
            {agent &&
              view?.runs
                .filter((r) => r.messageId === m.id)
                .map((run) => (
                  <RunCard
                    key={run.id}
                    run={run}
                    view={view}
                    isHost={isHost}
                    send={send}
                  />
                ))}
          </React.Fragment>
        ))}
      </div>
      <div
        className="typing-indicator"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {typingNames.length > 0 && (
          <>
            <span className="typing-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>
              {typingNames.join(", ")} {typingNames.length === 1 ? "is" : "are"}{" "}
              typing…
            </span>
          </>
        )}
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            enabled &&
            draft.trim() &&
            send({
              type: "message",
              id: crypto.randomUUID(),
              text: draft.trim(),
              mode: agent ? "ask" : "discuss",
            })
          ) {
            stopTyping();
            setDraft("");
          }
        }}
      >
        <textarea
          id={`${channel}-message`}
          aria-label={agent ? "Agent request" : "Teammate message"}
          disabled={!enabled}
          placeholder={
            agent
              ? agentOnline
                ? "Message agent…"
                : "Waiting for an agent connection…"
              : "Message teammates…"
          }
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            updateTyping(e.target.value);
          }}
          onBlur={stopTyping}
          onInput={(e) => {
            e.currentTarget.style.height = "auto";
            e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 160)}px`;
          }}
          maxLength={12000}
        />
        <div className="composer-bottom">
          <button className="primary" disabled={!enabled || !draft.trim()}>
            {agent ? "Send request" : "Send message"}
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 15V5m-4 4 4-4 4 4" />
            </svg>
          </button>
        </div>
      </form>
    </section>
  );
}
function RunCard({
  run,
  view,
  isHost,
  send,
}: {
  run: Run;
  view: View;
  isHost: boolean;
  send: (action: Action) => boolean;
}) {
  return (
    <article className="message agent-message">
      <div className="avatar agent">✳</div>
      <div className="message-body">
        <div className="message-meta">
          <b>{agentLabel(view.adapter)}</b>
          <span className={`run-status ${run.status}`}>{run.status}</span>
        </div>
        {run.output ? (
          <p className="agent-output">{run.output}</p>
        ) : (
          <p className="muted">
            {run.status === "queued"
              ? "Waiting for its turn…"
              : run.status === "running"
                ? "Working on it…"
                : run.status === "unknown"
                  ? "Waiting for the host connector to reconcile this run."
                  : "No response text."}
          </p>
        )}
        {run.activities.length > 0 && (
          <details className="activity">
            <summary>
              {run.activities.length} workspace{" "}
              {run.activities.length === 1 ? "event" : "events"}
            </summary>
            {run.activities.map((a, i) => (
              <pre key={i}>{a}</pre>
            ))}
          </details>
        )}
        {view.approvals
          .filter((a) => a.runId === run.id)
          .map((a) => (
            <div className="approval" key={a.id}>
              <b>Host approval required</b>
              <pre>{a.text}</pre>
              {a.decision ? (
                <small>Decision sent: {a.decision}</small>
              ) : isHost ? (
                <div>
                  <button
                    className="quiet"
                    disabled={!view.connectorOnline || run.status !== "running"}
                    onClick={() =>
                      send({
                        type: "approval",
                        approvalId: a.id,
                        decision: "decline",
                      })
                    }
                  >
                    Decline
                  </button>
                  <button
                    className="primary"
                    disabled={!view.connectorOnline || run.status !== "running"}
                    onClick={() =>
                      send({
                        type: "approval",
                        approvalId: a.id,
                        decision: "accept",
                      })
                    }
                  >
                    Approve once
                  </button>
                </div>
              ) : (
                <small>Waiting for the host’s decision.</small>
              )}
            </div>
          ))}
        {run.diff && (
          <details className="activity">
            <summary>View code changes</summary>
            <pre>{run.diff}</pre>
          </details>
        )}
        {run.truncated && (
          <p className="muted">
            Output reached this pilot room’s history limit. Further text is
            available on the host.
          </p>
        )}
        {run.error && <p className="error">{run.error}</p>}
      </div>
    </article>
  );
}
