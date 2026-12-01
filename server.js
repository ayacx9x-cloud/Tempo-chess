// Tempo Chess server: serves the game page and runs the live lobby that online play needs.
// No dependencies. Players keep one open event stream (Server-Sent Events) and post small
// "presence" updates (name, rating, room code, moves). The server relays everyone's presence
// to everyone else. Nothing is stored on disk; a restart clears the lobby.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), zlib = require("zlib");

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 400, MAX_PRESENCE = 12000, GRACE_MS = 20000;
const PAGE = path.join(__dirname, "public", "index.html");

let page = null;
function loadPage() {
  const raw = fs.readFileSync(PAGE);
  page = { raw, gz: zlib.gzipSync(raw, { level: 9 }), tag: '"' + raw.length + "-" + fs.statSync(PAGE).mtimeMs.toString(36) + '"' };
}
loadPage();

// id -> { key, presence, res (open stream or null), gone (timer that removes a dropped player) }
const players = new Map();
let dirty = false;
function snapshot() {
  const peers = [];
  for (const [id, p] of players) peers.push({ id, p: p.presence });
  return "data: " + JSON.stringify({ peers }) + "\n\n";
}
function broadcast() {
  if (dirty) return;
  dirty = true;
  setTimeout(() => {
    dirty = false;
    const msg = snapshot();
    for (const p of players.values()) if (p.res) p.res.write(msg);
  }, 25);
}
const okId = s => typeof s === "string" && /^[a-z0-9]{8,24}$/.test(s);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), id = u.searchParams.get("id"), key = u.searchParams.get("key");

  if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) {
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    if (req.headers["if-none-match"] === page.tag) { res.writeHead(304); return res.end(); }
    const h = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ETag: page.tag, Vary: "Accept-Encoding" };
    if (gz) h["Content-Encoding"] = "gzip";
    res.writeHead(200, h);
    return res.end(gz ? page.gz : page.raw);
  }

  if (req.method === "GET" && u.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, players: players.size }));
  }

  // the live stream: one per open tab
  if (req.method === "GET" && u.pathname === "/events") {
    if (!okId(id) || !okId(key)) { res.writeHead(400); return res.end("bad id"); }
    let p = players.get(id);
    if (p && p.key !== key) { res.writeHead(403); return res.end("taken"); }
    if (!p) {
      if (players.size >= MAX_PLAYERS) { res.writeHead(503); return res.end("full"); }
      p = { key, presence: {}, res: null, gone: null };
      players.set(id, p);
    }
    clearTimeout(p.gone); p.gone = null;
    if (p.res) { try { p.res.end(); } catch (e) {} }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 1500\n\ndata: " + JSON.stringify({ hello: id }) + "\n\n");
    p.res = res;
    req.on("close", () => {
      if (p.res !== res) return;
      p.res = null;
      // a short grace period so a brief network drop does not end a game
      p.gone = setTimeout(() => { if (players.get(id) === p && !p.res) { players.delete(id); broadcast(); } }, GRACE_MS);
    });
    return broadcast();
  }

  // a presence update: keys set to null are removed
  if (req.method === "POST" && u.pathname === "/presence") {
    const p = okId(id) ? players.get(id) : null;
    if (!p || p.key !== key) { res.writeHead(403); return res.end("no"); }
    let body = "", over = false;
    req.on("data", c => { body += c; if (body.length > MAX_PRESENCE) { over = true; req.destroy(); } });
    req.on("end", () => {
      if (over) return;
      let patch;
      try { patch = JSON.parse(body); } catch (e) { res.writeHead(400); return res.end("bad json"); }
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) { res.writeHead(400); return res.end("bad"); }
      const next = Object.assign({}, p.presence);
      for (const k of Object.keys(patch).slice(0, 12)) { if (patch[k] === null) delete next[k]; else next[k] = patch[k]; }
      if (JSON.stringify(next).length > MAX_PRESENCE) { res.writeHead(413); return res.end("too big"); }
      p.presence = next;
      res.writeHead(204); res.end();
      broadcast();
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

// keep idle streams open through proxies
setInterval(() => { for (const p of players.values()) if (p.res) p.res.write(": ping\n\n"); }, 20000);

server.listen(PORT, () => console.log("Tempo Chess is running on port " + PORT));
