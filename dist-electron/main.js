import { BrowserWindow, app, dialog, ipcMain, safeStorage } from "electron";
import path from "path";
import fs from "fs/promises";
import * as fsSync from "fs";
import { exec, execFile } from "child_process";
import { fileURLToPath } from "url";
import * as pty from "node-pty";
//#region src/utils/payload.ts
function buildCloudPayload(toolId, userModel, history) {
	const systemPrompt = "You are a powerful AI Agent running on the user's local machine. You have access to a local terminal. If you need to run a shell command to list directories, read files, or check system state, output your command wrapped exactly in <execute>command</execute> tags. Only output one command at a time. The system will run it and return the output to you.";
	if (toolId === "gemini") {
		const model = userModel || "gemini-1.5-flash";
		const contents = history.map((m) => ({
			role: m.role === "assistant" || m.role === "system" ? "model" : "user",
			parts: [{ text: m.content }]
		}));
		return {
			model,
			body: {
				system_instruction: { parts: [{ text: systemPrompt }] },
				contents
			}
		};
	}
	if (toolId === "anthropic") {
		const model = userModel || "claude-3-5-sonnet-20240620";
		return {
			model,
			body: {
				model,
				max_tokens: 1024,
				system: systemPrompt,
				messages: history,
				stream: true
			}
		};
	}
	const enrichedHistory = [{
		role: "system",
		content: systemPrompt
	}, ...history];
	if (toolId === "ollama") {
		const model = userModel || "llama3";
		return {
			model,
			body: {
				model,
				messages: enrichedHistory,
				stream: true
			}
		};
	}
	let defaultModel = "gpt-3.5-turbo";
	if (toolId === "openrouter") defaultModel = "meta-llama/llama-3.1-8b-instruct:free";
	else if (toolId === "nim") defaultModel = "meta/llama3-8b-instruct";
	else if (toolId === "openai") defaultModel = "gpt-4o-mini";
	else if (toolId === "groq") defaultModel = "llama3-8b-8192";
	const model = userModel || defaultModel;
	return {
		model,
		body: {
			model,
			messages: enrichedHistory,
			stream: true
		}
	};
}
//#endregion
//#region electron/main.ts
async function fetchWithRetry(url, options, maxRetries = 2) {
	let attempt = 0;
	while (attempt <= maxRetries) {
		try {
			const res = await fetch(url, options);
			if (res.ok || res.status < 500 && res.status !== 429) return res;
			if (attempt === maxRetries) return res;
		} catch (error) {
			if (attempt === maxRetries) throw error;
		}
		const backoff = Math.pow(2, attempt) * 500;
		await new Promise((r) => setTimeout(r, backoff));
		attempt++;
	}
	throw new Error("fetchWithRetry failed");
}
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var mainWindow = null;
var getConfigPath = () => path.join(app.getPath("userData"), "synod-config.json");
async function readConfig() {
	try {
		const data = await fs.readFile(getConfigPath(), "utf-8");
		const parsed = JSON.parse(data);
		if (safeStorage.isEncryptionAvailable() && parsed.encrypted && parsed.data) try {
			return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, "base64")));
		} catch (e) {
			console.error("Failed to decrypt config. Backing up corrupted file.", e);
			await fs.copyFile(getConfigPath(), getConfigPath() + ".bak").catch(() => {});
			return {};
		}
		return parsed;
	} catch {
		return {};
	}
}
ipcMain.handle("get-config", async () => {
	const safeConfig = { ...await readConfig() };
	for (const key of Object.keys(safeConfig)) if (key.endsWith("_key") && safeConfig[key]) safeConfig[key] = "***";
	return safeConfig;
});
ipcMain.handle("save-config", async (_, config) => {
	try {
		const oldConfig = await readConfig();
		for (const key of Object.keys(config)) if (key.endsWith("_key") && config[key] === "***") config[key] = oldConfig[key];
		let outData = JSON.stringify(config, null, 2);
		if (safeStorage.isEncryptionAvailable()) {
			const encrypted = safeStorage.encryptString(outData);
			outData = JSON.stringify({
				encrypted: true,
				data: encrypted.toString("base64")
			}, null, 2);
		}
		const tempPath = getConfigPath() + ".tmp";
		await fs.writeFile(tempPath, outData, "utf-8");
		await fs.rename(tempPath, getConfigPath());
		return true;
	} catch (e) {
		console.error("Failed to save config", e);
		return false;
	}
});
var getThreadsPath = () => path.join(app.getPath("userData"), "synod-threads.json");
ipcMain.handle("get-threads", async () => {
	try {
		const data = await fs.readFile(getThreadsPath(), "utf-8");
		const parsed = JSON.parse(data);
		if (safeStorage.isEncryptionAvailable() && parsed.encrypted && parsed.data) try {
			return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, "base64")));
		} catch (e) {
			console.error("Failed to decrypt threads. Backing up corrupted file.", e);
			await fs.copyFile(getThreadsPath(), getThreadsPath() + ".bak").catch(() => {});
			return [];
		}
		return parsed;
	} catch {
		return [];
	}
});
ipcMain.handle("save-threads", async (_, threads) => {
	try {
		let outData = JSON.stringify(threads, null, 2);
		if (safeStorage.isEncryptionAvailable()) {
			const encrypted = safeStorage.encryptString(outData);
			outData = JSON.stringify({
				encrypted: true,
				data: encrypted.toString("base64")
			}, null, 2);
		}
		const tempPath = getThreadsPath() + ".tmp";
		await fs.writeFile(tempPath, outData, "utf-8");
		await fs.rename(tempPath, getThreadsPath());
		return true;
	} catch (e) {
		console.error("Failed to save threads", e);
		return false;
	}
});
var providerModelsCache = /* @__PURE__ */ new Map();
var MODEL_CACHE_TTL_MS = 3600 * 1e3;
ipcMain.handle("get-provider-models", async (_, toolId) => {
	try {
		const config = await readConfig();
		const toolStr = config.tools;
		if (!toolStr) return [];
		let tools = [];
		try {
			tools = JSON.parse(toolStr);
		} catch {
			return [];
		}
		const tool = tools.find((t) => t.id === toolId);
		if (!tool) return [];
		const apiKey = tool.requiresKey ? config[`${tool.id}_key`] : null;
		if (tool.requiresKey && !apiKey) return [];
		let url = tool.command;
		url = url.endsWith("/") ? url.slice(0, -1) : url;
		const cacheKey = `${toolId}_${apiKey || ""}_${url}`;
		const cached = providerModelsCache.get(cacheKey);
		if (cached && Date.now() - cached.timestamp < MODEL_CACHE_TTL_MS) return cached.models;
		const headers = { "Content-Type": "application/json" };
		let fetchedModels = [];
		if (tool.id === "gemini") {
			const getUrl = `${url}/v1beta/models`;
			headers["x-goog-api-key"] = apiKey;
			const res = await fetch(getUrl, {
				headers,
				signal: AbortSignal.timeout(5e3)
			});
			if (res.ok) {
				const data = await res.json();
				fetchedModels = data.models ? data.models.map((m) => m.name.replace("models/", "")) : [];
			}
		} else if (tool.id === "ollama") {
			const ollamaUrl = `${url}/api/tags`;
			const oRes = await fetch(ollamaUrl, { signal: AbortSignal.timeout(3e3) });
			if (oRes.ok) {
				const oData = await oRes.json();
				fetchedModels = oData.models ? oData.models.map((m) => m.name) : [];
			}
		} else {
			const modelsUrl = `${url}/models`;
			if (tool.id === "anthropic") {
				headers["x-api-key"] = apiKey;
				headers["anthropic-version"] = "2023-06-01";
			} else headers["Authorization"] = `Bearer ${apiKey}`;
			const res = await fetch(modelsUrl, {
				headers,
				signal: AbortSignal.timeout(5e3)
			});
			if (res.ok) {
				const data = await res.json();
				if (Array.isArray(data.data)) fetchedModels = data.data.map((m) => m.id);
				else if (Array.isArray(data.models)) fetchedModels = data.models.map((m) => m.name || m.id);
			}
		}
		if (fetchedModels.length > 0) providerModelsCache.set(cacheKey, {
			models: fetchedModels,
			timestamp: Date.now()
		});
		return fetchedModels;
	} catch (e) {
		console.error(`Failed to fetch models for ${toolId}:`, e);
	}
	return [];
});
var scannedToolsCache = null;
ipcMain.handle("scan-tools", async () => {
	if (scannedToolsCache) return scannedToolsCache;
	const tools = [
		"ollama",
		"cursor",
		"codex",
		"opencode",
		"zcode",
		"hermes"
	];
	return new Promise((resolve) => {
		execFile(process.platform === "win32" ? "where.exe" : "which", tools, { timeout: 3e3 }, (error, stdout) => {
			const paths = stdout ? stdout.split("\n").map((p) => p.trim()).filter((p) => p) : [];
			const results = {};
			for (const tool of tools) {
				const sep = path.sep;
				const matchedPath = paths.find((p) => p.toLowerCase().includes(`${sep}${tool}.`) || p.toLowerCase().endsWith(`${sep}${tool}`));
				if (matchedPath) results[tool] = matchedPath;
			}
			scannedToolsCache = results;
			resolve(results);
		});
	});
});
ipcMain.handle("check-ollama-local", async () => {
	try {
		return (await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1500) })).ok;
	} catch {
		return false;
	}
});
ipcMain.handle("open-project-folder", async (event) => {
	const win = BrowserWindow.fromWebContents(event.sender);
	if (!win) return null;
	const result = await dialog.showOpenDialog(win, {
		properties: ["openDirectory"],
		title: "Select Project Directory"
	});
	if (result.canceled || result.filePaths.length === 0) return null;
	return result.filePaths[0];
});
ipcMain.handle("execute-agent-command", async (_, command) => {
	return new Promise((resolve) => {
		exec(command, { timeout: 3e4 }, (error, stdout, stderr) => {
			resolve({
				stdout,
				stderr,
				error: error ? error.message : null
			});
		});
	});
});
async function scanDirectory(dir, baseDir = dir, maxDepth = 3, currentDepth = 0, state = { count: 0 }) {
	if (currentDepth > maxDepth || state.count >= 1e3) return [];
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	let files = [];
	const ignored = /* @__PURE__ */ new Set([
		"node_modules",
		".git",
		"dist",
		"dist-electron",
		".gemini",
		"build",
		".idea",
		".vscode"
	]);
	for (const entry of entries) {
		if (state.count >= 1e3) break;
		if (ignored.has(entry.name)) continue;
		const fullPath = path.join(dir, entry.name);
		const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
		if (entry.isDirectory()) {
			const subFiles = await scanDirectory(fullPath, baseDir, maxDepth, currentDepth + 1, state);
			files.push(...subFiles);
		} else {
			state.count++;
			files.push(relPath);
		}
	}
	return files;
}
ipcMain.handle("list-workspace-files", async (_, projectRoot) => {
	return await scanDirectory(projectRoot && path.isAbsolute(projectRoot) ? path.resolve(projectRoot) : process.cwd());
});
ipcMain.handle("read-workspace-file", async (_, relPath, projectRoot) => {
	try {
		const root = projectRoot && path.isAbsolute(projectRoot) ? path.resolve(projectRoot) : path.resolve(process.cwd());
		const targetPath = path.resolve(root, relPath);
		const relative = path.relative(root, targetPath);
		if (!(!relative.startsWith("..") && !path.isAbsolute(relative))) return "Access denied: Path outside workspace root.";
		const data = await fs.readFile(targetPath, "utf-8");
		return data.length > 5e4 ? data.slice(0, 5e4) + "\n...[TRUNCATED]" : data;
	} catch (e) {
		return `Error reading file: ${e.message}`;
	}
});
var toolCheckCache = /* @__PURE__ */ new Map();
var TOOL_CHECK_TTL = 300 * 1e3;
ipcMain.handle("check-tool", async (_, command, isHttp) => {
	const cacheKey = `${command}_${isHttp}`;
	const cached = toolCheckCache.get(cacheKey);
	if (cached && Date.now() - cached.time < TOOL_CHECK_TTL) return cached.status;
	if (isHttp) try {
		const isOk = (await fetch(command, {
			method: "HEAD",
			signal: AbortSignal.timeout(1e3)
		}).catch(() => fetch(command, { signal: AbortSignal.timeout(1e3) }))).ok;
		toolCheckCache.set(cacheKey, {
			status: isOk,
			time: Date.now()
		});
		return isOk;
	} catch {
		toolCheckCache.set(cacheKey, {
			status: false,
			time: Date.now()
		});
		return false;
	}
	return new Promise(async (resolve) => {
		if (path.isAbsolute(command)) {
			try {
				await fs.access(command);
				toolCheckCache.set(cacheKey, {
					status: true,
					time: Date.now()
				});
				resolve(true);
			} catch {
				toolCheckCache.set(cacheKey, {
					status: false,
					time: Date.now()
				});
				resolve(false);
			}
			return;
		}
		execFile(command, ["--version"], { timeout: 1500 }, (error, stdout, stderr) => {
			const isOk = !error || stdout.length > 0 || stderr.length > 0;
			toolCheckCache.set(cacheKey, {
				status: isOk,
				time: Date.now()
			});
			resolve(isOk);
		});
	});
});
ipcMain.handle("execute-tool", async (_, command, isHttp, history) => {
	const prompt = history[history.length - 1].content;
	return new Promise((resolve) => {
		execFile(command, [prompt], { timeout: 6e4 }, (error, stdout, stderr) => {
			if (error) resolve(`Error: ${stderr || error.message}`);
			else resolve(stdout || "Command executed successfully.");
		});
	});
});
var ptyProcesses = {};
ipcMain.on("terminal-create", (event, id, cwd) => {
	const shell = process.env[process.platform === "win32" ? "COMSPEC" : "SHELL"] || (process.platform === "win32" ? "powershell.exe" : "bash");
	const targetCwd = cwd && fsSync.existsSync(cwd) ? cwd : process.env.HOME || process.cwd();
	const ptyProcess = pty.spawn(shell, [], {
		name: "xterm-color",
		cols: 80,
		rows: 30,
		cwd: targetCwd,
		env: process.env
	});
	ptyProcess.onData((data) => {
		event.sender.send("terminal-on-data", id, data);
	});
	ptyProcesses[id] = ptyProcess;
});
ipcMain.on("terminal-write", (event, id, data) => {
	if (ptyProcesses[id]) ptyProcesses[id].write(data);
});
ipcMain.on("terminal-resize", (event, id, cols, rows) => {
	if (ptyProcesses[id]) try {
		ptyProcesses[id].resize(cols, rows);
	} catch (e) {
		console.error("Failed to resize pty", e);
	}
});
ipcMain.on("terminal-kill", (event, id) => {
	const ptyProcess = ptyProcesses[id];
	if (ptyProcess) {
		ptyProcess.kill();
		delete ptyProcesses[id];
	}
});
var activeStreams = /* @__PURE__ */ new Map();
ipcMain.on("cancel-stream", (event, reqId) => {
	const controller = activeStreams.get(reqId);
	if (controller) {
		controller.abort();
		activeStreams.delete(reqId);
	}
});
ipcMain.on("stream-tool", async (event, tool, history, reqId) => {
	const controller = new AbortController();
	activeStreams.set(reqId, controller);
	const config = await readConfig();
	const apiKey = tool.requiresKey ? config[`${tool.id}_key`] : null;
	if (tool.requiresKey && !apiKey) {
		event.sender.send("stream-end", reqId, `Error: Missing API Key for ${tool.name}`);
		return;
	}
	const userModel = config[`${tool.id}_model`];
	try {
		const payloadInfo = buildCloudPayload(tool.id, userModel, history);
		let url = tool.command;
		url = url.endsWith("/") ? url.slice(0, -1) : url;
		if (tool.id === "gemini") url = `${url}/v1beta/models/${payloadInfo.model}:streamGenerateContent?alt=sse&key=${apiKey}`;
		else if (tool.id === "ollama") {
			if (!url.endsWith("/api/chat")) url = `${url}/api/chat`;
		} else if (tool.id === "anthropic") {
			if (!url.endsWith("/messages")) url = `${url}/messages`;
		} else if (!url.endsWith("/chat/completions")) url = `${url}/chat/completions`;
		const headers = { "Content-Type": "application/json" };
		if (tool.requiresKey) {
			if (tool.id === "anthropic") {
				headers["x-api-key"] = apiKey;
				headers["anthropic-version"] = "2023-06-01";
			} else headers["Authorization"] = `Bearer ${apiKey}`;
			headers["HTTP-Referer"] = "app://synod";
			headers["X-Title"] = "Synod App";
		}
		const res = await fetchWithRetry(url, {
			method: "POST",
			headers,
			body: JSON.stringify(payloadInfo.body),
			signal: controller.signal
		});
		if (!res.ok) {
			let errorDetail = "";
			if (res.status === 429) errorDetail = "Rate limit reached (HTTP 429). Please wait a moment before trying again.";
			else if (res.status === 401 || res.status === 403) errorDetail = `Authentication failed (HTTP ${res.status}). Please check your API key in Settings.`;
			else try {
				const errJson = await res.json();
				errorDetail = errJson.error?.message || JSON.stringify(errJson);
			} catch {
				errorDetail = await res.text();
			}
			event.sender.send("stream-end", reqId, `Error: Provider API Error (${res.status}): ${errorDetail}`);
			return;
		}
		const reader = res.body.getReader();
		const decoder = new TextDecoder("utf-8");
		let buffer = "";
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			buffer = buffer.replace(/\r\n/g, "\n");
			const lines = buffer.split("\n");
			buffer = lines.pop() || "";
			for (let line of lines) {
				line = line.trim();
				if (!line) continue;
				if (tool.id === "ollama") try {
					const data = JSON.parse(line);
					if (data.message?.content) event.sender.send("stream-chunk", reqId, data.message.content);
				} catch {}
				else if (line.startsWith("data: ") && !line.includes("data: [DONE]")) {
					const jsonStr = line.slice(6).trim();
					if (!jsonStr) continue;
					try {
						const data = JSON.parse(jsonStr);
						if (tool.id === "gemini") {
							if (data.candidates?.[0]?.content?.parts?.[0]?.text) event.sender.send("stream-chunk", reqId, data.candidates[0].content.parts[0].text);
						} else if (tool.id === "anthropic") {
							if (data.type === "content_block_delta" && data.delta?.type === "text_delta") event.sender.send("stream-chunk", reqId, data.delta.text);
						} else if (data.choices?.[0]?.delta?.content) event.sender.send("stream-chunk", reqId, data.choices[0].delta.content);
					} catch {}
				}
			}
		}
		event.sender.send("stream-end", reqId);
	} catch (e) {
		if (e.name === "AbortError") event.sender.send("stream-end", reqId, "Error: Aborted by user");
		else event.sender.send("stream-end", reqId, `Error: ${e.message}`);
	} finally {
		activeStreams.delete(reqId);
	}
});
ipcMain.handle("window-minimize", (event) => {
	if (mainWindow) {
		mainWindow.minimize();
		return "Success: Minimized";
	}
	return "Error: Window not found";
});
ipcMain.handle("window-maximize", (event) => {
	if (mainWindow) if (mainWindow.isMaximized()) {
		mainWindow.unmaximize();
		return "Success: Unmaximized";
	} else {
		mainWindow.maximize();
		return "Success: Maximized";
	}
	return "Error: Window not found";
});
ipcMain.handle("window-close", (event) => {
	if (mainWindow) mainWindow.close();
	app.quit();
	return "Success: Closed";
});
function createWindow() {
	mainWindow = new BrowserWindow({
		width: 1200,
		height: 800,
		frame: false,
		backgroundColor: "#0a0a0a",
		autoHideMenuBar: true,
		webPreferences: {
			preload: path.join(__dirname, "preload.cjs"),
			nodeIntegration: false,
			contextIsolation: true
		}
	});
	if (process.env.VITE_DEV_SERVER_URL) {
		mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
		mainWindow.webContents.openDevTools();
	} else mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
	mainWindow.on("maximize", () => {
		mainWindow?.webContents.send("window-maximized", true);
	});
	mainWindow.on("unmaximize", () => {
		mainWindow?.webContents.send("window-maximized", false);
	});
}
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");
app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
	if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
//#endregion
export {};
