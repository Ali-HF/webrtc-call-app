// ========== SIGNALING CONFIG ==========
// By default the app connects to the same origin that served the page
// (the Node.js server). When the UI is hosted statically (e.g. GitHub
// Pages), pass ?signaling=https://your-server (or set "signalingUrl" in
// localStorage) to point at a deployed signaling server instead.
const urlParams = new URLSearchParams(window.location.search);
const SIGNALING_URL = urlParams.get('signaling') || localStorage.getItem('signalingUrl') || null;
const socket = SIGNALING_URL ? io(SIGNALING_URL) : io();

// DOM refs
const landing = document.getElementById('landing');
const callScreen = document.getElementById('callScreen');
const roomInput = document.getElementById('roomInput');
const videoGrid = document.getElementById('videoGrid');
const localVideo = document.getElementById('localVideo');
const localAvatar = document.getElementById('localAvatar');
const localStatus = document.getElementById('localStatus');
const toastEl = document.getElementById('toast');
const signalingWarning = document.getElementById('signalingWarning');

// Show a one-time warning when the signaling server can't be reached
let signalingWarned = false;
socket.on('connect_error', () => {
  if (signalingWarning && !signalingWarned) {
    signalingWarned = true;
    signalingWarning.textContent = "⚠️ Signaling server offline — this page can't make calls by itself. " +
      'Run the Node.js server (see README) or open it with ?signaling=YOUR_SERVER_URL.';
    signalingWarning.classList.remove('hidden');
  }
});

// State
let localStream = null;
let screenStream = null;
let peers = {}; // socketId -> { pc, stream }
let currentRoom = null;
let myId = null;
let isScreenSharing = false;

// Default ICE servers (used if the server's /config can't be reached).
// The server may add a TURN relay (see README) so calls work on any network.
let ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:openrelay.metered.ca:80' }
  ]
};

let relayedNotified = false;

// Load ICE config (incl. TURN if configured on the server)
async function loadIceConfig() {
  try {
    const res = await fetch('/config');
    const data = await res.json();
    if (data.iceServers && data.iceServers.length) {
      ICE_SERVERS = { iceServers: data.iceServers };
    }
  } catch (e) {
    console.warn('Could not load ICE config:', e);
  }
}

function hasTurn() {
  return (ICE_SERVERS.iceServers || []).some(s => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some(u => typeof u === 'string' && u.startsWith('turn:'));
  });
}

// ========== INIT ==========
(async () => {
  loadIceConfig(); // fetch STUN/TURN config from the server (don't block on it)

  // Try to fetch QR code for easy mobile joining
  try {
    const res = await fetch('/qr');
    const data = await res.json();
    if (data.qr) {
      document.getElementById('qrImg').src = data.qr;
      document.getElementById('networkUrl').textContent = data.url;
      document.getElementById('qr-section').classList.remove('hidden');
    }
  } catch (e) {
    // QR not available, ignore
  }
})();

// ========== ROOM ==========
function createRandomRoom() {
  const id = 'room-' + Math.random().toString(36).slice(2, 8);
  roomInput.value = id;
  joinRoom();
}

async function joinRoom() {
  const roomId = roomInput.value.trim();
  if (!roomId) {
    showToast('Enter a room name');
    return;
  }

  if (!socket.connected) {
    showToast('Signaling server offline — cannot join');
    return;
  }

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: { echoCancellation: true, noiseSuppression: true }
    });
    localVideo.srcObject = localStream;
  } catch (err) {
    showToast('Camera/mic access denied. Check permissions.');
    console.error(err);
    return;
  }

  currentRoom = roomId;
  document.getElementById('roomNameDisplay').textContent = roomId;

  landing.classList.add('hidden');
  callScreen.classList.remove('hidden');

  socket.emit('join-room', roomId);
}

function leaveRoom() {
  // Close all peer connections
  Object.values(peers).forEach(p => p.pc.close());
  peers = {};
  relayedNotified = false;

  // Stop all tracks
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  if (screenStream) screenStream.getTracks().forEach(t => t.stop());

  // Remove peer tiles
  document.querySelectorAll('.peer-tile').forEach(el => el.remove());

  socket.disconnect();
  location.reload();
}

