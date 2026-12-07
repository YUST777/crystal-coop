(() => {
	"use strict";

	if (
		!location.hostname.includes("friv.com") ||
		!location.pathname.includes("index-x.html")
	) {
		return;
	}
	if (window.__FW_COOP_V3__) return;
	window.__FW_COOP_V3__ = true;

	const ac = new AbortController();
	const sig = { signal: ac.signal };
	const sigCap = { capture: true, signal: ac.signal };

	// ---------- Brave-Style Ad & Tracker Shield (install once) ----------
	if (!window.__FW_SHIELD_INSTALLED__) {
		window.__FW_SHIELD_INSTALLED__ = true;
		const AD_HOST_RE =
			/(^|\.)(yollamedia\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|adservice\.google\.com|imasdk\.googleapis\.com|googletagmanager\.com|google-analytics\.com|adfreegames\.com|taboola\.com|outbrain\.com|criteo\.(com|net)|pubmatic\.com|rubiconproject\.com|openx\.net|adnxs\.com|casalemedia\.com|amazon-adsystem\.com|moatads\.com|2mdn\.net|adsafeprotected\.com|quantserve\.com|scorecardresearch\.com|hotjar\.com|clarity\.ms|adinplay\.com|adsterra\.com|propellerads\.com|popads\.net|mgid\.com|gamemonetize\.com|gamedistribution\.com|fundingchoicesmessages\.google\.com|consent\.cookiebot\.com|cmp\.quantcast\.com|privacy-mgmt\.com|smartadserver\.com|lijit\.com|sharethrough\.com|indexww\.com|33across\.com|yieldmo\.com|bidswitch\.net|id5-sync\.com|gumgum\.com|teads\.tv|prebid\.org|adform\.net|adroll\.com|revcontent\.com|ezoic\.net|playwire\.com|snigelweb\.com|freestar\.com|nitropay\.com|venatusmedia\.com)$/i;
		const isBlockedAdUrl = (raw) => {
			if (!raw || typeof raw !== "string") return false;
			try {
				return AD_HOST_RE.test(new URL(raw, location.href).hostname);
			} catch {
				return false;
			}
		};
		try {
			window.open = () => null;
			const origFetch = window.fetch;
			if (typeof origFetch === "function") {
				window.fetch = function (input, init) {
					const u = typeof input === "string" ? input : input?.url;
					if (isBlockedAdUrl(u)) return Promise.reject(new TypeError("Blocked by shield"));
					return origFetch.call(this, input, init);
				};
			}
			const origSetAttr = Element.prototype.setAttribute;
			Element.prototype.setAttribute = function (name, val) {
				if ((name === "src" || name === "href") && isBlockedAdUrl(String(val || ""))) {
					if (this.tagName === "SCRIPT" || this.tagName === "IFRAME") return;
				}
				return origSetAttr.call(this, name, val);
			};
		} catch {}
	}

	const SERVER_URL = "https://crystal-coop.yousefmsmsallah.workers.dev";
	const MOD_VERSION = "3.7.1";
	const APP_VERSION = window.__CC_APP_VERSION__ || MOD_VERSION;

	const state = {
		role: null, // "host" | "guest" | null
		roomCode: null,
		hostChar: localStorage.getItem("fw_host_char") === "watergirl" ? "watergirl" : "fireboy",
		autoRemap: true,
		peerOnline: false,
		wsConnected: false,
		p2p: false,
		pingMs: null,
		minimized: false,
		updateTag: window.__CC_PENDING_UPDATE__ || null,
		updateBusy: false,
		chatOpen: false,
		unreadChat: 0,
	};

	let NS = null;
	let liveGame = null;
	let liveLevel = null;
	let hooked = false;
	let applyingRemoteCmd = false;
	let pendingStartLevel = null;
	let pendingTimer = null;

	function schedulePendingStart(lvl) {
		pendingStartLevel = +lvl;
		if (pendingTimer) return;
		pendingTimer = setInterval(() => {
			if (!pendingStartLevel) {
				clearInterval(pendingTimer);
				pendingTimer = null;
				return;
			}
			discoverLiveGame();
			if (liveGame && !liveGame.AdvSound && typeof liveGame.GameReady === "function") {
				try {
					liveGame.GameReady();
				} catch {}
			}
			if (liveGame && liveGame.AdvSound && liveGame.SharedLevelsArray) {
				const next = pendingStartLevel;
				pendingStartLevel = null;
				clearInterval(pendingTimer);
				pendingTimer = null;
				forceStartLevel(next);
			}
		}, 150);
	}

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
	let hookPoll = null;
	let lastWorldSentAt = 0;
	let worldTickCount = 0;
	let worldSeq = 0;
	let lastWorldSeq = 0;
	let inSeq = 0;
	let lastRemoteInSeq = 0;
	let forceWorldFlush = false;
	let emaPingMs = 0;
	let mechProtoHooked = false;
	let remoteMechState = null;
	let hostRunId = 0;
	let lastHostLevelObj = null;
	let guestRunId = 0;
	let cachedDynLvl = null;
	let cachedDynCount = -1;
	let cachedDynBodies = [];
	let cachedMechLvl = null;
	let cachedMechEntries = [];
	let lastDynSnap = null;
	let lastMechSnap = null;
	let tmpPosVec = null;
	let tmpVelVec = null;
	const chatHistory = [];

	function resetSyncTrackers() {
		remoteMechState = null;
		worldTickCount = 0;
		worldSeq = 0;
		lastWorldSeq = 0;
		lastRemoteInSeq = 0;
		forceWorldFlush = false;
		cachedDynLvl = null;
		cachedDynCount = -1;
		cachedDynBodies = [];
		cachedMechLvl = null;
		cachedMechEntries = [];
		lastDynSnap = null;
		lastMechSnap = null;
	}

	function parseSemver(v) {
		const parts = String(v || "")
			.replace(/^v/i, "")
			.split(".")
			.map((n) => parseInt(n, 10) || 0);
		return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
	}

	function isNewerVer(a, b) {
		const pa = parseSemver(a);
		const pb = parseSemver(b);
		for (let i = 0; i < 3; i++) {
			if (pa[i] !== pb[i]) return pa[i] > pb[i];
		}
		return false;
	}

	function ensureMechanismHook(lvl) {
		if (mechProtoHooked || !lvl || !lvl.myMechanisms) return;
		const first = Object.values(lvl.myMechanisms)[0];
		if (!first) return;
		const MP = Object.getPrototypeOf(first);
		if (!MP || typeof MP.bound__checkState !== "function") return;
		mechProtoHooked = true;
		const origs = (window.__FW_ORIG_PROTOS__ = window.__FW_ORIG_PROTOS__ || { gp: {}, lp: {}, mp: {} });
		const origCheck = origs.mp.bound__checkState || (origs.mp.bound__checkState = MP.bound__checkState);
		MP.bound__checkState = function (...args) {
			if (this._index !== -1 && state.role === "guest" && state.peerOnline && remoteMechState) {
				const rm = remoteMechState[String(this._index)];
				if (rm) {
					this.timedActive = rm.timed;
					this._value = rm.val;
					this.setState(rm.active);
					return rm.active;
				}
			}
			return origCheck.apply(this, args);
		};
	}

	function isNearAnyPortal(lvl, x, y, radius) {
		if (!lvl || !Array.isArray(lvl.myPortals)) return false;
		for (let i = 0; i < lvl.myPortals.length; i++) {
			const p = lvl.myPortals[i];
			const pb = p && p.body;
			if (!pb) continue;
			const pos = pb.GetPosition();
			if (Math.hypot(x - pos.x, y - pos.y) <= radius) return true;
		}
		return false;
	}

	function clearStuckPortalMask(lvl, body, force) {
		try {
			const ud = body?.GetUserData?.();
			if (!ud || !ud.mask) return;
			const pos = body.GetPosition();
			if (force || !isNearAnyPortal(lvl, pos.x, pos.y, 1.8)) {
				if (lvl.myContactListener && typeof lvl.myContactListener.UnapplyMask === "function") {
					lvl.myContactListener.UnapplyMask(ud);
				} else {
					if (ud.mask.parent) ud.mask.parent.removeChild(ud.mask);
					ud.mask = null;
				}
			}
		} catch {}
	}

	const p1Input = { l: 0, r: 0, u: 0 };
	const p2Input = { l: 0, r: 0, u: 0 };
	const heldRawKeys = new Set();
	const MOVE_KEYCODES = new Set([37, 38, 39, 65, 68, 87, 70, 72, 84]);
	const CODE_TO_KEYCODE = {
		ArrowLeft: 37,
		ArrowUp: 38,
		ArrowRight: 39,
		KeyA: 65,
		KeyD: 68,
		KeyW: 87,
		KeyF: 70,
		KeyH: 72,
		KeyT: 84,
	};
	function getMoveKeyCode(e) {
		if (e && CODE_TO_KEYCODE[e.code]) return CODE_TO_KEYCODE[e.code];
		return e ? e.keyCode : 0;
	}

	function myPlayerNum() {
		if (!state.role) return 0;
		const hostIsP1 = state.hostChar === "fireboy";
		return state.role === "host" ? (hostIsP1 ? 1 : 2) : hostIsP1 ? 2 : 1;
	}

	function myCharName() {
		return myPlayerNum() === 1 ? "Fireboy" : "Watergirl";
	}

	function isTypingInHud() {
		const ae = document.activeElement;
		if (!ae) return false;
		if (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") return true;
		if (ae.shadowRoot?.activeElement) {
			const sae = ae.shadowRoot.activeElement;
			if (sae.tagName === "INPUT" || sae.tagName === "TEXTAREA") return true;
		}
		return false;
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

	function r3(n) {
		return Math.round(n * 1000) / 1000;
	}

	function genCode() {
		const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
		const b = new Uint8Array(6);
		crypto.getRandomValues(b);
		let out = "";
		for (let i = 0; i < b.length; i++) out += chars[b[i] % chars.length];
		return out;
	}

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

	function sendWs(obj) {
		if (ws && ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify(obj));
		}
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
		if (ws && ws.readyState === WebSocket.OPEN) {
			ws.send(raw);
		}
	}

	function sendNet(obj) {
		const raw = JSON.stringify(obj);
		if (dcRel && dcRel.readyState === "open") {
			try {
				dcRel.send(raw);
				return;
			} catch {}
		}
		if (ws && ws.readyState === WebSocket.OPEN) {
			ws.send(raw);
		}
	}

	function sendInput(obj) {
		const raw = JSON.stringify(obj);
		let sent = false;
		if (dcFast && dcFast.readyState === "open") {
			try {
				dcFast.send(raw);
				sent = true;
			} catch {}
		}
		if (dcRel && dcRel.readyState === "open") {
			try {
				dcRel.send(raw);
				sent = true;
			} catch {}
		}
		if (!sent && ws && ws.readyState === WebSocket.OPEN) {
			ws.send(raw);
		}
	}

	function closeRtc() {
		clearTimeout(rtcRetryTimer);
		rtcRetryTimer = null;
		pendingIce = [];
		if (dcFast) {
			try { dcFast.onopen = dcFast.onclose = dcFast.onmessage = null; dcFast.close(); } catch {}
			dcFast = null;
		}
		if (dcRel) {
			try { dcRel.onopen = dcRel.onclose = dcRel.onmessage = null; dcRel.close(); } catch {}
			dcRel = null;
		}
		if (pc) {
			try { pc.onicecandidate = pc.ondatachannel = pc.oniceconnectionstatechange = null; pc.close(); } catch {}
			pc = null;
		}
		if (state.p2p) {
			state.p2p = false;
			updateHud();
		}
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
			if (!isP2pOpen() && state.p2p) {
				state.p2p = false;
				updateHud();
			}
		};
		ch.onmessage = (ev) => {
			if (typeof ev.data === "string") handlePeerPacket(ev.data);
		};
	}

	function createPeerConnection() {
		closeRtc();
		if (typeof RTCPeerConnection !== "function") return null;
		const conn = new RTCPeerConnection(RTC_CFG);
		pc = conn;
		conn.onicecandidate = (ev) => {
			if (ev.candidate) sendWs({ type: "rtc-ice", c: ev.candidate });
		};
		conn.ondatachannel = (ev) => {
			const ch = ev.channel;
			attachDc(ch, ch.label === "fast");
		};
		conn.oniceconnectionstatechange = () => {
			if (pc !== conn) return;
			const st = conn.iceConnectionState;
			if (st === "failed" || st === "closed") {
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
		} catch {
			closeRtc();
		}
	}

	async function handleRtcOffer(sdp) {
		if (state.role !== "guest") return;
		const conn = createPeerConnection();
		if (!conn) return;
		try {
			await conn.setRemoteDescription(new RTCSessionDescription(sdp));
			for (const c of pendingIce) {
				try { await conn.addIceCandidate(new RTCIceCandidate(c)); } catch {}
			}
			pendingIce = [];
			const answer = await conn.createAnswer();
			if (pc !== conn) return;
			await conn.setLocalDescription(answer);
			sendWs({ type: "rtc-answer", sdp: conn.localDescription });
		} catch {
			closeRtc();
		}
	}

	async function handleRtcAnswer(sdp) {
		if (!pc || pc.signalingState !== "have-local-offer") return;
		try {
			await pc.setRemoteDescription(new RTCSessionDescription(sdp));
			for (const c of pendingIce) {
				try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch {}
			}
			pendingIce = [];
		} catch {}
	}

	async function handleRtcIce(c) {
		if (!c) return;
		if (!pc || !pc.remoteDescription) {
			if (pendingIce.length < 48) pendingIce.push(c);
			return;
		}
		try {
			await pc.addIceCandidate(new RTCIceCandidate(c));
		} catch {}
	}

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

	// ---------- Engine Discovery & Hooks ----------

	function findGameNS() {
		for (const k of Object.keys(window)) {
			const v = window[k];
			if (v && typeof v === "object" && v.Game && v.level && v.Box2D) return v;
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
		if (liveGame && liveGame.m_level) liveLevel = liveGame.m_level;
		return liveGame;
	}

	function getDynamicBodies(lvl) {
		if (!lvl || !lvl.m_world) return [];
		const cnt = typeof lvl.m_world.GetBodyCount === "function" ? lvl.m_world.GetBodyCount() : -1;
		if (lvl === cachedDynLvl && cnt === cachedDynCount && cachedDynBodies.length >= 0) {
			return cachedDynBodies;
		}
		const out = [];
		for (let b = lvl.m_world.m_bodyList; b; b = b.m_next) {
			if (b === lvl.pers1 || b === lvl.pers2) continue;
			try {
				if (b.IsStatic()) continue;
			} catch {
				continue;
			}
			out.push(b);
		}
		cachedDynLvl = lvl;
		cachedDynCount = cnt;
		cachedDynBodies = out;
		return out;
	}

	function getMechEntries(lvl) {
		if (!lvl || !lvl.myMechanisms) return [];
		if (lvl === cachedMechLvl) return cachedMechEntries;
		const out = [];
		for (const k of Object.keys(lvl.myMechanisms)) {
			const m = lvl.myMechanisms[k];
			if (!m) continue;
			out.push([String(m._index !== undefined ? m._index : k), m]);
		}
		cachedMechLvl = lvl;
		cachedMechEntries = out;
		return out;
	}

	function readBodyVec(b) {
		const p = b.GetPosition();
		const v = b.GetLinearVelocity();
		return [r3(p.x), r3(p.y), r3(v.x), r3(v.y)];
	}

	function applyBodySync(body, tx, ty, tvx, tvy, tang, snapDist, blendDist, blendFactor, leadSec) {
		if (!body || !NS) return;
		const lead = leadSec || 0;
		const px = tx + tvx * lead;
		const py = ty + tvy * lead;
		const pos = body.GetPosition();
		const dx = px - pos.x;
		const dy = py - pos.y;
		const dist = Math.hypot(dx, dy);
		const curAng = body.GetAngle();
		const targetAng = typeof tang === "number" ? tang : curAng;
		const angDiff = Math.abs(targetAng - curAng);

		if (dist > snapDist || angDiff > 0.55) {
			if (!tmpPosVec) {
				const V = NS.Box2D.Common.Math.b2Vec2;
				tmpPosVec = new V(0, 0);
				tmpVelVec = new V(0, 0);
			}
			tmpPosVec.x = px;
			tmpPosVec.y = py;
			tmpVelVec.x = tvx;
			tmpVelVec.y = tvy;
			body.SetXForm(tmpPosVec, targetAng);
			body.SetLinearVelocity(tmpVelVec);
			body.WakeUp();
		} else if (dist > blendDist || angDiff > 0.06) {
			if (!tmpPosVec) {
				const V = NS.Box2D.Common.Math.b2Vec2;
				tmpPosVec = new V(0, 0);
				tmpVelVec = new V(0, 0);
			}
			tmpPosVec.x = pos.x + dx * blendFactor;
			tmpPosVec.y = pos.y + dy * blendFactor;
			tmpVelVec.x = tvx;
			tmpVelVec.y = tvy;
			body.SetXForm(tmpPosVec, curAng + (targetAng - curAng) * blendFactor);
			body.SetLinearVelocity(tmpVelVec);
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
			const E = window.flash?.events?.Event;
			const K = window.flash?.events?.KeyboardEvent;
			if (E) {
				game.m_level.removeEventListener(E.ENTER_FRAME, game.m_level.Update);
				game.m_pauseMenu?.removeEventListener(E.ENTER_FRAME, game.m_pauseMenu.Update);
				game.m_timer?.removeEventListener(E.ENTER_FRAME, game.TimerUpdate);
			}
			if (K && game.stage) {
				game.stage.removeEventListener(K.KEY_DOWN, game.keyPressed);
				game.stage.removeEventListener(K.KEY_UP, game.keyReleased);
				game.stage.removeEventListener(K.KEY_DOWN, game.RetryPress);
				game.stage.removeEventListener(K.KEY_DOWN, game.ToMenuPress);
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
			if (levelNum >= 1) schedulePendingStart(levelNum);
			return;
		}
		if (!liveGame.AdvSound && typeof liveGame.GameReady === "function") {
			try {
				liveGame.GameReady();
			} catch {}
		}
		if (!liveGame.AdvSound || !liveGame.SharedLevelsArray) {
			schedulePendingStart(levelNum);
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
			if (!liveGame.MusicChannel) liveGame.MusicChannel = { stop() {} };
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
		} catch {} finally {
			applyingRemoteCmd = false;
			updateHud();
		}
	}

	function forceRetry() {
		discoverLiveGame();
		if (liveGame && liveGame.cur_lev > 0) forceStartLevel(liveGame.cur_lev);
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
			if (!liveGame.MusicChannel) liveGame.MusicChannel = { stop() {} };
			safeRemoveChild(liveGame, liveGame.GameOverBoard);
			safeRemoveChild(liveGame, liveGame.RecuentBoard);
			safeRemoveChild(liveGame, liveGame.m_introMenu);
			safeRemoveChild(liveGame, liveGame.m_mainMenu);
			cleanupCurrentLevel(liveGame);
			liveGame.CreateMainMenu();
		} catch {} finally {
			applyingRemoteCmd = false;
			updateHud();
		}
	}

	function forceGameOver() {
		if (!liveGame || !liveGame.m_level) return;
		if (liveGame.GameOverBoard && liveGame.contains(liveGame.GameOverBoard)) return;
		applyingRemoteCmd = true;
		resetInputs();
		try {
			liveGame.GameOver();
		} catch {} finally {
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
				sendInput({ type: "in", s: ++inSeq, p: myNum, l, r, u });
			}
		}
	}

	function installHooks(ns) {
		if (hooked) return;
		hooked = true;
		NS = ns;

		const GP = ns.Game.prototype;
		const LP = ns.level.prototype;
		const origs = (window.__FW_ORIG_PROTOS__ = window.__FW_ORIG_PROTOS__ || { gp: {}, lp: {}, mp: {} });
		const getGP = (k) => origs.gp[k] || (typeof GP[k] === "function" ? (origs.gp[k] = GP[k]) : null);
		const getLP = (k) => origs.lp[k] || (typeof LP[k] === "function" ? (origs.lp[k] = LP[k]) : null);

		for (const fnName of [
			"bound__GameReady",
			"bound__CreateIntroMenu",
			"bound__CreateMainMenu",
			"bound__FliesMove",
			"bound__StartGameBtn",
			"bound__TimerUpdate",
		]) {
			const orig = getGP(fnName);
			if (orig) {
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

		if (getGP("bound__StartGame")) {
			const orig = getGP("bound__StartGame");
			GP.bound__StartGame = function (levelNum, ...rest) {
				liveGame = this;
				resetSyncTrackers();
				const res = orig.call(this, levelNum, ...rest);
				liveLevel = this.m_level || liveLevel;
				ensureMechanismHook(liveLevel);
				if (!applyingRemoteCmd && state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "start", level: +levelNum });
				}
				updateHud();
				return res;
			};
		}

		if (getGP("bound__RetryGame")) {
			const orig = getGP("bound__RetryGame");
			GP.bound__RetryGame = function (...args) {
				liveGame = this;
				const res = orig.apply(this, args);
				if (!applyingRemoteCmd && state.role === "host" && state.peerOnline) {
					hostRunId++;
					lastHostLevelObj = this.m_level || null;
					sendNet({ type: "cmd", action: "retry", level: +this.cur_lev, run: hostRunId });
				}
				return res;
			};
		}

		if (getGP("bound__EndGame")) {
			const orig = getGP("bound__EndGame");
			GP.bound__EndGame = function (...args) {
				liveGame = this;
				liveLevel = null;
				const res = orig.apply(this, args);
				if (!applyingRemoteCmd && state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "menu" });
				}
				updateHud();
				return res;
			};
		}

		if (getGP("bound__GameOver")) {
			const orig = getGP("bound__GameOver");
			GP.bound__GameOver = function (...args) {
				liveGame = this;
				if (state.role === "guest" && state.peerOnline && !applyingRemoteCmd) {
					return;
				}
				const res = orig.apply(this, args);
				if (!applyingRemoteCmd && state.role === "host" && state.peerOnline) {
					sendNet({ type: "cmd", action: "gameover" });
				}
				return res;
			};
		}

		if (getGP("bound__keyPressed")) {
			const orig = getGP("bound__keyPressed");
			GP.bound__keyPressed = function (ev) {
				liveGame = this;
				if (isTypingInHud()) return;
				if (state.role && ev && MOVE_KEYCODES.has(ev.keyCode)) {
					heldRawKeys.add(ev.keyCode);
					recomputeLocalInput();
					return;
				}
				return orig.call(this, ev);
			};
		}

		if (getGP("bound__keyReleased")) {
			const orig = getGP("bound__keyReleased");
			GP.bound__keyReleased = function (ev) {
				liveGame = this;
				if (isTypingInHud()) return;
				if (state.role && ev && MOVE_KEYCODES.has(ev.keyCode)) {
					heldRawKeys.delete(ev.keyCode);
					recomputeLocalInput();
					return;
				}
				return orig.call(this, ev);
			};
		}

		if (getLP("bound__transportObject")) {
			const origTp = getLP("bound__transportObject");
			LP.bound__transportObject = function (body, portal, ...rest) {
				if (state.role === "guest" && state.peerOnline) return;
				const res = origTp.call(this, body, portal, ...rest);
				if (state.role === "host" && state.peerOnline) {
					if (body === this.pers1) {
						sendNet({ type: "tp", p: 1, v: readBodyVec(this.pers1) });
					} else if (body === this.pers2) {
						sendNet({ type: "tp", p: 2, v: readBodyVec(this.pers2) });
					}
				}
				return res;
			};
		}

		if (getLP("bound__applyPortalForce")) {
			const origForce = getLP("bound__applyPortalForce");
			LP.bound__applyPortalForce = function (body, portal, ...rest) {
				if (state.role === "guest" && state.peerOnline) return;
				return origForce.call(this, body, portal, ...rest);
			};
		}

		if (getLP("bound__Update")) {
			const orig = getLP("bound__Update");
			LP.bound__Update = function (ev) {
				liveLevel = this;
				ensureMechanismHook(this);

				if (state.role) {
					this.l_isPressed = !!p1Input.l;
					this.r_isPressed = !!p1Input.r;
					this.u_pressed = !!p1Input.u;
					this.l_isPressed2 = !!p2Input.l;
					this.r_isPressed2 = !!p2Input.r;
					this.u_pressed2 = !!p2Input.u;
					// Prevent false local death triggers on Guest; Host decides deaths authoritatively.
					if (state.role === "guest" && state.peerOnline && this.myContactListener) {
						this.myContactListener.deadFire = false;
						this.myContactListener.deadWater = false;
					}
				}

				const result = orig.call(this, ev);

				if (state.role === "host" && state.peerOnline && !this.pause && this.pers1 && this.pers2) {
					// Detect ANY new level instance (Start, Pause->Retry, GameOver->Retry, R key, HUD retry)
					if (this !== lastHostLevelObj) {
						lastHostLevelObj = this;
						hostRunId++;
						sendNet({
							type: "cmd",
							action: "retry",
							level: liveGame ? +liveGame.cur_lev : 0,
							run: hostRunId,
						});
					}
					const now = performance.now();
					// 45 Hz over direct P2P UDP (~22ms), 30 Hz over WS relay (~33ms), plus instant flush on remote input change
					const syncMs = isP2pOpen() ? 22 : 33;
					if (forceWorldFlush || now - lastWorldSentAt >= syncMs) {
						forceWorldFlush = false;
						lastWorldSentAt = now;
						worldTickCount++;
						const keyframe = worldTickCount % 30 === 1;
						const dyn = [];
						const bodies = getDynamicBodies(this);
						if (!lastDynSnap || lastDynSnap.length !== bodies.length) {
							lastDynSnap = new Array(bodies.length);
						}
						for (let i = 0; i < bodies.length; i++) {
							const b = bodies[i];
							const pos = b.GetPosition();
							const vel = b.GetLinearVelocity();
							const ang = b.GetAngle();
							const x = r3(pos.x);
							const y = r3(pos.y);
							const vx = r3(vel.x);
							const vy = r3(vel.y);
							const a = r3(ang);
							const prev = lastDynSnap[i];
							const moved =
								!prev ||
								Math.abs(x - prev[0]) > 0.004 ||
								Math.abs(y - prev[1]) > 0.004 ||
								Math.abs(a - prev[2]) > 0.006 ||
								Math.abs(vx) > 0.02 ||
								Math.abs(vy) > 0.02;
							if (keyframe || moved) {
								lastDynSnap[i] = [x, y, a];
								dyn.push([i, x, y, vx, vy, a]);
							}
						}
						const mech = [];
						const entries = getMechEntries(this);
						if (!lastMechSnap || lastMechSnap.length !== entries.length) {
							lastMechSnap = new Array(entries.length);
						}
						let mechChanged = keyframe;
						for (let i = 0; i < entries.length; i++) {
							const m = entries[i][1];
							const act = m.outputActive ? 1 : 0;
							const tmd = m.timedActive ? 1 : 0;
							const val = r3(m._value || 0);
							const prev = lastMechSnap[i];
							if (!prev || prev[0] !== act || prev[1] !== tmd || prev[2] !== val) {
								mechChanged = true;
								lastMechSnap[i] = [act, tmd, val];
							}
						}
						if (mechChanged) {
							for (let i = 0; i < entries.length; i++) {
								const p = lastMechSnap[i];
								mech.push([entries[i][0], p[0], p[1], p[2]]);
							}
						}
						const pkt = {
							type: "world",
							s: ++worldSeq,
							lvl: liveGame ? +liveGame.cur_lev : 0,
							run: hostRunId,
							p1: readBodyVec(this.pers1),
							p2: readBodyVec(this.pers2),
						};
						if (dyn.length) pkt.dyn = dyn;
						if (mech.length) pkt.mech = mech;
						sendFast(pkt);
					}
				}
				return result;
			};
		}

		discoverLiveGame();
		updateHud();
	}

	function startHookInstall() {
		const immediateNs = findGameNS();
		if (immediateNs) {
			installHooks(immediateNs);
		} else {
			hookPoll = setInterval(() => {
				const ns = findGameNS();
				if (ns) {
					clearInterval(hookPoll);
					hookPoll = null;
					installHooks(ns);
				}
			}, 50);
		}
	}

	window.addEventListener("keydown", (e) => {
		if (e.key === "F11") {
			e.preventDefault();
			toggleFullscreen();
			return;
		}
		if (isTypingInHud()) return;
		if (e.key === "Enter" && state.role) {
			e.preventDefault();
			openChat(true);
			return;
		}
		if (!state.role || !liveLevel) return;
		const first = e.composedPath ? e.composedPath()[0] : e.target;
		if (first && (first.tagName === "INPUT" || first.tagName === "TEXTAREA")) return;
		const kc = getMoveKeyCode(e);
		if (!MOVE_KEYCODES.has(kc)) return;
		heldRawKeys.add(kc);
		recomputeLocalInput();
	}, sig);

	window.addEventListener("keyup", (e) => {
		if (!state.role) return;
		const kc = getMoveKeyCode(e);
		if (!MOVE_KEYCODES.has(kc)) return;
		heldRawKeys.delete(kc);
		recomputeLocalInput();
	}, sig);

	window.addEventListener("blur", () => {
		if (!state.role) return;
		heldRawKeys.clear();
		recomputeLocalInput();
	}, sig);

	// ---------- WebSocket Signaling + WebRTC P2P Room ----------

	function disconnectRoom() {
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
		state.peerOnline = false;
		state.wsConnected = false;
		state.p2p = false;
		state.pingMs = null;
		emaPingMs = 0;
		state.chatOpen = false;
		state.unreadChat = 0;
		hostRunId = 0;
		lastHostLevelObj = null;
		guestRunId = 0;
		resetInputs();
		resetSyncTrackers();
		updateHud();
		renderChatVisibility();
	}

	function recordRtt(raw) {
		const clamped = Math.max(1, Math.min(2000, raw));
		emaPingMs = emaPingMs ? emaPingMs * 0.72 + clamped * 0.28 : clamped;
		const rounded = Math.round(emaPingMs);
		if (state.pingMs !== rounded) {
			state.pingMs = rounded;
			updateHud();
		}
	}

	function handlePeerPacket(rawData) {
		let msg;
		try {
			msg = JSON.parse(rawData);
		} catch {
			return;
		}

		if (msg.type === "pong" && typeof msg.ts === "number") {
			if (!isP2pOpen()) recordRtt(performance.now() - msg.ts);
			return;
		}
		if (msg.type === "p2p-ping" && typeof msg.ts === "number") {
			sendFast({ type: "p2p-pong", ts: msg.ts });
			return;
		}
		if (msg.type === "p2p-pong" && typeof msg.ts === "number") {
			recordRtt(performance.now() - msg.ts);
			return;
		}
		if (msg.type === "rtc-offer" && msg.sdp) {
			handleRtcOffer(msg.sdp);
			return;
		}
		if (msg.type === "rtc-answer" && msg.sdp) {
			handleRtcAnswer(msg.sdp);
			return;
		}
		if (msg.type === "rtc-ice" && msg.c) {
			handleRtcIce(msg.c);
			return;
		}
		if (msg.type === "welcome") {
			state.peerOnline = Boolean(msg.peerPresent);
			if (state.role === "host" && state.peerOnline) {
				onPeerConnectedAsHost();
				startRtcHost();
			}
			updateHud();
			return;
		}
		if (msg.type === "peer-joined") {
			state.peerOnline = true;
			if (state.role === "host") {
				onPeerConnectedAsHost();
				startRtcHost();
			}
			updateHud();
			return;
		}
		if (msg.type === "peer-left") {
			state.peerOnline = false;
			closeRtc();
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
			if (typeof msg.s === "number") {
				if (msg.s <= lastRemoteInSeq) return;
				lastRemoteInSeq = msg.s;
			}
			const target = msg.p === 1 ? p1Input : p2Input;
			if (msg.p !== myPlayerNum()) {
				const nl = msg.l ? 1 : 0;
				const nr = msg.r ? 1 : 0;
				const nu = msg.u ? 1 : 0;
				if (target.l !== nl || target.r !== nr || target.u !== nu) {
					target.l = nl;
					target.r = nr;
					target.u = nu;
					if (state.role === "host") forceWorldFlush = true;
				}
			}
			return;
		}
		if (msg.type === "chat" && typeof msg.text === "string") {
			appendChatMessage(msg.who || "Friend", msg.text, false);
			return;
		}
		if (msg.type === "ping-mark" && typeof msg.nx === "number" && typeof msg.ny === "number") {
			showMapPing(msg.nx, msg.ny, msg.who || "Friend", msg.kind || "ping");
			return;
		}
		if (msg.type === "cmd") {
			if (msg.action === "start" && msg.level) {
				if (
					typeof msg.run === "number" &&
					msg.run > 0 &&
					msg.run === guestRunId &&
					liveLevel &&
					liveGame &&
					+liveGame.cur_lev === +msg.level
				) {
					return;
				}
				if (typeof msg.run === "number" && msg.run > 0) guestRunId = msg.run;
				forceStartLevel(msg.level);
			} else if (msg.action === "retry") {
				if (typeof msg.run === "number" && msg.run > 0) {
					if (msg.run === guestRunId && liveLevel && +liveGame?.cur_lev === +msg.level) return;
					guestRunId = msg.run;
				}
				if (msg.level && msg.level > 0) forceStartLevel(msg.level);
				else forceRetry();
			} else if (msg.action === "menu") {
				guestRunId = 0;
				forceReturnMenu();
			} else if (msg.action === "gameover") {
				forceGameOver();
			} else if (msg.action === "pause" && liveLevel) {
				liveLevel.pause = Boolean(msg.paused);
				updateHud();
			}
			return;
		}

		// Backwards-compatible: ignore remote positions from older Guest clients
		if (msg.type === "me" && state.role === "host") {
			const target = msg.p === 1 ? p1Input : p2Input;
			if (msg.p !== myPlayerNum()) {
				target.l = msg.l ? 1 : 0;
				target.r = msg.r ? 1 : 0;
				target.u = msg.u ? 1 : 0;
			}
			return;
		}

		// Instant Host-authoritative portal teleport snap on Guest
		if (msg.type === "tp" && state.role === "guest" && liveLevel && Array.isArray(msg.v)) {
			const body = msg.p === 1 ? liveLevel.pers1 : liveLevel.pers2;
			if (body) {
				applyBodySync(body, msg.v[0], msg.v[1], msg.v[2], msg.v[3], null, 0.01, 0.01, 1.0, 0);
				clearStuckPortalMask(liveLevel, body, true);
			}
			return;
		}

		if (msg.type === "world" && state.role === "guest") {
			if (typeof msg.s === "number") {
				if (msg.s <= lastWorldSeq) return;
				lastWorldSeq = msg.s;
			}
			discoverLiveGame();
			const runChanged = typeof msg.run === "number" && msg.run > 0 && msg.run !== guestRunId;
			if (msg.lvl > 0 && (runChanged || !liveLevel || !liveGame || +liveGame.cur_lev !== +msg.lvl)) {
				if (typeof msg.run === "number" && msg.run > 0) guestRunId = msg.run;
				forceStartLevel(msg.lvl);
				return;
			}
			if (!liveLevel) return;
			ensureMechanismHook(liveLevel);

			if (Array.isArray(msg.mech)) {
				const nextMech = {};
				for (let i = 0; i < msg.mech.length; i++) {
					const item = msg.mech[i];
					nextMech[String(item[0])] = {
						active: Boolean(item[1]),
						timed: Boolean(item[2]),
						val: typeof item[3] === "number" ? item[3] : 0,
					};
				}
				remoteMechState = nextMech;
			}

			const halfRttSec = Math.min(0.11, ((emaPingMs || state.pingMs || 28) * 0.5) / 1000);
			const myNum = myPlayerNum();

			// Client-side prediction reconciliation:
			// - Guest's OWN character uses gentle deadband + prediction so movement feels 0ms local!
			// - Host's character & crates use smooth velocity-blended interpolation.
			if (Array.isArray(msg.p1)) {
				const np = isNearAnyPortal(liveLevel, msg.p1[0], msg.p1[1], 2.2);
				if (myNum === 1 && !np) {
					applyBodySync(liveLevel.pers1, msg.p1[0], msg.p1[1], msg.p1[2], msg.p1[3], null, 1.35, 0.14, 0.26, Math.min(0.09, halfRttSec));
				} else {
					applyBodySync(liveLevel.pers1, msg.p1[0], msg.p1[1], msg.p1[2], msg.p1[3], null, np ? 0.55 : 1.05, 0.04, np ? 0.72 : 0.50, np ? 0 : Math.min(0.06, halfRttSec));
				}
				clearStuckPortalMask(liveLevel, liveLevel.pers1, false);
			}
			if (Array.isArray(msg.p2)) {
				const np = isNearAnyPortal(liveLevel, msg.p2[0], msg.p2[1], 2.2);
				if (myNum === 2 && !np) {
					applyBodySync(liveLevel.pers2, msg.p2[0], msg.p2[1], msg.p2[2], msg.p2[3], null, 1.35, 0.14, 0.26, Math.min(0.09, halfRttSec));
				} else {
					applyBodySync(liveLevel.pers2, msg.p2[0], msg.p2[1], msg.p2[2], msg.p2[3], null, np ? 0.55 : 1.05, 0.04, np ? 0.72 : 0.50, np ? 0 : Math.min(0.06, halfRttSec));
				}
				clearStuckPortalMask(liveLevel, liveLevel.pers2, false);
			}
			if (Array.isArray(msg.dyn)) {
				const bodies = getDynamicBodies(liveLevel);
				const dynLead = Math.min(0.05, halfRttSec);
				for (let i = 0; i < msg.dyn.length; i++) {
					const item = msg.dyn[i];
					const b = bodies[item[0]];
					if (b) {
						applyBodySync(b, item[1], item[2], item[3], item[4], item[5], 0.72, 0.04, 0.55, dynLead);
					}
				}
			}
		}
	}

	function connectRoom(role, rawCode, opts) {
		const preserveRun = Boolean(opts && opts.preserveRun);
		const savedHostRun = preserveRun ? hostRunId : 0;
		const savedGuestRun = preserveRun ? guestRunId : 0;
		const savedHostLvlObj = preserveRun ? lastHostLevelObj : null;
		const savedChatOpen = preserveRun ? state.chatOpen : false;
		disconnectRoom();
		const code = String(rawCode || "")
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9-]/g, "");
		if (code.length < 3) return;

		state.role = role;
		state.roomCode = code;
		if (preserveRun) {
			hostRunId = savedHostRun;
			guestRunId = savedGuestRun;
			lastHostLevelObj = savedHostLvlObj;
			state.chatOpen = savedChatOpen;
			renderChatVisibility();
		}
		localStorage.setItem("fw_last_room", code);
		updateHud();

		const wsBase = SERVER_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
		ws = new WebSocket(`${wsBase}/api/ws?room=FW-${encodeURIComponent(code)}&role=${role}`);

		ws.onopen = () => {
			state.wsConnected = true;
			updateHud();
			sendWs({ type: "ping", ts: performance.now() });
			pingTimer = setInterval(() => {
				if (isP2pOpen()) {
					sendFast({ type: "p2p-ping", ts: performance.now() });
				} else {
					sendWs({ type: "ping", ts: performance.now() });
				}
			}, 1500);
			wsKeepaliveTimer = setInterval(() => {
				if (isP2pOpen()) sendWs({ type: "ping", ts: performance.now() });
			}, 12000);
		};

		ws.onmessage = (ev) => {
			if (typeof ev.data === "string") handlePeerPacket(ev.data);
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
					if (state.role === r && state.roomCode === c) connectRoom(r, c);
				}, 2000);
			}
		};
	}

	function onPeerConnectedAsHost() {
		sendNet({ type: "role-config", hostChar: state.hostChar });
		if (liveGame && liveLevel && liveGame.cur_lev > 0) {
			if (!hostRunId) {
				hostRunId = 1;
				lastHostLevelObj = liveLevel;
			}
			sendNet({ type: "cmd", action: "start", level: +liveGame.cur_lev, run: hostRunId });
		}
	}

	function disposeSelf(preserveSession) {
		if (preserveSession) {
			discoverLiveGame();
			window.__FW_HOT_STATE__ = {
				role: state.role,
				roomCode: state.roomCode,
				hostChar: state.hostChar,
				autoRemap: state.autoRemap,
				minimized: state.minimized,
				hostRunId,
				guestRunId,
				chatOpen: state.chatOpen,
				chatHistory: chatHistory.slice(-60),
			};
		}
		ac.abort();
		clearInterval(hookPoll);
		clearInterval(pendingTimer);
		clearInterval(pingTimer);
		clearInterval(wsKeepaliveTimer);
		clearTimeout(reconnectTimer);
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
		document.getElementById("fw-coop-hud")?.remove();
		document.getElementById("fw-coop-overlay")?.remove();
		hud = null;
		chatUi = null;
		pingLayer = null;
		wheelUi = null;
		window.__FW_COOP_V3__ = false;
	}

	async function hotUpdateOta() {
		if (state.updateBusy) return;
		state.updateBusy = true;
		if (hud) hud.updateBtn.textContent = "Updating...";
		try {
			const res = await fetch(`${SERVER_URL}/mod/fw.js?t=${Date.now()}`, { cache: "no-store" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const code = await res.text();
			if (!code || code.length < 4000 || !code.includes("__FW_COOP_V3__")) {
				throw new Error("Invalid OTA bundle");
			}
			const m = code.match(/const\s+MOD_VERSION\s*=\s*"([^"]+)"/);
			const fetchedVer = m ? m[1] : null;
			if (fetchedVer && isNewerVer(fetchedVer, MOD_VERSION)) {
				const bootFn = new Function(code);
				window.__CC_PENDING_UPDATE__ = null;
				disposeSelf(true);
				try {
					bootFn();
				} catch {
					location.reload();
				}
				return;
			}
			// Native-only app update (OTA script is already current): never kick player mid-room!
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

	// ---------- 1:1 HiDPI Viewport Alignment ----------

	function applyViewportStyle() {
		if (!document.getElementById("fw-coop-viewport-style")) {
			const style = document.createElement("style");
			style.id = "fw-coop-viewport-style";
			style.textContent = `
				html, body {
					margin: 0 !important;
					padding: 0 !important;
					width: 100vw !important;
					height: 100vh !important;
					background: #141415 !important;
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
				#stage0 { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; }
				#inner canvas { width: 100% !important; height: 100% !important; max-width: 100vw !important; max-height: 100vh !important; }
			`;
			(document.head || document.documentElement).appendChild(style);
		}
		const sharpen = () => {
			try {
				const sp = document.getElementById("spinner");
				if (sp && document.getElementById("stage0")) sp.style.display = "none";
				const st = window.flash?.display?.Stage?.sTimelineObjects?.find(Boolean)?.stage;
				if (st) st.quality = "best";
			} catch {}
		};
		window.addEventListener("resize", () => setTimeout(sharpen, 150), sig);
		setTimeout(sharpen, 1200);
	}

	// ---------- Minimal Two-Corner Frosted HUD ----------

	let hud = null;

	function mountHud() {
		if (hud || !document.body) return;
		applyViewportStyle();

		const host = document.createElement("div");
		host.id = "fw-coop-hud";
		host.style.cssText =
			"position:fixed;top:8px;left:10px;right:52px;z-index:2147483647;pointer-events:none;";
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
					--accent: #d97757;
					--water: #56a8e8;
					--ok: #4cc38a;
					--danger: #f87171;
					--ease: cubic-bezier(0.22, 1, 0.36, 1);
					font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
				}
				* { box-sizing: border-box; }
				.hud-row {
					display: flex;
					align-items: center;
					justify-content: space-between;
					width: 100%;
					pointer-events: none;
				}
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
				.pill:hover, .pill:focus-within {
					opacity: 1;
					border-color: var(--hairline-strong);
				}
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
					transition: background-color 130ms var(--ease);
				}
				.brand-btn:hover { background: var(--raised); }
				.brand-dot {
					width: 8px;
					height: 8px;
					border-radius: 2px;
					transform: rotate(45deg);
					background: var(--accent);
					flex-shrink: 0;
				}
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
				button.leave-btn:hover { color: var(--danger); background: rgba(248, 113, 113, 0.12); }
				button.primary {
					background: var(--text);
					color: var(--bg);
					border-color: transparent;
					padding: 0 9px;
				}
				button.primary:hover { background: #ffffff; color: var(--bg); }
				button.soft {
					background: var(--raised);
					border-color: var(--hairline);
					color: var(--text);
				}
				button.soft:hover { background: var(--hover); border-color: var(--hairline-strong); }
				button.code-btn {
					padding: 0 7px;
					background: rgba(14, 14, 16, 0.7);
					border-color: var(--hairline);
					color: var(--text);
					font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
					font-size: 11.5px;
					letter-spacing: 0.06em;
					font-variant-numeric: tabular-nums;
				}
				button.code-btn:hover { background: var(--raised); border-color: var(--hairline-strong); }
				button.code-btn svg { color: var(--muted); flex-shrink: 0; }
				button.char-btn {
					padding: 0 8px;
					color: var(--text);
				}
				.char-dot {
					width: 6px;
					height: 6px;
					border-radius: 50%;
					background: var(--accent);
					flex-shrink: 0;
				}
				.char-dot.water { background: var(--water); }
				button.update {
					background: rgba(217, 119, 87, 0.16);
					border-color: rgba(217, 119, 87, 0.45);
					color: var(--accent);
					padding: 0 8px;
				}
				button.update:hover { background: rgba(217, 119, 87, 0.26); color: #f59a7a; }
				input {
					width: 72px;
					height: 24px;
					padding: 0 7px;
					border-radius: 6px;
					border: 1px solid var(--hairline);
					background: rgba(14, 14, 16, 0.78);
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
				.unread-dot {
					position: absolute;
					top: 3px;
					right: 3px;
					width: 6px;
					height: 6px;
					border-radius: 50%;
					background: var(--accent);
				}
				.mini-note {
					padding: 0 4px;
					font-size: 11px;
					color: var(--secondary);
					font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
				}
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
						<button type="button" class="icon-only" id="mapBtn" title="Level map">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M19 12H5m0 0 6 6m-6-6 6-6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="retryBtn" title="Restart level (syncs both players)">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="pauseBtn" title="Pause or resume">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M9.5 5.5v13M14.5 5.5v13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
						</button>
						<button type="button" class="icon-only" id="fsBtn" title="Fullscreen (F11)">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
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
						<button type="button" class="char-btn" id="charBtn" title="Click to swap character (Host) · Alt+Click to toggle Any keys / Strict">
							<span class="char-dot" id="charDot"></span>
							<span id="charText">Fireboy</span>
						</button>
						<button type="button" class="icon-only chat-btn" id="chatBtn" title="Chat (Enter) · Middle or Right-drag to ping">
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
		const lastRoom = localStorage.getItem("fw_last_room");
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
			charBtn: shadow.getElementById("charBtn"),
			charDot: shadow.getElementById("charDot"),
			charText: shadow.getElementById("charText"),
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

		mountChatAndPingLayer();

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
			blurHud();
		});

		shadow.getElementById("minToggle").addEventListener("click", () => {
			state.minimized = !state.minimized;
			updateHud();
		});

		shadow.getElementById("mapBtn").addEventListener("click", () => {
			forceReturnMenu();
			if (state.role && state.peerOnline) sendNet({ type: "cmd", action: "menu" });
			blurHud();
		});

		shadow.getElementById("retryBtn").addEventListener("click", () => {
			forceRetry();
			if (state.role && state.peerOnline && liveGame) {
				if (state.role === "host") {
					hostRunId++;
					lastHostLevelObj = liveGame.m_level || null;
				}
				sendNet({ type: "cmd", action: "retry", level: +liveGame.cur_lev, run: hostRunId });
			}
			blurHud();
		});

		shadow.getElementById("pauseBtn").addEventListener("click", () => {
			discoverLiveGame();
			if (liveLevel) {
				liveLevel.pause = !liveLevel.pause;
				if (state.role && state.peerOnline) {
					sendNet({ type: "cmd", action: "pause", paused: liveLevel.pause });
				}
			}
			blurHud();
		});

		shadow.getElementById("fsBtn").addEventListener("click", () => {
			toggleFullscreen();
			blurHud();
		});

		const saveSyncBtn = shadow.getElementById("saveSyncBtn");
		saveSyncBtn.addEventListener("click", () => {
			saveSyncBtn.style.opacity = "0.5";
			if (!postIpc("sync-browser-save")) {
				saveSyncBtn.style.opacity = "";
			}
			blurHud();
		});

		shadow.getElementById("hostBtn").addEventListener("click", () => {
			connectRoom("host", genCode());
			blurHud();
		});

		const doJoin = () => {
			const c = codeInput.value.trim() || codeInput.placeholder.trim();
			if (c && c.toLowerCase() !== "code" && c.length >= 3) {
				connectRoom("guest", c);
				blurHud();
			}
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
			blurHud();
		});

		hud.charBtn.addEventListener("click", (e) => {
			if (e.altKey) {
				state.autoRemap = !state.autoRemap;
				recomputeLocalInput();
				updateHud();
				blurHud();
				return;
			}
			if (state.role !== "host") return;
			state.hostChar = state.hostChar === "fireboy" ? "watergirl" : "fireboy";
			localStorage.setItem("fw_host_char", state.hostChar);
			resetInputs();
			sendNet({ type: "role-config", hostChar: state.hostChar });
			updateHud();
			blurHud();
		});

		shadow.getElementById("leaveBtn").addEventListener("click", () => {
			disconnectRoom();
			blurHud();
		});

		hud.updateBtn.addEventListener("click", () => {
			hotUpdateOta();
			blurHud();
		});

		// Restore live co-op session seamlessly if booted via hot OTA update
		const hot = window.__FW_HOT_STATE__;
		if (hot) {
			window.__FW_HOT_STATE__ = null;
			if (hot.hostChar) state.hostChar = hot.hostChar;
			if (typeof hot.autoRemap === "boolean") state.autoRemap = hot.autoRemap;
			if (typeof hot.minimized === "boolean") state.minimized = hot.minimized;
			if (Array.isArray(hot.chatHistory)) {
				for (const item of hot.chatHistory) {
					appendChatMessage(item.who, item.text, true);
				}
			}
			if (hot.role && hot.roomCode) {
				discoverLiveGame();
				hostRunId = hot.hostRunId || 0;
				guestRunId = hot.guestRunId || 0;
				lastHostLevelObj = liveLevel || null;
				state.chatOpen = Boolean(hot.chatOpen);
				connectRoom(hot.role, hot.roomCode, { preserveRun: true });
			}
		} else {
			const autoRoom = new URLSearchParams(window.location.search).get("coop");
			if (autoRoom && autoRoom.trim().length >= 3) {
				connectRoom("guest", autoRoom.trim());
			}
		}

		updateHud();
	}

	function blurHud() {
		try {
			document.activeElement?.blur?.();
			window.focus();
		} catch {}
	}

	let lastHudSig = "";

	function updateHud() {
		if (!hud) return;
		const active = Boolean(state.role);
		const myNum = active ? myPlayerNum() : 0;
		const sigKey = `${state.minimized}|${active}|${state.roomCode}|${state.peerOnline}|${state.wsConnected}|${state.p2p}|${state.pingMs}|${state.updateTag}|${state.updateBusy}|${state.unreadChat}|${state.chatOpen}|${myNum}|${state.autoRemap}`;
		if (sigKey === lastHudSig) return;
		lastHudSig = sigKey;

		if (state.minimized) {
			hud.leftTools.hidden = true;
			hud.rightPill.hidden = !state.updateTag;
			hud.idleGroup.hidden = true;
			hud.activeGroup.hidden = true;
			hud.miniNote.hidden = !active;
			if (active) {
				hud.miniNote.textContent = `${state.roomCode}${state.pingMs ? ` · ${state.pingMs}ms` : ""}`;
			}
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
			hud.charText.textContent = myNum === 1 ? "Fireboy" : "Watergirl";
			hud.charDot.className = myNum === 1 ? "char-dot" : "char-dot water";
			const keysMode = state.autoRemap ? "Any keys" : myNum === 1 ? "Arrows only" : "WASD only";
			hud.charBtn.title = `${state.role === "host" ? "Click to swap character · " : ""}Alt+Click keys (${keysMode})`;
			if (state.peerOnline) {
				hud.dot.className = "dot ok";
				const msTxt = state.pingMs ? `${state.pingMs}ms` : "Synced";
				hud.statusText.textContent = state.p2p ? `P2P ${msTxt}` : msTxt;
				hud.statusText.title = state.p2p
					? "Direct peer-to-peer UDP connection (lowest latency)"
					: "Connected via Cloudflare relay";
			} else if (state.wsConnected) {
				hud.dot.className = "dot wait";
				hud.statusText.textContent = state.role === "host" ? "Waiting" : "Joining";
			} else {
				hud.dot.className = "dot";
				hud.statusText.textContent = "Offline";
			}
		}
	}

	// ---------- Real League of Legends Radial Ping Wheel + In-Game Chat ----------

	const PING_ASSET_BASE = window.__CC_PING_BASE__ || `${SERVER_URL}/pings`;
	const PING_TYPES = {
		ping: { label: "Ping", color: "#38bdf8", file: "ping.png", sfx: "ping.ogg" },
		danger: { label: "Danger", color: "#ef4444", angle: -90, file: "danger.png", sfx: "danger.ogg" },
		omw: { label: "On My Way", color: "#38bdf8", angle: -18, file: "omw.png", sfx: "omw.ogg" },
		bait: { label: "Bait", color: "#facc15", angle: 54, file: "bait.png", sfx: "bait.ogg" },
		assist: { label: "Assist Me", color: "#4ade80", angle: 126, file: "assist.png", sfx: "assist.ogg" },
		missing: { label: "Missing", color: "#facc15", angle: -162, file: "missing.png", sfx: "missing.ogg" },
	};
	const WHEEL_KEYS = ["danger", "omw", "bait", "assist", "missing"];
	const pingUrl = (file) => `${PING_ASSET_BASE}/${file}?v=${MOD_VERSION}`;

	let chatUi = null;
	let pingLayer = null;
	let wheelUi = null;
	let audioCtx = null;
	const sfxCache = {};

	function preloadPingAssets() {
		for (const k of Object.keys(PING_TYPES)) {
			const meta = PING_TYPES[k];
			try {
				const img = new Image();
				img.src = pingUrl(meta.file);
			} catch {}
			try {
				const a = new Audio(pingUrl(meta.sfx));
				a.preload = "auto";
				a.volume = 0.36;
				sfxCache[k] = a;
			} catch {}
		}
	}

	function playPingChime(kind) {
		const k = PING_TYPES[kind] ? kind : "ping";
		const cached = sfxCache[k];
		if (cached) {
			try {
				const node = cached.cloneNode();
				node.volume = 0.36;
				const p = node.play();
				if (p && typeof p.catch === "function") {
					p.catch(() => playSynthFallback(k));
				}
				return;
			} catch {}
		}
		playSynthFallback(k);
	}

	function playSynthFallback(kind) {
		try {
			const AC = window.AudioContext || window.webkitAudioContext;
			if (!AC) return;
			if (!audioCtx) audioCtx = new AC();
			if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
			const now = audioCtx.currentTime;
			const seqs = {
				danger: { wave: "sawtooth", notes: [[740, 0, 0.08], [520, 0.09, 0.14]], vol: 0.04 },
				omw: { wave: "sine", notes: [[587, 0, 0.07], [880, 0.06, 0.08], [1175, 0.12, 0.12]], vol: 0.055 },
				bait: { wave: "triangle", notes: [[440, 0, 0.07], [660, 0.07, 0.08], [990, 0.14, 0.13]], vol: 0.065 },
				assist: { wave: "sine", notes: [[523, 0, 0.08], [784, 0.08, 0.14]], vol: 0.055 },
				missing: { wave: "sine", notes: [[698, 0, 0.07], [988, 0.07, 0.08], [830, 0.15, 0.13]], vol: 0.06 },
				ping: { wave: "sine", notes: [[880, 0, 0.06], [1240, 0.06, 0.1]], vol: 0.05 },
			};
			const cfg = seqs[kind] || seqs.ping;
			for (const [freq, start, dur] of cfg.notes) {
				const osc = audioCtx.createOscillator();
				const gain = audioCtx.createGain();
				osc.type = cfg.wave;
				osc.frequency.setValueAtTime(freq, now + start);
				gain.gain.setValueAtTime(cfg.vol, now + start);
				gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
				osc.connect(gain);
				gain.connect(audioCtx.destination);
				osc.start(now + start);
				osc.stop(now + start + dur + 0.02);
			}
		} catch {}
	}

	let cachedStageBox = null;
	window.addEventListener("resize", () => { cachedStageBox = null; }, sig);

	function getStageBox() {
		if (cachedStageBox) return cachedStageBox;
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		discoverLiveGame();
		const sw = liveGame?.stage?.stageWidth || 1120;
		const sh = liveGame?.stage?.stageHeight || 840;
		const scale = Math.min(vw / sw, vh / sh);
		const w = sw * scale;
		const h = sh * scale;
		cachedStageBox = { ox: (vw - w) / 2, oy: (vh - h) / 2, w, h };
		return cachedStageBox;
	}

	function showMapPing(nx, ny, who, kind) {
		if (!pingLayer) return;
		const box = getStageBox();
		const x = box.ox + nx * box.w;
		const y = box.oy + ny * box.h;
		const meta = PING_TYPES[kind] || PING_TYPES.ping;
		const isWater = String(who || "").toLowerCase().includes("water");
		const color = kind && kind !== "ping" ? meta.color : isWater ? "#56a8e8" : "#d97757";
		const el = document.createElement("div");
		el.className = "ping";
		el.style.left = `${x}px`;
		el.style.top = `${y}px`;
		el.style.setProperty("--pcolor", color);
		el.innerHTML = `<span class="ring r1"></span><span class="ring r2"></span><span class="pbadge"><img src="${pingUrl(meta.file)}" alt="" draggable="false" /></span>`;
		pingLayer.appendChild(el);
		playPingChime(kind || "ping");
		setTimeout(() => el.remove(), 2800);
	}

	function renderChatVisibility() {
		if (!chatUi) return;
		chatUi.panel.hidden = !state.chatOpen || !state.role;
		if (hud?.unreadDot) hud.unreadDot.hidden = state.unreadChat <= 0 || state.chatOpen;
	}

	function openChat(focusInput) {
		if (!state.role || !chatUi) return;
		state.chatOpen = true;
		state.unreadChat = 0;
		heldRawKeys.clear();
		recomputeLocalInput();
		renderChatVisibility();
		chatUi.toasts.innerHTML = "";
		if (focusInput) setTimeout(() => chatUi.input.focus(), 10);
	}

	function closeChat() {
		if (!chatUi) return;
		state.chatOpen = false;
		renderChatVisibility();
		chatUi.input.blur();
		blurHud();
	}

	function appendChatMessage(who, text, isSelf) {
		const clean = String(text || "").trim().slice(0, 220);
		if (!clean || !chatUi) return;
		chatHistory.push({ who, text: clean });
		if (chatHistory.length > 60) chatHistory.shift();
		const isWater = String(who || "").toLowerCase().includes("water");
		const color = isWater ? "#56a8e8" : "#d97757";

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

	function mountChatAndPingLayer() {
		if (chatUi || !document.body) return;
		const overlay = document.createElement("div");
		overlay.id = "fw-coop-overlay";
		overlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
		const sh = overlay.attachShadow({ mode: "open" });
		sh.innerHTML = `
			<style>
				:host {
					--bg: #141415;
					--surface: #19191b;
					--raised: #232325;
					--hairline: rgba(237, 237, 237, 0.09);
					--hairline-strong: rgba(237, 237, 237, 0.16);
					--text: #ededed;
					--secondary: #a1a1a6;
					--muted: #85858b;
					--ease: cubic-bezier(0.22, 1, 0.36, 1);
					font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
				}
				* { box-sizing: border-box; }
				#pings { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
				.ping {
					position: fixed;
					transform: translate(-50%, -50%);
					pointer-events: none;
				}
				.ping .pbadge {
					position: absolute;
					left: -24px; top: -24px;
					width: 48px; height: 48px;
					border-radius: 50%;
					background: radial-gradient(circle, rgba(16, 16, 20, 0.72) 0%, rgba(16, 16, 20, 0.25) 65%, transparent 100%);
					display: flex;
					align-items: center;
					justify-content: center;
					animation: popBadge 2.7s var(--ease) forwards;
				}
				.ping .pbadge img {
					width: 42px;
					height: 42px;
					object-fit: contain;
					display: block;
					filter: drop-shadow(0 3px 10px rgba(0, 0, 0, 0.75)) drop-shadow(0 0 6px var(--pcolor));
				}
				.ping .ring {
					position: absolute;
					left: -38px; top: -38px;
					width: 76px; height: 76px;
					border-radius: 50%;
					border: 2.5px solid var(--pcolor);
					animation: pulseRing 1.15s var(--ease) 2 forwards;
				}
				.ping .r2 { animation-delay: 0.22s; }
				.ping .tag {
					position: absolute;
					left: 0; top: 24px;
					transform: translateX(-50%);
					background: var(--surface);
					color: var(--text);
					border: 1px solid var(--hairline-strong);
					border-radius: 5px;
					padding: 2px 7px;
					font-size: 11px;
					font-weight: 500;
					white-space: nowrap;
					box-shadow: 0 4px 12px rgba(0,0,0,0.5);
					animation: fadeOut 2.7s var(--ease) forwards;
				}
				@keyframes popBadge {
					0% { transform: scale(0.45); opacity: 0; }
					10% { transform: scale(1.1); opacity: 1; }
					18%, 78% { transform: scale(1); opacity: 1; }
					100% { transform: scale(0.85); opacity: 0; }
				}
				@keyframes pulseRing {
					0% { transform: scale(0.35); opacity: 0.95; }
					100% { transform: scale(1.55); opacity: 0; }
				}
				@keyframes fadeOut {
					0%, 78% { opacity: 1; }
					100% { opacity: 0; }
				}
				/* Radial League-style Ping Wheel */
				.wheel {
					position: fixed;
					width: 216px;
					height: 216px;
					margin-left: -108px;
					margin-top: -108px;
					border-radius: 50%;
					background: rgba(20, 20, 22, 0.92);
					border: 1px solid rgba(237, 237, 237, 0.18);
					box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 16px 40px rgba(0,0,0,0.65);
					pointer-events: none;
					transform: scale(1);
					transition: transform 110ms var(--ease);
				}
				.wheel-svg {
					position: absolute;
					inset: 0;
					width: 216px;
					height: 216px;
				}
				.wslice {
					position: absolute;
					width: 62px;
					height: 62px;
					margin-left: -31px;
					margin-top: -31px;
					border-radius: 50%;
					display: flex;
					flex-direction: column;
					align-items: center;
					justify-content: center;
					gap: 2px;
					color: var(--scolor);
					opacity: 0.78;
					transform: scale(0.94);
					transition: transform 90ms var(--ease), opacity 90ms var(--ease), background-color 90ms var(--ease);
				}
				.wslice img {
					width: 34px;
					height: 34px;
					object-fit: contain;
					display: block;
					filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.75));
				}
				.wslice span {
					font-size: 9.5px;
					font-weight: 600;
					letter-spacing: 0.03em;
					color: var(--secondary);
					white-space: nowrap;
				}
				.wslice.active {
					opacity: 1;
					transform: scale(1.16);
					background: rgba(255, 255, 255, 0.09);
				}
				.wslice.active img {
					filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.85)) drop-shadow(0 0 8px var(--scolor));
				}
				.wslice.active span { color: var(--text); }
				.wcenter {
					position: absolute;
					left: 50%; top: 50%;
					width: 58px; height: 58px;
					margin-left: -29px; margin-top: -29px;
					border-radius: 50%;
					background: var(--surface);
					border: 1.5px solid var(--hairline-strong);
					display: flex;
					align-items: center;
					justify-content: center;
					text-align: center;
					padding: 4px;
					font-size: 10px;
					font-weight: 600;
					letter-spacing: 0.02em;
					color: var(--text);
					line-height: 1.1;
				}
				.dock {
					position: fixed;
					left: 14px;
					bottom: 14px;
					width: 288px;
					display: flex;
					flex-direction: column;
					gap: 6px;
					pointer-events: none;
				}
				.toasts { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
				.toast {
					pointer-events: auto;
					appearance: none;
					max-width: 288px;
					padding: 7px 10px;
					border-radius: 8px;
					background: var(--surface);
					border: 1px solid var(--hairline-strong);
					box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), 0 8px 20px rgba(0,0,0,0.45);
					color: var(--text);
					font: inherit;
					font-size: 12.5px;
					display: inline-flex;
					align-items: baseline;
					gap: 6px;
					text-align: left;
					cursor: pointer;
				}
				.panel {
					pointer-events: auto;
					background: var(--surface);
					border: 1px solid var(--hairline-strong);
					border-radius: 10px;
					box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 12px 28px rgba(0,0,0,0.55);
					display: flex;
					flex-direction: column;
					overflow: hidden;
				}
				.phead {
					height: 32px;
					padding: 0 10px;
					border-bottom: 1px solid var(--hairline);
					display: flex;
					align-items: center;
					justify-content: space-between;
					font-size: 12px;
					color: var(--secondary);
				}
				.phint { font-size: 11px; color: var(--muted); }
				.pclose {
					appearance: none;
					border: 0;
					background: transparent;
					color: var(--muted);
					cursor: pointer;
					font-size: 14px;
					padding: 2px 4px;
					border-radius: 4px;
				}
				.pclose:hover { background: var(--raised); color: var(--text); }
				.list {
					max-height: 156px;
					min-height: 64px;
					overflow-y: auto;
					padding: 8px 10px;
					display: flex;
					flex-direction: column;
					gap: 5px;
				}
				.msg {
					font-size: 12.5px;
					line-height: 1.35;
					color: var(--text);
					display: flex;
					align-items: baseline;
					gap: 6px;
					word-break: break-word;
				}
				.mdot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; transform: translateY(-1px); }
				.mwho { font-weight: 500; color: var(--secondary); flex-shrink: 0; }
				.mtxt { color: var(--text); }
				.form {
					display: flex;
					gap: 6px;
					padding: 8px;
					border-top: 1px solid var(--hairline);
					background: var(--bg);
				}
				.form input {
					flex: 1;
					height: 30px;
					padding: 0 8px;
					border-radius: 6px;
					border: 1px solid var(--hairline);
					background: var(--surface);
					color: var(--text);
					font: inherit;
					font-size: 12.5px;
					outline: none;
				}
				.form input:focus { border-color: var(--hairline-strong); }
				.form button {
					appearance: none;
					height: 30px;
					padding: 0 10px;
					border-radius: 6px;
					border: 0;
					background: var(--text);
					color: var(--bg);
					font: inherit;
					font-size: 12px;
					font-weight: 500;
					cursor: pointer;
				}
				[hidden] { display: none !important; }
			</style>
			<div id="pings"></div>
			<div class="wheel" id="wheel" hidden>
				<svg class="wheel-svg" viewBox="0 0 216 216" fill="none">
					<circle cx="108" cy="108" r="102" stroke="rgba(237,237,237,0.08)" stroke-width="1"/>
					<line id="wheelLine" x1="108" y1="108" x2="108" y2="108" stroke="#ededed" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
				</svg>
				${WHEEL_KEYS.map((k) => {
					const m = PING_TYPES[k];
					const rad = (m.angle * Math.PI) / 180;
					const lx = Math.round(108 + Math.cos(rad) * 72);
					const ly = Math.round(108 + Math.sin(rad) * 72);
					return `<div class="wslice" data-kind="${k}" style="left:${lx}px;top:${ly}px;--scolor:${m.color}"><img src="${pingUrl(m.file)}" alt="${m.label}" draggable="false" /><span>${m.label}</span></div>`;
				}).join("")}
				<div class="wcenter" id="wheelCenter">Ping</div>
			</div>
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
		preloadPingAssets();
		pingLayer = sh.getElementById("pings");
		wheelUi = {
			el: sh.getElementById("wheel"),
			line: sh.getElementById("wheelLine"),
			center: sh.getElementById("wheelCenter"),
			slices: Object.fromEntries(WHEEL_KEYS.map((k) => [k, sh.querySelector(`.wslice[data-kind="${k}"]`)])),
			open: false,
			anchorX: 0,
			anchorY: 0,
			nx: 0.5,
			ny: 0.5,
			selected: "ping",
		};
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
				const who = myCharName();
				appendChatMessage(who, txt, true);
				sendNet({ type: "chat", who, text: txt });
			}
			// Keep chat open and focused after pressing Enter
			chatUi.input.focus();
		});

		for (const ev of ["keydown", "keyup", "keypress"]) {
			chatUi.input.addEventListener(ev, (e) => {
				e.stopPropagation();
				if (ev === "keydown" && e.key === "Escape") {
					e.preventDefault();
					closeChat();
				}
			});
		}

		// League-style Radial Ping Wheel: hold Middle-click (scroll wheel), Right-click, or Shift+Left-click, drag toward an icon, release to ping!
		function pickWheelSlice(dx, dy) {
			const dist = Math.hypot(dx, dy);
			if (dist < 26) return "ping";
			const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
			let best = "danger";
			let bestDiff = 999;
			for (const k of WHEEL_KEYS) {
				let diff = Math.abs(deg - PING_TYPES[k].angle);
				if (diff > 180) diff = 360 - diff;
				if (diff < bestDiff) {
					bestDiff = diff;
					best = k;
				}
			}
			return best;
		}

		function updateWheelVisual(dx, dy) {
			const sel = pickWheelSlice(dx, dy);
			wheelUi.selected = sel;
			const meta = PING_TYPES[sel] || PING_TYPES.ping;
			const dist = Math.min(62, Math.hypot(dx, dy));
			const ang = Math.atan2(dy, dx);
			wheelUi.line.setAttribute("x2", String(Math.round(108 + Math.cos(ang) * dist)));
			wheelUi.line.setAttribute("y2", String(Math.round(108 + Math.sin(ang) * dist)));
			wheelUi.line.setAttribute("stroke", meta.color);
			wheelUi.center.textContent = meta.label;
			wheelUi.center.style.borderColor = sel === "ping" ? "rgba(237,237,237,0.22)" : meta.color;
			wheelUi.center.style.color = sel === "ping" ? "#ededed" : meta.color;
			for (const k of WHEEL_KEYS) {
				wheelUi.slices[k].classList.toggle("active", k === sel);
			}
		}

		function openWheelAt(clientX, clientY) {
			const box = getStageBox();
			const nx = (clientX - box.ox) / box.w;
			const ny = (clientY - box.oy) / box.h;
			if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
			wheelUi.open = true;
			wheelUi.anchorX = Math.max(116, Math.min(window.innerWidth - 116, clientX));
			wheelUi.anchorY = Math.max(116, Math.min(window.innerHeight - 116, clientY));
			wheelUi.nx = Math.round(nx * 1000) / 1000;
			wheelUi.ny = Math.round(ny * 1000) / 1000;
			wheelUi.el.style.left = `${wheelUi.anchorX}px`;
			wheelUi.el.style.top = `${wheelUi.anchorY}px`;
			wheelUi.el.hidden = false;
			updateWheelVisual(0, 0);
			return true;
		}

		function closeWheel(commit) {
			if (!wheelUi || !wheelUi.open) return;
			const kind = wheelUi.selected || "ping";
			const nx = wheelUi.nx;
			const ny = wheelUi.ny;
			wheelUi.open = false;
			wheelUi.el.hidden = true;
			if (commit) {
				const who = myCharName();
				showMapPing(nx, ny, who, kind);
				sendNet({ type: "ping-mark", nx, ny, who, kind });
			}
		}

		window.addEventListener("contextmenu", (e) => {
			if (!state.role) return;
			const path = e.composedPath ? e.composedPath() : [];
			if (path.some((el) => el && (el.id === "fw-coop-hud" || el.id === "fw-coop-overlay"))) return;
			e.preventDefault();
		}, sig);

		window.addEventListener("auxclick", (e) => {
			if (!state.role || e.button !== 1) return;
			const path = e.composedPath ? e.composedPath() : [];
			if (path.some((el) => el && (el.id === "fw-coop-hud" || el.id === "fw-coop-overlay"))) return;
			e.preventDefault();
		}, sigCap);

		window.addEventListener("mousedown", (e) => {
			const path = e.composedPath ? e.composedPath() : [];
			const inUi = path.some((el) => el && (el.id === "fw-coop-hud" || el.id === "fw-coop-overlay"));
			// Clicking on the game canvas blurs chat input so movement keys work while chat stays open
			if (!inUi && state.chatOpen && isTypingInHud()) {
				chatUi.input.blur();
				blurHud();
			}
			if (!state.role || inUi) return;
			const isWheelBtn = e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey);
			if (!isWheelBtn) return;
			if (openWheelAt(e.clientX, e.clientY)) {
				e.preventDefault();
				e.stopPropagation();
			}
		}, sigCap);

		window.addEventListener("mousemove", (e) => {
			if (!wheelUi || !wheelUi.open) return;
			updateWheelVisual(e.clientX - wheelUi.anchorX, e.clientY - wheelUi.anchorY);
		}, sigCap);

		window.addEventListener("mouseup", (e) => {
			if (!wheelUi || !wheelUi.open) return;
			e.preventDefault();
			closeWheel(true);
		}, sigCap);

		window.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && wheelUi?.open) {
				e.preventDefault();
				closeWheel(false);
			}
		}, sigCap);
	}

	// Native Rust browser-save importer callback
	window.__ccImportSaves = (savesByOrigin, overwrite) => {
		const btn = document.getElementById("fw-coop-hud")?.shadowRoot?.getElementById("saveSyncBtn");
		if (btn) btn.style.opacity = "";
		if (!savesByOrigin || typeof savesByOrigin !== "object") return;
		let applied = 0;
		for (const [orig, kv] of Object.entries(savesByOrigin)) {
			if (!kv || typeof kv !== "object") continue;
			if (!orig.toLowerCase().includes("friv.com")) continue;
			for (const [k, v] of Object.entries(kv)) {
				try {
					const existing = localStorage.getItem(k);
					if (overwrite ? existing !== v : existing === null) {
						localStorage.setItem(k, String(v));
						applied++;
					}
				} catch {}
			}
		}
		if (applied > 0) {
			if (hud) hud.checkUpdateBtn.textContent = `Imported ${applied}`;
			setTimeout(() => location.reload(), 650);
		} else if (overwrite && hud) {
			hud.checkUpdateBtn.textContent = "Up to date";
			setTimeout(() => {
				if (hud) hud.checkUpdateBtn.textContent = `v${MOD_VERSION}`;
			}, 1800);
		}
	};

	// Native Rust updater callback
	window.__ccSetUpdate = (tag, status) => {
		if (status === "error") {
			state.updateBusy = false;
			if (hud) hud.updateBtn.textContent = `Retry ${state.updateTag || ""}`.trim();
			return;
		}
		state.updateTag = tag || null;
		updateHud();
	};

	// Live in-game OTA + GitHub update check (runs every 30s and on manual click)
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

	startHookInstall();
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", mountHud, { once: true, signal: ac.signal });
	} else {
		mountHud();
	}

	window.__CRYSTAL_COOP__ = {
		version: MOD_VERSION,
		state,
		connectRoom,
		disconnectRoom,
		forceStartLevel,
		forceReturnMenu,
		discoverLiveGame,
		showMapPing,
		hotUpdateOta,
		disposeSelf,
		getHooked: () => hooked,
		hasGame: () => Boolean(discoverLiveGame()),
		hasLevel: () => Boolean(liveLevel),
		getPlayers: () =>
			liveLevel?.pers1 && liveLevel?.pers2
				? { p1: readBodyVec(liveLevel.pers1), p2: readBodyVec(liveLevel.pers2) }
				: null,
	};
})();
