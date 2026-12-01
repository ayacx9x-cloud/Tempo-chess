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

// id -> { key, presence, res (open stream or null), seen (last time we heard from them) }
const players = new Map();
let dirty = false;
function peerList() {
  const peers = [];
  for (const [id, p] of players) peers.push({ id, p: p.presence });
  return peers;
}
const snapshot = () => "data: " + JSON.stringify({ peers: peerList() }) + "\n\n";
// any copy of the page (even a downloaded file) may talk to this lobby
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" };
function player(id, key) {
  let p = players.get(id);
  if (p) return p.key === key ? p : null;
  if (players.size >= MAX_PLAYERS) return undefined;
  p = { key, presence: {}, res: null, seen: Date.now() };
  players.set(id, p);
  return p;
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
  for (const k in CORS) res.setHeader(k, CORS[k]);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) {
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    if (req.headers["if-none-match"] === page.tag) { res.writeHead(304); return res.end(); }
    const h = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ETag: page.tag, Vary: "Accept-Encoding" };
    if (gz) h["Content-Encoding"] = "gzip";
    res.writeHead(200, h);
    return res.end(gz ? page.gz : page.raw);
  }

  if (req.method === "GET" && u.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ ok: true, players: players.size }));
  }

  // the live stream: one per open tab
  if (req.method === "GET" && u.pathname === "/events") {
    if (!okId(id) || !okId(key)) { res.writeHead(400); return res.end("bad id"); }
    const p = player(id, key);
    if (p === null) { res.writeHead(403); return res.end("taken"); }
    if (!p) { res.writeHead(503); return res.end("full"); }
    if (p.res) { try { p.res.end(); } catch (e) {} }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    // the padding pushes the greeting through proxies that hold back small responses
    res.write(":" + " ".repeat(2048) + "\nretry: 1500\n\ndata: " + JSON.stringify({ hello: id }) + "\n\n");
    p.res = res; p.seen = Date.now();
    req.on("close", () => { if (p.res === res) { p.res = null; p.seen = Date.now(); } });
    return broadcast();
  }

  // for networks that hold streams back: the page asks for the list about once a second instead
  if (req.method === "GET" && u.pathname === "/poll") {
    if (!okId(id) || !okId(key)) { res.writeHead(400); return res.end("bad id"); }
    const had = players.has(id), p = player(id, key);
    if (p === null) { res.writeHead(403); return res.end("taken"); }
    if (!p) { res.writeHead(503); return res.end("full"); }
    p.seen = Date.now();
    if (!had) broadcast();
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ fresh: !had, peers: peerList() }));
  }

  // a presence update: keys set to null are removed
  if (req.method === "POST" && u.pathname === "/presence") {
    const p = okId(id) && okId(key) ? player(id, key) : null;
    if (!p) { res.writeHead(403); return res.end("no"); }
    p.seen = Date.now();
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
// a player with no open stream who has been silent for the grace period has left
setInterval(() => {
  let gone = false;
  for (const [id, p] of players) if (!p.res && Date.now() - p.seen > GRACE_MS) { players.delete(id); gone = true; }
  if (gone) broadcast();
}, 4000);

server.listen(PORT, () => console.log("Tempo Chess is running on port " + PORT));
