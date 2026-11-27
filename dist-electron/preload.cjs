//#region electron/preload.ts
var { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("electronAPI", {
	platform: process.platform,
	checkTool: (command, isHttp) => ipcRenderer.invoke("check-tool", command, isHttp),
	executeTool: (command, isHttp, history) => ipcRenderer.invoke("execute-tool", command, isHttp, history),
	executeCloudTool: (tool, history) => ipcRenderer.invoke("execute-cloud-tool", tool, history),
	executeAgentCommand: (command) => ipcRenderer.invoke("execute-agent-command", command),
	listWorkspaceFiles: (projectRoot) => ipcRenderer.invoke("list-workspace-files", projectRoot),
	readWorkspaceFile: (filePath, projectRoot) => ipcRenderer.invoke("read-workspace-file", filePath, projectRoot),
	openProjectFolder: () => ipcRenderer.invoke("open-project-folder"),
	streamTool: (tool, history, reqId) => ipcRenderer.send("stream-tool", tool, history, reqId),
	cancelStream: (reqId) => ipcRenderer.send("cancel-stream", reqId),
	onStreamChunk: (callback) => ipcRenderer.on("stream-chunk", (_event, reqId, chunk) => callback(reqId, chunk)),
	onStreamEnd: (callback) => ipcRenderer.on("stream-end", (_event, reqId, error) => callback(reqId, error)),
	offStreamChunk: () => ipcRenderer.removeAllListeners("stream-chunk"),
	offStreamEnd: () => ipcRenderer.removeAllListeners("stream-end"),
	getConfig: () => ipcRenderer.invoke("get-config"),
	saveConfig: (config) => ipcRenderer.invoke("save-config", config),
	getThreads: () => ipcRenderer.invoke("get-threads"),
	saveThreads: (threads) => ipcRenderer.invoke("save-threads", threads),
	scanTools: () => ipcRenderer.invoke("scan-tools"),
	checkOllamaLocal: () => ipcRenderer.invoke("check-ollama-local"),
	getProviderModels: (toolId) => ipcRenderer.invoke("get-provider-models", toolId),
	createTerminal: (id, cwd) => ipcRenderer.send("terminal-create", id, cwd),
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
