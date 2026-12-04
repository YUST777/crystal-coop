const ICE_SERVERS = [
	{ urls: "stun:stun.cloudflare.com:3478" },
	{ urls: "stun:stun.l.google.com:19302" },
	{ urls: "stun:stun1.l.google.com:19302" },
];

const els = {
	hostModeBtn: document.getElementById("hostModeBtn"),
	guestModeBtn: document.getElementById("guestModeBtn"),
	hostControls: document.getElementById("hostControls"),
	guestControls: document.getElementById("guestControls"),
	hostRoleBtn: document.getElementById("hostRoleBtn"),
	startRoomBtn: document.getElementById("startRoomBtn"),
	roomActiveGroup: document.getElementById("roomActiveGroup"),
	roomCodeBadge: document.getElementById("roomCodeBadge"),
	copyLinkBtn: document.getElementById("copyLinkBtn"),
	stopRoomBtn: document.getElementById("stopRoomBtn"),
	hostStatusPill: document.getElementById("hostStatusPill"),
	reloadGameBtn: document.getElementById("reloadGameBtn"),
	settingsBtn: document.getElementById("settingsBtn"),
	guestSettingsBtn: document.getElementById("guestSettingsBtn"),
	settingsBar: document.getElementById("settingsBar"),
	serverUrlInput: document.getElementById("serverUrlInput"),
	gameUrlField: document.getElementById("gameUrlField"),
	gameUrlInput: document.getElementById("gameUrlInput"),
	saveSettingsBtn: document.getElementById("saveSettingsBtn"),
	settingsFeedback: document.getElementById("settingsFeedback"),
	hostBackdrop: document.getElementById("hostBackdrop"),
	gameLoadText: document.getElementById("gameLoadText"),
	guestStage: document.getElementById("guestStage"),
	guestLobbyCard: document.getElementById("guestLobbyCard"),
	guestJoinForm: document.getElementById("guestJoinForm"),
	guestRoomInput: document.getElementById("guestRoomInput"),
	guestError: document.getElementById("guestError"),
	guestServerPreview: document.getElementById("guestServerPreview"),
	guestVideoWrap: document.getElementById("guestVideoWrap"),
	guestVideo: document.getElementById("guestVideo"),
	guestOverlay: document.getElementById("guestOverlay"),
	guestOverlayText: document.getElementById("guestOverlayText"),
	guestRoleBadge: document.getElementById("guestRoleBadge"),
	guestPingBadge: document.getElementById("guestPingBadge"),
	guestRemapBtn: document.getElementById("guestRemapBtn"),
	guestMuteBtn: document.getElementById("guestMuteBtn"),
	guestLeaveBtn: document.getElementById("guestLeaveBtn"),
	liveStatus: document.getElementById("liveStatus"),
};

let config = {
	serverUrl: "https://crystal-coop.yousefmsmsallah.workers.dev",
	gameUrl: "https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html",
	hostCharacter: "fireboy",
};
let mode = "host";
let settingsOpen = false;

// Host WebRTC state
let hostWs = null;
let hostPc = null;
let hostDc = null;
let hostStream = null;
let hostRoomCode = null;
let hostPendingIce = [];

// Guest WebRTC state
let guestWs = null;
let guestPc = null;
let guestDc = null;
let guestPingTimer = null;
let guestAutoRemap = true;
let guestCharacter = "watergirl";
let guestActiveKeys = new Set();
let guestPendingIce = [];

function generateRoomCode() {
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	let out = "";
	const bytes = new Uint8Array(6);
	crypto.getRandomValues(bytes);
	for (let i = 0; i < bytes.length; i++) {
		out += chars[bytes[i] % chars.length];
	}
	return out;
}

function toWsBase(httpUrl) {
	const clean = httpUrl.trim().replace(/\/+$/, "");
	if (clean.startsWith("https://")) return "wss://" + clean.slice(8);
	if (clean.startsWith("http://")) return "ws://" + clean.slice(7);
	return "wss://" + clean;
}

