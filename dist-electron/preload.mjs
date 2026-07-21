//#region electron/preload.ts
var { contextBridge, ipcRenderer } = globalThis.require("electron");
contextBridge.exposeInMainWorld("electronAPI", {
	checkTool: (command, isHttp) => ipcRenderer.invoke("check-tool", command, isHttp),
	executeTool: (command, isHttp, prompt) => ipcRenderer.invoke("execute-tool", command, isHttp, prompt),
	getConfig: () => ipcRenderer.invoke("get-config"),
	saveConfig: (config) => ipcRenderer.invoke("save-config", config),
	getThreads: () => ipcRenderer.invoke("get-threads"),
	saveThreads: (threads) => ipcRenderer.invoke("save-threads", threads),
	scanTools: () => ipcRenderer.invoke("scan-tools"),
	createTerminal: (id) => ipcRenderer.send("terminal-create", id),
	writeTerminal: (id, data) => ipcRenderer.send("terminal-write", id, data),
	resizeTerminal: (id, cols, rows) => ipcRenderer.send("terminal-resize", id, cols, rows),
	killTerminal: (id) => ipcRenderer.send("terminal-kill", id),
	onTerminalData: (callback) => {
		ipcRenderer.on("terminal-on-data", (_, id, data) => callback(id, data));
	},
	offTerminalData: () => {
		ipcRenderer.removeAllListeners("terminal-on-data");
	},
	windowMinimize: () => ipcRenderer.invoke("window-minimize"),
	windowMaximize: () => ipcRenderer.invoke("window-maximize"),
	windowClose: () => ipcRenderer.invoke("window-close"),
	onWindowMaximizeChange: (callback) => {
		ipcRenderer.on("window-maximized", (_, isMaximized) => callback(isMaximized));
	},
	offWindowMaximizeChange: () => {
		ipcRenderer.removeAllListeners("window-maximized");
	}
});
window.addEventListener("DOMContentLoaded", () => {
	const replaceText = (selector, text) => {
		const element = document.getElementById(selector);
		if (element) element.innerText = text;
	};
	for (const type of [
		"chrome",
		"node",
		"electron"
	]) replaceText(`${type}-version`, process.versions[type]);
});
//#endregion
export {};
