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

	// ---------- Brave-Style Ad & Tracker Shield (runs at document-start) ----------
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
	const MOD_VERSION = "3.5.0";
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
	});

	// =========================================================================
	// OUTER PAGE: Unslopped Graphite Top Bar + Cloudflare WebSocket Room
	// =========================================================================
	if (IS_OUTER) {
		const state = {
			role: null,
			roomCode: null,
			wsConnected: false,
			peerOnline: false,
			pingMs: null,
			minimized: false,
			updateTag: window.__CC_PENDING_UPDATE__ || null,
			updateBusy: false,
			chatOpen: false,
			unreadChat: 0,
		};

		let ws = null;
		let pingTimer = null;
		let reconnectTimer = null;
		let hud = null;

		function genCode() {
			const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
			const b = new Uint8Array(6);
			crypto.getRandomValues(b);
			let out = "";
			for (let i = 0; i < b.length; i++) out += chars[b[i] % chars.length];
			return out;
		}

		function sendNet(obj) {
			if (ws && ws.readyState === WebSocket.OPEN) {
				ws.send(JSON.stringify(obj));
			}
		}

		function toFrames(msg) {
			document.querySelectorAll("iframe").forEach((f) => {
				try {
					f.contentWindow?.postMessage({ __ff2_down: true, ...msg }, "*");
				} catch {}
			});
		}

		function disconnect() {
			clearTimeout(reconnectTimer);
			clearInterval(pingTimer);
			reconnectTimer = null;
			pingTimer = null;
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
			state.pingMs = null;
			state.chatOpen = false;
			state.unreadChat = 0;
			toFrames({ kind: "room-off" });
			updateHud();
			renderChatVisibility();
		}

		function connect(role, rawCode) {
			disconnect();
			const code = String(rawCode || "")
				.trim()
				.toUpperCase()
				.replace(/[^A-Z0-9-]/g, "");
			if (code.length < 3) return;
			state.role = role;
			state.roomCode = code;
			localStorage.setItem("ff2_last_room", code);
			updateHud();

			const wsBase = SERVER_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
			ws = new WebSocket(`${wsBase}/api/ws?room=FF2-${encodeURIComponent(code)}&role=${role}`);

			ws.onopen = () => {
				state.wsConnected = true;
				updateHud();
				pingTimer = setInterval(() => {
					sendNet({ type: "ping", ts: performance.now() });
				}, 2500);
			};

			ws.onmessage = (ev) => {
				let msg;
				try {
					msg = JSON.parse(ev.data);
				} catch {
					return;
				}
				if (msg.type === "pong" && typeof msg.ts === "number") {
					state.pingMs = Math.max(1, Math.round(performance.now() - msg.ts));
					updateHud();
				} else if (msg.type === "welcome") {
					state.peerOnline = Boolean(msg.peerPresent);
					updateHud();
				} else if (msg.type === "peer-joined") {
					state.peerOnline = true;
					updateHud();
				} else if (msg.type === "peer-left") {
					state.peerOnline = false;
					toFrames({ kind: "peer-left" });
					updateHud();
				} else if (msg.type === "chat" && typeof msg.text === "string") {
					appendChatMessage(msg.who || "Friend", msg.text, false);
				} else if (msg.type === "ping-mark" && typeof msg.nx === "number" && typeof msg.ny === "number") {
					toFrames({ kind: "ping-mark", nx: msg.nx, ny: msg.ny, who: msg.who || "Friend", pkind: msg.kind || "ping" });
				} else if (
					msg.type === "cursor" ||
					msg.type === "pdown" ||
					msg.type === "pup"
				) {
					toFrames({ kind: msg.type, nx: msg.nx, ny: msg.ny, b: msg.b });
				}
			};

			ws.onclose = () => {
				state.wsConnected = false;
				state.peerOnline = false;
				clearInterval(pingTimer);
				pingTimer = null;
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
					if (hud) hud.brandLabel.textContent = `Imported ${total} saves`;
					setTimeout(() => {
						const frame = document.getElementById("gameFrame");
						if (frame) frame.src = frame.src;
						setTimeout(() => updateHud(), 1200);
					}, 500);
				} else if (wasManual && hud) {
					hud.brandLabel.textContent = total > 0 ? `Imported ${total} saves` : "Up to date";
					setTimeout(() => updateHud(), 1800);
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
			if (d.kind === "cursor" || d.kind === "pdown" || d.kind === "pup") {
				sendNet({ type: d.kind, nx: d.nx, ny: d.ny, b: d.b });
			}
		});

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
				body > :not(main):not(#ff2-coop-hud),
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
				"position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;";
			const shadow = host.attachShadow({ mode: "open" });

			shadow.innerHTML = `
				<style>
					:host {
						--bg: #141415;
						--surface: #19191b;
						--raised: #232325;
						--hover: #2b2b2e;
						--hairline: rgba(237, 237, 237, 0.09);
						--hairline-strong: rgba(237, 237, 237, 0.16);
						--text: #ededed;
						--secondary: #a1a1a6;
						--muted: #85858b;
						--accent: #6b9e78;
						--ok: #4cc38a;
						--ease: cubic-bezier(0.22, 1, 0.36, 1);
						font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
					}
					* { box-sizing: border-box; }
					.bar {
						height: 40px;
						padding: 4px 8px;
						border-radius: 10px;
						background: var(--surface);
						border: 1px solid var(--hairline-strong);
						box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 8px 24px rgba(0,0,0,0.45);
						display: flex;
						align-items: center;
						gap: 6px;
						color: var(--text);
						font-size: 13px;
						user-select: none;
						white-space: nowrap;
					}
					.brand {
						display: inline-flex;
						align-items: center;
						gap: 6px;
						padding: 0 6px;
						height: 30px;
						border-radius: 6px;
						cursor: pointer;
						color: var(--text);
						font-weight: 500;
						transition: background-color 140ms var(--ease);
					}
					.brand:hover { background: var(--raised); }
					.ver-btn {
						height: 24px;
						padding: 0 7px;
						border-radius: 5px;
						border: 1px solid var(--hairline);
						background: var(--bg);
						color: var(--muted);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 11px;
						font-weight: 500;
						font-variant-numeric: tabular-nums;
					}
					.ver-btn:hover { color: var(--text); border-color: var(--hairline-strong); background: var(--raised); }
					.brand-dot {
						width: 8px;
						height: 8px;
						border-radius: 2px;
						background: var(--accent);
						flex-shrink: 0;
					}
					.sep { width: 1px; height: 18px; background: var(--hairline); margin: 0 2px; }
					button {
						appearance: none;
						height: 30px;
						padding: 0 10px;
						border-radius: 6px;
						border: 1px solid var(--hairline);
						background: var(--raised);
						color: var(--text);
						font: inherit;
						font-size: 12.5px;
						font-weight: 500;
						display: inline-flex;
						align-items: center;
						gap: 6px;
						cursor: pointer;
						transition: background-color 140ms var(--ease), border-color 140ms var(--ease), transform 110ms var(--ease);
					}
					button:hover { background: var(--hover); border-color: var(--hairline-strong); }
					button:active { transform: scale(0.98); }
					button.icon-only { padding: 0; width: 30px; justify-content: center; color: var(--secondary); }
					button.icon-only:hover { color: var(--text); }
					button.primary { background: var(--text); color: var(--bg); border-color: transparent; }
					button.primary:hover { background: #ffffff; }
					button.quiet { background: transparent; border-color: transparent; color: var(--secondary); }
					button.quiet:hover { background: var(--raised); color: var(--text); }
					button.update { background: var(--raised); border-color: rgba(107,158,120,0.45); color: var(--accent); }
					input {
						width: 86px;
						height: 30px;
						padding: 0 8px;
						border-radius: 6px;
						border: 1px solid var(--hairline);
						background: var(--bg);
						color: var(--text);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 12px;
						font-weight: 500;
						letter-spacing: 0.06em;
						text-transform: uppercase;
						outline: none;
					}
					input:focus { border-color: var(--hairline-strong); }
					.code {
						height: 30px;
						padding: 0 10px;
						border-radius: 6px;
						background: var(--bg);
						border: 1px solid var(--hairline);
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 12px;
						font-weight: 500;
						letter-spacing: 0.06em;
						color: var(--text);
						display: inline-flex;
						align-items: center;
						font-variant-numeric: tabular-nums;
					}
					.status {
						display: inline-flex;
						align-items: center;
						gap: 6px;
						padding: 0 6px;
						font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
						font-size: 12px;
						color: var(--muted);
						font-variant-numeric: tabular-nums;
					}
					.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
					.dot.ok { background: var(--ok); }
					.dot.wait { background: var(--accent); }
					.row { display: inline-flex; align-items: center; gap: 6px; }
					.chat-btn { position: relative; }
					.unread-dot {
						position: absolute;
						top: 4px;
						right: 4px;
						width: 6px;
						height: 6px;
						border-radius: 50%;
						background: var(--accent);
					}
					[hidden] { display: none !important; }
				</style>
				<div class="bar">
					<span class="brand" id="minToggle" title="Collapse or expand bar">
						<span class="brand-dot" aria-hidden="true"></span>
						<span id="brandLabel">Farm Frenzy 2</span>
					</span>
					<button type="button" class="ver-btn" id="checkUpdateBtn" title="Click to check for updates">v${MOD_VERSION}</button>

					<span class="row" id="fullWrap">
						<span class="sep"></span>
						<button type="button" class="icon-only" id="focusBtn" title="Center game">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="fsBtn" title="Fullscreen (F11)">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="reloadBtn" title="Reload">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="saveSyncBtn" title="Import save progress from your browser">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M4 17v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
						</button>
						<span class="sep"></span>

						<span class="row" id="idleGroup">
							<button type="button" class="primary" id="hostBtn">Host room</button>
							<input id="codeInput" placeholder="Code" maxlength="16" />
							<button type="button" id="joinBtn">Join</button>
						</span>

						<span class="row" id="activeGroup" hidden>
							<span class="code" id="codePill">------</span>
							<button type="button" class="primary" id="copyBtn">Copy</button>
							<button type="button" class="icon-only chat-btn" id="chatBtn" title="Chat (Enter) · Right-click farm to ping">
								<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
								<span class="unread-dot" id="unreadDot" hidden></span>
							</button>
							<span class="status">
								<span class="dot" id="dot"></span>
								<span id="statusText">Connecting</span>
							</span>
							<button type="button" class="quiet" id="leaveBtn">Leave</button>
						</span>

						<button type="button" class="update" id="updateBtn" hidden>Update</button>
					</span>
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
				brandLabel: shadow.getElementById("brandLabel"),
				fullWrap: shadow.getElementById("fullWrap"),
				idleGroup: shadow.getElementById("idleGroup"),
				activeGroup: shadow.getElementById("activeGroup"),
				codeInput,
				codePill: shadow.getElementById("codePill"),
				copyBtn: shadow.getElementById("copyBtn"),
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
					hud.updateBtn.click();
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

			hud.copyBtn.addEventListener("click", async () => {
				if (!state.roomCode) return;
				try {
					await navigator.clipboard.writeText(state.roomCode);
					hud.copyBtn.textContent = "Copied";
				} catch {
					prompt("Room code", state.roomCode);
				}
				setTimeout(() => {
					if (hud) hud.copyBtn.textContent = "Copy";
				}, 1200);
			});

			shadow.getElementById("leaveBtn").addEventListener("click", disconnect);
			hud.updateBtn.addEventListener("click", () => {
				if (state.updateBusy) return;
				state.updateBusy = true;
				hud.updateBtn.textContent = "Updating...";
				postIpc("apply-update");
				setTimeout(() => {
					if (!state.updateBusy || !hud) return;
					state.updateBusy = false;
					hud.updateBtn.textContent = "Reopen app";
				}, 9000);
			});

			updateHud();
		}

		function updateHud() {
			if (!hud) return;
			const active = Boolean(state.role);
			if (state.minimized) {
				hud.fullWrap.hidden = true;
				hud.brandLabel.textContent = active
					? `${state.roomCode}${state.pingMs ? ` · ${state.pingMs} ms` : ""}`
					: "Farm Frenzy 2";
				return;
			}
			hud.fullWrap.hidden = false;
			hud.brandLabel.textContent = "Farm Frenzy 2";
			hud.idleGroup.hidden = active;
			hud.activeGroup.hidden = !active;
			if (state.updateTag) {
				hud.updateBtn.hidden = false;
				if (!state.updateBusy) hud.updateBtn.textContent = `Update ${state.updateTag}`;
			} else {
				hud.updateBtn.hidden = true;
			}
			if (active) {
				hud.codePill.textContent = state.roomCode;
				if (state.peerOnline) {
					hud.dot.className = "dot ok";
					hud.statusText.textContent = state.pingMs ? `${state.pingMs} ms` : "Synced";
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
							<span class="phint">Hold right-click for ping wheel</span>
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
				if (!txt) { closeChat(); return; }
				const who = state.role === "host" ? "Host" : "Guest";
				appendChatMessage(who, txt, true);
				sendNet({ type: "chat", who, text: txt });
				closeChat();
			});
			for (const ev of ["keydown", "keyup", "keypress"]) {
				chatUi.input.addEventListener(ev, (e) => {
					e.stopPropagation();
					if (ev === "keydown" && e.key === "Escape") { e.preventDefault(); closeChat(); }
				});
			}
			window.addEventListener("keydown", (e) => {
				if (e.key === "Enter" && state.role && !state.chatOpen) {
					const ae = document.activeElement;
					if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) return;
					e.preventDefault();
					openChat(true);
				}
			});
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
					hud.brandLabel.textContent = outerCount > 0 ? `Imported ${outerCount} saves` : "Up to date";
					setTimeout(() => updateHud(), 1800);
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
		setTimeout(() => pollLiveOtaVersion(false), 4000);
		setInterval(() => pollLiveOtaVersion(false), 30000);

		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", mountHud, { once: true });
		} else {
			mountHud();
		}
		return;
	}

	// =========================================================================
	// INNER GAME IFRAME: Pure DOM 30 Hz Dual-Cursor + Pointer Co-op
	// =========================================================================

	const innerStyle = document.createElement("style");
	innerStyle.textContent = `
		html, body { background: #141415 !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; }
		ins.adsbygoogle, [id*="google_ads"], [id*="adContainer"], .ympb_target { display: none !important; }
	`;
	(document.head || document.documentElement).appendChild(innerStyle);

	let lastCursorAt = 0;
	let remoteGuard = false;
	let friendCursor = null;

	function ensureCursor() {
		if (friendCursor || !document.body) return friendCursor;
		const el = document.createElement("div");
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

	function normCoords(e) {
		const c = document.querySelector("canvas");
		if (!c) return null;
		const rect = c.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		const nx = (e.clientX - rect.left) / rect.width;
		const ny = (e.clientY - rect.top) / rect.height;
		if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
		return { nx: Math.round(nx * 1000) / 1000, ny: Math.round(ny * 1000) / 1000 };
	}

	window.addEventListener("pointermove", (e) => {
		if (remoteGuard) return;
		const now = performance.now();
		if (now - lastCursorAt < 33) return;
		const pt = normCoords(e);
		if (!pt) return;
		lastCursorAt = now;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "cursor", ...pt }, "*");
		} catch {}
	}, true);

	window.addEventListener("pointerdown", (e) => {
		if (remoteGuard || !e.isTrusted) return;
		const pt = normCoords(e);
		if (!pt) return;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "pdown", ...pt, b: e.button }, "*");
		} catch {}
	}, true);

	window.addEventListener("pointerup", (e) => {
		if (remoteGuard || !e.isTrusted) return;
		const pt = normCoords(e);
		if (!pt) return;
		try {
			window.top.postMessage({ __ff2_up: true, kind: "pup", ...pt, b: e.button }, "*");
		} catch {}
	}, true);

	const FF2_PINGS = {
		ping: { label: "Ping", color: "#6b9e78", svg: `<svg viewBox="0 0 32 32" fill="none"><circle cx="16" cy="16" r="7" stroke="currentColor" stroke-width="2.4"/><path d="M16 4v5M16 23v5M4 16h5M23 16h5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="16" cy="16" r="2.2" fill="currentColor"/></svg>` },
		danger: { label: "Danger", color: "#ef4444", angle: -90, svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M16 4.5 28 25.5H4L16 4.5Z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/><path d="M16 12v6.5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><circle cx="16" cy="22.3" r="1.6" fill="currentColor"/></svg>` },
		omw: { label: "On My Way", color: "#38bdf8", angle: -18, svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M6 16h18m0 0-6.5-6.5M24 16l-6.5 6.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 10.5 16.5 16 11 21.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/></svg>` },
		bait: { label: "Bait", color: "#facc15", angle: 54, svg: `<svg viewBox="0 0 32 32" fill="none"><circle cx="19" cy="6.5" r="2.7" stroke="currentColor" stroke-width="2.4"/><path d="M19 9.5v10.2c0 3.7-2.8 6.5-6.3 6.5-3.4 0-6.2-2.7-6.2-6.2 0-1.9.7-3.6 2-5.1l2.8 2.8" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 14.9 7.8 19.6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M19 11v7.8c0 2.5-1.8 4.6-4.2 5.1" stroke="#fef9c3" stroke-width="1.1" stroke-linecap="round" opacity="0.75"/></svg>` },
		assist: { label: "Assist Me", color: "#4ade80", angle: 126, svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M9 26V6" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M9 7h14l-3.2 4.8L23 16.5H9V7Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M6 26h7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>` },
		missing: { label: "Missing", color: "#f59e0b", angle: -162, svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M10.5 11.4C10.5 8.2 13 6 16.2 6c3.3 0 5.6 2 5.6 4.8 0 2.1-1.1 3.5-3.2 4.7-1.7 1-2.5 1.8-2.5 3.6v.9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="16.1" cy="24.5" r="2.1" fill="currentColor"/></svg>` },
	};
	const FF2_WKEYS = ["danger", "omw", "bait", "assist", "missing"];
	let ff2Wheel = null;

	function ensureFarmWheel() {
		if (ff2Wheel || !document.body) return ff2Wheel;
		const host = document.createElement("div");
		host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
		const sh = host.attachShadow({ mode: "open" });
		sh.innerHTML = `
			<style>
				* { box-sizing: border-box; font-family: system-ui,-apple-system,sans-serif; }
				.wheel { position:fixed; width:216px; height:216px; margin-left:-108px; margin-top:-108px; border-radius:50%; background:rgba(20,20,22,0.92); border:1px solid rgba(237,237,237,0.18); box-shadow:0 16px 40px rgba(0,0,0,0.65); }
				.wslice { position:absolute; width:56px; height:56px; margin-left:-28px; margin-top:-28px; border-radius:50%; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; color:var(--scolor); opacity:0.72; transform:scale(0.94); transition:transform 90ms,opacity 90ms; }
				.wslice svg { width:28px; height:28px; display:block; }
				.wslice span { font-size:9.5px; font-weight:600; color:#a1a1a6; white-space:nowrap; }
				.wslice.active { opacity:1; transform:scale(1.14); background:rgba(255,255,255,0.07); }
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
					return `<div class="wslice" data-kind="${k}" style="left:${Math.round(108 + Math.cos(r) * 72)}px;top:${Math.round(108 + Math.sin(r) * 72)}px;--scolor:${m.color}">${m.svg}<span>${m.label}</span></div>`;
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
		const meta = FF2_PINGS[pkind] || FF2_PINGS.ping;
		const color = pkind && pkind !== "ping" ? meta.color : "#6b9e78";
		const tagText = pkind && pkind !== "ping" ? `${who || "Ping"} · ${meta.label}` : String(who || "Ping");
		const wrap = document.createElement("div");
		wrap.style.cssText = `position:fixed;left:${x}px;top:${y}px;pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%);`;
		wrap.innerHTML = `
			<div style="position:absolute;left:-32px;top:-32px;width:64px;height:64px;border-radius:50%;border:2px solid ${color};transition:transform 950ms cubic-bezier(0.22,1,0.36,1),opacity 950ms cubic-bezier(0.22,1,0.36,1);transform:scale(0.35);opacity:0.95;" data-ring="1"></div>
			<div style="position:absolute;left:-19px;top:-19px;width:38px;height:38px;border-radius:50%;background:rgba(20,20,22,0.92);border:2px solid ${color};color:${color};display:flex;align-items:center;justify-content:center;box-shadow:0 6px 18px rgba(0,0,0,0.55);"><span style="width:22px;height:22px;display:block;">${meta.svg}</span></div>
			<span style="position:absolute;left:0;top:24px;transform:translateX(-50%);background:#19191b;color:#ededed;border:1px solid rgba(237,237,237,0.16);border-radius:5px;padding:2px 7px;font:500 11px system-ui,sans-serif;white-space:nowrap;">${tagText.replace(/</g, "&lt;")}</span>
		`;
		document.body.appendChild(wrap);
		requestAnimationFrame(() => {
			const r = wrap.querySelector("[data-ring]");
			if (r) { r.style.transform = "scale(1.5)"; r.style.opacity = "0"; }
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
	}, true);

	window.addEventListener("mousedown", (e) => {
		if (e.button !== 2 && !(e.button === 0 && e.shiftKey)) return;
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
	}, true);

	window.addEventListener("mousemove", (e) => {
		if (!ff2Wheel?.open) return;
		updateFarmWheel(e.clientX - ff2Wheel.ax, e.clientY - ff2Wheel.ay);
	}, true);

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
	}, true);

	try {
		window.top.postMessage({ __ff2_up: true, kind: "ready-for-saves" }, "*");
	} catch {}

	window.addEventListener("message", (ev) => {
		const d = ev.data;
		if (!d || !d.__ff2_down) return;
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
	});
})();