function getGuestCharacterForHost() {
	return config.hostCharacter === "fireboy" ? "watergirl" : "fireboy";
}

function renderHostRoleButton() {
	if (config.hostCharacter === "fireboy") {
		els.hostRoleBtn.className = "role-btn fire";
		els.hostRoleBtn.textContent = "You: Fireboy (Arrows)";
	} else {
		els.hostRoleBtn.className = "role-btn water";
		els.hostRoleBtn.textContent = "You: Watergirl (WASD)";
	}
}

function setHostStatus(state, text) {
	els.hostStatusPill.dataset.state = state;
	els.hostStatusPill.textContent = text;
}

function syncRoleToGuest() {
	const payload = {
		t: "role-config",
		type: "role-config",
		guestCharacter: getGuestCharacterForHost(),
	};
	if (hostDc && hostDc.readyState === "open") {
		hostDc.send(JSON.stringify(payload));
	}
	if (hostWs && hostWs.readyState === WebSocket.OPEN) {
		hostWs.send(JSON.stringify(payload));
	}
}

async function captureGameStream() {
	if (hostStream) {
		hostStream.getTracks().forEach((t) => t.stop());
		hostStream = null;
	}
	try {
		hostStream = await navigator.mediaDevices.getDisplayMedia({
			video: {
				frameRate: { ideal: 60, max: 60 },
				width: { ideal: 1280, max: 1920 },
				height: { ideal: 720, max: 1080 },
			},
			audio: true,
		});
	} catch {
		// Fallback to video-only if system has no audio capture device
		hostStream = await navigator.mediaDevices.getDisplayMedia({
			video: {
				frameRate: { ideal: 60, max: 60 },
				width: { ideal: 1280, max: 1920 },
				height: { ideal: 720, max: 1080 },
			},
			audio: false,
		});
	}
	return hostStream;
}

function closeHostPeer() {
	window.crystalApi.releaseAllRemoteKeys();
	if (hostDc) {
		try {
			hostDc.close();
		} catch {}
		hostDc = null;
	}
	if (hostPc) {
		try {
			hostPc.close();
		} catch {}
		hostPc = null;
	}
	hostPendingIce = [];
}

async function createHostOffer() {
	closeHostPeer();

	if (!hostStream || hostStream.getVideoTracks().every((t) => t.readyState === "ended")) {
		await captureGameStream();
	}

	hostPc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

	for (const track of hostStream.getTracks()) {
		if (track.kind === "video") {
			track.contentHint = "motion";
		}
		const sender = hostPc.addTrack(track, hostStream);
		if (track.kind === "video" && sender.getParameters) {
			try {
				const params = sender.getParameters();
				if (!params.encodings || params.encodings.length === 0) {
					params.encodings = [{}];
				}
				params.encodings[0].maxBitrate = 4_500_000;
				params.encodings[0].maxFramerate = 60;
				await sender.setParameters(params);
			} catch {}
		}
	}

	// Ordered & reliable DataChannel so keyUp is never dropped
	hostDc = hostPc.createDataChannel("controls", { ordered: true });

	hostDc.onopen = () => {
		setHostStatus("connected", "Friend connected");
		syncRoleToGuest();
		window.crystalApi.focusGame();
	};

	hostDc.onmessage = (ev) => {
		let msg;
		try {
			msg = JSON.parse(ev.data);
		} catch {
			return;
		}
		if (msg.t === "k" && msg.type && msg.keyCode) {
			window.crystalApi.sendRemoteKey(msg.type, msg.keyCode);
		} else if (msg.t === "releaseAll") {
			window.crystalApi.releaseAllRemoteKeys();
		} else if (msg.t === "ping") {
			if (hostDc?.readyState === "open") {
				hostDc.send(JSON.stringify({ t: "pong", ts: msg.ts }));
			}
		}
	};

	hostDc.onclose = () => {
		window.crystalApi.releaseAllRemoteKeys();
		if (hostRoomCode) {
			setHostStatus("waiting", "Waiting for friend...");
		}
	};

	hostPc.onicecandidate = (ev) => {
		if (ev.candidate && hostWs?.readyState === WebSocket.OPEN) {
			hostWs.send(JSON.stringify({ type: "ice", candidate: ev.candidate }));
		}
	};

	hostPc.onconnectionstatechange = () => {
		if (!hostPc) return;
		if (hostPc.connectionState === "connected") {
			setHostStatus("connected", "Friend connected");
		} else if (
			hostPc.connectionState === "disconnected" ||
			hostPc.connectionState === "failed"
		) {
			window.crystalApi.releaseAllRemoteKeys();
			setHostStatus("waiting", "Friend disconnected");
		}
	};

	const offer = await hostPc.createOffer();
	await hostPc.setLocalDescription(offer);
	if (hostWs?.readyState === WebSocket.OPEN) {
		hostWs.send(JSON.stringify({ type: "offer", sdp: hostPc.localDescription }));
		syncRoleToGuest();
	}
}

