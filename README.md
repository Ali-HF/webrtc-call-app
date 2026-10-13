# 📹 CallApp — P2P Video Calling

A zero-config, peer-to-peer video calling app using WebRTC. No accounts, no servers storing your video — just direct browser-to-browser encrypted calls. Works on Windows, macOS, Linux, Android (Chrome/Firefox), and iPhone (Safari).

## Prerequisites

- **Node.js** 18+ and **npm**

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Start the server
npm start

# 3. Open the URL in your browser
#    Local:   http://localhost:3000
#    Network: http://YOUR_IP:3000  (shown in terminal)
```

## Usage

1. **Same WiFi / Network:** Open `http://YOUR_IP:3000` on both devices.
2. **Enter the same room name** on both devices and click **Join Room**.
3. Grant camera/mic permissions when prompted.
4. You're in a direct P2P call!

### Mobile?
- Scan the QR code shown on the landing page.
- Or copy the network URL and open it on your phone.

## Features

- ✅ **Direct P2P** — Video flows directly between browsers, not through a server
- ✅ **Room-based** — Join any room by name
- ✅ **Mute / Unmute** microphone
- ✅ **Camera on / off**
- ✅ **Flip camera** (front ↔ back on mobile)
- ✅ **Screen sharing**
- ✅ **Multiple peers** — Group calls supported
- ✅ **QR code** for instant mobile joining
- ✅ **Copy room link** to share
- ✅ **Connection diagnostics** — shows "Direct" or "Relayed" (TURN) on each peer tile
- ✅ **Responsive** — Works on desktop and mobile

---

## Making Calls Across the Internet (Fully Remote)

Yes — this app is designed to work **completely remotely**: Windows ↔ Windows, Android ↔ Windows, Android ↔ Android, anywhere in the world. Three things are required:

1. **A public signaling server** — the `server.js` must be reachable over the internet (deploy it, or use a tunnel for testing).
2. **HTTPS** — browsers only allow camera/mic access on HTTPS (or `localhost`). Every option below provides HTTPS automatically. Without it, the app loads but the camera won't turn on.
3. **A TURN server** for tricky networks — home WiFi usually works with STUN alone, but **cellular data, public WiFi, and corporate firewalls almost always block direct P2P connections**. A TURN relay makes calls work on literally any network. This is the #1 thing that makes "it should work on anything" true.

### Option A — Deploy to a cloud host (recommended, free tier available)

1. Push this folder to GitHub.
2. Connect the repo to [Railway](https://railway.app), [Render](https://render.com), or [Heroku](https://heroku.com).
3. They auto-detect Node.js and set `PORT` for you.
4. You get a permanent public `https://...` URL — share it with anyone.

### Option B — Quick tunnel for testing (no account, 1 command)

```bash
# Terminal 1: start the app
npm start

# Terminal 2: expose it to the internet (pick one)
npx localtunnel --port 3000
# or
cloudflared tunnel --url http://localhost:3000
# or
npx ngrok http 3000
```

Share the `https://...` URL with your friend. The QR code on the landing page **auto-detects the public address**, so it always shows the right link.

### Option C — Your own VPS / server

Run the app behind nginx + Let's Encrypt (or any HTTPS reverse proxy), and set the public URL so the QR code and links use it:

```bash
PUBLIC_URL=https://call.yourdomain.com node server.js
```

---

## Adding a TURN Server (env vars — no code changes)

Set these environment variables when starting the server (on Railway/Render, use their dashboard "Environment Variables" section):

```bash
TURN_URL=turn:your-turn-server.com:3478
TURN_USERNAME=your-username
TURN_PASSWORD=your-password
```

The server automatically sends the TURN credentials to every browser via `/config` — credentials never need to live in the client code.

**Free TURN options:**
- [Twilio Network Traversal](https://www.twilio.com/stun-turn) — free trial, generous limits
- [Metered.ca](https://www.metered.ca/tools/openrelay/) — free STUN, cheap TURN
- Self-host [coturn](https://github.com/coturn/coturn) on your own server (most control, free)

You can verify a call is using TURN: each peer's video tile shows a **"Relayed"** badge (vs. **"Direct"** for a straight P2P connection).

---

## Android / iOS Notes

- Use **Chrome or Firefox** on Android — WebView-based apps are not supported.
- Camera/mic access requires HTTPS **and** the browser permission prompt — tap "Allow".
- On Android, after allowing camera but while denying/ignoring the mic prompt, you may need to tap the mic icon once before audio sends.
- iPhone Safari works too (call from Safari, not an app).

## GitHub Pages (Static Preview)

GitHub Pages can only serve **static files** — it cannot run the Node.js signaling server (`server.js`). The Pages site loads the full UI, but calls won't connect until a signaling server is reachable.

- The landing page, QR section, and UI all work on Pages.
- When no signaling server is available, the app shows a yellow warning banner instead of silently failing.
- To make the Pages UI work with a deployed Node server, open it with a signaling URL:

  ```
  https://USER.github.io/webrtc-call-app/?signaling=https://your-deployed-server.com
  ```

  (Or set `signalingUrl` in localStorage.) The copied room link automatically includes the signaling URL.
- For a fully working public app, skip Pages and deploy `server.js` to a free host (Railway/Render) — that URL is the app.

## Project Structure

```
webrtc-call-app/
├── server.js          # Signaling server (Socket.io) + /config (ICE/TURN) + QR
├── package.json       # Dependencies
├── public/
│   ├── index.html     # UI
│   ├── style.css      # Styles
│   └── app.js         # WebRTC + UI logic
```

## Tech Stack

- **Backend:** Node.js, Express, Socket.io (signaling only)
- **Frontend:** Vanilla JS, WebRTC APIs
- **Protocol:** Peer-to-peer via RTCPeerConnection
