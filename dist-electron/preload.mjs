import { createRequire as e } from "node:module";
//#endregion
//#region electron/preload.ts
var { contextBridge: t, ipcRenderer: n } = (/* @__PURE__ */ e(import.meta.url))("electron");
t.exposeInMainWorld("electronAPI", {
	checkTool: (e, t) => n.invoke("check-tool", e, t),
	executeTool: (e, t, r) => n.invoke("execute-tool", e, t, r),
	executeCloudTool: (e, t) => n.invoke("execute-cloud-tool", e, t),
	streamTool: (e, t, r) => n.send("stream-tool", e, t, r),
	onStreamChunk: (e) => n.on("stream-chunk", (t, n, r) => e(n, r)),
	onStreamEnd: (e) => n.on("stream-end", (t, n, r) => e(n, r)),
	offStreamChunk: () => n.removeAllListeners("stream-chunk"),
	offStreamEnd: () => n.removeAllListeners("stream-end"),
	getConfig: () => n.invoke("get-config"),
	saveConfig: (e) => n.invoke("save-config", e),
	getThreads: () => n.invoke("get-threads"),
	saveThreads: (e) => n.invoke("save-threads", e),
	scanTools: () => n.invoke("scan-tools"),
	createTerminal: (e) => n.send("terminal-create", e),
	writeTerminal: (e, t) => n.send("terminal-write", e, t),
	resizeTerminal: (e, t, r) => n.send("terminal-resize", e, t, r),
	killTerminal: (e) => n.send("terminal-kill", e),
	onTerminalData: (e) => {
		n.on("terminal-on-data", (t, n, r) => e(n, r));
	},
	offTerminalData: () => {
		n.removeAllListeners("terminal-on-data");
	},
	windowMinimize: () => n.invoke("window-minimize"),
	windowMaximize: () => n.invoke("window-maximize"),
	windowClose: () => n.invoke("window-close"),
	onWindowMaximizeChange: (e) => {
		n.on("window-maximized", (t, n) => e(n));
	},
	offWindowMaximizeChange: () => {
		n.removeAllListeners("window-maximized");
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
