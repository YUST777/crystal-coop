(() => {
	"use strict";

	const IS_OUTER =
		location.hostname.includes("puzzle-games.com") &&
		location.pathname.toLowerCase().includes("farm");
	const IS_GAME =
		location.hostname.includes("htmlgames.com") &&
		location.pathname.toLowerCase().includes("farmfrenzy2");

	if (!IS_OUTER && !IS_GAME) return;
	if (window.__FF2_COOP_V3__) return;
	window.__FF2_COOP_V3__ = true;

	const ac = new AbortController();
	const sig = { signal: ac.signal };
	const sigCap = { capture: true, signal: ac.signal };

	// ---------- Brave-Style Ad & Tracker Shield (install once) ----------
	const AD_HOST_RE =
		/(^|\.)(yollamedia\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|adservice\.google\.com|imasdk\.googleapis\.com|googletagmanager\.com|google-analytics\.com|adfreegames\.com|taboola\.com|outbrain\.com|criteo\.(com|net)|pubmatic\.com|rubiconproject\.com|openx\.net|adnxs\.com|casalemedia\.com|amazon-adsystem\.com|moatads\.com|2mdn\.net|adsafeprotected\.com|quantserve\.com|scorecardresearch\.com|hotjar\.com|clarity\.ms|adinplay\.com|adsterra\.com|propellerads\.com|popads\.net|mgid\.com|gamemonetize\.com|gamedistribution\.com|fundingchoicesmessages\.google\.com|consent\.cookiebot\.com|cmp\.quantcast\.com|privacy-mgmt\.com|smartadserver\.com|lijit\.com|sharethrough\.com|indexww\.com|33across\.com|yieldmo\.com|bidswitch\.net|id5-sync\.com|gumgum\.com|teads\.tv|prebid\.org|adform\.net|adroll\.com|revcontent\.com|ezoic\.net|playwire\.com|snigelweb\.com|freestar\.com|nitropay\.com|venatusmedia\.com)$/i;

	function isBlockedAdUrl(raw) {
		if (!raw || typeof raw !== "string") return false;
		try {
			const u = new URL(raw, location.href);
			return AD_HOST_RE.test(u.hostname);
		} catch {
			return /yollamedia|googlesyndication|doubleclick|adservice\.google|imasdk\.googleapis|adfreegames/i.test(raw);
		}
	}

	function installAdShield() {
		if (window.__FF2_SHIELD_INSTALLED__) return;
		window.__FF2_SHIELD_INSTALLED__ = true;
		try {
			Object.defineProperty(window, "YMPB", { value: undefined, writable: false, configurable: false });
		} catch {}
		try {
			window.open = () => null;
		} catch {}

		const origFetch = window.fetch;
		if (typeof origFetch === "function") {
			window.fetch = function (input, init) {
				const u = typeof input === "string" ? input : input?.url;
				if (isBlockedAdUrl(u)) return Promise.reject(new TypeError("Blocked by shield"));
				return origFetch.call(this, input, init);
			};
		}

		const origXhrOpen = XMLHttpRequest.prototype.open;
		XMLHttpRequest.prototype.open = function (method, url, ...rest) {
			if (isBlockedAdUrl(String(url || ""))) {
				this.__ccBlocked = true;
				return;
			}
			return origXhrOpen.call(this, method, url, ...rest);
		};
		const origXhrSend = XMLHttpRequest.prototype.send;
		XMLHttpRequest.prototype.send = function (...args) {
			if (this.__ccBlocked) return;
			return origXhrSend.apply(this, args);
		};

		const origSetAttr = Element.prototype.setAttribute;
		Element.prototype.setAttribute = function (name, val) {
			if ((name === "src" || name === "href") && isBlockedAdUrl(String(val || ""))) {
				if (this.tagName === "SCRIPT" || this.tagName === "IFRAME") return;
			}
			return origSetAttr.call(this, name, val);
		};

		const scrubNode = (node) => {
			if (!node || node.nodeType !== 1) return;
			const tag = node.tagName;
			if (tag === "SCRIPT" || tag === "IFRAME" || tag === "INS") {
				const src = node.getAttribute?.("src") || "";
				if (tag === "INS" || isBlockedAdUrl(src)) {
					node.remove();
					return;
				}
			}
			if (
				node.classList?.contains("ympb_target") ||
				node.classList?.contains("playAdFree") ||
				node.id === "adContainer"
			) {
				node.remove();
			}
		};

		const obs = new MutationObserver((muts) => {
			for (const m of muts) {
				for (const n of m.addedNodes) scrubNode(n);
			}
		});
		obs.observe(document.documentElement, { childList: true, subtree: true });
	}
	installAdShield();

	const SERVER_URL = "https://crystal-coop.yousefmsmsallah.workers.dev";
	const MOD_VERSION = "3.7.1";
	const APP_VERSION = window.__CC_APP_VERSION__ || MOD_VERSION;

	function postIpc(msg) {
		if (window.ipc && typeof window.ipc.postMessage === "function") {
			window.ipc.postMessage(msg);
			return true;
		}
		return false;
	}

	function toggleFullscreen() {
		if (postIpc("toggle-fullscreen")) return;
		if (document.fullscreenElement) {
			document.exitFullscreen().catch(() => {});
		} else {
			document.documentElement.requestFullscreen().catch(() => {});
		}
	}

	window.addEventListener("keydown", (e) => {
		if (e.key === "F11") {
			e.preventDefault();
			toggleFullscreen();
		}
	}, sig);

	// =========================================================================
	// OUTER PAGE: Unslopped Graphite Top Bar + Cloudflare WebSocket Room
	// =========================================================================
	if (IS_OUTER) {
		const state = {
			role: null,
			roomCode: null,
			wsConnected: false,
			peerOnline: false,
			p2p: false,
			pingMs: null,
			minimized: false,
			updateTag: window.__CC_PENDING_UPDATE__ || null,
			updateBusy: false,
			chatOpen: false,
			unreadChat: 0,
		};

		let ws = null;
		let pc = null;
		let dcFast = null;
		let dcRel = null;
		let rtcRetryTimer = null;
		let pendingIce = [];
		let pingTimer = null;
		let wsKeepaliveTimer = null;
		let reconnectTimer = null;
		let pollTimeout = null;
		let pollInterval = null;
		let emaPingMs = 0;
		let hud = null;
		const chatHistory = [];

		const RTC_CFG = {
			iceServers: [
				{ urls: "stun:stun.cloudflare.com:3478" },
				{ urls: "stun:stun.l.google.com:19302" },
				{ urls: "stun:stun1.l.google.com:19302" },
			],
			bundlePolicy: "max-bundle",
		};

		function isP2pOpen() {
			return Boolean(dcFast && dcFast.readyState === "open");
		}

		function genCode() {
			const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
			const b = new Uint8Array(6);
			crypto.getRandomValues(b);
			let out = "";
			for (let i = 0; i < b.length; i++) out += chars[b[i] % chars.length];
			return out;
		}

		function sendWs(obj) {
			if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
		}

		function sendFast(obj) {
			const raw = JSON.stringify(obj);
			if (dcFast && dcFast.readyState === "open") {
				try {
					if (dcFast.bufferedAmount < 65536) {
						dcFast.send(raw);
						return;
					}
				} catch {}
			}
			if (ws && ws.readyState === WebSocket.OPEN) ws.send(raw);
		}

		function sendNet(obj) {
			const raw = JSON.stringify(obj);
			if (dcRel && dcRel.readyState === "open") {
				try { dcRel.send(raw); return; } catch {}
			}
			if (ws && ws.readyState === WebSocket.OPEN) ws.send(raw);
		}

		function closeRtc() {
			clearTimeout(rtcRetryTimer);
			rtcRetryTimer = null;
			pendingIce = [];
			if (dcFast) { try { dcFast.onopen = dcFast.onclose = dcFast.onmessage = null; dcFast.close(); } catch {} dcFast = null; }
			if (dcRel) { try { dcRel.onopen = dcRel.onclose = dcRel.onmessage = null; dcRel.close(); } catch {} dcRel = null; }
			if (pc) { try { pc.onicecandidate = pc.ondatachannel = pc.oniceconnectionstatechange = null; pc.close(); } catch {} pc = null; }
			if (state.p2p) { state.p2p = false; updateHud(); }
		}

		function attachDc(ch, isFast) {
			if (isFast) dcFast = ch;
			else dcRel = ch;
			ch.onopen = () => {
				if (isP2pOpen() && !state.p2p) {
					state.p2p = true;
					sendFast({ type: "p2p-ping", ts: performance.now() });
					updateHud();
				}
			};
			ch.onclose = () => {
				if (isFast) dcFast = null;
				else dcRel = null;
				if (!isP2pOpen() && state.p2p) { state.p2p = false; updateHud(); }
			};
			ch.onmessage = (ev) => {
				if (typeof ev.data === "string") handlePeerMsg(ev.data);
			};
		}

		function createPeerConnection() {
			closeRtc();
			if (typeof RTCPeerConnection !== "function") return null;
			const conn = new RTCPeerConnection(RTC_CFG);
			pc = conn;
			conn.onicecandidate = (ev) => { if (ev.candidate) sendWs({ type: "rtc-ice", c: ev.candidate }); };
			conn.ondatachannel = (ev) => attachDc(ev.channel, ev.channel.label === "fast");
			conn.oniceconnectionstatechange = () => {
				if (pc !== conn) return;
				if (conn.iceConnectionState === "failed" || conn.iceConnectionState === "closed") {
					closeRtc();
					if (state.role === "host" && state.peerOnline) {
						rtcRetryTimer = setTimeout(() => {
							if (state.role === "host" && state.peerOnline && !pc) startRtcHost();
						}, 2500);
					}
				}
			};
			return conn;
		}

		async function startRtcHost() {
			if (state.role !== "host" || !state.peerOnline) return;
			const conn = createPeerConnection();
			if (!conn) return;
			try {
				attachDc(conn.createDataChannel("fast", { ordered: false, maxRetransmits: 0 }), true);
				attachDc(conn.createDataChannel("rel", { ordered: true }), false);
				const offer = await conn.createOffer();
				if (pc !== conn) return;
				await conn.setLocalDescription(offer);
				sendWs({ type: "rtc-offer", sdp: conn.localDescription });
			} catch { closeRtc(); }
		}

		async function handleRtcOffer(sdp) {
			if (state.role !== "guest") return;
			const conn = createPeerConnection();
			if (!conn) return;
			try {
				await conn.setRemoteDescription(new RTCSessionDescription(sdp));
				for (const c of pendingIce) { try { await conn.addIceCandidate(new RTCIceCandidate(c)); } catch {} }
				pendingIce = [];
				const answer = await conn.createAnswer();
				if (pc !== conn) return;
				await conn.setLocalDescription(answer);
				sendWs({ type: "rtc-answer", sdp: conn.localDescription });
			} catch { closeRtc(); }
		}

		async function handleRtcAnswer(sdp) {
			if (!pc || pc.signalingState !== "have-local-offer") return;
			try {
				await pc.setRemoteDescription(new RTCSessionDescription(sdp));
				for (const c of pendingIce) { try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch {} }
				pendingIce = [];
			} catch {}
		}

		async function handleRtcIce(c) {
			if (!c) return;
			if (!pc || !pc.remoteDescription) { if (pendingIce.length < 48) pendingIce.push(c); return; }
			try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch {}
		}

		function recordRtt(raw) {
			const clamped = Math.max(1, Math.min(2000, raw));
			emaPingMs = emaPingMs ? emaPingMs * 0.72 + clamped * 0.28 : clamped;
			const rounded = Math.round(emaPingMs);
			if (state.pingMs !== rounded) { state.pingMs = rounded; updateHud(); }
		}

		function toFrames(msg) {
			document.querySelectorAll("iframe").forEach((f) => {
				try {
					f.contentWindow?.postMessage({ __ff2_down: true, ...msg }, "*");
				} catch {}
			});
		}

		function handlePeerMsg(rawData) {
			let msg;
			try { msg = JSON.parse(rawData); } catch { return; }
			if (msg.type === "pong" && typeof msg.ts === "number") {
				if (!isP2pOpen()) recordRtt(performance.now() - msg.ts);
			} else if (msg.type === "p2p-ping" && typeof msg.ts === "number") {
				sendFast({ type: "p2p-pong", ts: msg.ts });
			} else if (msg.type === "p2p-pong" && typeof msg.ts === "number") {
				recordRtt(performance.now() - msg.ts);
			} else if (msg.type === "rtc-offer" && msg.sdp) {
				handleRtcOffer(msg.sdp);
			} else if (msg.type === "rtc-answer" && msg.sdp) {
				handleRtcAnswer(msg.sdp);
			} else if (msg.type === "rtc-ice" && msg.c) {
				handleRtcIce(msg.c);
			} else if (msg.type === "welcome") {
				state.peerOnline = Boolean(msg.peerPresent);
				if (state.role === "host" && state.peerOnline) startRtcHost();
				updateHud();
			} else if (msg.type === "peer-joined") {
				state.peerOnline = true;
				if (state.role === "host") startRtcHost();
				updateHud();
			} else if (msg.type === "peer-left") {
				state.peerOnline = false;
				closeRtc();
				toFrames({ kind: "peer-left" });
				updateHud();
			} else if (msg.type === "chat" && typeof msg.text === "string") {
				appendChatMessage(msg.who || "Friend", msg.text, false);
			} else if (msg.type === "ping-mark" && typeof msg.nx === "number" && typeof msg.ny === "number") {
				toFrames({ kind: "ping-mark", nx: msg.nx, ny: msg.ny, who: msg.who || "Friend", pkind: msg.kind || "ping" });
			} else if (msg.type === "cursor" || msg.type === "pdown" || msg.type === "pup") {
				toFrames({ kind: msg.type, nx: msg.nx, ny: msg.ny, b: msg.b });
			}
		}

		function disconnect() {
			clearTimeout(reconnectTimer);
			clearInterval(pingTimer);
			clearInterval(wsKeepaliveTimer);
			reconnectTimer = null;
			pingTimer = null;
			wsKeepaliveTimer = null;
			closeRtc();
			if (ws) {
				try {
					ws.onclose = null;
					ws.close();
				} catch {}
				ws = null;
			}
			state.role = null;
			state.roomCode = null;
			state.wsConnected = false;
			state.peerOnline = false;
			state.p2p = false;
			state.pingMs = null;
			emaPingMs = 0;
			state.chatOpen = false;
			state.unreadChat = 0;
			toFrames({ kind: "room-off" });
			updateHud();
			renderChatVisibility();
		}

		function connect(role, rawCode, opts) {
			const preserveChat = Boolean(opts && opts.preserveChat);
			const savedChatOpen = preserveChat ? state.chatOpen : false;
			disconnect();
			const code = String(rawCode || "")
				.trim()
				.toUpperCase()
				.replace(/[^A-Z0-9-]/g, "");
			if (code.length < 3) return;
			state.role = role;
			state.roomCode = code;
			if (preserveChat) {
				state.chatOpen = savedChatOpen;
				renderChatVisibility();
			}
			localStorage.setItem("ff2_last_room", code);
			updateHud();

			const wsBase = SERVER_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
			ws = new WebSocket(`${wsBase}/api/ws?room=FF2-${encodeURIComponent(code)}&role=${role}`);

			ws.onopen = () => {
				state.wsConnected = true;
				updateHud();
				sendWs({ type: "ping", ts: performance.now() });
				pingTimer = setInterval(() => {
					if (isP2pOpen()) sendFast({ type: "p2p-ping", ts: performance.now() });
					else sendWs({ type: "ping", ts: performance.now() });
				}, 1500);
				wsKeepaliveTimer = setInterval(() => {
					if (isP2pOpen()) sendWs({ type: "ping", ts: performance.now() });
				}, 12000);
			};

			ws.onmessage = (ev) => {
				if (typeof ev.data === "string") handlePeerMsg(ev.data);
			};

			ws.onclose = () => {
				state.wsConnected = false;
				state.peerOnline = false;
				clearInterval(pingTimer);
				clearInterval(wsKeepaliveTimer);
				pingTimer = null;
				wsKeepaliveTimer = null;
				closeRtc();
				updateHud();
				if (state.role && state.roomCode) {
					const r = state.role;
					const c = state.roomCode;
					reconnectTimer = setTimeout(() => {
						if (state.role === r && state.roomCode === c) connect(r, c);
					}, 2000);
				}
			};
		}

		let pendingSaves = null;

		function disposeOuter(preserveSession) {
			if (preserveSession) {
				window.__FF2_HOT_STATE__ = {
					role: state.role,
					roomCode: state.roomCode,
					minimized: state.minimized,
					chatOpen: state.chatOpen,
					chatHistory: chatHistory.slice(-60),
				};
			}
			ac.abort();
			clearTimeout(reconnectTimer);
			clearInterval(pingTimer);
			clearInterval(wsKeepaliveTimer);
			clearTimeout(pollTimeout);
			clearInterval(pollInterval);
			closeRtc();
			if (ws) {
				try {
					ws.onopen = null;
					ws.onmessage = null;
					ws.onclose = null;
					ws.close();
				} catch {}
				ws = null;
			}
			document.getElementById("ff2-coop-hud")?.remove();
			document.getElementById("ff2-coop-overlay")?.remove();
			hud = null;
			chatUi = null;
			window.__FF2_COOP_V3__ = false;
		}

		async function hotUpdateOta() {
			if (state.updateBusy) return;
			state.updateBusy = true;
			if (hud) hud.updateBtn.textContent = "Updating...";
			try {
				const res = await fetch(`${SERVER_URL}/mod/ff2.js?t=${Date.now()}`, { cache: "no-store" });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const code = await res.text();
				if (!code || code.length < 3000 || !code.includes("__FF2_COOP_V3__")) {
					throw new Error("Invalid OTA bundle");
				}
				const m = code.match(/const\s+MOD_VERSION\s*=\s*"([^"]+)"/);
				const fetchedVer = m ? m[1] : null;
				if (fetchedVer && isNewerVer(fetchedVer, MOD_VERSION)) {
					const bootFn = new Function(code);
					window.__CC_PENDING_UPDATE__ = null;
					toFrames({ kind: "hot-reload", code });
					disposeOuter(true);
					try {
						bootFn();
					} catch {
						location.reload();
					}
					return;
				}
				if (state.role) {
					state.updateBusy = false;
					if (hud) {
						hud.updateBtn.textContent = "Up to date";
						setTimeout(() => updateHud(), 1800);
					}
					return;
				}
				postIpc("apply-update");
				setTimeout(() => {
					if (!state.updateBusy || !hud) return;
					state.updateBusy = false;
					hud.updateBtn.textContent = "Reopen app";
				}, 9000);
			} catch {
				state.updateBusy = false;
				if (hud) hud.updateBtn.textContent = `Retry ${state.updateTag || ""}`.trim();
			}
		}

		window.addEventListener("message", (ev) => {
			const d = ev.data;
			if (!d || !d.__ff2_up) return;
			if (d.kind === "ready-for-saves" && pendingSaves) {
				toFrames({ kind: "import-saves", saves: pendingSaves.saves, overwrite: pendingSaves.overwrite });
				return;
			}
			if (d.kind === "saves-applied") {
				const btn = document.getElementById("ff2-coop-hud")?.shadowRoot?.getElementById("saveSyncBtn");
				if (btn) btn.style.opacity = "";
				const total = (d.count || 0) + (pendingSaves?.outerCount || 0);
				const wasManual = Boolean(pendingSaves?.overwrite);
				pendingSaves = null;
				if (d.count > 0) {
					if (hud) hud.checkUpdateBtn.textContent = `Imported ${total}`;
					setTimeout(() => {
						const frame = document.getElementById("gameFrame");
						if (frame) frame.src = frame.src;
						setTimeout(() => {
							if (hud) hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
							updateHud();
						}, 1200);
					}, 500);
				} else if (wasManual && hud) {
					hud.checkUpdateBtn.textContent = total > 0 ? `Imported ${total}` : "Up to date";
					setTimeout(() => {
						if (hud) hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
					}, 1800);
				}
				return;
			}
			if (!state.role) return;
			if (d.kind === "ping-mark" && typeof d.nx === "number" && typeof d.ny === "number") {
				const who = state.role === "host" ? "Host" : "Guest";
				sendNet({ type: "ping-mark", nx: d.nx, ny: d.ny, who, kind: d.pkind || "ping" });
				return;
			}
			if (!state.peerOnline) return;
			if (d.kind === "cursor") {
				sendFast({ type: "cursor", nx: d.nx, ny: d.ny });
			} else if (d.kind === "pdown" || d.kind === "pup") {
				sendNet({ type: d.kind, nx: d.nx, ny: d.ny, b: d.b });
			}
		}, sig);

		function applyTheaterStyle() {
			if (document.getElementById("ff2-theater-style")) return;
			const st = document.createElement("style");
			st.id = "ff2-theater-style";
			st.textContent = `
				html, body {
					background: #141415 !important;
					color: #ededed !important;
					margin: 0 !important;
					padding: 0 !important;
					width: 100vw !important;
					height: 100vh !important;
					overflow: hidden !important;
				}
				body > :not(main):not(#ff2-coop-hud):not(#ff2-coop-overlay),
				#wrap > :not(.game),
				.game > .intro,
				.game > .container > .container,
				[data-type="yad"],
				#zygomaticBar, header, nav, footer, aside, .navbar,
				.ympb_target, .playAdFree, .gameTabs,
				ins.adsbygoogle, [id*="google_ads"], [id*="adContainer"],
				iframe[src*="doubleclick"], iframe[src*="googlesyndication"],
				iframe[src*="yollamedia"], [class*="cookie"], [id*="cookie"],
				[class*="consent"], [id*="consent"] {
					display: none !important;
					visibility: hidden !important;
					pointer-events: none !important;
				}
				main, #wrap, .game, .game > .container {
					background: #141415 !important;
					margin: 0 !important;
					padding: 0 !important;
					border: 0 !important;
					box-shadow: none !important;
					max-width: none !important;
					width: 100vw !important;
					height: 100vh !important;
					overflow: hidden !important;
				}
				.embed-game {
					position: fixed !important;
					inset: 0 !important;
					width: 100vw !important;
					height: 100vh !important;
					max-width: none !important;
					max-height: none !important;
					aspect-ratio: auto !important;
					margin: 0 !important;
					padding: 0 !important;
					border-radius: 0 !important;
					background: #141415 !important;
					z-index: 1000 !important;
					display: flex !important;
					align-items: center !important;
					justify-content: center !important;
					overflow: hidden !important;
				}
				.embed-game::before { display: none !important; }
				.embed-game-item {
					width: 100vw !important;
					height: 100vh !important;
					background: #141415 !important;
					display: flex !important;
					align-items: center !important;
					justify-content: center !important;
				}
				.embed-game iframe#gameFrame,
				.embed-game iframe[src*="htmlgames"] {
					position: fixed !important;
					inset: 0 !important;
					width: 100vw !important;
					height: 100vh !important;
					max-width: 100vw !important;
					max-height: 100vh !important;
					border: 0 !important;
					margin: 0 !important;
					padding: 0 !important;
					display: block !important;
					background: #141415 !important;
				}
			`;
			(document.head || document.documentElement).appendChild(st);
		}
		applyTheaterStyle();

		function autoStartGame() {
			let tries = 0;
			const tick = () => {
				if (document.getElementById("gameFrame")) return;
				const btn = document.querySelector("a.startGame");
				if (btn) {
					btn.click();
				}
				if (++tries < 12) setTimeout(tick, 350);
			};
			if (document.readyState === "complete") {
				setTimeout(tick, 200);
			} else {
				window.addEventListener("load", () => setTimeout(tick, 200), { once: true });
			}
		}
		autoStartGame();

		function mountHud() {
			if (hud || !document.body) return;
			applyTheaterStyle();

			const host = document.createElement("div");
			host.id = "ff2-coop-hud";
			host.style.cssText =
				"position:fixed;top:8px;left:10px;right:10px;z-index:2147483647;pointer-events:none;";
			const shadow = host.attachShadow({ mode: "open" });

			shadow.innerHTML = `
				<style>
					:host {
						--bg: #141415;
						--surface: rgba(20, 20, 22, 0.86);
						--raised: rgba(38, 38, 42, 0.92);
						--hover: rgba(52, 52, 58, 0.96);
						--hairline: rgba(237, 237, 237, 0.11);
						--hairline-strong: rgba(237, 237, 237, 0.19);
						--text: #ededed;
						--secondary: #a1a1a6;
						--muted: #85858b;
						--accent: #6b9e78;
						--ok: #4cc38a;
						--danger: #f87171;
						--ease: cubic-bezier(0.22, 1, 0.36, 1);
						font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
					}
					* { box-sizing: border-box; }
					.hud-row { display: flex; align-items: center; justify-content: space-between; width: 100%; pointer-events: none; }
					.pill {
						pointer-events: auto;
						height: 32px;
						padding: 3px 6px;
						border-radius: 9px;
						background: var(--surface);
						backdrop-filter: blur(10px);
						-webkit-backdrop-filter: blur(10px);
						border: 1px solid var(--hairline);
						box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 16px rgba(0,0,0,0.42);
						display: inline-flex;
						align-items: center;
						gap: 3px;
						color: var(--text);
						font-size: 12px;
						user-select: none;
						white-space: nowrap;
						opacity: 0.84;
						transition: opacity 150ms var(--ease), border-color 150ms var(--ease);
					}
					.pill:hover, .pill:focus-within { opacity: 1; border-color: var(--hairline-strong); }
					.brand-btn {
						width: 24px;
						height: 24px;
						padding: 0;
						border: 0;
						border-radius: 6px;
						background: transparent;
						display: inline-flex;
						align-items: center;
						justify-content: center;
						cursor: pointer;
					}
					.brand-btn:hover { background: var(--raised); }
					.brand-dot { width: 8px; height: 8px; border-radius: 2px; background: var(--accent); flex-shrink: 0; }
					.ver-btn {
						height: 24px;
						padding: 0 6px;
						border-radius: 6px;
						border: 0;
						background: transparent;
						color: var(--muted);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 11px;
						font-weight: 500;
						font-variant-numeric: tabular-nums;
					}
					.ver-btn:hover { color: var(--text); background: var(--raised); }
					.sep { width: 1px; height: 14px; background: var(--hairline); margin: 0 3px; }
					button {
						appearance: none;
						height: 24px;
						padding: 0 8px;
						border-radius: 6px;
						border: 1px solid transparent;
						background: transparent;
						color: var(--secondary);
						font: inherit;
						font-size: 12px;
						font-weight: 500;
						display: inline-flex;
						align-items: center;
						gap: 5px;
						cursor: pointer;
						transition: background-color 130ms var(--ease), color 130ms var(--ease), border-color 130ms var(--ease), transform 100ms var(--ease);
					}
					button:hover { background: var(--raised); color: var(--text); }
					button:active { transform: scale(0.97); }
					button.icon-only { padding: 0; width: 26px; justify-content: center; color: var(--secondary); }
					button.icon-only:hover { color: var(--text); }
					button.leave-btn:hover { color: var(--danger); background: rgba(248,113,113,0.12); }
					button.primary { background: var(--text); color: var(--bg); border-color: transparent; padding: 0 9px; }
					button.primary:hover { background: #ffffff; color: var(--bg); }
					button.soft { background: var(--raised); border-color: var(--hairline); color: var(--text); }
					button.soft:hover { background: var(--hover); border-color: var(--hairline-strong); }
					button.code-btn {
						padding: 0 7px;
						background: rgba(14,14,16,0.7);
						border-color: var(--hairline);
						color: var(--text);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 11.5px;
						letter-spacing: 0.06em;
						font-variant-numeric: tabular-nums;
					}
					button.code-btn:hover { background: var(--raised); border-color: var(--hairline-strong); }
					button.code-btn svg { color: var(--muted); flex-shrink: 0; }
					button.update { background: rgba(107,158,120,0.16); border-color: rgba(107,158,120,0.45); color: var(--accent); padding: 0 8px; }
					button.update:hover { background: rgba(107,158,120,0.26); color: #8ec99d; }
					input {
						width: 72px;
						height: 24px;
						padding: 0 7px;
						border-radius: 6px;
						border: 1px solid var(--hairline);
						background: rgba(14,14,16,0.78);
						color: var(--text);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 11.5px;
						font-weight: 500;
						letter-spacing: 0.06em;
						text-transform: uppercase;
						outline: none;
					}
					input:focus { border-color: var(--hairline-strong); }
					.status {
						display: inline-flex;
						align-items: center;
						gap: 5px;
						padding: 0 5px 0 4px;
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 11.5px;
						color: var(--secondary);
						font-variant-numeric: tabular-nums;
					}
					.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); flex-shrink: 0; }
					.dot.ok { background: var(--ok); }
					.dot.wait { background: var(--accent); }
					.row { display: inline-flex; align-items: center; gap: 3px; }
					.chat-btn { position: relative; }
					.unread-dot { position: absolute; top: 3px; right: 3px; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
					.mini-note { padding: 0 4px; font-size: 11px; color: var(--secondary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
					[hidden] { display: none !important; }
				</style>
				<div class="hud-row">
					<div class="pill" id="leftPill">
						<button type="button" class="brand-btn" id="minToggle" title="Collapse or expand HUD">
							<span class="brand-dot" aria-hidden="true"></span>
						</button>
						<button type="button" class="ver-btn" id="checkUpdateBtn" title="Click to check for updates">v${MOD_VERSION}</button>
						<span class="mini-note" id="miniNote" hidden></span>
						<span class="row" id="leftTools">
							<span class="sep"></span>
							<button type="button" class="icon-only" id="focusBtn" title="Center game">
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.6"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
							</button>
							<button type="button" class="icon-only" id="fsBtn" title="Fullscreen (F11)">
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
							</button>
							<button type="button" class="icon-only" id="reloadBtn" title="Reload">
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
							</button>
							<button type="button" class="icon-only" id="saveSyncBtn" title="Import save progress from your browser">
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M4 17v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
							</button>
						</span>
					</div>

					<div class="pill" id="rightPill">
						<span class="row" id="idleGroup">
							<button type="button" class="primary" id="hostBtn">Host</button>
							<input id="codeInput" placeholder="Code" maxlength="16" />
							<button type="button" class="soft" id="joinBtn">Join</button>
						</span>

						<span class="row" id="activeGroup" hidden>
							<span class="status">
								<span class="dot" id="dot"></span>
								<span id="statusText">Connecting</span>
							</span>
							<button type="button" class="code-btn" id="codeBtn" title="Click to copy room code">
								<span id="codeText">------</span>
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
							</button>
							<button type="button" class="icon-only chat-btn" id="chatBtn" title="Chat (Enter) · Middle or Right-drag farm to ping">
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
								<span class="unread-dot" id="unreadDot" hidden></span>
							</button>
							<button type="button" class="icon-only leave-btn" id="leaveBtn" title="Leave room">
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M18 6 6 18M6 6l12 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
							</button>
						</span>

						<button type="button" class="update" id="updateBtn" hidden>Update</button>
					</div>
				</div>
			`;

			document.body.appendChild(host);
			const codeInput = shadow.getElementById("codeInput");
			const lastRoom = localStorage.getItem("ff2_last_room");
			if (lastRoom) codeInput.placeholder = lastRoom;
			for (const ev of ["keydown", "keyup", "keypress"]) {
				codeInput.addEventListener(ev, (e) => e.stopPropagation());
			}

			hud = {
				leftTools: shadow.getElementById("leftTools"),
				miniNote: shadow.getElementById("miniNote"),
				rightPill: shadow.getElementById("rightPill"),
				idleGroup: shadow.getElementById("idleGroup"),
				activeGroup: shadow.getElementById("activeGroup"),
				codeInput,
				codeBtn: shadow.getElementById("codeBtn"),
				codeText: shadow.getElementById("codeText"),
				dot: shadow.getElementById("dot"),
				statusText: shadow.getElementById("statusText"),
				updateBtn: shadow.getElementById("updateBtn"),
				checkUpdateBtn: shadow.getElementById("checkUpdateBtn"),
				chatBtn: shadow.getElementById("chatBtn"),
				unreadDot: shadow.getElementById("unreadDot"),
			};

			hud.chatBtn.addEventListener("click", () => {
				if (state.chatOpen) closeChat();
				else openChat(true);
			});

			mountChatLayer();

			hud.checkUpdateBtn.addEventListener("click", async () => {
				if (state.updateTag) {
					hotUpdateOta();
					return;
				}
				hud.checkUpdateBtn.textContent = "Checking...";
				postIpc("check-update");
				const found = await pollLiveOtaVersion(true);
				if (!found && !state.updateTag) {
					hud.checkUpdateBtn.textContent = "Latest";
					setTimeout(() => {
						if (hud) hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
					}, 1800);
				} else {
					hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
				}
			});

			shadow.getElementById("minToggle").addEventListener("click", () => {
				state.minimized = !state.minimized;
				updateHud();
			});
			shadow.getElementById("focusBtn").addEventListener("click", () => {
				document.querySelector(".embed-game")?.scrollIntoView({ behavior: "smooth", block: "center" });
			});
			shadow.getElementById("fsBtn").addEventListener("click", toggleFullscreen);
			shadow.getElementById("reloadBtn").addEventListener("click", () => location.reload());
			const saveSyncBtn = shadow.getElementById("saveSyncBtn");
			saveSyncBtn.addEventListener("click", () => {
				saveSyncBtn.style.opacity = "0.5";
				if (!postIpc("sync-browser-save")) {
					saveSyncBtn.style.opacity = "";
				}
			});
			shadow.getElementById("hostBtn").addEventListener("click", () => connect("host", genCode()));

			const doJoin = () => {
				const c = codeInput.value.trim() || codeInput.placeholder.trim();
				if (c && c.toLowerCase() !== "code" && c.length >= 3) connect("guest", c);
			};
			shadow.getElementById("joinBtn").addEventListener("click", doJoin);
			codeInput.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					doJoin();
				}
			});

			hud.codeBtn.addEventListener("click", async () => {
				if (!state.roomCode) return;
				try {
					await navigator.clipboard.writeText(state.roomCode);
					hud.codeText.textContent = "Copied";
				} catch {
					prompt("Room code", state.roomCode);
				}
				setTimeout(() => {
					if (hud && state.roomCode) hud.codeText.textContent = state.roomCode;
				}, 1100);
			});

			shadow.getElementById("leaveBtn").addEventListener("click", disconnect);
			hud.updateBtn.addEventListener("click", hotUpdateOta);

			const hot = window.__FF2_HOT_STATE__;
			if (hot) {
				window.__FF2_HOT_STATE__ = null;
				if (typeof hot.minimized === "boolean") state.minimized = hot.minimized;
				if (Array.isArray(hot.chatHistory)) {
					for (const item of hot.chatHistory) appendChatMessage(item.who, item.text, true);
				}
				if (hot.role && hot.roomCode) {
					state.chatOpen = Boolean(hot.chatOpen);
					connect(hot.role, hot.roomCode, { preserveChat: true });
				}
			}

			updateHud();
		}

		function updateHud() {
			if (!hud) return;
			const active = Boolean(state.role);
			if (state.minimized) {
				hud.leftTools.hidden = true;
				hud.rightPill.hidden = !state.updateTag;
				hud.idleGroup.hidden = true;
				hud.activeGroup.hidden = true;
				hud.miniNote.hidden = !active;
				if (active) hud.miniNote.textContent = `${state.roomCode}${state.pingMs ? ` · ${state.pingMs}ms` : ""}`;
			} else {
				hud.leftTools.hidden = false;
				hud.miniNote.hidden = true;
				hud.rightPill.hidden = false;
				hud.idleGroup.hidden = active;
				hud.activeGroup.hidden = !active;
			}
			if (state.updateTag) {
				hud.updateBtn.hidden = false;
				if (!state.updateBusy) hud.updateBtn.textContent = `Update ${state.updateTag}`;
			} else {
				hud.updateBtn.hidden = true;
			}
			if (active) {
				if (hud.codeText.textContent !== "Copied") hud.codeText.textContent = state.roomCode;
				if (hud.unreadDot) hud.unreadDot.hidden = state.unreadChat <= 0 || state.chatOpen;
				if (state.peerOnline) {
					hud.dot.className = "dot ok";
					const msTxt = state.pingMs ? `${state.pingMs}ms` : "Synced";
					hud.statusText.textContent = state.p2p ? `P2P ${msTxt}` : msTxt;
				} else if (state.wsConnected) {
					hud.dot.className = "dot wait";
					hud.statusText.textContent = state.role === "host" ? "Waiting" : "Joining";
				} else {
					hud.dot.className = "dot";
					hud.statusText.textContent = "Offline";
				}
			}
		}

		let chatUi = null;

		function renderChatVisibility() {
			if (!chatUi) return;
			chatUi.panel.hidden = !state.chatOpen || !state.role;
			if (hud?.unreadDot) hud.unreadDot.hidden = state.unreadChat <= 0 || state.chatOpen;
		}

		function openChat(focusInput) {
			if (!state.role || !chatUi) return;
			state.chatOpen = true;
			state.unreadChat = 0;
			renderChatVisibility();
			chatUi.toasts.innerHTML = "";
			if (focusInput) setTimeout(() => chatUi.input.focus(), 10);
		}

		function closeChat() {
			if (!chatUi) return;
			state.chatOpen = false;
			renderChatVisibility();
			chatUi.input.blur();
		}

		function appendChatMessage(who, text, isSelf) {
			const clean = String(text || "").trim().slice(0, 220);
			if (!clean || !chatUi) return;
			chatHistory.push({ who, text: clean });
			if (chatHistory.length > 60) chatHistory.shift();
			const color = isSelf ? "#6b9e78" : "#56a8e8";
			const row = document.createElement("div");
			row.className = "msg";
			const dot = document.createElement("span");
			dot.className = "mdot";
			dot.style.background = color;
			const name = document.createElement("span");
			name.className = "mwho";
			name.textContent = `${who}:`;
			const body = document.createElement("span");
			body.className = "mtxt";
			body.textContent = clean;
			row.append(dot, name, body);
			chatUi.list.appendChild(row);
			while (chatUi.list.children.length > 60) chatUi.list.firstChild.remove();
			chatUi.list.scrollTop = chatUi.list.scrollHeight;

			if (!isSelf && !state.chatOpen) {
				state.unreadChat++;
				renderChatVisibility();
				const toast = document.createElement("button");
				toast.type = "button";
				toast.className = "toast";
				const td = document.createElement("span");
				td.className = "mdot";
				td.style.background = color;
				const tw = document.createElement("span");
				tw.className = "mwho";
				tw.textContent = `${who}:`;
				const tt = document.createElement("span");
				tt.className = "mtxt";
				tt.textContent = clean;
				toast.append(td, tw, tt);
				toast.addEventListener("click", () => openChat(true));
				chatUi.toasts.appendChild(toast);
				while (chatUi.toasts.children.length > 3) chatUi.toasts.firstChild.remove();
				setTimeout(() => toast.remove(), 4600);
			}
		}

		function mountChatLayer() {
			if (chatUi || !document.body) return;
			const overlay = document.createElement("div");
			overlay.id = "ff2-coop-overlay";
			overlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
			const sh = overlay.attachShadow({ mode: "open" });
			sh.innerHTML = `
				<style>
					:host {
						--bg: #141415; --surface: #19191b; --raised: #232325;
						--hairline: rgba(237,237,237,0.09); --hairline-strong: rgba(237,237,237,0.16);
						--text: #ededed; --secondary: #a1a1a6; --muted: #85858b;
						font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
					}
					* { box-sizing: border-box; }
					.dock { position: fixed; left: 14px; bottom: 14px; width: 288px; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
					.toasts { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
					.toast { pointer-events: auto; appearance: none; max-width: 288px; padding: 7px 10px; border-radius: 8px; background: var(--surface); border: 1px solid var(--hairline-strong); box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), 0 8px 20px rgba(0,0,0,0.45); color: var(--text); font: inherit; font-size: 12.5px; display: inline-flex; align-items: baseline; gap: 6px; text-align: left; cursor: pointer; }
					.panel { pointer-events: auto; background: var(--surface); border: 1px solid var(--hairline-strong); border-radius: 10px; box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 12px 28px rgba(0,0,0,0.55); display: flex; flex-direction: column; overflow: hidden; }
					.phead { height: 32px; padding: 0 10px; border-bottom: 1px solid var(--hairline); display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--secondary); }
					.phint { font-size: 11px; color: var(--muted); }
					.pclose { appearance: none; border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 14px; padding: 2px 4px; border-radius: 4px; }
					.pclose:hover { background: var(--raised); color: var(--text); }
					.list { max-height: 156px; min-height: 64px; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
					.msg { font-size: 12.5px; line-height: 1.35; color: var(--text); display: flex; align-items: baseline; gap: 6px; word-break: break-word; }
					.mdot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; transform: translateY(-1px); }
					.mwho { font-weight: 500; color: var(--secondary); flex-shrink: 0; }
					.mtxt { color: var(--text); }
					.form { display: flex; gap: 6px; padding: 8px; border-top: 1px solid var(--hairline); background: var(--bg); }
					.form input { flex: 1; height: 30px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--hairline); background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; outline: none; }
					.form input:focus { border-color: var(--hairline-strong); }
					.form button { appearance: none; height: 30px; padding: 0 10px; border-radius: 6px; border: 0; background: var(--text); color: var(--bg); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }
					[hidden] { display: none !important; }
				</style>
				<div class="dock">
					<div class="toasts" id="toasts"></div>
					<div class="panel" id="panel" hidden>
						<div class="phead">
							<span>Chat</span>
							<span class="phint">Scroll or right-drag to ping</span>
							<button type="button" class="pclose" id="closeChat" title="Close (Esc)">×</button>
						</div>
						<div class="list" id="list"></div>
						<form class="form" id="chatForm">
							<input id="chatInput" placeholder="Message..." maxlength="220" autocomplete="off" />
							<button type="submit">Send</button>
						</form>
					</div>
				</div>
			`;
			document.body.appendChild(overlay);
			chatUi = {
				panel: sh.getElementById("panel"),
				list: sh.getElementById("list"),
				toasts: sh.getElementById("toasts"),
				input: sh.getElementById("chatInput"),
			};
			sh.getElementById("closeChat").addEventListener("click", closeChat);
			sh.getElementById("chatForm").addEventListener("submit", (e) => {
				e.preventDefault();
				const txt = chatUi.input.value.trim();
				chatUi.input.value = "";
				if (txt) {
					const who = state.role === "host" ? "Host" : "Guest";
					appendChatMessage(who, txt, true);
					sendNet({ type: "chat", who, text: txt });
				}
				chatUi.input.focus();
			});
			for (const ev of ["keydown", "keyup", "keypress"]) {
				chatUi.input.addEventListener(ev, (e) => {
					e.stopPropagation();
					if (ev === "keydown" && e.key === "Escape") { e.preventDefault(); closeChat(); }
				});
			}
			window.addEventListener("mousedown", (e) => {
				const path = e.composedPath ? e.composedPath() : [];
				const inUi = path.some((el) => el && (el.id === "ff2-coop-hud" || el.id === "ff2-coop-overlay"));
				if (!inUi && state.chatOpen) chatUi.input.blur();
			}, sigCap);
			window.addEventListener("keydown", (e) => {
				if (e.key === "Enter" && state.role) {
					const ae = document.activeElement;
					if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
					if (ae?.shadowRoot?.activeElement?.tagName === "INPUT") return;
					e.preventDefault();
					openChat(true);
				}
			}, sig);
		}

		window.__ccImportSaves = (savesByOrigin, overwrite) => {
			const btn = document.getElementById("ff2-coop-hud")?.shadowRoot?.getElementById("saveSyncBtn");
			let outerCount = 0;
			if (savesByOrigin && typeof savesByOrigin === "object") {
				for (const [orig, kv] of Object.entries(savesByOrigin)) {
					if (!kv || typeof kv !== "object") continue;
					if (!orig.toLowerCase().includes("puzzle-games.com")) continue;
					for (const [k, v] of Object.entries(kv)) {
						try {
							const existing = localStorage.getItem(k);
							if (overwrite ? existing !== v : existing === null) {
								localStorage.setItem(k, String(v));
								outerCount++;
							}
						} catch {}
					}
				}
			}
			pendingSaves = { saves: savesByOrigin || {}, overwrite: Boolean(overwrite), outerCount };
			const hasFrame = Boolean(document.getElementById("gameFrame"));
			if (hasFrame) {
				toFrames({ kind: "import-saves", saves: pendingSaves.saves, overwrite: pendingSaves.overwrite });
			} else if (overwrite) {
				if (btn) btn.style.opacity = "";
				if (hud) {
					hud.checkUpdateBtn.textContent = outerCount > 0 ? `Imported ${outerCount}` : "Up to date";
					setTimeout(() => {
						if (hud) hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
					}, 1800);
				}
			}
		};

		window.__ccSetUpdate = (tag, status) => {
			if (status === "error") {
				state.updateBusy = false;
				if (hud) hud.updateBtn.textContent = `Retry ${state.updateTag || ""}`.trim();
				return;
			}
			state.updateTag = tag || null;
			updateHud();
		};

		function isNewerVer(a, b) {
			const pa = String(a || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
			const pb = String(b || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
			for (let i = 0; i < 3; i++) {
				if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
			}
			return false;
		}

		async function pollLiveOtaVersion(manual) {
			let found = false;
			try {
				const res = await fetch(`${SERVER_URL}/api/health?t=${Date.now()}`, { cache: "no-store" });
				if (res.ok) {
					const data = await res.json();
					if (data?.version && isNewerVer(data.version, MOD_VERSION)) {
						state.updateTag = `v${String(data.version).replace(/^v/i, "")}`;
						found = true;
						updateHud();
					}
				}
			} catch {}
			if (manual && !found) {
				try {
					const res = await fetch(
						`https://api.github.com/repos/YUST777/crystal-coop/releases/latest?t=${Date.now()}`,
						{ cache: "no-store" },
					);
					if (res.ok) {
						const rel = await res.json();
						if (rel?.tag_name && isNewerVer(rel.tag_name, APP_VERSION)) {
							state.updateTag = rel.tag_name;
							found = true;
							updateHud();
						}
					}
				} catch {}
			}
			return found;
		}
		pollTimeout = setTimeout(() => pollLiveOtaVersion(false), 4000);
		pollInterval = setInterval(() => pollLiveOtaVersion(false), 30000);

		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", mountHud, { once: true, signal: ac.signal });
		} else {
			mountHud();
		}
		return;
	}

	// =========================================================================
	// INNER GAME IFRAME: Pure DOM 30 Hz Dual-Cursor + Pointer Co-op
	// =========================================================================

	if (!document.getElementById("ff2-inner-style")) {
		const innerStyle = document.createElement("style");
		innerStyle.id = "ff2-inner-style";
		innerStyle.textContent = `
			html, body { background: #141415 !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; }
			ins.adsbygoogle, [id*="google_ads"], [id*="adContainer"], .ympb_target { display: none !important; }
		`;
		(document.head || document.documentElement).appendChild(innerStyle);
	}

	let lastCursorAt = 0;
	let remoteGuard = false;
	let friendCursor = null;

	function ensureCursor() {
		if (friendCursor || !document.body) return friendCursor;
		const el = document.createElement("div");
		el.id = "ff2-friend-cursor";
		el.style.cssText =
			"position:fixed;top:0;left:0;width:22px;height:22px;pointer-events:none;z-index:2147483647;display:none;will-change:transform;transition:transform 45ms linear;";
		el.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 3L19 11L12 13L9 20L4 3Z" fill="#6b9e78" stroke="#141415" stroke-width="2" stroke-linejoin="round"/></svg><span style="position:absolute;left:16px;top:14px;background:#19191b;color:#ededed;border:1px solid rgba(237,237,237,0.16);border-radius:4px;padding:1px 5px;font:500 10px system-ui,sans-serif;white-space:nowrap;">Friend</span>`;
		document.body.appendChild(el);
		friendCursor = el;
		return el;
	}

	function ripple(x, y) {
		const r = document.createElement("div");
		r.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;border:1.5px solid #6b9e78;pointer-events:none;z-index:2147483646;transition:transform 240ms cubic-bezier(0.22,1,0.36,1),opacity 240ms cubic-bezier(0.22,1,0.36,1);transform:scale(0.4);opacity:0.95;`;
		document.body.appendChild(r);
		requestAnimationFrame(() => {
			r.style.transform = "scale(1.55)";
			r.style.opacity = "0";
		});
		setTimeout(() => r.remove(), 260);
	}

	let cachedCanvas = null;
	let cachedRect = null;
	let cachedRectAt = 0;
	window.addEventListener("resize", () => { cachedRect = null; }, sig);

	function getCanvasRect() {
		const now = performance.now();
		if (cachedCanvas && cachedCanvas.isConnected && cachedRect && now - cachedRectAt < 1500) {
			return cachedRect;
		}
		const c = document.querySelector("canvas");
		if (!c) return null;
		const rect = c.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		cachedCanvas = c;
		cachedRect = rect;
		cachedRectAt = now;
		return rect;
	}

	function normCoords(e) {
		const rect = getCanvasRect();
		if (!rect) return null;
		const nx = (e.clientX - rect.left) / rect.width;
		const ny = (e.clientY - rect.top) / rect.height;
		if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
		return { nx: Math.round(nx * 1000) / 1000, ny: Math.round(ny * 1000) / 1000 };
	}

	window.addEventListener("pointermove", (e) => {
		if (remoteGuard) return;
		const now = performance.now();
		if (now - lastCursorAt < 22) return;
		const pt = normCoords(e);
		if (!pt) return;
		lastCursorAt = now;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "cursor", ...pt }, "*");
		} catch {}
	}, sigCap);

	window.addEventListener("pointerdown", (e) => {
		if (remoteGuard || !e.isTrusted) return;
		const pt = normCoords(e);
		if (!pt) return;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "pdown", ...pt, b: e.button }, "*");
		} catch {}
	}, sigCap);

	window.addEventListener("pointerup", (e) => {
		if (remoteGuard || !e.isTrusted) return;
		const pt = normCoords(e);
		if (!pt) return;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "pup", ...pt, b: e.button }, "*");
		} catch {}
	}, sigCap);

	const FF2_PING_BASE = `${SERVER_URL}/pings`;
	const FF2_PINGS = {
		ping: { label: "Ping", color: "#38bdf8", file: "ping.png", sfx: "ping.ogg" },
		danger: { label: "Danger", color: "#ef4444", angle: -90, file: "danger.png", sfx: "danger.ogg" },
		omw: { label: "On My Way", color: "#38bdf8", angle: -18, file: "omw.png", sfx: "omw.ogg" },
		bait: { label: "Bait", color: "#facc15", angle: 54, file: "bait.png", sfx: "bait.ogg" },
		assist: { label: "Assist Me", color: "#4ade80", angle: 126, file: "assist.png", sfx: "assist.ogg" },
		missing: { label: "Missing", color: "#facc15", angle: -162, file: "missing.png", sfx: "missing.ogg" },
	};
	const FF2_WKEYS = ["danger", "omw", "bait", "assist", "missing"];
	const ff2PingUrl = (file) => `${FF2_PING_BASE}/${file}?v=${MOD_VERSION}`;
	const ff2Sfx = {};
	for (const k of Object.keys(FF2_PINGS)) {
		try { const im = new Image(); im.src = ff2PingUrl(FF2_PINGS[k].file); } catch {}
		try { const a = new Audio(ff2PingUrl(FF2_PINGS[k].sfx)); a.preload = "auto"; a.volume = 0.36; ff2Sfx[k] = a; } catch {}
	}
	let ff2Wheel = null;

	function ensureFarmWheel() {
		if (ff2Wheel || !document.body) return ff2Wheel;
		const host = document.createElement("div");
		host.id = "ff2-wheel-host";
		host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
		const sh = host.attachShadow({ mode: "open" });
		sh.innerHTML = `
			<style>
				* { box-sizing: border-box; font-family: system-ui,-apple-system,sans-serif; }
				.wheel { position:fixed; width:216px; height:216px; margin-left:-108px; margin-top:-108px; border-radius:50%; background:rgba(20,20,22,0.92); border:1px solid rgba(237,237,237,0.18); box-shadow:0 16px 40px rgba(0,0,0,0.65); }
				.wslice { position:absolute; width:62px; height:62px; margin-left:-31px; margin-top:-31px; border-radius:50%; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; color:var(--scolor); opacity:0.78; transform:scale(0.94); transition:transform 90ms,opacity 90ms; }
				.wslice img { width:34px; height:34px; object-fit:contain; display:block; filter:drop-shadow(0 2px 6px rgba(0,0,0,0.75)); }
				.wslice span { font-size:9.5px; font-weight:600; color:#a1a1a6; white-space:nowrap; }
				.wslice.active { opacity:1; transform:scale(1.16); background:rgba(255,255,255,0.09); }
				.wslice.active img { filter:drop-shadow(0 2px 8px rgba(0,0,0,0.85)) drop-shadow(0 0 8px var(--scolor)); }
				.wslice.active span { color:#ededed; }
				.wcenter { position:absolute; left:50%; top:50%; width:58px; height:58px; margin-left:-29px; margin-top:-29px; border-radius:50%; background:#19191b; border:1.5px solid rgba(237,237,237,0.2); display:flex; align-items:center; justify-content:center; text-align:center; font-size:10px; font-weight:600; color:#ededed; }
				[hidden] { display:none !important; }
			</style>
			<div class="wheel" id="wheel" hidden>
				<svg style="position:absolute;inset:0;width:216px;height:216px;" viewBox="0 0 216 216" fill="none">
					<line id="wline" x1="108" y1="108" x2="108" y2="108" stroke="#ededed" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
				</svg>
				${FF2_WKEYS.map((k) => {
					const m = FF2_PINGS[k];
					const r = (m.angle * Math.PI) / 180;
					return `<div class="wslice" data-kind="${k}" style="left:${Math.round(108 + Math.cos(r) * 72)}px;top:${Math.round(108 + Math.sin(r) * 72)}px;--scolor:${m.color}"><img src="${ff2PingUrl(m.file)}" alt="${m.label}" draggable="false" /><span>${m.label}</span></div>`;
				}).join("")}
				<div class="wcenter" id="wcenter">Ping</div>
			</div>
		`;
		document.body.appendChild(host);
		ff2Wheel = {
			el: sh.getElementById("wheel"),
			line: sh.getElementById("wline"),
			center: sh.getElementById("wcenter"),
			slices: Object.fromEntries(FF2_WKEYS.map((k) => [k, sh.querySelector(`.wslice[data-kind="${k}"]`)])),
			open: false,
			ax: 0, ay: 0, pt: null, selected: "ping",
		};
		return ff2Wheel;
	}

	function showFarmPing(x, y, who, pkind) {
		const k = FF2_PINGS[pkind] ? pkind : "ping";
		const meta = FF2_PINGS[k];
		const color = k !== "ping" ? meta.color : "#6b9e78";
		const wrap = document.createElement("div");
		wrap.style.cssText = `position:fixed;left:${x}px;top:${y}px;pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%);`;
		wrap.innerHTML = `
			<div style="position:absolute;left:-38px;top:-38px;width:76px;height:76px;border-radius:50%;border:2.5px solid ${color};transition:transform 950ms cubic-bezier(0.22,1,0.36,1),opacity 950ms cubic-bezier(0.22,1,0.36,1);transform:scale(0.35);opacity:0.95;" data-ring="1"></div>
			<div style="position:absolute;left:-24px;top:-24px;width:48px;height:48px;border-radius:50%;background:radial-gradient(circle,rgba(16,16,20,0.72) 0%,rgba(16,16,20,0.22) 65%,transparent 100%);display:flex;align-items:center;justify-content:center;"><img src="${ff2PingUrl(meta.file)}" alt="" draggable="false" style="width:42px;height:42px;object-fit:contain;display:block;filter:drop-shadow(0 3px 10px rgba(0,0,0,0.75)) drop-shadow(0 0 6px ${color});" /></div>
		`;
		document.body.appendChild(wrap);
		if (ff2Sfx[k]) { try { const n = ff2Sfx[k].cloneNode(); n.volume = 0.36; n.play().catch(() => {}); } catch {} }
		requestAnimationFrame(() => {
			const r = wrap.querySelector("[data-ring]");
			if (r) { r.style.transform = "scale(1.55)"; r.style.opacity = "0"; }
		});
		setTimeout(() => { wrap.style.transition = "opacity 350ms"; wrap.style.opacity = "0"; }, 2300);
		setTimeout(() => wrap.remove(), 2700);
	}

	function updateFarmWheel(dx, dy) {
		const w = ff2Wheel;
		if (!w) return;
		let sel = "ping";
		if (Math.hypot(dx, dy) >= 26) {
			const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
			let best = "danger", bestDiff = 999;
			for (const k of FF2_WKEYS) {
				let diff = Math.abs(deg - FF2_PINGS[k].angle);
				if (diff > 180) diff = 360 - diff;
				if (diff < bestDiff) { bestDiff = diff; best = k; }
			}
			sel = best;
		}
		w.selected = sel;
		const m = FF2_PINGS[sel];
		const dist = Math.min(62, Math.hypot(dx, dy));
		const ang = Math.atan2(dy, dx);
		w.line.setAttribute("x2", String(Math.round(108 + Math.cos(ang) * dist)));
		w.line.setAttribute("y2", String(Math.round(108 + Math.sin(ang) * dist)));
		w.line.setAttribute("stroke", m.color);
		w.center.textContent = m.label;
		w.center.style.borderColor = sel === "ping" ? "rgba(237,237,237,0.2)" : m.color;
		w.center.style.color = sel === "ping" ? "#ededed" : m.color;
		for (const k of FF2_WKEYS) w.slices[k].classList.toggle("active", k === sel);
	}

	window.addEventListener("contextmenu", (e) => {
		if (normCoords(e)) e.preventDefault();
	}, sigCap);

	window.addEventListener("auxclick", (e) => {
		if (e.button === 1 && normCoords(e)) e.preventDefault();
	}, sigCap);

	window.addEventListener("mousedown", (e) => {
		if (e.button !== 1 && e.button !== 2 && !(e.button === 0 && e.shiftKey)) return;
		const pt = normCoords(e);
		if (!pt) return;
		const w = ensureFarmWheel();
		if (!w) return;
		e.preventDefault();
		w.open = true;
		w.ax = Math.max(116, Math.min(window.innerWidth - 116, e.clientX));
		w.ay = Math.max(116, Math.min(window.innerHeight - 116, e.clientY));
		w.pt = pt;
		w.cx = e.clientX;
		w.cy = e.clientY;
		w.el.style.left = `${w.ax}px`;
		w.el.style.top = `${w.ay}px`;
		w.el.hidden = false;
		updateFarmWheel(0, 0);
	}, sigCap);

	window.addEventListener("mousemove", (e) => {
		if (!ff2Wheel?.open) return;
		updateFarmWheel(e.clientX - ff2Wheel.ax, e.clientY - ff2Wheel.ay);
	}, sigCap);

	window.addEventListener("mouseup", (e) => {
		if (!ff2Wheel?.open) return;
		e.preventDefault();
		const kind = ff2Wheel.selected || "ping";
		const pt = ff2Wheel.pt;
		const cx = ff2Wheel.cx, cy = ff2Wheel.cy;
		ff2Wheel.open = false;
		ff2Wheel.el.hidden = true;
		showFarmPing(cx, cy, "You", kind);
		try {
			window.top.postMessage({ __ff2_up: true, kind: "ping-mark", ...pt, pkind: kind }, "*");
		} catch {}
	}, sigCap);

	try {
		window.top.postMessage({ __ff2_up: true, kind: "ready-for-saves" }, "*");
	} catch {}

	window.addEventListener("message", (ev) => {
		const d = ev.data;
		if (!d || !d.__ff2_down) return;
		if (d.kind === "hot-reload" && typeof d.code === "string") {
			ac.abort();
			document.getElementById("ff2-wheel-host")?.remove();
			document.getElementById("ff2-friend-cursor")?.remove();
			window.__FF2_COOP_V3__ = false;
			try { new Function(d.code)(); } catch {}
			return;
		}
		if (d.kind === "ping-mark") {
			const c = document.querySelector("canvas");
			if (!c) return;
			const rect = c.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			showFarmPing(rect.left + d.nx * rect.width, rect.top + d.ny * rect.height, d.who || "Friend", d.pkind || "ping");
			return;
		}
		if (d.kind === "import-saves") {
			let count = 0;
			const saves = d.saves || {};
			for (const [orig, kv] of Object.entries(saves)) {
				if (!kv || typeof kv !== "object") continue;
				if (!orig.toLowerCase().includes("htmlgames.com")) continue;
				for (const [k, v] of Object.entries(kv)) {
					try {
						const existing = localStorage.getItem(k);
						if (d.overwrite ? existing !== v : existing === null) {
							localStorage.setItem(k, String(v));
							count++;
						}
					} catch {}
				}
			}
			try {
				window.top.postMessage({ __ff2_up: true, kind: "saves-applied", count }, "*");
			} catch {}
			return;
		}
		if (d.kind === "peer-left" || d.kind === "room-off") {
			if (friendCursor) friendCursor.style.display = "none";
			return;
		}
		const c = document.querySelector("canvas");
		if (!c) return;
		const rect = c.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const x = rect.left + d.nx * rect.width;
		const y = rect.top + d.ny * rect.height;

		const cur = ensureCursor();
		if (cur) {
			cur.style.display = "block";
			cur.style.transform = `translate3d(${x - 2}px, ${y - 2}px, 0)`;
		}

		remoteGuard = true;
		try {
			if (d.kind === "pdown") {
				ripple(x, y);
				const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: d.b || 0, buttons: 1 };
				c.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerId: 2, pointerType: "mouse" }));
				c.dispatchEvent(new MouseEvent("mousedown", opts));
			} else if (d.kind === "pup") {
				const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: d.b || 0, buttons: 0 };
				c.dispatchEvent(new PointerEvent("pointerup", { ...opts, pointerId: 2, pointerType: "mouse" }));
				c.dispatchEvent(new MouseEvent("mouseup", opts));
				c.dispatchEvent(new MouseEvent("click", opts));
			}
		} finally {
			remoteGuard = false;
		}
	}, sig);
})();