// ========== SIGNALING ==========
socket.on('room-joined', ({ roomId, peers: peerIds, yourId }) => {
  myId = yourId;
  peerIds.forEach(id => createPeer(id, true));
  updateGridLayout();
});

socket.on('peer-joined', (peerId) => {
  createPeer(peerId, true);
  updateGridLayout();
  showToast('Someone joined the call');
});

socket.on('peer-left', (peerId) => {
  if (peers[peerId]) {
    peers[peerId].pc.close();
    delete peers[peerId];
  }
  const tile = document.getElementById('tile-' + peerId);
  if (tile) tile.remove();
  updateGridLayout();
  showToast('Someone left the call');
});

socket.on('signal', async ({ sender, data }) => {
  try {
    if (!peers[sender]) await createPeer(sender, false);
    const pc = peers[sender].pc;

    if (data.type === 'offer') {
      // Glare guard: if we also made an offer, discard ours and answer theirs
      if (pc.signalingState === 'have-local-offer') {
        await pc.setLocalDescription({ type: 'rollback' });
      }
      await pc.setRemoteDescription(new RTCSessionDescription(data));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('signal', { target: sender, data: answer });
    }
    else if (data.type === 'answer') {
      // Ignore stray/duplicate answers (e.g. after a rollback)
      if (pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(data));
      }
    }
    else if (data.candidate) {
      await pc.addIceCandidate(new RTCIceCandidate(data));
    }
  } catch (err) {
    console.warn('Signal handling error:', err);
  }
});

// ========== WEBRTC ==========
async function createPeer(peerId, isInitiator) {
  if (peers[peerId]) return;

  const pc = new RTCPeerConnection(ICE_SERVERS);
  peers[peerId] = { pc, stream: null };

  // Add local tracks
  localStream.getTracks().forEach(track => {
    pc.addTrack(track, localStream);
  });

  // Remote track
  pc.ontrack = (e) => {
    peers[peerId].stream = e.streams[0];
    let tile = document.getElementById('tile-' + peerId);

    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'video-tile peer-tile';
      tile.id = 'tile-' + peerId;
      tile.innerHTML = `
        <video autoplay playsinline></video>
        <div class="tile-label">
          <span>Peer</span>
          <span class="status-indicator"></span>
        </div>
        <span class="conn-badge checking">Connecting…</span>
        <div class="avatar hidden">👤</div>
      `;
      videoGrid.appendChild(tile);
    }

    const video = tile.querySelector('video');
    video.srcObject = e.streams[0];
  };

  // ICE
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('signal', { target: peerId, data: e.candidate });
    }
  };

  pc.onconnectionstatechange = () => {
    console.log(`Peer ${peerId} state:`, pc.connectionState);
  };

  pc.onicecandidateerror = (e) => {
    console.warn(`ICE error (${e.errorCode}):`, e.errorText || e.url);
  };

  pc.oniceconnectionstatechange = () => {
    console.log(`Peer ${peerId} ICE state:`, pc.iceConnectionState);
    const tile = document.getElementById('tile-' + peerId);
    const badge = tile && tile.querySelector('.conn-badge');
    if (!badge) return;

    const state = pc.iceConnectionState;
    if (state === 'connected' || state === 'completed') {
      updateConnBadge(pc, badge);
    } else if (state === 'new' || state === 'checking') {
      badge.textContent = 'Connecting…';
      badge.className = 'conn-badge checking';
    } else if (state === 'disconnected' || state === 'failed') {
      badge.textContent = 'Reconnecting…';
      badge.className = 'conn-badge reconnecting';
      if (state === 'failed' && !hasTurn()) {
        showToast('Connection failed — a TURN server is needed on this network (see README)');
      }
    }
  };

  if (isInitiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('signal', { target: peerId, data: offer });
  }
}

// Show whether this call is Direct (host/srflx) or Relayed through TURN
async function updateConnBadge(pc, badge) {
  const type = await getConnectionType(pc);
  if (type === 'relay') {
    badge.textContent = 'Relayed';
    badge.className = 'conn-badge relayed';
    if (!relayedNotified) {
      relayedNotified = true;
      showToast('Media is relayed through a TURN server (most reliable)');
    }
  } else if (type === 'host' || type === 'srflx' || type === 'prflx') {
    badge.textContent = 'Direct';
    badge.className = 'conn-badge direct';
  }
  // Unknown type (stats not ready yet / error): leave the current badge as-is
}

