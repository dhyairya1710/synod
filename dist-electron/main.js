import { BrowserWindow as e, app as t, dialog as n, ipcMain as r, safeStorage as i } from "electron";
import a from "path";
import o from "fs/promises";
import { randomUUID as s } from "node:crypto";
import { fileURLToPath as c, pathToFileURL as l } from "url";
import * as u from "node-pty";
import d from "fs";
import f from "os";
import { StringDecoder as p } from "node:string_decoder";
import { execFile as m, spawn as h } from "child_process";
import { randomUUID as g } from "crypto";
//#region electron/rendererAccess.ts
function _(e, t) {
	if (!e) return !1;
	try {
		let n = new URL(e), r = new URL(t);
		return n.hash = "", r.hash = "", n.href === r.href;
	} catch {
		return !1;
	}
}
//#endregion
//#region electron/synodEngine.ts
function v(e) {
	let t = "", n = new p("utf8"), r = (t) => {
		let n = t.trim();
		if (n) try {
			let t = JSON.parse(n);
			e.onEvent(t);
		} catch (t) {
			let r = t instanceof Error ? t : Error(String(t));
			e.onMalformedLine?.(n, r);
		}
	};
	return {
		push(e) {
			t += typeof e == "string" ? n.end() + e : n.write(e), t = t.replace(/\r\n/g, "\n");
			let i = t.split("\n");
			t = i.pop() ?? "";
			for (let e of i) r(e);
		},
		flush() {
			let e = t + n.end();
			t = "", e.trim() && r(e);
		}
	};
}
function y(e = [process.cwd()], t = process.env, n = d.existsSync, r = process.platform, i) {
	let o = t.SYNOD_BIN?.trim();
	if (o) return o.includes("/") || r === "win32" && o.includes("\\") ? a.resolve(o) : o;
	let s = r === "win32" ? "synod.exe" : "synod";
	if (i) for (let e of ["bin", ""]) {
		let t = a.join(i, e, s);
		if (n(t)) return t;
	}
	let c = /* @__PURE__ */ new Set();
	for (let t of e) {
		if (!t) continue;
		let e = a.resolve(t);
		if (!c.has(e)) {
			c.add(e);
			for (let t of ["debug", "release"]) {
				let r = a.join(e, "engine", "target", t, s);
				if (n(r)) return r;
			}
		}
	}
	return s;
}
function b(e = process.env) {
	if (process.platform === "win32") return e;
	let t = e.HOME || f.homedir(), n = new Set((e.PATH ?? "/usr/bin:/bin").split(a.delimiter).filter(Boolean));
	for (let r of [
		e.NVM_BIN,
		a.join(t, ".local/bin"),
		a.join(t, ".cargo/bin"),
		"/usr/local/bin"
	]) r && a.isAbsolute(r) && n.add(r);
	return {
		...e,
		PATH: Array.from(n).join(a.delimiter)
	};
}
function x(e, t) {
	return e ? [
		"--db",
		e,
		...t
	] : t;
}
function S(e, t, n) {
	n !== void 0 && n !== "" && e.push(t, String(n));
}
function C(e, t) {
	let n = ["runs"];
	return S(n, "--limit", e), n.push("--json"), x(t, n);
}
function w(e, t) {
	let n = ["status"];
	return S(n, "--run-id", e), n.push("--json"), x(t, n);
}
function T(e) {
	let t = [
		"init",
		"--goal",
		e.goal
	];
	return S(t, "--repo", e.repo), S(t, "--runner", e.runner), S(t, "--plan-runner", e.planRunner), S(t, "--implement-runner", e.implementRunner), S(t, "--verify-runner", e.verifyRunner), S(t, "--model", e.model), S(t, "--max-concurrency", e.maxConcurrency), S(t, "--max-retries", e.maxRetries), S(t, "--verify-cmd", e.verifyCmd), S(t, "--dag-file", e.dagFile), S(t, "--plan-instructions", e.planInstructions), S(t, "--implement-instructions", e.implementInstructions), S(t, "--verify-instructions", e.verifyInstructions), t.push("--json"), x(e.dbPath, t);
}
function E(e, t, n) {
	let r = [
		"approve",
		"--step",
		e
	];
	return S(r, "--run", t), r.push("--json"), x(n, r);
}
function D(e, t, n, r) {
	let i = [
		"fix",
		"--step",
		e,
		"--reason",
		t
	];
	return S(i, "--run-id", n), i.push("--json"), x(r, i);
}
function O(e) {
	let t = ["run"];
	return S(t, "--run-id", e.runId), S(t, "--step", e.step), S(t, "--directive", e.directive), S(t, "--handoff-file", e.handoffFile), e.auto === !0 && t.push("--auto"), typeof e.maxTurns == "number" && e.maxTurns > 0 && t.push("--max-turns", String(e.maxTurns)), t.push("--stream-json"), x(e.dbPath, t);
}
var k = class {
	resourcesPath;
	searchRoots;
	defaultDbPath;
	activeRuns = /* @__PURE__ */ new Map();
	constructor(e = {}) {
		this.resourcesPath = e.resourcesPath, this.searchRoots = e.searchRoots ?? [process.cwd()], this.defaultDbPath = e.defaultDbPath;
	}
	resolveBinary() {
		return y(this.searchRoots, process.env, void 0, process.platform, this.resourcesPath);
	}
	activeRunCount() {
		return this.activeRuns.size;
	}
	execJson(e, t) {
		let n = this.resolveBinary();
		return new Promise((r, i) => {
			m(n, e, {
				cwd: t,
				env: b(),
				maxBuffer: 20 * 1024 * 1024
			}, (e, t, n) => {
				if (e) {
					let r = n.trim() || t.trim() || e.message;
					i(Error(r));
					return;
				}
				try {
					r(JSON.parse(t));
				} catch (e) {
					let t = e instanceof Error ? e.message : String(e);
					i(/* @__PURE__ */ Error(`Invalid JSON output from synod CLI: ${t}`));
				}
			});
		});
	}
	listRuns(e) {
		return this.execJson(C(e, this.defaultDbPath));
	}
	getStatus(e) {
		return this.execJson(w(e, this.defaultDbPath));
	}
	initRun(e) {
		let t = {
			...e,
			dbPath: e.dbPath ?? this.defaultDbPath
		};
		return (t.repo === "~" || t.repo?.startsWith("~/")) && (t.repo = a.join(f.homedir(), t.repo.slice(1))), this.execJson(T(t));
	}
	approveStep(e, t) {
		return this.execJson(E(e, t, this.defaultDbPath));
	}
	fixStep(e, t, n) {
		return this.execJson(D(e, t, n, this.defaultDbPath));
	}
	startRun(e, t) {
		let n = g(), r = {
			...e,
			dbPath: e.dbPath ?? this.defaultDbPath
		}, i = h(this.resolveBinary(), O(r), {
			cwd: e.cwd,
			env: b(),
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			detached: process.platform !== "win32"
		}), a = {
			child: i,
			cancelled: !1,
			closed: new Promise((e) => i.once("close", () => e()))
		};
		this.activeRuns.set(n, a);
		let o = "", s = !1, c = (e, r) => {
			s || (s = !0, a.killTimer &&= (clearTimeout(a.killTimer), void 0), this.activeRuns.delete(n), t.onStreamEnd(n, e, r));
		}, l = v({
			onEvent: (e) => {
				t.onEvent(n, e);
			},
			onMalformedLine: (e, t) => {
				console.warn(`[synod:${n}] malformed NDJSON line (${t.message}): ${e}`);
			}
		});
		return i.stdout?.on("data", (e) => {
			l.push(e);
		}), i.stderr?.on("data", (e) => {
			o.length < 64 * 1024 && (o += e.toString("utf8"));
		}), i.on("error", (e) => {
			c(null, e.message);
		}), i.on("close", (e) => {
			if (l.flush(), a.cancelled) c(e, "Cancelled by user");
			else if (e !== 0) {
				let t = o.trim() || `synod exited with status ${e ?? "null"}`;
				c(e, t);
			} else c(e);
		}), { streamId: n };
	}
	signalEntry(e, t) {
		try {
			if (process.platform !== "win32" && e.child.pid) {
				process.kill(-e.child.pid, t);
				return;
			}
			e.child.kill(t);
		} catch {
			try {
				e.child.kill(t);
			} catch {}
		}
	}
	terminateEntry(e) {
		e.cancelled = !0, this.signalEntry(e, "SIGTERM"), e.killTimer = setTimeout(() => this.signalEntry(e, "SIGKILL"), 2e3);
	}
	cancel(e) {
		let t = this.activeRuns.get(e);
		return !t || t.cancelled ? !1 : (this.terminateEntry(t), !0);
	}
	async cancelAll() {
		let e = [...this.activeRuns.values()];
		for (let t of e) t.cancelled || this.terminateEntry(t);
		await Promise.all(e.map((e) => e.closed));
	}
}, A = c(import.meta.url), j = a.dirname(A), M = null, N = !t.isPackaged && process.env.VITE_DEV_SERVER_URL, P = N || l(a.join(j, "../dist/index.html")).href;
function F(e) {
	return !!M && !M.isDestroyed() && e.sender === M.webContents && e.senderFrame === e.sender.mainFrame && _(e.senderFrame?.url, P);
}
function I(e, t) {
	r.handle(e, (e, ...n) => {
		if (!F(e)) throw Error("Untrusted IPC sender");
		return t(e, ...n);
	});
}
function L(e, t) {
	r.on(e, (e, ...n) => {
		F(e) && t(e, ...n);
	});
}
var R = () => a.join(t.getPath("userData"), "synod-config.json");
async function z() {
	try {
		let e = await o.readFile(R(), "utf-8"), t = JSON.parse(e);
		if (i.isEncryptionAvailable() && t.encrypted && t.data) try {
			return JSON.parse(i.decryptString(Buffer.from(t.data, "base64")));
		} catch (e) {
			return console.error("Failed to decrypt config. Backing up corrupted file.", e), await o.copyFile(R(), R() + ".bak").catch(() => {}), {};
		}
		return t;
	} catch {
		return {};
	}
}
I("get-config", async () => {
	let e = { ...await z() };
	for (let t of Object.keys(e)) t.endsWith("_key") && e[t] && (e[t] = "***");
	return e;
}), I("save-config", async (e, t) => {
	try {
		let e = await z();
		for (let n of Object.keys(t)) n.endsWith("_key") && t[n] === "***" && (t[n] = e[n]);
		let n = JSON.stringify(t, null, 2);
		if (i.isEncryptionAvailable()) {
			let e = i.encryptString(n);
			n = JSON.stringify({
				encrypted: !0,
				data: e.toString("base64")
			}, null, 2);
		}
		let r = R() + "." + s() + ".tmp";
		return await o.writeFile(r, n, {
			mode: 384,
			flag: "wx"
		}), await o.rename(r, R()), !0;
	} catch (e) {
		return console.error("Failed to save config", e), !1;
	}
}), I("open-project-folder", async (t) => {
	let r = e.fromWebContents(t.sender);
	if (!r) return null;
	let i = await n.showOpenDialog(r, {
		properties: ["openDirectory"],
		title: "Select Project Directory"
	});
	return i.canceled || i.filePaths.length === 0 ? null : i.filePaths[0];
});
var B = /* @__PURE__ */ new Map();
function V() {
	for (let e of B.values()) e.kill();
	B.clear();
}
L("terminal-create", (e, n, r) => {
	if (B.has(n)) return;
	let i = process.env[process.platform === "win32" ? "COMSPEC" : "SHELL"] || (process.platform === "win32" ? "powershell.exe" : "bash"), a = e.sender, o = (e) => {
		a.isDestroyed() || a.send("terminal-on-data", n, e);
	};
	try {
		let e = u.spawn(i, [], {
			name: "xterm-color",
			cols: 80,
			rows: 30,
			cwd: r || t.getPath("home"),
			env: process.env
		});
		B.set(n, e), e.onData(o), e.onExit(({ exitCode: t }) => {
			B.get(n) === e && (B.delete(n), o(`\r\nShell exited (${t}).\r\n`));
		});
	} catch (e) {
		o(`Could not start terminal: ${String(e)}\r\n`);
	}
}), L("terminal-write", (e, t, n) => B.get(t)?.write(n)), L("terminal-resize", (e, t, n, r) => {
	if (!(!Number.isInteger(n) || !Number.isInteger(r) || n < 1 || r < 1)) try {
		B.get(t)?.resize(n, r);
	} catch (e) {
		console.warn("Could not resize terminal", e);
	}
}), L("terminal-kill", (e, t) => {
	let n = B.get(t);
	B.delete(t), n?.kill();
}), I("window-minimize", () => M && !M.isDestroyed() ? (M.minimize(), "Success: Minimized") : "Error: Window not found"), I("window-maximize", () => M && !M.isDestroyed() ? M.isMaximized() ? (M.unmaximize(), "Success: Unmaximized") : (M.maximize(), "Success: Maximized") : "Error: Window not found"), I("window-close", () => (M && !M.isDestroyed() && M.close(), process.platform !== "darwin" && t.quit(), "Success: Closed"));
var H = null;
function U() {
	return H ||= new k({
		searchRoots: t.isPackaged ? [] : [t.getAppPath(), a.resolve(j, "..")],
		resourcesPath: t.isPackaged ? process.resourcesPath : void 0
	}), H;
}
I("synod:list-runs", async (e, t) => U().listRuns(t)), I("synod:status", async (e, t) => U().getStatus(t)), I("synod:init", async (e, t) => U().initRun(t)), I("synod:approve", async (e, t, n) => U().approveStep(t, n)), I("synod:fix", async (e, t, n, r) => U().fixStep(t, n, r)), I("synod:start-run", (e, t) => {
	let n = e.sender;
	return U().startRun(t, {
		onEvent: (e, t) => {
			n.isDestroyed() || n.send("synod:event", {
				streamId: e,
				event: t
			});
		},
		onStreamEnd: (e, t, r) => {
			n.isDestroyed() || n.send("synod:stream-end", {
				streamId: e,
				exitCode: t,
				error: r
			});
		}
	});
}), I("synod:cancel-run", (e, t) => U().cancel(t));
function W() {
	M = new e({
		width: 1440,
		height: 900,
		frame: !1,
		backgroundColor: "#090a0d",
		autoHideMenuBar: !0,
		webPreferences: {
			preload: a.join(j, "preload.cjs"),
			nodeIntegration: !1,
			contextIsolation: !0
		}
	});
	let t = M.webContents;
	t.setWindowOpenHandler(() => ({ action: "deny" })), t.on("will-frame-navigate", (e) => {
		(!e.isMainFrame || !_(e.url, P)) && e.preventDefault();
	}), t.on("will-redirect", (e) => {
		_(e.url, P) || e.preventDefault();
	});
	let n = () => {
		V(), H?.cancelAll();
	};
	t.on("did-start-navigation", (e) => {
		e.isMainFrame && !e.isSameDocument && _(e.url, P) && n();
	}), t.on("render-process-gone", n), M.on("closed", () => {
		M = null, n();
	}), M.loadURL(P).catch((e) => console.error("Could not load workspace", e)), N && t.openDevTools();
}
t.commandLine.appendSwitch("enable-gpu-rasterization"), t.commandLine.appendSwitch("enable-zero-copy"), t.whenReady().then(W);
var G = !1;
t.on("before-quit", (e) => {
	H?.activeRunCount() && (e.preventDefault(), !G && (G = !0, H.cancelAll().then(() => {
		G = !1, t.quit();
	})));
}), t.on("window-all-closed", () => {
	process.platform !== "darwin" && t.quit();
}), t.on("activate", () => {
	e.getAllWindows().length === 0 && W();
});
//#endregion
export {};
