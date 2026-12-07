import React from "react";
export function SiteHeader() {
  return (
    <header className="app-header site-header">
      <a className="wordmark nav-link" href="/" aria-label="Diff-Together home">
        <img
          className="brand-mark"
          src="/diff-together.svg"
          alt=""
          width="24"
          height="24"
        />
        <b>Diff-Together</b>
      </a>
      <nav aria-label="Main navigation">
        <a className="quiet nav-link" href="/connections">
          Your connections →
        </a>
      </nav>
    </header>
  );
}
export function LandingPage() {
  return (
    <div className="poster-home">
      <header className="poster-header">
        <a className="wordmark nav-link" href="/">
          <img
            className="brand-mark"
            src="/diff-together.svg"
            alt=""
            width="24"
            height="24"
          />
          Diff-Together
        </a>
        <nav aria-label="Main navigation">
          <a href="/connections">Your connections</a>
          <a href="/connections?mode=join">Have an invitation?</a>
          <a href="https://github.com/chialuka/diff-together">
            Star on GitHub
          </a>
        </nav>
      </header>
      <main className="poster-main">
        <h1>
          One agent.
          <br />
          The whole
          <br />
          team.
        </h1>
        <div className="poster-diagram" aria-hidden="true">
          <span>Team</span>
          <i />
          <span>Agent</span>
        </div>
        <p>
          Bring Codex, Claude Code, OpenCode, or Cursor Agent into a shared room.
          Teammates can send requests and follow the work while the agent runs
          on the host’s computer.
        </p>
        <a className="nav-link poster-start" href="/connections?mode=create">
          Start a room →
        </a>
      </main>
    </div>
  );
}