async function startHostRoom() {
	stopHostRoom();
	const code = generateRoomCode();
	hostRoomCode = code;
	els.roomCodeBadge.textContent = code;
	els.startRoomBtn.hidden = true;
	els.roomActiveGroup.hidden = false;
	setHostStatus("waiting", "Starting capture...");

	try {
		await captureGameStream();
	} catch (err) {
		setHostStatus("error", "Capture failed");
		console.error("Capture error:", err);
		return;
	}

	const wsUrl = `${toWsBase(config.serverUrl)}/api/ws?room=${encodeURIComponent(code)}&role=host`;
	setHostStatus("waiting", "Connecting server...");

	hostWs = new WebSocket(wsUrl);

	hostWs.onopen = () => {
		setHostStatus("waiting", "Waiting for friend...");
	};

	hostWs.onmessage = async (ev) => {
		let msg;
		try {
			msg = JSON.parse(ev.data);
		} catch {
			return;
		}
		if (msg.type === "welcome") {
			if (msg.peerPresent) {
				setHostStatus("waiting", "Friend joining...");
				await createHostOffer();
			}
		} else if (msg.type === "peer-joined") {
			setHostStatus("waiting", "Friend joining...");
			await createHostOffer();
		} else if (msg.type === "peer-left") {
			closeHostPeer();
			setHostStatus("waiting", "Waiting for friend...");
		} else if (msg.type === "answer" && msg.sdp && hostPc) {
			await hostPc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
			for (const c of hostPendingIce) {
				await hostPc.addIceCandidate(c).catch(() => {});
			}
			hostPendingIce = [];
		} else if (msg.type === "ice" && msg.candidate) {
			const ice = new RTCIceCandidate(msg.candidate);
			if (hostPc && hostPc.remoteDescription) {
				await hostPc.addIceCandidate(ice).catch(() => {});
			} else {
				hostPendingIce.push(ice);
			}
		}
	};

	hostWs.onerror = () => {
		setHostStatus("error", "Server unreachable");
	};

	hostWs.onclose = () => {
		if (hostRoomCode) {
			setHostStatus("error", "Server disconnected");
		}
	};
}

function stopHostRoom() {
	hostRoomCode = null;
	closeHostPeer();
	if (hostWs) {
		try {
			hostWs.close();
		} catch {}
		hostWs = null;
	}
	if (hostStream) {
		hostStream.getTracks().forEach((t) => t.stop());
		hostStream = null;
	}
	els.roomActiveGroup.hidden = true;
	els.startRoomBtn.hidden = false;
	setHostStatus("idle", "Offline");
}

// ---------- Guest Mode inside AppImage ----------

function setGuestCharacter(ch) {
	guestCharacter = ch === "fireboy" ? "fireboy" : "watergirl";
	els.guestRoleBadge.className =
		guestCharacter === "fireboy" ? "role-btn fire" : "role-btn water";
	els.guestRoleBadge.textContent =
		guestCharacter === "fireboy" ? "You: Fireboy" : "You: Watergirl";
}