async function getConnectionType(pc) {
  try {
    const stats = await pc.getStats();
    let type = null;
    stats.forEach((report) => {
      if (report.type === 'candidate-pair' && report.state === 'succeeded') {
        // Prefer the active (nominated/selected) pair over stale succeeded pairs
        const isActive = report.nominated || report.selected;
        if (!isActive && type) return;
        const local = stats.get(report.localCandidateId);
        if (local && local.candidateType) type = local.candidateType;
      }
    });
    return type;
  } catch (e) {
    return null;
  }
}

// ========== CONTROLS ==========
function toggleMic() {
  const track = localStream.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  document.getElementById('btnMic').classList.toggle('off', !track.enabled);
  localStatus.classList.toggle('off', !track.enabled);
  showToast(track.enabled ? 'Mic on' : 'Mic muted');
}

function toggleCam() {
  const track = localStream.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  document.getElementById('btnCam').classList.toggle('off', !track.enabled);
  localVideo.parentElement.classList.toggle('muted-video', !track.enabled);
  localAvatar.classList.toggle('hidden', track.enabled);
  showToast(track.enabled ? 'Camera on' : 'Camera off');
}

async function flipCamera() {
  // On mobile, this restarts with facingMode: environment
  const track = localStream.getVideoTracks()[0];
  if (!track) return;

  const settings = track.getSettings();
  const facing = settings.facingMode === 'user' ? 'environment' : 'user';

  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    const newTrack = newStream.getVideoTracks()[0];

    // Replace in all peer connections
    Object.values(peers).forEach(({ pc }) => {
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(newTrack);
    });

    // Replace in local stream
    localStream.removeTrack(track);
    localStream.addTrack(newTrack);
    localVideo.srcObject = localStream;
    track.stop();
    showToast('Camera flipped');
  } catch (err) {
    showToast('Could not flip camera');
  }
}

async function toggleScreenShare() {
  const btn = document.getElementById('btnScreen');

  if (isScreenSharing) {
    // Stop screen share
    screenStream.getTracks().forEach(t => t.stop());
    screenStream = null;
    isScreenSharing = false;
    btn.classList.remove('screen-active');

    // Restore camera
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      const camTrack = camStream.getVideoTracks()[0];
      replaceVideoTrack(camTrack);
      showToast('Screen sharing stopped');
    } catch (e) {
      showToast('Could not restore camera');
    }
  } else {
    // Start screen share
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'always' },
        audio: false
      });
      const screenTrack = screenStream.getVideoTracks()[0];
      replaceVideoTrack(screenTrack);
      isScreenSharing = true;
      btn.classList.add('screen-active');
      showToast('Screen sharing started');

      screenTrack.onended = () => toggleScreenShare();
    } catch (e) {
      showToast('Screen share cancelled');
    }
  }
}

function replaceVideoTrack(newTrack) {
  // Replace in peer connections
  Object.values(peers).forEach(({ pc }) => {
    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) sender.replaceTrack(newTrack);
  });

  // Replace in local stream
  const oldTrack = localStream.getVideoTracks()[0];
  if (oldTrack) localStream.removeTrack(oldTrack);
  localStream.addTrack(newTrack);
  localVideo.srcObject = localStream;
  if (oldTrack) oldTrack.stop();
}

// ========== UI HELPERS ==========
function updateGridLayout() {
  const peerCount = Object.keys(peers).length;
  videoGrid.classList.toggle('multi', peerCount > 0);
}

function toggleCollapse() {
  callScreen.classList.toggle('collapsed');
}

function copyRoomLink() {
  // origin + pathname so links also work when hosted in a subpath (GitHub Pages)
  let url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentRoom)}`;
  if (SIGNALING_URL) url += `&signaling=${encodeURIComponent(SIGNALING_URL)}`;
  navigator.clipboard.writeText(url).then(() => {
    showToast('Room link copied!');
  });
}

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 2500);
}

// Auto-join from URL
const autoRoom = urlParams.get('room');
if (autoRoom) {
  roomInput.value = autoRoom;
}

// Enter key to join
roomInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') joinRoom();
});
