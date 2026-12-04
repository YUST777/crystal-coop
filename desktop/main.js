const {
	app,
	BrowserWindow,
	WebContentsView,
	ipcMain,
	session,
	clipboard,
	shell,
} = require("electron");
const path = require("path");
const fs = require("fs");

const DEFAULT_GAME_URL =
	"https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html";
const DEFAULT_SERVER_URL =
	process.env.CRYSTAL_COOP_SERVER_URL ||
	"https://crystal-coop.yousefmsmsallah.workers.dev";

const TOPBAR_HEIGHT = 56;
const SETTINGS_BAR_HEIGHT = 112;

const ALLOWED_KEYS = new Set([
	"W",
	"A",
	"S",
	"D",
	"Up",
	"Down",
	"Left",
	"Right",
	"Space",
	"Return",
	"Escape",
	"P",
	"R",
]);

let mainWindow = null;
let gameView = null;
let currentMode = "host"; // "host" | "guest"
let settingsOpen = false;
const heldRemoteKeys = new Set();

function getConfigPath() {
	return path.join(app.getPath("userData"), "config.json");
}

function loadConfig() {
	const defaults = {
		serverUrl: DEFAULT_SERVER_URL,
		gameUrl: DEFAULT_GAME_URL,
		hostCharacter: "fireboy",
	};
	try {
		const raw = fs.readFileSync(getConfigPath(), "utf8");
		const parsed = JSON.parse(raw);
		return {
			serverUrl:
				typeof parsed.serverUrl === "string" && parsed.serverUrl.trim()
					? parsed.serverUrl.trim().replace(/\/+$/, "")
					: defaults.serverUrl,
			gameUrl:
				typeof parsed.gameUrl === "string" && parsed.gameUrl.trim()
					? parsed.gameUrl.trim()
					: defaults.gameUrl,
			hostCharacter:
				parsed.hostCharacter === "watergirl" ? "watergirl" : "fireboy",
		};
	} catch {
		return defaults;
	}
}

function saveConfig(patch) {
	const next = { ...loadConfig(), ...patch };
	if (next.serverUrl) {
		next.serverUrl = next.serverUrl.trim().replace(/\/+$/, "");
	}
	try {
		fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
		fs.writeFileSync(getConfigPath(), JSON.stringify(next, null, 2), "utf8");
	} catch (err) {
		console.error("Failed to save config:", err);
	}
	return next;
}

function layoutGameView() {
	if (!mainWindow || !gameView) return;
	const [width, height] = mainWindow.getContentSize();
	if (currentMode !== "host") {
		gameView.setVisible(false);
		return;
	}
	const topOffset = settingsOpen ? SETTINGS_BAR_HEIGHT : TOPBAR_HEIGHT;
	gameView.setVisible(true);
	gameView.setBounds({
		x: 0,
		y: topOffset,
		width: Math.max(0, width),
		height: Math.max(0, height - topOffset),
	});
}

function releaseAllRemoteKeys() {
	if (!gameView || gameView.webContents.isDestroyed()) {
		heldRemoteKeys.clear();
		return;
	}
	for (const keyCode of heldRemoteKeys) {
		try {
			gameView.webContents.sendInputEvent({ type: "keyUp", keyCode });
		} catch {}
	}
	heldRemoteKeys.clear();
}