function mapGuestKey(code) {
	const dirMap = {
		KeyW: "up",
		ArrowUp: "up",
		KeyS: "down",
		ArrowDown: "down",
		KeyA: "left",
		ArrowLeft: "left",
		KeyD: "right",
		ArrowRight: "right",
	};
	const waterMap = { up: "W", down: "S", left: "A", right: "D" };
	const fireMap = { up: "Up", down: "Down", left: "Left", right: "Right" };
	if (guestAutoRemap && dirMap[code]) {
		return guestCharacter === "fireboy"
			? fireMap[dirMap[code]]
			: waterMap[dirMap[code]];
	}
	const raw = {
		KeyW: "W",
		KeyA: "A",
		KeyS: "S",
		KeyD: "D",
		ArrowUp: "Up",
		ArrowDown: "Down",
		ArrowLeft: "Left",
		ArrowRight: "Right",
		Space: "Space",
		Enter: "Return",
		KeyP: "P",
		KeyR: "R",
	};
	return raw[code] || null;
}

function sendGuestControl(payload) {
	if (guestDc && guestDc.readyState === "open") {
		guestDc.send(JSON.stringify(payload));
	}
}

function releaseAllGuestKeys() {
	if (guestActiveKeys.size === 0) return;
	guestActiveKeys.clear();
	sendGuestControl({ t: "releaseAll" });
}

function stopGuestSession() {
	releaseAllGuestKeys();
	if (guestPingTimer) {
		clearInterval(guestPingTimer);
		guestPingTimer = null;
	}
	if (guestDc) {
		try {
			guestDc.close();
		} catch {}
		guestDc = null;
	}
	if (guestPc) {
		try {
			guestPc.close();
		} catch {}
		guestPc = null;
	}
	if (guestWs) {
		try {
			guestWs.close();
		} catch {}
		guestWs = null;
	}
	guestPendingIce = [];
	els.guestVideo.srcObject = null;
	els.guestVideoWrap.hidden = true;
	els.guestLobbyCard.hidden = false;
	els.guestLeaveBtn.hidden = true;
	els.guestPingBadge.textContent = "-- ms";
}

function setupGuestPeer() {
	if (guestPc) {
		try {
			guestPc.close();
		} catch {}
	}
	guestPendingIce = [];
	guestPc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

	guestPc.onicecandidate = (ev) => {
		if (ev.candidate && guestWs?.readyState === WebSocket.OPEN) {
			guestWs.send(JSON.stringify({ type: "ice", candidate: ev.candidate }));
		}
	};

	guestPc.ontrack = (ev) => {
		const [stream] = ev.streams;
		if (stream) {
			els.guestVideo.srcObject = stream;
		} else {
			if (!els.guestVideo.srcObject) {
				els.guestVideo.srcObject = new MediaStream();
			}
			els.guestVideo.srcObject.addTrack(ev.track);
		}
		els.guestOverlay.hidden = true;
		els.guestVideo.play().catch(() => {});
		els.guestVideoWrap.focus();
	};

	guestPc.ondatachannel = (ev) => {
		guestDc = ev.channel;
		guestDc.onopen = () => {
			if (guestPingTimer) clearInterval(guestPingTimer);
			guestPingTimer = setInterval(() => {
				sendGuestControl({ t: "ping", ts: performance.now() });
			}, 2000);
		};
		guestDc.onmessage = (msgEv) => {
			try {
				const msg = JSON.parse(msgEv.data);
				if (msg.t === "pong" && typeof msg.ts === "number") {
					els.guestPingBadge.textContent = `${Math.max(1, Math.round(performance.now() - msg.ts))} ms`;
				} else if (msg.t === "role-config" && msg.guestCharacter) {
					setGuestCharacter(msg.guestCharacter);
				}
			} catch {}
		};
		guestDc.onclose = releaseAllGuestKeys;
	};
}

