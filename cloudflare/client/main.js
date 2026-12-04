const ICE_SERVERS = [
	{ urls: "stun:stun.cloudflare.com:3478" },
	{ urls: "stun:stun.l.google.com:19302" },
	{ urls: "stun:stun1.l.google.com:19302" },
];

const els = {
	connectionBadge: document.getElementById("connectionBadge"),
	roleBadge: document.getElementById("roleBadge"),
	pingBadge: document.getElementById("pingBadge"),
	remapBtn: document.getElementById("remapBtn"),
	muteBtn: document.getElementById("muteBtn"),
	fullscreenBtn: document.getElementById("fullscreenBtn"),
	leaveBtn: document.getElementById("leaveBtn"),
	lobbyCard: document.getElementById("lobbyCard"),
	joinForm: document.getElementById("joinForm"),
	roomInput: document.getElementById("roomInput"),
	formError: document.getElementById("formError"),
	playerShell: document.getElementById("playerShell"),
	videoFrame: document.getElementById("videoFrame"),
	remoteVideo: document.getElementById("remoteVideo"),
	videoOverlay: document.getElementById("videoOverlay"),
	overlayMessage: document.getElementById("overlayMessage"),
	unmutePromptBtn: document.getElementById("unmutePromptBtn"),
	focusHint: document.getElementById("focusHint"),
	touchPad: document.getElementById("touchPad"),
	statusLive: document.getElementById("statusLive"),
};

// Focusgroup roving-tabindex fallback per Modern Web Guidance
function initToolbarFallback() {
	if ("focusGroup" in HTMLElement.prototype) return;
	const bar = document.querySelector('[role="toolbar"]');
	if (!bar) return;
	const items = Array.from(bar.querySelectorAll("button"));
	items.forEach((b, i) => {
		b.tabIndex = i === 0 ? 0 : -1;
	});
	bar.addEventListener("focusin", ({ target }) => {
		if (items.includes(target)) {
			items.forEach((b) => {
				b.tabIndex = b === target ? 0 : -1;
			});
		}
	});
	bar.addEventListener("keydown", (e) => {
		const visible = items.filter((b) => !b.hidden);
		const idx = visible.indexOf(document.activeElement);
		if (idx === -1) return;
		if (e.key === "ArrowRight") {
			e.preventDefault();
			visible[(idx + 1) % visible.length]?.focus();
		} else if (e.key === "ArrowLeft") {
			e.preventDefault();
			visible[(idx - 1 + visible.length) % visible.length]?.focus();
		} else if (e.key === "Home") {
			e.preventDefault();
			visible[0]?.focus();
		} else if (e.key === "End") {
			e.preventDefault();
			visible[visible.length - 1]?.focus();
		}
	});
}
initToolbarFallback();

let ws = null;
let pc = null;
let dc = null;
let pingTimer = null;
let autoRemap = true;
let guestCharacter = "watergirl"; // synced from host: "watergirl" | "fireboy"
let activeKeys = new Set();
let pendingIce = [];

function announce(msg) {
	els.statusLive.textContent = msg;
}

function setConnectionState(state, label) {
	els.connectionBadge.dataset.state = state;
	els.connectionBadge.textContent = label;
}

function setCharacter(character) {
	guestCharacter = character === "fireboy" ? "fireboy" : "watergirl";
	els.roleBadge.dataset.role = guestCharacter;
	els.roleBadge.textContent =
		guestCharacter === "fireboy" ? "You: Fireboy" : "You: Watergirl";
}