function createWindow() {
	const cfg = loadConfig();

	mainWindow = new BrowserWindow({
		width: 1280,
		height: 820,
		minWidth: 920,
		minHeight: 620,
		backgroundColor: "#0c0e16",
		title: "Crystal Co-op — Fireboy & Watergirl",
		icon: path.join(__dirname, "build", "icon.png"),
		autoHideMenuBar: true,
		webPreferences: {
			preload: path.join(__dirname, "preload.js"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
		},
	});

	// Create embedded browser view that loads the real official game URL directly
	gameView = new WebContentsView({
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: false,
		},
	});

	// Keep UA clean (standard Chromium without Electron token)
	const cleanUA = mainWindow.webContents
		.getUserAgent()
		.replace(/\sElectron\/[^\s]+/g, "")
		.replace(/\sCrystal-Coop\/[^\s]+/g, "");
	gameView.webContents.setUserAgent(cleanUA);

	// Prevent random ad/external popups from opening rogue Electron windows
	gameView.webContents.setWindowOpenHandler(({ url }) => {
		if (url.startsWith("https://www.friv.com/")) {
			return { action: "allow" };
		}
		return { action: "deny" };
	});

	gameView.webContents.on("did-start-loading", () => {
		mainWindow?.webContents.send("game-status", { state: "loading" });
	});

	gameView.webContents.on("did-finish-load", () => {
		mainWindow?.webContents.send("game-status", {
			state: "ready",
			url: gameView.webContents.getURL(),
		});
	});

	gameView.webContents.on("did-fail-load", (_ev, code, desc) => {
		if (code === -3) return; // aborted navigation
		mainWindow?.webContents.send("game-status", {
			state: "error",
			message: `${desc} (${code})`,
		});
	});

	mainWindow.contentView.addChildView(gameView);

	// Native zero-dialog WebContents capture for getDisplayMedia in Host renderer
	session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
		if (gameView && !gameView.webContents.isDestroyed()) {
			callback({
				video: gameView.webContents.mainFrame,
				audio: gameView.webContents.mainFrame,
			});
		} else {
			callback({});
		}
	});

	mainWindow.on("resize", layoutGameView);
	mainWindow.on("maximize", layoutGameView);
	mainWindow.on("unmaximize", layoutGameView);
	mainWindow.on("closed", () => {
		releaseAllRemoteKeys();
		mainWindow = null;
		gameView = null;
	});

	mainWindow.loadFile(path.join(__dirname, "renderer.html"));
	layoutGameView();
	gameView.webContents.loadURL(cfg.gameUrl);
}

// IPC Handlers
ipcMain.handle("get-config", () => loadConfig());

ipcMain.handle("save-config", (_ev, patch) => {
	const updated = saveConfig(patch || {});
	return updated;
});

ipcMain.handle("set-mode", (_ev, mode) => {
	currentMode = mode === "guest" ? "guest" : "host";
	if (currentMode !== "host") {
		releaseAllRemoteKeys();
	}
	layoutGameView();
	return currentMode;
});

ipcMain.handle("set-settings-open", (_ev, isOpen) => {
	settingsOpen = Boolean(isOpen);
	layoutGameView();
	return settingsOpen;
});

ipcMain.handle("load-game-url", (_ev, url) => {
	if (!gameView || gameView.webContents.isDestroyed()) return false;
	const trimmed = String(url || "").trim();
	if (!/^https?:\/\//i.test(trimmed)) return false;
	saveConfig({ gameUrl: trimmed });
	gameView.webContents.loadURL(trimmed);
	return true;
});

ipcMain.handle("reload-game", () => {
	if (!gameView || gameView.webContents.isDestroyed()) return false;
	releaseAllRemoteKeys();
	gameView.webContents.reload();
	return true;
});

ipcMain.handle("focus-game", () => {
	if (gameView && !gameView.webContents.isDestroyed() && currentMode === "host") {
		gameView.webContents.focus();
	}
});

ipcMain.on("remote-key", (_ev, payload) => {
	if (!gameView || gameView.webContents.isDestroyed() || currentMode !== "host") {
		return;
	}
	const { type, keyCode } = payload || {};
	if ((type !== "keyDown" && type !== "keyUp") || !ALLOWED_KEYS.has(keyCode)) {
		return;
	}

	if (type === "keyDown") {
		if (heldRemoteKeys.has(keyCode)) return;
		heldRemoteKeys.add(keyCode);
	} else {
		heldRemoteKeys.delete(keyCode);
	}

	try {
		gameView.webContents.sendInputEvent({ type, keyCode });
	} catch (err) {
		console.error("sendInputEvent error:", err);
	}
});

ipcMain.on("remote-release-all", () => {
	releaseAllRemoteKeys();
});

ipcMain.handle("copy-text", (_ev, text) => {
	clipboard.writeText(String(text || ""));
	return true;
});

ipcMain.handle("open-external", (_ev, url) => {
	if (/^https?:\/\//i.test(String(url || ""))) {
		shell.openExternal(String(url));
	}
});

// Allow background video streaming even when window isn't focused
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");

app.whenReady().then(() => {
	createWindow();
	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) createWindow();
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});