function startGuestRoom(rawCode) {
	const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
	if (code.length < 3) {
		els.guestError.textContent = "Enter a valid room code.";
		els.guestError.hidden = false;
		return;
	}
	els.guestError.hidden = true;
	stopGuestSession();

	els.guestLobbyCard.hidden = true;
	els.guestVideoWrap.hidden = false;
	els.guestLeaveBtn.hidden = false;
	els.guestOverlay.hidden = false;
	els.guestOverlayText.textContent = `Connecting to room ${code}...`;

	const wsUrl = `${toWsBase(config.serverUrl)}/api/ws?room=${encodeURIComponent(code)}&role=guest`;
	guestWs = new WebSocket(wsUrl);

	guestWs.onmessage = async (ev) => {
		let msg;
		try {
			msg = JSON.parse(ev.data);
		} catch {
			return;
		}
		if (msg.type === "welcome") {
			els.guestOverlayText.textContent = msg.peerPresent
				? "Waiting for host video stream..."
				: `Room ${code} joined — waiting for host...`;
		} else if (msg.type === "peer-left") {
			releaseAllGuestKeys();
			els.guestOverlay.hidden = false;
			els.guestOverlayText.textContent = "Host disconnected.";
		} else if (msg.type === "role-config" && msg.guestCharacter) {
			setGuestCharacter(msg.guestCharacter);
		} else if (msg.type === "offer" && msg.sdp) {
			setupGuestPeer();
			await guestPc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
			for (const c of guestPendingIce) {
				await guestPc.addIceCandidate(c).catch(() => {});
			}
			guestPendingIce = [];
			const answer = await guestPc.createAnswer();
			await guestPc.setLocalDescription(answer);
			guestWs.send(
				JSON.stringify({ type: "answer", sdp: guestPc.localDescription }),
			);
		} else if (msg.type === "ice" && msg.candidate) {
			const ice = new RTCIceCandidate(msg.candidate);
			if (guestPc && guestPc.remoteDescription) {
				await guestPc.addIceCandidate(ice).catch(() => {});
			} else {
				guestPendingIce.push(ice);
			}
		}
	};

	guestWs.onerror = () => {
		els.guestOverlay.hidden = false;
		els.guestOverlayText.textContent = `Cannot connect to ${config.serverUrl}`;
	};
}

// Guest keyboard forwarding
window.addEventListener("keydown", (e) => {
	if (mode !== "guest" || els.guestVideoWrap.hidden) return;
	if (document.activeElement?.tagName === "INPUT") return;
	const mapped = mapGuestKey(e.code);
	if (!mapped) return;
	e.preventDefault();
	if (e.repeat || guestActiveKeys.has(mapped)) return;
	guestActiveKeys.add(mapped);
	sendGuestControl({ t: "k", type: "keyDown", keyCode: mapped });
});

window.addEventListener("keyup", (e) => {
	if (mode !== "guest" || els.guestVideoWrap.hidden) return;
	const mapped = mapGuestKey(e.code);
	if (!mapped) return;
	e.preventDefault();
	if (!guestActiveKeys.has(mapped)) return;
	guestActiveKeys.delete(mapped);
	sendGuestControl({ t: "k", type: "keyUp", keyCode: mapped });
});

window.addEventListener("blur", releaseAllGuestKeys);

// ---------- Mode & Settings ----------

async function switchMode(nextMode) {
	if (mode === nextMode) return;
	mode = nextMode;
	els.hostModeBtn.setAttribute("aria-pressed", String(mode === "host"));
	els.guestModeBtn.setAttribute("aria-pressed", String(mode === "guest"));
	els.hostControls.hidden = mode !== "host";
	els.guestControls.hidden = mode !== "guest";
	els.hostBackdrop.hidden = mode !== "host";
	els.guestStage.hidden = mode !== "guest";
	els.gameUrlField.hidden = mode !== "host";

	if (mode === "guest") {
		stopHostRoom();
	} else {
		stopGuestSession();
	}
	await window.crystalApi.setMode(mode);
}