function mapKeyForCharacter(code) {
	// Direction abstraction so either WASD or Arrow keys work seamlessly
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

	if (autoRemap && dirMap[code]) {
		const dir = dirMap[code];
		return guestCharacter === "fireboy" ? fireMap[dir] : waterMap[dir];
	}

	// Raw pass-through for standard game keys
	const rawMap = {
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
	return rawMap[code] || null;
}

function sendControl(payload) {
	if (dc && dc.readyState === "open") {
		dc.send(JSON.stringify(payload));
	}
}

function pressMappedKey(keyCode) {
	if (!keyCode || activeKeys.has(keyCode)) return;
	activeKeys.add(keyCode);
	sendControl({ t: "k", type: "keyDown", keyCode });
}

function releaseMappedKey(keyCode) {
	if (!keyCode || !activeKeys.has(keyCode)) return;
	activeKeys.delete(keyCode);
	sendControl({ t: "k", type: "keyUp", keyCode });
}

function releaseAllKeys() {
	if (activeKeys.size === 0) return;
	activeKeys.clear();
	sendControl({ t: "releaseAll" });
}

function cleanupSession() {
	releaseAllKeys();
	if (pingTimer) {
		clearInterval(pingTimer);
		pingTimer = null;
	}
	if (dc) {
		try {
			dc.close();
		} catch {}
		dc = null;
	}
	if (pc) {
		try {
			pc.close();
		} catch {}
		pc = null;
	}
	if (ws) {
		try {
			ws.close();
		} catch {}
		ws = null;
	}
	pendingIce = [];
	els.remoteVideo.srcObject = null;
	els.pingBadge.textContent = "-- ms";
}

function leaveRoom() {
	cleanupSession();
	els.playerShell.hidden = true;
	els.leaveBtn.hidden = true;
	els.lobbyCard.hidden = false;
	setConnectionState("idle", "Not connected");
	announce("Left room");
}

function setupPeerConnection() {
	if (pc) {
		try {
			pc.close();
		} catch {}
	}
	pendingIce = [];
	pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

	pc.onicecandidate = (ev) => {
		if (ev.candidate && ws?.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify({ type: "ice", candidate: ev.candidate }));
		}
	};

	pc.ontrack = (ev) => {
		const [stream] = ev.streams;
		if (stream) {
			els.remoteVideo.srcObject = stream;
		} else {
			if (!els.remoteVideo.srcObject) {
				els.remoteVideo.srcObject = new MediaStream();
			}
			els.remoteVideo.srcObject.addTrack(ev.track);
		}
		els.videoOverlay.hidden = true;
		els.remoteVideo
			.play()
			.then(() => {
				els.unmutePromptBtn.hidden = true;
				els.videoFrame.focus();
			})
			.catch(() => {
				// Autoplay blocked with sound: try muted and show 1-click unmute button
				els.remoteVideo.muted = true;
				els.remoteVideo.play().catch(() => {});
				els.overlayMessage.textContent = "Stream ready — click below to enable audio and controls";
				els.unmutePromptBtn.hidden = false;
				els.videoOverlay.hidden = false;
			});
	};

	pc.ondatachannel = (ev) => {
		dc = ev.channel;
		dc.onopen = () => {
			setConnectionState("connected", "Connected");
			announce("Connected to host game");
			if (pingTimer) clearInterval(pingTimer);
			pingTimer = setInterval(() => {
				sendControl({ t: "ping", ts: performance.now() });
			}, 2000);
		};
		dc.onmessage = (msgEv) => {
			try {
				const msg = JSON.parse(msgEv.data);
				if (msg.t === "pong" && typeof msg.ts === "number") {
					const rtt = Math.max(1, Math.round(performance.now() - msg.ts));
					els.pingBadge.textContent = `${rtt} ms`;
				} else if (msg.t === "role-config" && msg.guestCharacter) {
					setCharacter(msg.guestCharacter);
				}
			} catch {}
		};
		dc.onclose = () => {
			releaseAllKeys();
			setConnectionState("connecting", "Reconnecting...");
		};
	};

	pc.onconnectionstatechange = () => {
		if (!pc) return;
		if (pc.connectionState === "connected") {
			setConnectionState("connected", "Connected");
		} else if (
			pc.connectionState === "disconnected" ||
			pc.connectionState === "failed"
		) {
			releaseAllKeys();
			setConnectionState("error", "Disconnected");
			els.overlayMessage.textContent =
				"Connection lost. Waiting for host to reconnect...";
			els.videoOverlay.hidden = false;
		}
	};
}

