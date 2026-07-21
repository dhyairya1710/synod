//#region electron/preload.ts
var { contextBridge: e, ipcRenderer: t } = globalThis.require("electron");
e.exposeInMainWorld("electronAPI", {
	checkTool: (e, n) => t.invoke("check-tool", e, n),
	executeTool: (e, n, r) => t.invoke("execute-tool", e, n, r),
	executeCloudTool: (e, n) => t.invoke("execute-cloud-tool", e, n),
	streamCloudTool: (e, n, r) => t.send("stream-cloud-tool", e, n, r),
	onStreamChunk: (e) => t.on("stream-chunk", (t, n, r) => e(n, r)),
	onStreamEnd: (e) => t.on("stream-end", (t, n, r) => e(n, r)),
	offStreamChunk: () => t.removeAllListeners("stream-chunk"),
	offStreamEnd: () => t.removeAllListeners("stream-end"),
	getConfig: () => t.invoke("get-config"),
	saveConfig: (e) => t.invoke("save-config", e),
	getThreads: () => t.invoke("get-threads"),
	saveThreads: (e) => t.invoke("save-threads", e),
	scanTools: () => t.invoke("scan-tools"),
	createTerminal: (e) => t.send("terminal-create", e),
	writeTerminal: (e, n) => t.send("terminal-write", e, n),
	resizeTerminal: (e, n, r) => t.send("terminal-resize", e, n, r),
	killTerminal: (e) => t.send("terminal-kill", e),
	onTerminalData: (e) => {
		t.on("terminal-on-data", (t, n, r) => e(n, r));
	},
	offTerminalData: () => {
		t.removeAllListeners("terminal-on-data");
	},
	windowMinimize: () => t.invoke("window-minimize"),
	windowMaximize: () => t.invoke("window-maximize"),
	windowClose: () => t.invoke("window-close"),
	onWindowMaximizeChange: (e) => {
		t.on("window-maximized", (t, n) => e(n));
	},
	offWindowMaximizeChange: () => {
		t.removeAllListeners("window-maximized");
	}
}), window.addEventListener("DOMContentLoaded", () => {
	let e = (e, t) => {
		let n = document.getElementById(e);
		n && (n.innerText = t);
	};
	for (let t of [
		"chrome",
		"node",
		"electron"
	]) e(`${t}-version`, process.versions[t]);
});
//#endregion
export {};