async function toggleSettings() {
	settingsOpen = !settingsOpen;
	els.settingsBar.hidden = !settingsOpen;
	els.settingsBtn.setAttribute("aria-pressed", String(settingsOpen));
	els.guestSettingsBtn.setAttribute("aria-pressed", String(settingsOpen));
	await window.crystalApi.setSettingsOpen(settingsOpen);
}

// Event listeners
els.hostModeBtn.addEventListener("click", () => switchMode("host"));
els.guestModeBtn.addEventListener("click", () => switchMode("guest"));
els.settingsBtn.addEventListener("click", toggleSettings);
els.guestSettingsBtn.addEventListener("click", toggleSettings);

els.hostRoleBtn.addEventListener("click", async () => {
	config.hostCharacter =
		config.hostCharacter === "fireboy" ? "watergirl" : "fireboy";
	renderHostRoleButton();
	await window.crystalApi.saveConfig({ hostCharacter: config.hostCharacter });
	window.crystalApi.releaseAllRemoteKeys();
	syncRoleToGuest();
	window.crystalApi.focusGame();
});

els.startRoomBtn.addEventListener("click", startHostRoom);
els.stopRoomBtn.addEventListener("click", stopHostRoom);

els.copyLinkBtn.addEventListener("click", async () => {
	if (!hostRoomCode) return;
	const inviteUrl = `${config.serverUrl.replace(/\/+$/, "")}/?room=${hostRoomCode}`;
	await window.crystalApi.copyText(inviteUrl);
	const orig = els.copyLinkBtn.textContent;
	els.copyLinkBtn.textContent = "Copied!";
	setTimeout(() => {
		els.copyLinkBtn.textContent = orig;
	}, 1500);
	window.crystalApi.focusGame();
});

els.reloadGameBtn.addEventListener("click", () => {
	window.crystalApi.reloadGame();
});

els.saveSettingsBtn.addEventListener("click", async () => {
	const nextServer = els.serverUrlInput.value.trim().replace(/\/+$/, "");
	const nextGame = els.gameUrlInput.value.trim();
	const patch = {};
	if (nextServer) patch.serverUrl = nextServer;
	if (nextGame) patch.gameUrl = nextGame;
	const prevGameUrl = config.gameUrl;
	config = await window.crystalApi.saveConfig(patch);
	els.guestServerPreview.textContent = config.serverUrl;
	if (mode === "host" && nextGame && nextGame !== prevGameUrl) {
		await window.crystalApi.loadGameUrl(nextGame);
	}
	els.settingsFeedback.textContent = "Saved!";
	setTimeout(() => {
		els.settingsFeedback.textContent = "";
	}, 1800);
});

els.guestJoinForm.addEventListener("submit", (e) => {
	e.preventDefault();
	startGuestRoom(els.guestRoomInput.value);
});

els.guestRemapBtn.addEventListener("click", () => {
	releaseAllGuestKeys();
	guestAutoRemap = !guestAutoRemap;
	els.guestRemapBtn.setAttribute("aria-pressed", String(guestAutoRemap));
	els.guestRemapBtn.textContent = `Auto-Remap: ${guestAutoRemap ? "ON" : "OFF"}`;
});

els.guestMuteBtn.addEventListener("click", () => {
	const muted = !els.guestVideo.muted;
	els.guestVideo.muted = muted;
	els.guestMuteBtn.setAttribute("aria-pressed", String(muted));
	els.guestMuteBtn.textContent = muted ? "Audio: MUTED" : "Audio: ON";
});

els.guestLeaveBtn.addEventListener("click", stopGuestSession);

// Boot
async function init() {
	config = await window.crystalApi.getConfig();
	els.serverUrlInput.value = config.serverUrl;
	els.gameUrlInput.value = config.gameUrl;
	els.guestServerPreview.textContent = config.serverUrl;
	renderHostRoleButton();

	window.crystalApi.onGameStatus((status) => {
		if (status.state === "loading") {
			els.gameLoadText.textContent = "Loading Fireboy & Watergirl Crystal Temple...";
		} else if (status.state === "error") {
			els.gameLoadText.textContent = `Could not load game: ${status.message}`;
		}
	});
}

init();