function joinRoom(rawCode) {
	const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
	if (code.length < 3) {
		els.formError.textContent = "Enter a valid room code (at least 3 characters).";
		els.formError.hidden = false;
		return;
	}
	els.formError.hidden = true;
	cleanupSession();

	// Update URL for easy reload/share
	const nextUrl = new URL(window.location.href);
	nextUrl.searchParams.set("room", code);
	window.history.replaceState({}, "", nextUrl);

	els.lobbyCard.hidden = true;
	els.playerShell.hidden = false;
	els.leaveBtn.hidden = false;
	els.videoOverlay.hidden = false;
	els.unmutePromptBtn.hidden = true;
	els.overlayMessage.textContent = `Joining room ${code}...`;
	setConnectionState("connecting", `Room ${code}`);

	const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
	const wsUrl = `${wsProto}//${window.location.host}/api/ws?room=${encodeURIComponent(code)}&role=guest`;

	ws = new WebSocket(wsUrl);

	ws.onopen = () => {
		els.overlayMessage.textContent = `In room ${code} — waiting for host stream...`;
	};

	ws.onmessage = async (ev) => {
		let msg;
		try {
			msg = JSON.parse(ev.data);
		} catch {
			return;
		}

		if (msg.type === "welcome") {
			if (!msg.peerPresent) {
				els.overlayMessage.textContent = `Room ${code} ready — waiting for host to start...`;
			}
		} else if (msg.type === "peer-joined") {
			els.overlayMessage.textContent = "Host connected — negotiating video stream...";
		} else if (msg.type === "peer-left") {
			releaseAllKeys();
			els.overlayMessage.textContent = "Host disconnected — waiting for host...";
			els.videoOverlay.hidden = false;
			setConnectionState("connecting", "Waiting for host");
		} else if (msg.type === "role-config" && msg.guestCharacter) {
			setCharacter(msg.guestCharacter);
		} else if (msg.type === "offer" && msg.sdp) {
			try {
				setupPeerConnection();
				await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
				for (const c of pendingIce) {
					await pc.addIceCandidate(c).catch(() => {});
				}
				pendingIce = [];
				const answer = await pc.createAnswer();
				await pc.setLocalDescription(answer);
				ws.send(JSON.stringify({ type: "answer", sdp: pc.localDescription }));
			} catch (err) {
				els.overlayMessage.textContent = `WebRTC error: ${err.message}`;
			}
		} else if (msg.type === "ice" && msg.candidate) {
			const ice = new RTCIceCandidate(msg.candidate);
			if (pc && pc.remoteDescription) {
				await pc.addIceCandidate(ice).catch(() => {});
			} else {
				pendingIce.push(ice);
			}
		}
	};

	ws.onerror = () => {
		setConnectionState("error", "Signaling error");
		els.overlayMessage.textContent = "Could not connect to signaling server.";
		els.videoOverlay.hidden = false;
	};

	ws.onclose = () => {
		if (!els.playerShell.hidden) {
			setConnectionState("error", "Disconnected");
		}
	};
}

// Keyboard capture when stream is visible
window.addEventListener("keydown", (e) => {
	if (els.playerShell.hidden) return;
	const tag = document.activeElement?.tagName;
	if (tag === "INPUT" || tag === "TEXTAREA") return;

	const mapped = mapKeyForCharacter(e.code);
	if (!mapped) return;

	e.preventDefault();
	if (e.repeat) return;
	pressMappedKey(mapped);
});

window.addEventListener("keyup", (e) => {
	if (els.playerShell.hidden) return;
	const mapped = mapKeyForCharacter(e.code);
	if (!mapped) return;
	e.preventDefault();
	releaseMappedKey(mapped);
});

window.addEventListener("blur", releaseAllKeys);
document.addEventListener("visibilitychange", () => {
	if (document.hidden) releaseAllKeys();
});

// Touch controls
els.touchPad.querySelectorAll(".touch-key").forEach((btn) => {
	const dir = btn.dataset.dir;
	const getKey = () => {
		const map =
			guestCharacter === "fireboy"
				? { left: "Left", right: "Right", up: "Up" }
				: { left: "A", right: "D", up: "W" };
		return map[dir];
	};
	btn.addEventListener("pointerdown", (e) => {
		e.preventDefault();
		btn.setPointerCapture(e.pointerId);
		pressMappedKey(getKey());
	});
	const end = (e) => {
		e.preventDefault();
		releaseMappedKey(getKey());
	};
	btn.addEventListener("pointerup", end);
	btn.addEventListener("pointercancel", end);
});

// UI buttons
els.joinForm.addEventListener("submit", (e) => {
	e.preventDefault();
	joinRoom(els.roomInput.value);
});

els.unmutePromptBtn.addEventListener("click", () => {
	els.remoteVideo.muted = false;
	els.remoteVideo.play().catch(() => {});
	els.videoOverlay.hidden = true;
	els.muteBtn.setAttribute("aria-pressed", "false");
	els.muteBtn.textContent = "Audio: ON";
	els.videoFrame.focus();
});

els.remapBtn.addEventListener("click", () => {
	releaseAllKeys();
	autoRemap = !autoRemap;
	els.remapBtn.setAttribute("aria-pressed", String(autoRemap));
	els.remapBtn.textContent = `Auto-Remap: ${autoRemap ? "ON" : "OFF"}`;
	announce(`Auto-remap ${autoRemap ? "enabled" : "disabled"}`);
});

els.muteBtn.addEventListener("click", () => {
	const muted = !els.remoteVideo.muted;
	els.remoteVideo.muted = muted;
	els.muteBtn.setAttribute("aria-pressed", String(muted));
	els.muteBtn.textContent = muted ? "Audio: MUTED" : "Audio: ON";
});

els.fullscreenBtn.addEventListener("click", () => {
	if (document.fullscreenElement) {
		document.exitFullscreen().catch(() => {});
	} else {
		els.videoFrame.requestFullscreen().catch(() => {});
	}
});

els.leaveBtn.addEventListener("click", leaveRoom);

// Pre-fill room from query string (?room=XXXX)
const urlRoom = new URLSearchParams(window.location.search).get("room");
if (urlRoom) {
	els.roomInput.value = urlRoom.toUpperCase();
}
