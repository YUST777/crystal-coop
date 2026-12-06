(() => {
	"use strict";

	const IS_FW_FRAME =
		location.hostname.includes("friv.com") &&
		location.pathname.includes("index-x.html");
	const IS_FF2_OUTER =
		location.hostname.includes("puzzle-games.com") &&
		location.pathname.toLowerCase().includes("farm");
	const IS_FF2_GAME =
		location.hostname.includes("htmlgames.com") &&
		location.pathname.toLowerCase().includes("farmfrenzy2");

	if (!IS_FW_FRAME && !IS_FF2_OUTER && !IS_FF2_GAME) return;
	if (window.__CRYSTAL_COOP_LOADED__) return;
	window.__CRYSTAL_COOP_LOADED__ = true;

	const DEFAULT_SERVER = "https://crystal-coop.yousefmsmsallah.workers.dev";
	const FRIV_GAME_URL =
		"https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html";

	const isNative = Boolean(window.__CRYSTAL_COOP_NATIVE__);

	function toggleFullscreen() {
		if (window.ipc && typeof window.ipc.postMessage === "function") {
			window.ipc.postMessage("toggle-fullscreen");
			return;
		}
		if (document.fullscreenElement) {
			document.exitFullscreen().catch(() => {});
		} else {
			document.documentElement.requestFullscreen().catch(() => {});
		}
	}

	function switchGame(target) {
		if (window.ipc && typeof window.ipc.postMessage === "function") {
			window.ipc.postMessage(target === "ff2" ? "nav:ff2" : "nav:fw");
		} else {
			window.top.location.href =
				target === "ff2"
					? "https://puzzle-games.com/game/Farm%20Frenzy%202"
					: FRIV_GAME_URL;
		}
	}

	// Global F11 fullscreen shortcut
	window.addEventListener("keydown", (e) => {
		if (e.key === "F11") {
			e.preventDefault();
			toggleFullscreen();
		}
	});

	// =========================================================================
	// MODE A: FARM FRENZY 2 — PURE DOM DUAL-CURSOR + CLICK CO-OP (NO RE)
	// =========================================================================

	if (IS_FF2_OUTER || IS_FF2_GAME) {
		const ffState = {
			serverUrl: localStorage.getItem("cc_server") || DEFAULT_SERVER,
			role: null,
			roomCode: null,
			wsConnected: false,
			peerOnline: false,
			pingMs: null,
			minimized: false,
		};

		let ffWs = null;
		let ffPingTimer = null;
		let ffReconnectTimer = null;
		let lastCursorSent = 0;
		let remoteClickGuard = false;
		let ffHud = null;

		function ffToWs(httpUrl) {
			const clean = String(httpUrl || DEFAULT_SERVER)
				.trim()
				.replace(/\/+$/, "");
			if (clean.startsWith("https://")) return "wss://" + clean.slice(8);
			if (clean.startsWith("http://")) return "ws://" + clean.slice(7);
			return "wss://" + clean;
		}

		function ffGenCode() {
			const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
			const b = new Uint8Array(6);
			crypto.getRandomValues(b);
			let out = "";
			for (let i = 0; i < b.length; i++) out += chars[b[i] % chars.length];
			return out;
		}

		function ffSend(obj) {
			if (ffWs && ffWs.readyState === WebSocket.OPEN) {
				ffWs.send(JSON.stringify(obj));
			}
		}

		function broadcastToFrames(msg) {
			try {
				const iframes = document.querySelectorAll("iframe");
				iframes.forEach((f) => {
					try {
						f.contentWindow?.postMessage({ __cc_ff2: true, ...msg }, "*");
					} catch {}
				});
			} catch {}
		}

		// ---- Outer puzzle-games.com wrapper: clean theater view + Co-op HUD ----
		if (IS_FF2_OUTER) {
			function ffDisconnect() {
				clearTimeout(ffReconnectTimer);
				clearInterval(ffPingTimer);
				if (ffWs) {
					try {
						ffWs.onclose = null;
						ffWs.close();
					} catch {}
					ffWs = null;
				}
				ffState.role = null;
				ffState.roomCode = null;
				ffState.wsConnected = false;
				ffState.peerOnline = false;
				ffState.pingMs = null;
				broadcastToFrames({ kind: "room-off" });
				updateFfHud();
			}

			function ffConnect(role, rawCode) {
				ffDisconnect();
				const code = String(rawCode || "")
					.trim()
					.toUpperCase()
					.replace(/[^A-Z0-9-]/g, "");
				if (code.length < 3) return;
				ffState.role = role;
				ffState.roomCode = code;
				updateFfHud();

				const wsUrl = `${ffToWs(ffState.serverUrl)}/api/ws?room=FF2-${encodeURIComponent(code)}&role=${role}`;
				ffWs = new WebSocket(wsUrl);
				ffWs.onopen = () => {
					ffState.wsConnected = true;
					broadcastToFrames({ kind: "room-on", role, code });
					updateFfHud();
					ffPingTimer = setInterval(() => {
						ffSend({ type: "ping", ts: performance.now() });
					}, 3000);
				};
				ffWs.onmessage = (ev) => {
					let msg;
					try {
						msg = JSON.parse(ev.data);
					} catch {
						return;
					}
					if (msg.type === "pong" && typeof msg.ts === "number") {
						ffState.pingMs = Math.max(1, Math.round(performance.now() - msg.ts));
						updateFfHud();
					} else if (msg.type === "welcome") {
						ffState.peerOnline = Boolean(msg.peerPresent);
						updateFfHud();
					} else if (msg.type === "peer-joined") {
						ffState.peerOnline = true;
						updateFfHud();
					} else if (msg.type === "peer-left") {
						ffState.peerOnline = false;
						broadcastToFrames({ kind: "peer-left" });
						updateFfHud();
					} else if (msg.type === "cursor" || msg.type === "click") {
						broadcastToFrames({ kind: msg.type, nx: msg.nx, ny: msg.ny, b: msg.b });
					}
				};
				ffWs.onclose = () => {
					ffState.wsConnected = false;
					ffState.peerOnline = false;
					clearInterval(ffPingTimer);
					updateFfHud();
					if (ffState.role && ffState.roomCode) {
						const r = ffState.role;
						const c = ffState.roomCode;
						ffReconnectTimer = setTimeout(() => {
							if (ffState.role === r && ffState.roomCode === c) ffConnect(r, c);
						}, 2500);
					}
				};
			}

			// Receive local cursor/click reports from the inner Farm Frenzy 2 game iframe
			window.addEventListener("message", (ev) => {
				const d = ev.data;
				if (!d || !d.__cc_ff2_up) return;
				if (!ffState.role || !ffState.peerOnline) return;
				if (d.kind === "cursor" || d.kind === "click") {
					ffSend({ type: d.kind, nx: d.nx, ny: d.ny, b: d.b });
				}
			});

			function mountFfHud() {
				if (ffHud || !document.body) return;
				if (isNative) {
					const st = document.createElement("style");
					st.textContent = `
						body { background: #0b0d14 !important; }
						#zygomaticBar, header, footer, .navbar, .tags, .playAdFree, [id*="ad"] { opacity: 0.95; }
					`;
					document.head?.appendChild(st);
				}

				const host = document.createElement("div");
				host.id = "crystal-coop-ff2-hud";
				host.style.cssText =
					"position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;font-family:system-ui,-apple-system,Segoe UI,sans-serif;";
				const shadow = host.attachShadow({ mode: "open" });
				shadow.innerHTML = `
					<style>
						* { box-sizing: border-box; }
						.bar {
							display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;
							background:rgba(14,17,28,0.94);border:1px solid rgba(255,255,255,0.18);
							box-shadow:0 8px 28px rgba(0,0,0,0.55);color:#f3f5fc;font-size:12px;
							backdrop-filter:blur(8px);user-select:none;white-space:nowrap;
						}
						.gem { width:16px;height:16px;border-radius:5px;background:linear-gradient(135deg,#22c55e,#eab308);cursor:pointer;flex-shrink:0; }
						.title { font-weight:700;cursor:pointer; }
						.sep { width:1px;height:18px;background:rgba(255,255,255,0.16); }
						button {
							appearance:none;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);
							color:#f3f5fc;border-radius:999px;padding:4px 9px;font:inherit;font-weight:600;font-size:11.5px;cursor:pointer;
						}
						button:hover { background:rgba(255,255,255,0.17); }
						button.primary { background:linear-gradient(135deg,#16a34a,#0284c7);border-color:transparent;color:#fff; }
						button.danger { background:rgba(248,113,113,0.18);border-color:rgba(248,113,113,0.45);color:#fecaca; }
						input {
							width:82px;background:rgba(0,0,0,0.5);color:#fff;border:1px solid rgba(255,255,255,0.2);
							border-radius:999px;padding:3px 9px;font:inherit;font-size:11.5px;font-weight:700;
							letter-spacing:0.08em;text-transform:uppercase;outline:none;
						}
						.code {
							font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:800;color:#86efac;
							background:rgba(0,0,0,0.45);padding:3px 8px;border-radius:999px;border:1px solid rgba(74,222,128,0.45);
						}
						.dot { width:7px;height:7px;border-radius:50%;background:#94a3b8;display:inline-block; }
						.dot.ok { background:#34d399; }
						.dot.wait { background:#fbbf24; }
						.status { color:#cbd5e1;font-size:11px;display:inline-flex;align-items:center;gap:5px; }
						[hidden] { display:none !important; }
					</style>
					<div class="bar">
						<span class="gem" id="minBtn" title="Collapse/Expand"></span>
						<span class="title" id="brand">Farm Frenzy 2</span>
						<span id="fullControls" style="display:flex;align-items:center;gap:6px;">
							<button type="button" id="toFwBtn" title="Switch to Fireboy & Watergirl">🔥 F&amp;W</button>
							<button type="button" id="fsBtn" title="Fullscreen (F11)">⛶</button>
							<button type="button" id="reloadBtn" title="Reload">⟳</button>
							<span class="sep"></span>
							<span id="idleGroup" style="display:flex;align-items:center;gap:6px;">
								<button type="button" id="hostBtn" class="primary">Host Co-op</button>
								<input id="joinInput" placeholder="CODE" maxlength="16" />
								<button type="button" id="joinBtn">Join</button>
							</span>
							<span id="activeGroup" hidden style="display:flex;align-items:center;gap:6px;">
								<span class="code" id="codePill">------</span>
								<button type="button" id="copyBtn" class="primary">Copy Code</button>
								<span class="status"><span class="dot" id="dot"></span><span id="st">Connecting...</span></span>
								<button type="button" id="leaveBtn" class="danger">Leave</button>
							</span>
						</span>
					</div>
				`;
				document.body.appendChild(host);
				const joinInput = shadow.getElementById("joinInput");
				for (const ev of ["keydown", "keyup", "keypress"]) {
					joinInput.addEventListener(ev, (e) => e.stopPropagation());
				}
				ffHud = {
					brand: shadow.getElementById("brand"),
					fullControls: shadow.getElementById("fullControls"),
					idleGroup: shadow.getElementById("idleGroup"),
					activeGroup: shadow.getElementById("activeGroup"),
					codePill: shadow.getElementById("codePill"),
					copyBtn: shadow.getElementById("copyBtn"),
					dot: shadow.getElementById("dot"),
					st: shadow.getElementById("st"),
					joinInput,
				};
				const toggleMin = () => {
					ffState.minimized = !ffState.minimized;
					updateFfHud();
				};
				shadow.getElementById("minBtn").addEventListener("click", toggleMin);
				ffHud.brand.addEventListener("click", toggleMin);
				shadow.getElementById("toFwBtn").addEventListener("click", () => switchGame("fw"));
				shadow.getElementById("fsBtn").addEventListener("click", toggleFullscreen);
				shadow.getElementById("reloadBtn").addEventListener("click", () => location.reload());
				shadow.getElementById("hostBtn").addEventListener("click", () => ffConnect("host", ffGenCode()));
				const doJoin = () => {
					if (joinInput.value.trim().length >= 3) ffConnect("guest", joinInput.value.trim());
				};
				shadow.getElementById("joinBtn").addEventListener("click", doJoin);
				joinInput.addEventListener("keydown", (e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						doJoin();
					}
				});
				ffHud.copyBtn.addEventListener("click", async () => {
					if (!ffState.roomCode) return;
					try {
						await navigator.clipboard.writeText(ffState.roomCode);
						ffHud.copyBtn.textContent = "Copied!";
					} catch {}
					setTimeout(() => {
						if (ffHud) ffHud.copyBtn.textContent = "Copy Code";
					}, 1400);
				});
				shadow.getElementById("leaveBtn").addEventListener("click", ffDisconnect);
				updateFfHud();

				// Auto-scroll to the game box cleanly
				setTimeout(() => {
					document.querySelector(".embed-game")?.scrollIntoView({ behavior: "instant", block: "center" });
				}, 600);
			}

			function updateFfHud() {
				if (!ffHud) return;
				const active = Boolean(ffState.role);
				if (ffState.minimized) {
					ffHud.fullControls.hidden = true;
					ffHud.brand.textContent = active ? `FF2 · ${ffState.roomCode}` : "FF2 Co-op";
					return;
				}
				ffHud.fullControls.hidden = false;
				ffHud.brand.textContent = "Farm Frenzy 2";
				ffHud.idleGroup.hidden = active;
				ffHud.activeGroup.hidden = !active;
				if (active) {
					ffHud.codePill.textContent = ffState.roomCode;
					if (ffState.peerOnline) {
						ffHud.dot.className = "dot ok";
						ffHud.st.textContent = ffState.pingMs
							? `Co-op · ${ffState.pingMs}ms`
							: "Co-op Synced";
					} else if (ffState.wsConnected) {
						ffHud.dot.className = "dot wait";
						ffHud.st.textContent =
							ffState.role === "host" ? "Waiting for friend..." : "Waiting for host...";
					} else {
						ffHud.dot.className = "dot";
						ffHud.st.textContent = "Connecting...";
					}
				}
			}

			if (document.readyState === "loading") {
				document.addEventListener("DOMContentLoaded", mountFfHud, { once: true });
			} else {
				mountFfHud();
			}
			return;
		}

		// ---- Inner Farm Frenzy 2 iframe: live friend cursor + click forwarding ----
		let friendCursor = null;
		function ensureFriendCursor() {
			if (friendCursor || !document.body) return friendCursor;
			const el = document.createElement("div");
			el.style.cssText =
				"position:fixed;top:0;left:0;width:24px;height:24px;pointer-events:none;z-index:2147483647;display:none;transform:translate(-2px,-2px);";
			el.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 3L19 11L12 13L9 20L4 3Z" fill="#38bdf8" stroke="#0c0e16" stroke-width="2" stroke-linejoin="round"/></svg><span style="position:absolute;left:18px;top:14px;background:#0c0e16;color:#7dd3fc;border:1px solid #38bdf8;border-radius:999px;padding:1px 6px;font:700 10px system-ui,sans-serif;white-space:nowrap;">Friend</span>`;
			document.body.appendChild(el);
			friendCursor = el;
			return el;
		}

		function spawnRipple(x, y) {
			const r = document.createElement("div");
			r.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;border:2px solid #38bdf8;pointer-events:none;z-index:2147483646;transition:transform 0.28s ease-out,opacity 0.28s ease-out;transform:scale(0.4);opacity:1;`;
			document.body.appendChild(r);
			requestAnimationFrame(() => {
				r.style.transform = "scale(1.6)";
				r.style.opacity = "0";
			});
			setTimeout(() => r.remove(), 320);
		}

		function getGameCanvas() {
			return document.querySelector("canvas");
		}

		window.addEventListener("pointermove", (e) => {
			if (remoteClickGuard) return;
			const now = performance.now();
			if (now - lastCursorSent < 45) return;
			const c = getGameCanvas();
			if (!c) return;
			const rect = c.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const nx = (e.clientX - rect.left) / rect.width;
			const ny = (e.clientY - rect.top) / rect.height;
			if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
			lastCursorSent = now;
			try {
				window.top.postMessage(
					{ __cc_ff2_up: true, kind: "cursor", nx: Math.round(nx * 1000) / 1000, ny: Math.round(ny * 1000) / 1000 },
					"*",
				);
			} catch {}
		}, true);

		window.addEventListener("pointerdown", (e) => {
			if (remoteClickGuard || !e.isTrusted) return;
			const c = getGameCanvas();
			if (!c) return;
			const rect = c.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const nx = (e.clientX - rect.left) / rect.width;
			const ny = (e.clientY - rect.top) / rect.height;
			if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
			try {
				window.top.postMessage(
					{ __cc_ff2_up: true, kind: "click", nx: Math.round(nx * 1000) / 1000, ny: Math.round(ny * 1000) / 1000, b: e.button },
					"*",
				);
			} catch {}
		}, true);

		window.addEventListener("message", (ev) => {
			const d = ev.data;
			if (!d || !d.__cc_ff2) return;
			if (d.kind === "peer-left" || d.kind === "room-off") {
				if (friendCursor) friendCursor.style.display = "none";
				return;
			}
			const c = getGameCanvas();
			if (!c) return;
			const rect = c.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const x = rect.left + d.nx * rect.width;
			const y = rect.top + d.ny * rect.height;

			const cur = ensureFriendCursor();
			if (cur) {
				cur.style.display = "block";
				cur.style.left = `${x}px`;
				cur.style.top = `${y}px`;
			}

			if (d.kind === "click") {
				spawnRipple(x, y);
				remoteClickGuard = true;
				try {
					const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: d.b || 0, buttons: 1 };
					c.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerId: 2, pointerType: "mouse" }));
					c.dispatchEvent(new MouseEvent("mousedown", opts));
					c.dispatchEvent(new PointerEvent("pointerup", { ...opts, buttons: 0, pointerId: 2, pointerType: "mouse" }));
					c.dispatchEvent(new MouseEvent("mouseup", { ...opts, buttons: 0 }));
					c.dispatchEvent(new MouseEvent("click", { ...opts, buttons: 0 }));
				} finally {
					remoteClickGuard = false;
				}
			}
		});
		return;
	}

	// =========================================================================
	// MODE B: FIREBOY & WATERGIRL CRYSTAL TEMPLE — REAL BOX2D STATE SYNC
	// =========================================================================

	const state = {
		serverUrl: localStorage.getItem("cc_server") || DEFAULT_SERVER,
		role: null, // "host" | "guest" | null
		roomCode: null,
		hostChar: "fireboy", // "fireboy" (p1) | "watergirl" (p2)
		autoRemap: true,
		peerOnline: false,
		wsConnected: false,
		pingMs: null,
		minimized: false,
	};

	let NS = null;
	let liveGame = null;
	let liveLevel = null;
	let hooked = false;
	let applyingRemoteCmd = false;
	let pendingStartLevel = null;

	let ws = null;
	let pingTimer = null;
	let reconnectTimer = null;
	let lastWorldSentAt = 0;
	let lastMeSentAt = 0;

	const p1Input = { l: 0, r: 0, u: 0 };
	const p2Input = { l: 0, r: 0, u: 0 };
	const heldRawKeys = new Set();

	function myPlayerNum() {
		if (!state.role) return 0;
		const hostIsP1 = state.hostChar === "fireboy";
		if (state.role === "host") return hostIsP1 ? 1 : 2;
		return hostIsP1 ? 2 : 1;
	}

	function myInputObj() {
		return myPlayerNum() === 1 ? p1Input : p2Input;
	}

	function remoteInputObj() {
		return myPlayerNum() === 1 ? p2Input : p1Input;
	}

	function resetInputs() {
		p1Input.l = p1Input.r = p1Input.u = 0;
		p2Input.l = p2Input.r = p2Input.u = 0;
		heldRawKeys.clear();
	}

	function round3(n) {
		return Math.round(n * 1000) / 1000;
	}

	function genRoomCode() {
		const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
		const buf = new Uint8Array(6);
		crypto.getRandomValues(buf);
		let out = "";
		for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
		return out;
	}

	function toWsBase(httpUrl) {
		const clean = String(httpUrl || DEFAULT_SERVER)
			.trim()
			.replace(/\/+$/, "");
		if (clean.startsWith("https://")) return "wss://" + clean.slice(8);
		if (clean.startsWith("http://")) return "ws://" + clean.slice(7);
		return "wss://" + clean;
	}

	function sendNet(obj) {
		if (ws && ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify(obj));
		}
	}

	function findGameNS() {
		for (const k of Object.keys(window)) {
			const v = window[k];
			if (v && typeof v === "object" && v.Game && v.level && v.Box2D) {
				return v;
			}
		}
		return null;
	}

	function discoverLiveGame() {
		if (!NS) return null;
		const objs = window.flash?.display?.Stage?.sTimelineObjects;
		if (Array.isArray(objs)) {
			for (let i = 0; i < objs.length; i++) {
				const o = objs[i];
				if (!o) continue;
				if (!liveGame && o instanceof NS.Game) liveGame = o;
				if (!liveGame && o.root && o.root instanceof NS.Game) liveGame = o.root;
				if (!liveLevel && o instanceof NS.level) liveLevel = o;
			}
		}
		if (liveGame && liveGame.m_level) {
			liveLevel = liveGame.m_level;
		}
		return liveGame;
	}

	function getDynamicBodies(lvl) {
		const out = [];
		if (!lvl || !lvl.m_world) return out;
		for (let b = lvl.m_world.m_bodyList; b; b = b.m_next) {
			if (b === lvl.pers1 || b === lvl.pers2) continue;
			try {
				if (b.IsStatic()) continue;
			} catch {
				continue;
			}
			out.push(b);
		}
		return out;
	}

	function readBodyVec(b) {
		const pos = b.GetPosition();
		const vel = b.GetLinearVelocity();
		return [round3(pos.x), round3(pos.y), round3(vel.x), round3(vel.y)];
	}

	function applyBodySync(body, tx, ty, tvx, tvy, tang, snapDist, blendDist, blendFactor) {
		if (!body || !NS) return;
		const pos = body.GetPosition();
		const dx = tx - pos.x;
		const dy = ty - pos.y;
		const dist = Math.hypot(dx, dy);
		const curAng = body.GetAngle();
		const targetAng = typeof tang === "number" ? tang : curAng;
		const angDiff = Math.abs(targetAng - curAng);

		if (dist > snapDist || angDiff > 0.6) {
			body.SetXForm(new NS.Box2D.Common.Math.b2Vec2(tx, ty), targetAng);
			body.SetLinearVelocity(new NS.Box2D.Common.Math.b2Vec2(tvx, tvy));
			body.WakeUp();
		} else if (dist > blendDist || angDiff > 0.08) {
			const nx = pos.x + dx * blendFactor;
			const ny = pos.y + dy * blendFactor;
			const na = curAng + (targetAng - curAng) * blendFactor;
			body.SetXForm(new NS.Box2D.Common.Math.b2Vec2(nx, ny), na);
			body.SetLinearVelocity(new NS.Box2D.Common.Math.b2Vec2(tvx, tvy));
			body.WakeUp();
		}
	}

	function safeRemoveChild(parent, child) {
		try {
			if (parent && child && parent.contains && parent.contains(child)) {
				parent.removeChild(child);
			}
		} catch {}
	}

	function cleanupCurrentLevel(game) {
		if (!game || !game.m_level) return;
		try {
			game.PlayingMusic = false;
			if (game.MusicChannel) game.MusicChannel.stop();
		} catch {}
		try {
			game.m_level.StopSounds();
		} catch {}
		try {
			if (game.m_level.windChannels) {
				for (let i = 0; i < game.m_level.windChannels.length; i++) {
					game.m_level.windChannels[i].stop();
				}
			}
		} catch {}
		try {
			if (game.m_level.FBChannel) game.m_level.FBChannel.stop();
			if (game.m_level.WGChannel) game.m_level.WGChannel.stop();
		} catch {}
		try {
			const EventCls = window.flash?.events?.Event;
			const KbEventCls = window.flash?.events?.KeyboardEvent;
			if (EventCls) {
				game.m_level.removeEventListener(EventCls.ENTER_FRAME, game.m_level.Update);
				if (game.m_pauseMenu) {
					game.m_pauseMenu.removeEventListener(
						EventCls.ENTER_FRAME,
						game.m_pauseMenu.Update,
					);
				}
				if (game.m_timer) {
					game.m_timer.removeEventListener(EventCls.ENTER_FRAME, game.TimerUpdate);
				}
			}
			if (KbEventCls && game.stage) {
				game.stage.removeEventListener(KbEventCls.KEY_DOWN, game.keyPressed);
				game.stage.removeEventListener(KbEventCls.KEY_UP, game.keyReleased);
				game.stage.removeEventListener(KbEventCls.KEY_DOWN, game.RetryPress);
				game.stage.removeEventListener(KbEventCls.KEY_DOWN, game.ToMenuPress);
			}
		} catch {}
		safeRemoveChild(game, game.m_level);
		safeRemoveChild(game, game.m_timer);
		safeRemoveChild(game, game.m_pauseMenu);
		game.m_level = null;
		liveLevel = null;
	}

	function forceStartLevel(levelNum) {
		discoverLiveGame();
		if (!liveGame || !levelNum || levelNum < 1) {
			if (levelNum >= 1) pendingStartLevel = +levelNum;
			return;
		}
		if (!liveGame.AdvSound || !liveGame.SharedLevelsArray) {
			if (typeof liveGame.GameReady === "function" && !liveGame.AdvSound) {
				try {
					liveGame.GameReady();
				} catch {}
			}
		}
		if (!liveGame.AdvSound || !liveGame.SharedLevelsArray) {
			pendingStartLevel = +levelNum;
			return;
		}
		pendingStartLevel = null;
		applyingRemoteCmd = true;
		resetInputs();
		try {
			if (!liveGame.m_muter && typeof liveGame.CreateIntroMenu === "function") {
				try {
					liveGame.CreateIntroMenu();
				} catch {}
			}
			if (!liveGame.MusicChannel) {
				liveGame.MusicChannel = { stop() {} };
			}
			safeRemoveChild(liveGame, liveGame.GameOverBoard);
			safeRemoveChild(liveGame, liveGame.RecuentBoard);
			safeRemoveChild(liveGame, liveGame.m_transition);
			safeRemoveChild(liveGame, liveGame.m_introMenu);
			safeRemoveChild(liveGame, liveGame.m_mainMenu);
			cleanupCurrentLevel(liveGame);
			liveGame.cur_lev = +levelNum;
			liveGame.cur_node = +levelNum;
			liveGame.StartGame(+levelNum, true);
			if (liveGame.m_level) liveLevel = liveGame.m_level;
		} catch (err) {
			console.warn("[Crystal Co-op] forceStartLevel error:", err);
		} finally {
			applyingRemoteCmd = false;
		}
	}

	function forceRetry() {
		discoverLiveGame();
		if (!liveGame || !liveGame.cur_lev) return;
		forceStartLevel(liveGame.cur_lev);
	}

	function forceReturnMenu() {
		discoverLiveGame();
		if (!liveGame) return;
		if (!liveGame.AdvSound && typeof liveGame.GameReady === "function") {
			try {
				liveGame.GameReady();
			} catch {}
		}
		if (!liveGame.AdvSound) return;
		applyingRemoteCmd = true;
		resetInputs();
		try {
			if (!liveGame.MusicChannel) {
				liveGame.MusicChannel = { stop() {} };
			}
			safeRemoveChild(liveGame, liveGame.GameOverBoard);
			safeRemoveChild(liveGame, liveGame.RecuentBoard);
			safeRemoveChild(liveGame, liveGame.m_introMenu);
			safeRemoveChild(liveGame, liveGame.m_mainMenu);
			cleanupCurrentLevel(liveGame);
			liveGame.CreateMainMenu();
		} catch (err) {
			console.warn("[Crystal Co-op] forceReturnMenu error:", err);
		} finally {
			applyingRemoteCmd = false;
		}
	}

	function forceGameOver() {
		if (!liveGame || !liveGame.m_level) return;
		if (liveGame.GameOverBoard && liveGame.contains(liveGame.GameOverBoard)) return;
		applyingRemoteCmd = true;
		resetInputs();
		try {
			liveGame.GameOver();
		} catch (err) {
			console.warn("[Crystal Co-op] forceGameOver error:", err);
		} finally {
			applyingRemoteCmd = false;
		}
	}

	function recomputeLocalInput() {
		const mine = myInputObj();
		const myNum = myPlayerNum();
		let l = 0;
		let r = 0;
		let u = 0;

		if (state.autoRemap) {
			if (heldRawKeys.has(37) || heldRawKeys.has(65) || heldRawKeys.has(70)) l = 1;
			if (heldRawKeys.has(39) || heldRawKeys.has(68) || heldRawKeys.has(72)) r = 1;
			if (heldRawKeys.has(38) || heldRawKeys.has(87) || heldRawKeys.has(84)) u = 1;
		} else if (myNum === 1) {
			if (heldRawKeys.has(37)) l = 1;
			if (heldRawKeys.has(39)) r = 1;
			if (heldRawKeys.has(38)) u = 1;
		} else if (myNum === 2) {
			if (heldRawKeys.has(65) || heldRawKeys.has(70)) l = 1;
			if (heldRawKeys.has(68) || heldRawKeys.has(72)) r = 1;
			if (heldRawKeys.has(87) || heldRawKeys.has(84)) u = 1;
		}

		if (mine.l !== l || mine.r !== r || mine.u !== u) {
			mine.l = l;
			mine.r = r;
			mine.u = u;
			if (state.role && state.peerOnline) {
				sendNet({ type: "in", p: myNum, l, r, u });
			}
		}
	}

	const MOVE_KEYCODES = new Set([37, 38, 39, 65, 68, 87, 70, 72, 84]);

	function installHooks(ns) {
		if (hooked) return;
		hooked = true;
		NS = ns;

		const GP = ns.Game.prototype;
		const LP = ns.level.prototype;

		for (const fnName of [
			"bound__GameReady",
			"bound__CreateIntroMenu",
			"bound__CreateMainMenu",
			"bound__FliesMove",
			"bound__StartGameBtn",
			"bound__TimerUpdate",
		]) {
			if (typeof GP[fnName] === "function") {
				const orig = GP[fnName];
				GP[fnName] = function (...args) {
					liveGame = this;
					const r = orig.apply(this, args);
					if (pendingStartLevel && this.AdvSound && this.SharedLevelsArray) {
						const lvl = pendingStartLevel;
						pendingStartLevel = null;
						setTimeout(() => forceStartLevel(lvl), 50);
					}
					return r;
				};
			}
		}

		if (typeof GP.bound__StartGame === "function") {
			const origStart = GP.bound__StartGame;
			GP.bound__StartGame = function (levelNum, ...rest) {
				liveGame = this;
				const res = origStart.call(this, levelNum, ...rest);
				liveLevel = this.m_level || liveLevel;
				if (!applyingRemoteCmd && state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "start", level: +levelNum });
				}
				return res;
			};
		}

		if (typeof GP.bound__RetryGame === "function") {
			const origRetry = GP.bound__RetryGame;
			GP.bound__RetryGame = function (...args) {
				liveGame = this;
				const res = origRetry.apply(this, args);
				if (!applyingRemoteCmd && state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "retry", level: +this.cur_lev });
				}
				return res;
			};
		}

		if (typeof GP.bound__EndGame === "function") {
			const origEnd = GP.bound__EndGame;
			GP.bound__EndGame = function (...args) {
				liveGame = this;
				liveLevel = null;
				const res = origEnd.apply(this, args);
				if (!applyingRemoteCmd && state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "menu" });
				}
				return res;
			};
		}

		if (typeof GP.bound__GameOver === "function") {
			const origOver = GP.bound__GameOver;
			GP.bound__GameOver = function (...args) {
				liveGame = this;
				const res = origOver.apply(this, args);
				if (!applyingRemoteCmd && state.role === "host" && state.peerOnline) {
					sendNet({ type: "cmd", action: "gameover" });
				}
				return res;
			};
		}

		if (typeof GP.bound__keyPressed === "function") {
			const origKP = GP.bound__keyPressed;
			GP.bound__keyPressed = function (ev) {
				liveGame = this;
				if (state.role && ev && MOVE_KEYCODES.has(ev.keyCode)) {
					heldRawKeys.add(ev.keyCode);
					recomputeLocalInput();
					return;
				}
				return origKP.call(this, ev);
			};
		}

		if (typeof GP.bound__keyReleased === "function") {
			const origKR = GP.bound__keyReleased;
			GP.bound__keyReleased = function (ev) {
				liveGame = this;
				if (state.role && ev && MOVE_KEYCODES.has(ev.keyCode)) {
					heldRawKeys.delete(ev.keyCode);
					recomputeLocalInput();
					return;
				}
				return origKR.call(this, ev);
			};
		}

		if (typeof LP.bound__Update === "function") {
			const origUpdate = LP.bound__Update;
			LP.bound__Update = function (ev) {
				liveLevel = this;

				if (state.role) {
					this.l_isPressed = !!p1Input.l;
					this.r_isPressed = !!p1Input.r;
					this.u_pressed = !!p1Input.u;
					this.l_isPressed2 = !!p2Input.l;
					this.r_isPressed2 = !!p2Input.r;
					this.u_pressed2 = !!p2Input.u;
				}

				const result = origUpdate.call(this, ev);

				if (state.role && state.peerOnline && !this.pause && this.pers1 && this.pers2) {
					const now = performance.now();
					if (state.role === "host" && now - lastWorldSentAt >= 65) {
						lastWorldSentAt = now;
						const dyn = [];
						const bodies = getDynamicBodies(this);
						for (let i = 0; i < bodies.length; i++) {
							const b = bodies[i];
							if (b.IsSleeping && b.IsSleeping()) continue;
							const pos = b.GetPosition();
							const vel = b.GetLinearVelocity();
							dyn.push([
								i,
								round3(pos.x),
								round3(pos.y),
								round3(vel.x),
								round3(vel.y),
								round3(b.GetAngle()),
							]);
						}
						sendNet({
							type: "world",
							lvl: liveGame ? +liveGame.cur_lev : 0,
							p1: readBodyVec(this.pers1),
							p2: readBodyVec(this.pers2),
							dyn,
						});
					} else if (state.role === "guest" && now - lastMeSentAt >= 50) {
						lastMeSentAt = now;
						const myNum = myPlayerNum();
						const myBody = myNum === 1 ? this.pers1 : this.pers2;
						const mine = myInputObj();
						sendNet({
							type: "me",
							p: myNum,
							v: readBodyVec(myBody),
							l: mine.l,
							r: mine.r,
							u: mine.u,
						});
					}
				}

				return result;
			};
		}

		discoverLiveGame();
		updateHud();
		console.log("[Crystal Co-op v2.2] Real Box2D multiplayer hooks installed!", { hasGame: Boolean(liveGame) });
	}

	const hookPoll = setInterval(() => {
		const ns = findGameNS();
		if (ns) {
			clearInterval(hookPoll);
			installHooks(ns);
		}
	}, 50);

	window.addEventListener("keydown", (e) => {
		if (!state.role || !liveLevel) return;
		const first = e.composedPath ? e.composedPath()[0] : e.target;
		if (first && (first.tagName === "INPUT" || first.tagName === "TEXTAREA")) return;
		if (!MOVE_KEYCODES.has(e.keyCode)) return;
		heldRawKeys.add(e.keyCode);
		recomputeLocalInput();
	});

	window.addEventListener("keyup", (e) => {
		if (!state.role) return;
		if (!MOVE_KEYCODES.has(e.keyCode)) return;
		heldRawKeys.delete(e.keyCode);
		recomputeLocalInput();
	});

	window.addEventListener("blur", () => {
		if (!state.role) return;
		heldRawKeys.clear();
		recomputeLocalInput();
	});

	// ---------- Cloudflare WebSocket Sync ----------

	function disconnectRoom() {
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
		state.peerOnline = false;
		state.wsConnected = false;
		state.pingMs = null;
		resetInputs();
		updateHud();
	}

	function connectRoom(role, roomCode) {
		disconnectRoom();
		const code = String(roomCode || "")
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9-]/g, "");
		if (code.length < 3) return;

		state.role = role;
		state.roomCode = code;
		state.peerOnline = false;
		state.wsConnected = false;
		updateHud();

		const wsUrl = `${toWsBase(state.serverUrl)}/api/ws?room=${encodeURIComponent(code)}&role=${role}`;
		ws = new WebSocket(wsUrl);

		ws.onopen = () => {
			state.wsConnected = true;
			updateHud();
			pingTimer = setInterval(() => {
				sendNet({ type: "ping", ts: performance.now() });
			}, 3000);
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
				return;
			}

			if (msg.type === "welcome") {
				state.peerOnline = Boolean(msg.peerPresent);
				if (state.role === "host" && state.peerOnline) {
					onPeerConnectedAsHost();
				}
				updateHud();
				return;
			}

			if (msg.type === "peer-joined") {
				state.peerOnline = true;
				if (state.role === "host") {
					onPeerConnectedAsHost();
				}
				updateHud();
				return;
			}

			if (msg.type === "peer-left") {
				state.peerOnline = false;
				const rem = remoteInputObj();
				rem.l = rem.r = rem.u = 0;
				updateHud();
				return;
			}

			if (msg.type === "role-config" && msg.hostChar) {
				state.hostChar = msg.hostChar === "watergirl" ? "watergirl" : "fireboy";
				resetInputs();
				updateHud();
				return;
			}

			if (msg.type === "in") {
				const target = msg.p === 1 ? p1Input : p2Input;
				if (msg.p !== myPlayerNum()) {
					target.l = msg.l ? 1 : 0;
					target.r = msg.r ? 1 : 0;
					target.u = msg.u ? 1 : 0;
				}
				return;
			}

			if (msg.type === "cmd") {
				if (msg.action === "start" && msg.level) {
					forceStartLevel(msg.level);
				} else if (msg.action === "retry") {
					forceRetry();
				} else if (msg.action === "menu") {
					forceReturnMenu();
				} else if (msg.action === "gameover") {
					forceGameOver();
				}
				return;
			}

			if (msg.type === "me" && state.role === "host" && liveLevel && Array.isArray(msg.v)) {
				const target = msg.p === 1 ? p1Input : p2Input;
				target.l = msg.l ? 1 : 0;
				target.r = msg.r ? 1 : 0;
				target.u = msg.u ? 1 : 0;
				const body = msg.p === 1 ? liveLevel.pers1 : liveLevel.pers2;
				applyBodySync(body, msg.v[0], msg.v[1], msg.v[2], msg.v[3], null, 0.9, 0.22, 0.45);
				return;
			}

			if (msg.type === "world" && state.role === "guest") {
				if (
					msg.lvl > 0 &&
					liveGame &&
					(!liveLevel || +liveGame.cur_lev !== +msg.lvl)
				) {
					forceStartLevel(msg.lvl);
					return;
				}
				if (!liveLevel) return;

				const myNum = myPlayerNum();
				if (Array.isArray(msg.p1)) {
					if (myNum === 1) {
						applyBodySync(liveLevel.pers1, msg.p1[0], msg.p1[1], msg.p1[2], msg.p1[3], null, 1.35, 1.35, 1.0);
					} else {
						applyBodySync(liveLevel.pers1, msg.p1[0], msg.p1[1], msg.p1[2], msg.p1[3], null, 0.85, 0.1, 0.5);
					}
				}
				if (Array.isArray(msg.p2)) {
					if (myNum === 2) {
						applyBodySync(liveLevel.pers2, msg.p2[0], msg.p2[1], msg.p2[2], msg.p2[3], null, 1.35, 1.35, 1.0);
					} else {
						applyBodySync(liveLevel.pers2, msg.p2[0], msg.p2[1], msg.p2[2], msg.p2[3], null, 0.85, 0.1, 0.5);
					}
				}
				if (Array.isArray(msg.dyn) && msg.dyn.length > 0) {
					const bodies = getDynamicBodies(liveLevel);
					for (const item of msg.dyn) {
						const b = bodies[item[0]];
						if (b) {
							applyBodySync(b, item[1], item[2], item[3], item[4], item[5], 0.85, 0.14, 0.55);
						}
					}
				}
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
					if (state.role === r && state.roomCode === c) {
						connectRoom(r, c);
					}
				}, 2500);
			}
		};
	}

	function onPeerConnectedAsHost() {
		sendNet({ type: "role-config", hostChar: state.hostChar });
		if (liveGame && liveLevel && liveGame.cur_lev > 0) {
			sendNet({ type: "cmd", action: "start", level: +liveGame.cur_lev });
		}
	}

	// ---------- Pixel-Perfect 100vw x 100vh Full-Viewport Canvas Alignment ----------

	function applyNativeFullViewport() {
		if (!isNative) return;
		// CRITICAL: asc renders <canvas> at window.innerWidth x window.innerHeight and maps mouse clicks
		// against (0,0)-(innerWidth,innerHeight). Keeping #inner at exact inset:0 / 100vw x 100vh ensures
		// 1:1 HiDPI crisp resolution AND 100% accurate Play/Menu/Level clicks at EVERY window size!
		const style = document.createElement("style");
		style.id = "crystal-coop-fullvp";
		style.textContent = `
			html, body {
				margin: 0 !important;
				padding: 0 !important;
				width: 100vw !important;
				height: 100vh !important;
				background: #000 !important;
				overflow: hidden !important;
			}
			#inner {
				position: fixed !important;
				inset: 0 !important;
				width: 100vw !important;
				height: 100vh !important;
				margin: 0 !important;
				box-shadow: none !important;
				background: #000 !important;
			}
			#stage0 {
				position: absolute !important;
				inset: 0 !important;
				width: 100% !important;
				height: 100% !important;
			}
			#inner canvas {
				width: 100% !important;
				height: 100% !important;
				max-width: 100vw !important;
				max-height: 100vh !important;
			}
		`;
		(document.head || document.documentElement).appendChild(style);

		let resizeTimer = null;
		const refreshQuality = () => {
			clearTimeout(resizeTimer);
			resizeTimer = setTimeout(() => {
				try {
					const spinner = document.getElementById("spinner");
					if (spinner && document.getElementById("stage0")) {
						spinner.style.display = "none";
					}
					const objs = window.flash?.display?.Stage?.sTimelineObjects;
					const st = Array.isArray(objs) ? objs.find(Boolean)?.stage : null;
					if (st) {
						try {
							st.quality = "best";
						} catch {}
					}
				} catch {}
			}, 150);
		};
		window.addEventListener("resize", refreshQuality);
		setTimeout(refreshQuality, 1200);
	}

	function togglePause() {
		discoverLiveGame();
		if (!liveLevel) return;
		liveLevel.pause = !liveLevel.pause;
		updateHud();
		blurHud();
	}

	// ---------- Compact Collapsible Floating Pill Bar (Never Shifts Canvas Coords!) ----------

	let hudRefs = null;

	function mountHud() {
		if (hudRefs || !document.body) return;
		applyNativeFullViewport();

		const host = document.createElement("div");
		host.id = "crystal-coop-hud-root";
		host.style.cssText =
			"position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;font-family:system-ui,-apple-system,Segoe UI,sans-serif;";
		const shadow = host.attachShadow({ mode: "open" });

		shadow.innerHTML = `
			<style>
				* { box-sizing: border-box; }
				.bar {
					display: flex;
					align-items: center;
					gap: 6px;
					padding: 4px 10px;
					border-radius: 999px;
					background: rgba(14, 17, 28, 0.92);
					border: 1px solid rgba(255, 255, 255, 0.16);
					box-shadow: 0 8px 28px rgba(0, 0, 0, 0.55);
					color: #f3f5fc;
					font-size: 12px;
					backdrop-filter: blur(8px);
					user-select: none;
					white-space: nowrap;
				}
				.gem {
					width: 16px;
					height: 16px;
					border-radius: 5px;
					background: linear-gradient(135deg, #ff6b35, #c084fc 50%, #38bdf8);
					cursor: pointer;
					flex-shrink: 0;
				}
				.title { font-weight: 700; letter-spacing: -0.01em; cursor: pointer; }
				.sep { width: 1px; height: 18px; background: rgba(255,255,255,0.16); margin: 0 1px; }
				button {
					appearance: none;
					border: 1px solid rgba(255,255,255,0.16);
					background: rgba(255,255,255,0.08);
					color: #f3f5fc;
					border-radius: 999px;
					padding: 4px 9px;
					font: inherit;
					font-weight: 600;
					font-size: 11.5px;
					cursor: pointer;
				}
				button:hover { background: rgba(255,255,255,0.17); }
				button.primary {
					background: linear-gradient(135deg, #ea580c, #0284c7);
					border-color: transparent;
					color: #fff;
				}
				button.danger {
					background: rgba(248,113,113,0.18);
					border-color: rgba(248,113,113,0.45);
					color: #fecaca;
				}
				button.fire {
					background: rgba(255,107,53,0.2);
					border-color: rgba(255,107,53,0.5);
					color: #ffc2a6;
				}
				button.water {
					background: rgba(56,189,248,0.2);
					border-color: rgba(56,189,248,0.5);
					color: #a5e6ff;
				}
				input {
					width: 82px;
					background: rgba(0,0,0,0.5);
					color: #fff;
					border: 1px solid rgba(255,255,255,0.2);
					border-radius: 999px;
					padding: 3px 9px;
					font: inherit;
					font-size: 11.5px;
					font-weight: 700;
					letter-spacing: 0.08em;
					text-transform: uppercase;
					outline: none;
				}
				input:focus { border-color: #38bdf8; }
				.code {
					font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
					font-weight: 800;
					color: #7dd3fc;
					background: rgba(0,0,0,0.45);
					padding: 3px 8px;
					border-radius: 999px;
					border: 1px solid rgba(56,189,248,0.4);
					letter-spacing: 0.08em;
				}
				.dot {
					width: 7px;
					height: 7px;
					border-radius: 50%;
					background: #94a3b8;
					display: inline-block;
				}
				.dot.ok { background: #34d399; }
				.dot.wait { background: #fbbf24; }
				.status { color: #cbd5e1; font-size: 11px; display: inline-flex; align-items: center; gap: 5px; }
				[hidden] { display: none !important; }
			</style>
			<div class="bar" id="bar">
				<span class="gem" id="toggleMin" title="Click to collapse/expand bar"></span>
				<span class="title" id="brandText">Co-op</span>

				<span id="fullControls" style="display:flex;align-items:center;gap:6px;">
					<button type="button" id="backMapBtn" title="Back to level select map">← Map</button>
					<button type="button" id="retryBtn" title="Restart current level">↻ Retry</button>
					<button type="button" id="pauseBtn" title="Pause / Resume">⏸</button>
					<button type="button" id="fsBtn" title="Fullscreen (F11)">⛶</button>
					<button type="button" id="reloadBtn" title="Reload game">⟳</button>
					<button type="button" id="toFf2Btn" title="Switch to Farm Frenzy 2 Co-op">🐄 FF2</button>
					<span class="sep"></span>

					<!-- Idle controls -->
					<span id="idleGroup" style="display:flex;align-items:center;gap:6px;">
						<button type="button" id="hostBtn" class="primary">Host Room</button>
						<input id="joinInput" placeholder="CODE" maxlength="16" />
						<button type="button" id="joinBtn">Join</button>
					</span>

					<!-- Active room controls -->
					<span id="activeGroup" hidden style="display:flex;align-items:center;gap:6px;">
						<span class="code" id="codePill">------</span>
						<button type="button" id="copyBtn" class="primary">Copy Code</button>
						<button type="button" id="charBtn" class="fire" title="Swap character (Host only)">Fireboy</button>
						<button type="button" id="remapBtn" title="Let both Arrows & WASD control your character">Keys: Any</button>
						<span class="status" id="statusWrap">
							<span class="dot" id="statusDot"></span>
							<span id="statusText">Connecting...</span>
						</span>
						<button type="button" id="leaveBtn" class="danger">Leave</button>
					</span>
				</span>
			</div>
		`;

		document.body.appendChild(host);

		const joinInput = shadow.getElementById("joinInput");
		for (const evName of ["keydown", "keyup", "keypress"]) {
			joinInput.addEventListener(evName, (e) => e.stopPropagation());
		}

		hudRefs = {
			host,
			toggleMin: shadow.getElementById("toggleMin"),
			brandText: shadow.getElementById("brandText"),
			fullControls: shadow.getElementById("fullControls"),
			backMapBtn: shadow.getElementById("backMapBtn"),
			retryBtn: shadow.getElementById("retryBtn"),
			pauseBtn: shadow.getElementById("pauseBtn"),
			fsBtn: shadow.getElementById("fsBtn"),
			reloadBtn: shadow.getElementById("reloadBtn"),
			toFf2Btn: shadow.getElementById("toFf2Btn"),
			idleGroup: shadow.getElementById("idleGroup"),
			activeGroup: shadow.getElementById("activeGroup"),
			hostBtn: shadow.getElementById("hostBtn"),
			joinInput,
			joinBtn: shadow.getElementById("joinBtn"),
			codePill: shadow.getElementById("codePill"),
			copyBtn: shadow.getElementById("copyBtn"),
			charBtn: shadow.getElementById("charBtn"),
			remapBtn: shadow.getElementById("remapBtn"),
			statusDot: shadow.getElementById("statusDot"),
			statusText: shadow.getElementById("statusText"),
			leaveBtn: shadow.getElementById("leaveBtn"),
		};

		const toggleCollapse = () => {
			state.minimized = !state.minimized;
			updateHud();
		};
		hudRefs.toggleMin.addEventListener("click", toggleCollapse);
		hudRefs.brandText.addEventListener("click", toggleCollapse);

		hudRefs.backMapBtn.addEventListener("click", () => {
			discoverLiveGame();
			if (liveGame) {
				forceReturnMenu();
				if (state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "menu" });
				}
			}
			blurHud();
		});

		hudRefs.retryBtn.addEventListener("click", () => {
			discoverLiveGame();
			if (liveGame && liveGame.cur_lev > 0) {
				forceRetry();
				if (state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "retry", level: +liveGame.cur_lev });
				}
			}
			blurHud();
		});

		hudRefs.pauseBtn.addEventListener("click", togglePause);
		hudRefs.fsBtn.addEventListener("click", () => {
			toggleFullscreen();
			blurHud();
		});
		hudRefs.reloadBtn.addEventListener("click", () => location.reload());
		hudRefs.toFf2Btn.addEventListener("click", () => switchGame("ff2"));

		hudRefs.hostBtn.addEventListener("click", () => {
			connectRoom("host", genRoomCode());
			blurHud();
		});

		const doJoin = () => {
			const code = hudRefs.joinInput.value.trim();
			if (code.length >= 3) {
				connectRoom("guest", code);
				blurHud();
			}
		};
		hudRefs.joinBtn.addEventListener("click", doJoin);
		hudRefs.joinInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				doJoin();
			}
		});

		hudRefs.copyBtn.textContent = isNative ? "Copy Code" : "Copy Link";

		hudRefs.copyBtn.addEventListener("click", async () => {
			if (!state.roomCode) return;
			const text = isNative
				? state.roomCode
				: `${FRIV_GAME_URL}?coop=${state.roomCode}`;
			try {
				await navigator.clipboard.writeText(text);
				hudRefs.copyBtn.textContent = "Copied!";
			} catch {
				prompt(isNative ? "Room code:" : "Send this link to your friend:", text);
			}
			setTimeout(() => {
				if (hudRefs) {
					hudRefs.copyBtn.textContent = isNative ? "Copy Code" : "Copy Link";
				}
			}, 1400);
			blurHud();
		});

		hudRefs.charBtn.addEventListener("click", () => {
			if (state.role !== "host") return;
			state.hostChar =
				state.hostChar === "fireboy" ? "watergirl" : "fireboy";
			resetInputs();
			sendNet({ type: "role-config", hostChar: state.hostChar });
			updateHud();
			blurHud();
		});

		hudRefs.remapBtn.addEventListener("click", () => {
			state.autoRemap = !state.autoRemap;
			recomputeLocalInput();
			updateHud();
			blurHud();
		});

		hudRefs.leaveBtn.addEventListener("click", () => {
			disconnectRoom();
			blurHud();
		});

		updateHud();

		let autoRoom = null;
		try {
			autoRoom = new URLSearchParams(window.top.location.search).get("coop");
		} catch {}
		if (!autoRoom) {
			autoRoom = new URLSearchParams(window.location.search).get("coop");
		}
		if (autoRoom && autoRoom.trim().length >= 3) {
			connectRoom("guest", autoRoom.trim());
		}
	}

	function blurHud() {
		try {
			if (document.activeElement && document.activeElement.blur) {
				document.activeElement.blur();
			}
			window.focus();
		} catch {}
	}

	function updateHud() {
		if (!hudRefs) return;
		const active = Boolean(state.role);

		if (state.minimized) {
			hudRefs.fullControls.hidden = true;
			hudRefs.brandText.textContent = active
				? `${state.roomCode}${state.pingMs ? ` · ${state.pingMs}ms` : ""}`
				: "Co-op";
			return;
		}

		hudRefs.fullControls.hidden = false;
		hudRefs.brandText.textContent = "Co-op";
		hudRefs.idleGroup.hidden = active;
		hudRefs.activeGroup.hidden = !active;
		if (hudRefs.pauseBtn) {
			hudRefs.pauseBtn.textContent = liveLevel && liveLevel.pause ? "▶" : "⏸";
		}

		if (active) {
			hudRefs.codePill.textContent = state.roomCode;
			const myNum = myPlayerNum();
			hudRefs.charBtn.textContent =
				myNum === 1 ? "You: Fireboy" : "You: Watergirl";
			hudRefs.charBtn.className = myNum === 1 ? "fire" : "water";
			hudRefs.charBtn.title =
				state.role === "host"
					? "Click to swap characters"
					: "Host chooses characters";
			hudRefs.remapBtn.textContent = state.autoRemap
				? "Keys: Any"
				: myNum === 1
					? "Keys: Arrows"
					: "Keys: WASD";

			if (state.peerOnline) {
				hudRefs.statusDot.className = "dot ok";
				hudRefs.statusText.textContent = state.pingMs
					? `Synced · ${state.pingMs}ms`
					: "Synced";
			} else if (state.wsConnected) {
				hudRefs.statusDot.className = "dot wait";
				hudRefs.statusText.textContent =
					state.role === "host" ? "Waiting for friend..." : "Waiting for host...";
			} else {
				hudRefs.statusDot.className = "dot";
				hudRefs.statusText.textContent = "Connecting...";
			}
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", mountHud, { once: true });
	} else {
		mountHud();
	}

	window.__CRYSTAL_COOP__ = {
		state,
		connectRoom,
		disconnectRoom,
		forceStartLevel,
		forceReturnMenu,
		discoverLiveGame,
		getHooked: () => hooked,
		hasGame: () => Boolean(discoverLiveGame()),
		hasLevel: () => Boolean(liveLevel),
		getPlayers: () =>
			liveLevel && liveLevel.pers1 && liveLevel.pers2
				? {
						p1: readBodyVec(liveLevel.pers1),
						p2: readBodyVec(liveLevel.pers2),
					}
				: null,
	};
})();
