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

	// ---------- Brave-Style Ad & Tracker Shield ----------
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

	const SERVER_URL = "https://crystal-coop.yousefmsmsallah.workers.dev";
	const MOD_VERSION = "3.5.0";
	const APP_VERSION = window.__CC_APP_VERSION__ || MOD_VERSION;

	const state = {
		role: null, // "host" | "guest" | null
		roomCode: null,
		hostChar: localStorage.getItem("fw_host_char") === "watergirl" ? "watergirl" : "fireboy",
		autoRemap: true,
		peerOnline: false,
		wsConnected: false,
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
	let pingTimer = null;
	let reconnectTimer = null;
	let lastWorldSentAt = 0;
	let worldTickCount = 0;
	let mechProtoHooked = false;
	let remoteMechState = null;
	let hostRunId = 0;
	let lastHostLevelObj = null;
	let guestRunId = 0;

	function resetSyncTrackers() {
		remoteMechState = null;
		worldTickCount = 0;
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
		const origCheck = MP.bound__checkState;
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

	function sendNet(obj) {
		if (ws && ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify(obj));
		}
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
			body.SetXForm(new NS.Box2D.Common.Math.b2Vec2(px, py), targetAng);
			body.SetLinearVelocity(new NS.Box2D.Common.Math.b2Vec2(tvx, tvy));
			body.WakeUp();
		} else if (dist > blendDist || angDiff > 0.06) {
			body.SetXForm(
				new NS.Box2D.Common.Math.b2Vec2(pos.x + dx * blendFactor, pos.y + dy * blendFactor),
				curAng + (targetAng - curAng) * blendFactor,
			);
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
				sendNet({ type: "in", p: myNum, l, r, u });
			}
		}
	}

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
			const orig = GP.bound__StartGame;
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

		if (typeof GP.bound__RetryGame === "function") {
			const orig = GP.bound__RetryGame;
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

		if (typeof GP.bound__EndGame === "function") {
			const orig = GP.bound__EndGame;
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

		if (typeof GP.bound__GameOver === "function") {
			const orig = GP.bound__GameOver;
			GP.bound__GameOver = function (...args) {
				liveGame = this;
				// 100% Host-authoritative: Guest never dies locally from lag/desync;
				// only Host triggers GameOver and broadcasts it.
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

		if (typeof GP.bound__keyPressed === "function") {
			const orig = GP.bound__keyPressed;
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

		if (typeof GP.bound__keyReleased === "function") {
			const orig = GP.bound__keyReleased;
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

		if (typeof LP.bound__transportObject === "function") {
			const origTp = LP.bound__transportObject;
			LP.bound__transportObject = function (body, portal, ...rest) {
				// 100% Host-authoritative portals: Guest NEVER runs local portal teleports.
				// Host teleports both players + boxes cleanly and broadcasts instant "tp" snap.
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

		if (typeof LP.bound__applyPortalForce === "function") {
			const origForce = LP.bound__applyPortalForce;
			LP.bound__applyPortalForce = function (body, portal, ...rest) {
				// Guest never runs local portal suction so nobody gets pulled into a portal wall.
				if (state.role === "guest" && state.peerOnline) return;
				return origForce.call(this, body, portal, ...rest);
			};
		}

		if (typeof LP.bound__Update === "function") {
			const orig = LP.bound__Update;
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
					// 30 Hz authoritative Host world broadcast (~33ms)
					if (now - lastWorldSentAt >= 33) {
						lastWorldSentAt = now;
						worldTickCount++;
						const includeSleeping = worldTickCount % 3 === 0;
						const dyn = [];
						const bodies = getDynamicBodies(this);
						for (let i = 0; i < bodies.length; i++) {
							const b = bodies[i];
							if (!includeSleeping && b.IsSleeping && b.IsSleeping()) continue;
							const pos = b.GetPosition();
							const vel = b.GetLinearVelocity();
							dyn.push([i, r3(pos.x), r3(pos.y), r3(vel.x), r3(vel.y), r3(b.GetAngle())]);
						}
						const mech = [];
						if (this.myMechanisms) {
							for (const k of Object.keys(this.myMechanisms)) {
								const m = this.myMechanisms[k];
								if (!m) continue;
								mech.push([
									String(m._index !== undefined ? m._index : k),
									m.outputActive ? 1 : 0,
									m.timedActive ? 1 : 0,
									r3(m._value || 0),
								]);
							}
						}
						sendNet({
							type: "world",
							lvl: liveGame ? +liveGame.cur_lev : 0,
							run: hostRunId,
							p1: readBodyVec(this.pers1),
							p2: readBodyVec(this.pers2),
							dyn,
							mech,
						});
					}
				}
				return result;
			};
		}

		discoverLiveGame();
		updateHud();
	}

	const hookPoll = setInterval(() => {
		const ns = findGameNS();
		if (ns) {
			clearInterval(hookPoll);
			installHooks(ns);
		}
	}, 50);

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
	});

	window.addEventListener("keyup", (e) => {
		if (!state.role) return;
		const kc = getMoveKeyCode(e);
		if (!MOVE_KEYCODES.has(kc)) return;
		heldRawKeys.delete(kc);
		recomputeLocalInput();
	});

	window.addEventListener("blur", () => {
		if (!state.role) return;
		heldRawKeys.clear();
		recomputeLocalInput();
	});

	// ---------- WebSocket Room ----------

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

	function connectRoom(role, rawCode) {
		disconnectRoom();
		const code = String(rawCode || "")
			.trim()
			.toUpperCase()
			.replace(/[^A-Z0-9-]/g, "");
		if (code.length < 3) return;

		state.role = role;
		state.roomCode = code;
		localStorage.setItem("fw_last_room", code);
		updateHud();

		const wsBase = SERVER_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
		ws = new WebSocket(`${wsBase}/api/ws?room=FW-${encodeURIComponent(code)}&role=${role}`);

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
				return;
			}
			if (msg.type === "welcome") {
				state.peerOnline = Boolean(msg.peerPresent);
				if (state.role === "host" && state.peerOnline) onPeerConnectedAsHost();
				updateHud();
				return;
			}
			if (msg.type === "peer-joined") {
				state.peerOnline = true;
				if (state.role === "host") onPeerConnectedAsHost();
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

			const leadSec = Math.min(0.05, (state.pingMs || 24) / 2000);

			// Backwards-compatible: if an older Guest client still sends "me", Host reads ONLY its inputs
			// and NEVER lets Guest overwrite Host's authoritative physics positions.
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
					for (const item of msg.mech) {
						nextMech[String(item[0])] = {
							active: Boolean(item[1]),
							timed: Boolean(item[2]),
							val: typeof item[3] === "number" ? item[3] : 0,
						};
					}
					remoteMechState = nextMech;
				}

				// 100% Host-authoritative: Guest smoothly mirrors BOTH players & all bodies from Host.
				if (Array.isArray(msg.p1)) {
					const np = isNearAnyPortal(liveLevel, msg.p1[0], msg.p1[1], 2.2);
					applyBodySync(liveLevel.pers1, msg.p1[0], msg.p1[1], msg.p1[2], msg.p1[3], null, 0.9, 0.06, 0.6, np ? 0 : leadSec);
					clearStuckPortalMask(liveLevel, liveLevel.pers1, false);
				}
				if (Array.isArray(msg.p2)) {
					const np = isNearAnyPortal(liveLevel, msg.p2[0], msg.p2[1], 2.2);
					applyBodySync(liveLevel.pers2, msg.p2[0], msg.p2[1], msg.p2[2], msg.p2[3], null, 0.9, 0.06, 0.6, np ? 0 : leadSec);
					clearStuckPortalMask(liveLevel, liveLevel.pers2, false);
				}
				if (Array.isArray(msg.dyn)) {
					const bodies = getDynamicBodies(liveLevel);
					for (const item of msg.dyn) {
						const b = bodies[item[0]];
						if (b) {
							applyBodySync(b, item[1], item[2], item[3], item[4], item[5], 0.65, 0.05, 0.65, leadSec);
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
					if (state.role === r && state.roomCode === c) connectRoom(r, c);
				}, 2000);
			}
		};
	}

	function onPeerConnectedAsHost() {
		sendNet({ type: "role-config", hostChar: state.hostChar });
		if (liveGame && liveLevel && liveGame.cur_lev > 0) {
			sendNet({ type: "cmd", action: "start", level: +liveGame.cur_lev });
		}
	}

	// ---------- 1:1 HiDPI Viewport Alignment ----------

	function applyViewportStyle() {
		const style = document.createElement("style");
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
		const sharpen = () => {
			try {
				const sp = document.getElementById("spinner");
				if (sp && document.getElementById("stage0")) sp.style.display = "none";
				const st = window.flash?.display?.Stage?.sTimelineObjects?.find(Boolean)?.stage;
				if (st) st.quality = "best";
			} catch {}
		};
		window.addEventListener("resize", () => setTimeout(sharpen, 150));
		setTimeout(sharpen, 1200);
	}

	// ---------- Unslopped Graphite Top Bar ----------

	let hud = null;

	function mountHud() {
		if (hud || !document.body) return;
		applyViewportStyle();

		const host = document.createElement("div");
		host.id = "fw-coop-hud";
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
					--accent: #d97757;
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
					transform: rotate(45deg);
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
				button.primary {
					background: var(--text);
					color: var(--bg);
					border-color: transparent;
				}
				button.primary:hover { background: #ffffff; }
				button.quiet {
					background: transparent;
					border-color: transparent;
					color: var(--secondary);
				}
				button.quiet:hover { background: var(--raised); color: var(--text); }
				button.update {
					background: var(--raised);
					border-color: rgba(217, 119, 87, 0.45);
					color: var(--accent);
				}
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
					<span id="brandLabel">Fireboy &amp; Watergirl</span>
				</span>
				<button type="button" class="ver-btn" id="checkUpdateBtn" title="Click to check for updates">v${MOD_VERSION}</button>

				<span class="row" id="fullWrap">
					<span class="sep"></span>
					<button type="button" class="icon-only" id="mapBtn" title="Back to level map">
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M19 12H5m0 0 6 6m-6-6 6-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
					</button>
					<button type="button" class="icon-only" id="retryBtn" title="Restart level">
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
					</button>
					<button type="button" class="icon-only" id="pauseBtn" title="Pause or resume">
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M10 5v14M14 5v14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
					</button>
					<button type="button" class="icon-only" id="fsBtn" title="Fullscreen (F11)">
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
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
						<button type="button" id="charBtn" title="Swap character (Host)">Fireboy</button>
						<button type="button" class="quiet" id="remapBtn" title="Any movement keys or strict">Any keys</button>
						<button type="button" class="icon-only chat-btn" id="chatBtn" title="Chat (Enter) · Right-click map to ping">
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
		const lastRoom = localStorage.getItem("fw_last_room");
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
			charBtn: shadow.getElementById("charBtn"),
			remapBtn: shadow.getElementById("remapBtn"),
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
			blurHud();
		});

		hud.charBtn.addEventListener("click", () => {
			if (state.role !== "host") return;
			state.hostChar = state.hostChar === "fireboy" ? "watergirl" : "fireboy";
			localStorage.setItem("fw_host_char", state.hostChar);
			resetInputs();
			sendNet({ type: "role-config", hostChar: state.hostChar });
			updateHud();
			blurHud();
		});

		hud.remapBtn.addEventListener("click", () => {
			state.autoRemap = !state.autoRemap;
			recomputeLocalInput();
			updateHud();
			blurHud();
		});

		shadow.getElementById("leaveBtn").addEventListener("click", () => {
			disconnectRoom();
			blurHud();
		});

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

		const autoRoom = new URLSearchParams(window.location.search).get("coop");
		if (autoRoom && autoRoom.trim().length >= 3) {
			connectRoom("guest", autoRoom.trim());
		}
	}

	function blurHud() {
		try {
			document.activeElement?.blur?.();
			window.focus();
		} catch {}
	}

	function updateHud() {
		if (!hud) return;
		const active = Boolean(state.role);

		if (state.minimized) {
			hud.fullWrap.hidden = true;
			hud.brandLabel.textContent = active
				? `${state.roomCode}${state.pingMs ? ` · ${state.pingMs} ms` : ""}`
				: "Fireboy & Watergirl";
			return;
		}

		hud.fullWrap.hidden = false;
		hud.brandLabel.textContent = "Fireboy & Watergirl";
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
			if (hud.unreadDot) hud.unreadDot.hidden = state.unreadChat <= 0 || state.chatOpen;
			const myNum = myPlayerNum();
			hud.charBtn.textContent = myNum === 1 ? "Fireboy" : "Watergirl";
			hud.remapBtn.textContent = state.autoRemap
				? "Any keys"
				: myNum === 1
					? "Arrows"
					: "WASD";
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

	// ---------- League-Style Radial Ping Wheel + In-Game Chat ----------

	const PING_TYPES = {
		ping: {
			label: "Ping",
			color: "#d97757",
			svg: `<svg viewBox="0 0 32 32" fill="none"><circle cx="16" cy="16" r="7" stroke="currentColor" stroke-width="2.4"/><path d="M16 4v5M16 23v5M4 16h5M23 16h5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="16" cy="16" r="2.2" fill="currentColor"/></svg>`,
		},
		danger: {
			label: "Danger",
			color: "#ef4444",
			angle: -90,
			svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M16 4.5 28 25.5H4L16 4.5Z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/><path d="M16 12v6.5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><circle cx="16" cy="22.3" r="1.6" fill="currentColor"/></svg>`,
		},
		omw: {
			label: "On My Way",
			color: "#38bdf8",
			angle: -18,
			svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M6 16h18m0 0-6.5-6.5M24 16l-6.5 6.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 10.5 16.5 16 11 21.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/></svg>`,
		},
		bait: {
			label: "Bait",
			color: "#facc15",
			angle: 54,
			// Classic old LoL golden fishing hook ping (top eyelet, curved J-shank, barbed hook point)
			svg: `<svg viewBox="0 0 32 32" fill="none"><circle cx="19" cy="6.5" r="2.7" stroke="currentColor" stroke-width="2.4"/><path d="M19 9.5v10.2c0 3.7-2.8 6.5-6.3 6.5-3.4 0-6.2-2.7-6.2-6.2 0-1.9.7-3.6 2-5.1l2.8 2.8" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 14.9 7.8 19.6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M19 11v7.8c0 2.5-1.8 4.6-4.2 5.1" stroke="#fef9c3" stroke-width="1.1" stroke-linecap="round" opacity="0.75"/></svg>`,
		},
		assist: {
			label: "Assist Me",
			color: "#4ade80",
			angle: 126,
			svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M9 26V6" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M9 7h14l-3.2 4.8L23 16.5H9V7Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M6 26h7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
		},
		missing: {
			label: "Missing",
			color: "#f59e0b",
			angle: -162,
			svg: `<svg viewBox="0 0 32 32" fill="none"><path d="M10.5 11.4C10.5 8.2 13 6 16.2 6c3.3 0 5.6 2 5.6 4.8 0 2.1-1.1 3.5-3.2 4.7-1.7 1-2.5 1.8-2.5 3.6v.9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="16.1" cy="24.5" r="2.1" fill="currentColor"/></svg>`,
		},
	};
	const WHEEL_KEYS = ["danger", "omw", "bait", "assist", "missing"];

	let chatUi = null;
	let pingLayer = null;
	let wheelUi = null;
	let audioCtx = null;

	function playPingChime(kind) {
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

	function getStageBox() {
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		discoverLiveGame();
		const sw = liveGame?.stage?.stageWidth || 1120;
		const sh = liveGame?.stage?.stageHeight || 840;
		const scale = Math.min(vw / sw, vh / sh);
		const w = sw * scale;
		const h = sh * scale;
		return { ox: (vw - w) / 2, oy: (vh - h) / 2, w, h };
	}

	function showMapPing(nx, ny, who, kind) {
		if (!pingLayer) return;
		const box = getStageBox();
		const x = box.ox + nx * box.w;
		const y = box.oy + ny * box.h;
		const meta = PING_TYPES[kind] || PING_TYPES.ping;
		const isWater = String(who || "").toLowerCase().includes("water");
		const color = kind && kind !== "ping" ? meta.color : isWater ? "#56a8e8" : "#d97757";
		const tagText = kind && kind !== "ping" ? `${who || "Ping"} · ${meta.label}` : String(who || "Ping");
		const el = document.createElement("div");
		el.className = "ping";
		el.style.left = `${x}px`;
		el.style.top = `${y}px`;
		el.style.setProperty("--pcolor", color);
		el.innerHTML = `<span class="ring r1"></span><span class="ring r2"></span><span class="pbadge">${meta.svg}</span><span class="tag">${tagText.replace(/</g, "&lt;")}</span>`;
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
					left: -19px; top: -19px;
					width: 38px; height: 38px;
					border-radius: 50%;
					background: rgba(20, 20, 22, 0.92);
					border: 2px solid var(--pcolor);
					color: var(--pcolor);
					display: flex;
					align-items: center;
					justify-content: center;
					box-shadow: 0 6px 18px rgba(0,0,0,0.55);
					animation: popBadge 2.7s var(--ease) forwards;
				}
				.ping .pbadge svg { width: 22px; height: 22px; display: block; }
				.ping .ring {
					position: absolute;
					left: -34px; top: -34px;
					width: 68px; height: 68px;
					border-radius: 50%;
					border: 2px solid var(--pcolor);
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
					width: 56px;
					height: 56px;
					margin-left: -28px;
					margin-top: -28px;
					border-radius: 50%;
					display: flex;
					flex-direction: column;
					align-items: center;
					justify-content: center;
					gap: 2px;
					color: var(--scolor);
					opacity: 0.72;
					transform: scale(0.94);
					transition: transform 90ms var(--ease), opacity 90ms var(--ease), background-color 90ms var(--ease);
				}
				.wslice svg { width: 28px; height: 28px; display: block; }
				.wslice span {
					font-size: 9.5px;
					font-weight: 600;
					letter-spacing: 0.03em;
					color: var(--secondary);
					white-space: nowrap;
				}
				.wslice.active {
					opacity: 1;
					transform: scale(1.14);
					background: rgba(255, 255, 255, 0.07);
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
					return `<div class="wslice" data-kind="${k}" style="left:${lx}px;top:${ly}px;--scolor:${m.color}">${m.svg}<span>${m.label}</span></div>`;
				}).join("")}
				<div class="wcenter" id="wheelCenter">Ping</div>
			</div>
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
			if (!txt) {
				closeChat();
				return;
			}
			const who = myCharName();
			appendChatMessage(who, txt, true);
			sendNet({ type: "chat", who, text: txt });
			closeChat();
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

		// League-style Radial Ping Wheel: hold Right-click (or Shift+Left-click), drag toward an icon, release to ping!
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
		});

		window.addEventListener("mousedown", (e) => {
			if (!state.role) return;
			const isWheelBtn = e.button === 2 || (e.button === 0 && e.shiftKey);
			if (!isWheelBtn) return;
			const path = e.composedPath ? e.composedPath() : [];
			if (path.some((el) => el && (el.id === "fw-coop-hud" || el.id === "fw-coop-overlay"))) return;
			if (openWheelAt(e.clientX, e.clientY)) {
				e.preventDefault();
				e.stopPropagation();
			}
		}, true);

		window.addEventListener("mousemove", (e) => {
			if (!wheelUi || !wheelUi.open) return;
			updateWheelVisual(e.clientX - wheelUi.anchorX, e.clientY - wheelUi.anchorY);
		}, true);

		window.addEventListener("mouseup", (e) => {
			if (!wheelUi || !wheelUi.open) return;
			e.preventDefault();
			closeWheel(true);
		}, true);

		window.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && wheelUi?.open) {
				e.preventDefault();
				closeWheel(false);
			}
		}, true);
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
			if (hud) hud.brandLabel.textContent = `Imported ${applied} saves`;
			setTimeout(() => location.reload(), 650);
		} else if (overwrite && hud) {
			const prev = hud.brandLabel.textContent;
			hud.brandLabel.textContent = "Up to date";
			setTimeout(() => {
				if (hud) hud.brandLabel.textContent = prev;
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
	setTimeout(() => pollLiveOtaVersion(false), 4000);
	setInterval(() => pollLiveOtaVersion(false), 30000);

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
		showMapPing,
		getHooked: () => hooked,
		hasGame: () => Boolean(discoverLiveGame()),
		hasLevel: () => Boolean(liveLevel),
		getPlayers: () =>
			liveLevel?.pers1 && liveLevel?.pers2
				? { p1: readBodyVec(liveLevel.pers1), p2: readBodyVec(liveLevel.pers2) }
				: null,
	};
})();
