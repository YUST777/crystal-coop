const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crystalApi", {
	getConfig: () => ipcRenderer.invoke("get-config"),
	saveConfig: (patch) => ipcRenderer.invoke("save-config", patch),
	setMode: (mode) => ipcRenderer.invoke("set-mode", mode),
	setSettingsOpen: (open) => ipcRenderer.invoke("set-settings-open", open),
	loadGameUrl: (url) => ipcRenderer.invoke("load-game-url", url),
	reloadGame: () => ipcRenderer.invoke("reload-game"),
	focusGame: () => ipcRenderer.invoke("focus-game"),
	sendRemoteKey: (type, keyCode) =>
		ipcRenderer.send("remote-key", { type, keyCode }),
	releaseAllRemoteKeys: () => ipcRenderer.send("remote-release-all"),
	copyText: (text) => ipcRenderer.invoke("copy-text", text),
	openExternal: (url) => ipcRenderer.invoke("open-external", url),
	onGameStatus: (cb) => {
		const handler = (_ev, data) => cb(data);
		ipcRenderer.on("game-status", handler);
		return () => ipcRenderer.removeListener("game-status", handler);
	},
});
