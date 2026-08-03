const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { 
  cors: { origin: '*' },
  transports: ['websocket', 'polling']
});

app.set('trust proxy', 1); // so req.protocol is correct behind HTTPS proxies (Railway, Render, tunnels)
app.use(express.static('public'));
app.use(express.json());

// Get local network IP for QR code (LAN usage)
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

const LOCAL_IP = getLocalIP();
const PORT = process.env.PORT || 3000;

// ============ ICE / TURN configuration ============
// Public STUN servers work for most home connections.
// To make calls work on ANY network (mobile data, public WiFi,
// corporate firewalls, symmetric NATs) add a TURN relay via env vars:
//   TURN_URL=turn:your-turn-server.com:3478
//   TURN_USERNAME=your-username
//   TURN_PASSWORD=your-password
// Free TURN options: Twilio Network Traversal, Metered.ca, or self-host coturn.
function buildIceServers() {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:openrelay.metered.ca:80' }
  ];

  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_PASSWORD || ''
    });
  }
  return servers;
}

const ICE_SERVERS = buildIceServers();

// Expose ICE config to the browser so TURN credentials never need
// to be hardcoded in the client code.
app.get('/config', (req, res) => {
  res.set('Cache-Control', 'no-store'); // never cache — TURN config can change
  res.json({ iceServers: ICE_SERVERS });
});

// ============ QR code ============
// When the app is accessed over the internet (deployed or tunneled),
// generate the QR from the public URL the visitor is actually using.
// On the local network, fall back to the LAN IP.
function getHostname(host) {
  const h = host.toLowerCase();
  if (h.startsWith('[')) { // IPv6, e.g. [::1]:3000
    const end = h.indexOf(']');
    return end === -1 ? h.slice(1) : h.slice(1, end);
  }
  return h.split(':')[0];
}

function isPrivateHost(hostname) {
  return hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '::' ||
    hostname.startsWith('127.') ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
    hostname.startsWith('0.') ||
    hostname.startsWith('169.254.');
}

function getBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = req.headers.host || `${LOCAL_IP}:${PORT}`;
  if (isPrivateHost(getHostname(host))) return `http://${LOCAL_IP}:${PORT}`;
  return `${req.protocol}://${host}`;
}

app.get('/qr', async (req, res) => {
  const url = getBaseUrl(req);
  res.set('Cache-Control', 'no-store');
  try {
    const qr = await QRCode.toDataURL(url);
    res.json({ qr, url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ Room management (signaling only — no media flows through here) ============
const rooms = new Map();

function getRoomPeers(roomId, excludeId = null) {
  if (!rooms.has(roomId)) return [];
  return Array.from(rooms.get(roomId)).filter(id => id !== excludeId);
}

io.on('connection', (socket) => {
  console.log(`[+] Connected: ${socket.id}`);
  let currentRoom = null;

  socket.on('join-room', (roomId) => {
    if (currentRoom) {
      socket.leave(currentRoom);
      if (rooms.has(currentRoom)) {
        rooms.get(currentRoom).delete(socket.id);
        socket.to(currentRoom).emit('peer-left', socket.id);
      }
    }

    currentRoom = roomId;
    socket.join(roomId);

    if (!rooms.has(roomId)) rooms.set(roomId, new Set());
    rooms.get(roomId).add(socket.id);

    const peers = getRoomPeers(roomId, socket.id);
    socket.emit('room-joined', { roomId, peers, yourId: socket.id });
    socket.to(roomId).emit('peer-joined', socket.id);

    console.log(`[Room ${roomId}] ${socket.id} joined (${rooms.get(roomId).size} peers)`);
  });

  socket.on('signal', ({ target, data }) => {
    io.to(target).emit('signal', { sender: socket.id, data });
  });

  socket.on('disconnect', () => {
    console.log(`[-] Disconnected: ${socket.id}`);
    if (currentRoom && rooms.has(currentRoom)) {
      rooms.get(currentRoom).delete(socket.id);
      socket.to(currentRoom).emit('peer-left', socket.id);
      if (rooms.get(currentRoom).size === 0) {
        rooms.delete(currentRoom);
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 Call server running:`);
  console.log(`   Local:   http://localhost:${PORT}`);
  console.log(`   Network: http://${LOCAL_IP}:${PORT}`);
  if (process.env.PUBLIC_URL) console.log(`   Public:  ${process.env.PUBLIC_URL}`);
  console.log(`   Scan QR: http://${LOCAL_IP}:${PORT}/qr`);
  if (process.env.TURN_URL) console.log(`   TURN:    ${process.env.TURN_URL}`);
  console.log(`\n   For calls across the internet, serve this over HTTPS`);
  console.log(`   (deploy it or use a tunnel — see README.md).\n`);
});
