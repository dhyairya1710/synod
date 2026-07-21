import { createRequire as e } from "node:module";
import { BrowserWindow as t, app as n, ipcMain as r, safeStorage as i } from "electron";
import a from "path";
import o from "fs/promises";
import { execFile as s } from "child_process";
import { fileURLToPath as c } from "url";
//#region \0rolldown/runtime.js
var l = Object.create, u = Object.defineProperty, d = Object.getOwnPropertyDescriptor, f = Object.getOwnPropertyNames, p = Object.getPrototypeOf, m = Object.prototype.hasOwnProperty, h = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), g = (e, t, n, r) => {
	if (t && typeof t == "object" || typeof t == "function") for (var i = f(t), a = 0, o = i.length, s; a < o; a++) s = i[a], !m.call(e, s) && s !== n && u(e, s, {
		get: ((e) => t[e]).bind(null, s),
		enumerable: !(r = d(t, s)) || r.enumerable
	});
	return e;
}, _ = (e, t, n) => (n = e == null ? {} : l(p(e)), g(t || !e || !e.__esModule ? u(n, "default", {
	value: e,
	enumerable: !0
}) : n, e)), v = /* @__PURE__ */ e(import.meta.url), y = /* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.loadNativeModule = e.assign = void 0;
	function t(e) {
		return [...arguments].slice(1).forEach(function(t) {
			return Object.keys(t).forEach(function(n) {
				return e[n] = t[n];
			});
		}), e;
	}
	e.assign = t;
	function n(e) {
		for (var t = [
			"build/Release",
			"build/Debug",
			"prebuilds/" + process.platform + "-" + process.arch
		], n = ["..", "."], r, i = 0, a = t; i < a.length; i++) for (var o = a[i], s = 0, c = n; s < c.length; s++) {
			var l = c[s] + "/" + o + "/";
			try {
				return {
					dir: l,
					module: v(l + "/" + e + ".node")
				};
			} catch (e) {
				r = e;
			}
		}
		throw Error("Failed to load native module: " + e + ".node, checked: " + t.join(", ") + ": " + r);
	}
	e.loadNativeModule = n;
})), b = /* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.EventEmitter2 = void 0, e.EventEmitter2 = function() {
		function e() {
			this._listeners = [];
		}
		return Object.defineProperty(e.prototype, "event", {
			get: function() {
				var e = this;
				return this._event ||= function(t) {
					return e._listeners.push(t), { dispose: function() {
						for (var n = 0; n < e._listeners.length; n++) if (e._listeners[n] === t) {
							e._listeners.splice(n, 1);
							return;
						}
					} };
				}, this._event;
			},
			enumerable: !1,
			configurable: !0
		}), e.prototype.fire = function(e) {
			for (var t = [], n = 0; n < this._listeners.length; n++) t.push(this._listeners[n]);
			for (var n = 0; n < t.length; n++) t[n].call(void 0, e);
		}, e;
	}();
})), x = /* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.Terminal = e.DEFAULT_ROWS = e.DEFAULT_COLS = void 0;
	var t = v("events"), n = b();
	e.DEFAULT_COLS = 80, e.DEFAULT_ROWS = 24;
	var r = "", i = "";
	e.Terminal = function() {
		function e(e) {
			this._pid = 0, this._fd = 0, this._cols = 0, this._rows = 0, this._readable = !1, this._writable = !1, this._onData = new n.EventEmitter2(), this._onExit = new n.EventEmitter2(), this._internalee = new t.EventEmitter(), this.handleFlowControl = !!e?.handleFlowControl, this._flowControlPause = e?.flowControlPause || r, this._flowControlResume = e?.flowControlResume || i, e && (this._checkType("name", e.name ? e.name : void 0, "string"), this._checkType("cols", e.cols ? e.cols : void 0, "number"), this._checkType("rows", e.rows ? e.rows : void 0, "number"), this._checkType("cwd", e.cwd ? e.cwd : void 0, "string"), this._checkType("env", e.env ? e.env : void 0, "object"), this._checkType("uid", e.uid ? e.uid : void 0, "number"), this._checkType("gid", e.gid ? e.gid : void 0, "number"), this._checkType("encoding", e.encoding ? e.encoding : void 0, "string"));
		}
		return Object.defineProperty(e.prototype, "onData", {
			get: function() {
				return this._onData.event;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "onExit", {
			get: function() {
				return this._onExit.event;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "pid", {
			get: function() {
				return this._pid;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "cols", {
			get: function() {
				return this._cols;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "rows", {
			get: function() {
				return this._rows;
			},
			enumerable: !1,
			configurable: !0
		}), e.prototype.write = function(e) {
			if (this.handleFlowControl) {
				if (e === this._flowControlPause) {
					this.pause();
					return;
				}
				if (e === this._flowControlResume) {
					this.resume();
					return;
				}
			}
			this._write(e);
		}, e.prototype._forwardEvents = function() {
			var e = this;
			this.on("data", function(t) {
				return e._onData.fire(t);
			}), this.on("exit", function(t, n) {
				return e._onExit.fire({
					exitCode: t,
					signal: n
				});
			});
		}, e.prototype._checkType = function(e, t, n, r) {
			if (r === void 0 && (r = !1), t !== void 0) {
				if (r && Array.isArray(t)) {
					t.forEach(function(t, r) {
						if (typeof t !== n) throw Error(e + "[" + r + "] must be a " + n + " (not a " + typeof t[r] + ")");
					});
					return;
				}
				if (typeof t !== n) throw Error(e + " must be a " + n + " (not a " + typeof t + ")");
			}
		}, e.prototype.end = function(e) {
			this._socket.end(e);
		}, e.prototype.pipe = function(e, t) {
			return this._socket.pipe(e, t);
		}, e.prototype.pause = function() {
			return this._socket.pause();
		}, e.prototype.resume = function() {
			return this._socket.resume();
		}, e.prototype.setEncoding = function(e) {
			this._socket._decoder && delete this._socket._decoder, e && this._socket.setEncoding(e);
		}, e.prototype.addListener = function(e, t) {
			this.on(e, t);
		}, e.prototype.on = function(e, t) {
			if (e === "close") {
				this._internalee.on("close", t);
				return;
			}
			this._socket.on(e, t);
		}, e.prototype.emit = function(e) {
			return e === "close" ? this._internalee.emit.apply(this._internalee, arguments) : this._socket.emit.apply(this._socket, arguments);
		}, e.prototype.listeners = function(e) {
			return this._socket.listeners(e);
		}, e.prototype.removeListener = function(e, t) {
			this._socket.removeListener(e, t);
		}, e.prototype.removeAllListeners = function(e) {
			this._socket.removeAllListeners(e);
		}, e.prototype.once = function(e, t) {
			this._socket.once(e, t);
		}, e.prototype._close = function() {
			this._socket.readable = !1, this.write = function() {}, this.end = function() {}, this._writable = !1, this._readable = !1;
		}, e.prototype._parseEnv = function(e) {
			for (var t = Object.keys(e || {}), n = [], r = 0; r < t.length; r++) t[r] !== void 0 && n.push(t[r] + "=" + e[t[r]]);
			return n;
		}, e;
	}();
})), S = /* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.getWorkerPipeName = void 0;
	function t(e) {
		return e + "-worker";
	}
	e.getWorkerPipeName = t;
})), C = /* @__PURE__ */ h(((e) => {
	var t = e && e.__awaiter || function(e, t, n, r) {
		function i(e) {
			return e instanceof n ? e : new n(function(t) {
				t(e);
			});
		}
		return new (n ||= Promise)(function(n, a) {
			function o(e) {
				try {
					c(r.next(e));
				} catch (e) {
					a(e);
				}
			}
			function s(e) {
				try {
					c(r.throw(e));
				} catch (e) {
					a(e);
				}
			}
			function c(e) {
				e.done ? n(e.value) : i(e.value).then(o, s);
			}
			c((r = r.apply(e, t || [])).next());
		});
	}, n = e && e.__generator || function(e, t) {
		var n = {
			label: 0,
			sent: function() {
				if (a[0] & 1) throw a[1];
				return a[1];
			},
			trys: [],
			ops: []
		}, r, i, a, o;
		return o = {
			next: s(0),
			throw: s(1),
			return: s(2)
		}, typeof Symbol == "function" && (o[Symbol.iterator] = function() {
			return this;
		}), o;
		function s(e) {
			return function(t) {
				return c([e, t]);
			};
		}
		function c(o) {
			if (r) throw TypeError("Generator is already executing.");
			for (; n;) try {
				if (r = 1, i && (a = o[0] & 2 ? i.return : o[0] ? i.throw || ((a = i.return) && a.call(i), 0) : i.next) && !(a = a.call(i, o[1])).done) return a;
				switch (i = 0, a && (o = [o[0] & 2, a.value]), o[0]) {
					case 0:
					case 1:
						a = o;
						break;
					case 4: return n.label++, {
						value: o[1],
						done: !1
					};
					case 5:
						n.label++, i = o[1], o = [0];
						continue;
					case 7:
						o = n.ops.pop(), n.trys.pop();
						continue;
					default:
						if ((a = n.trys, !(a = a.length > 0 && a[a.length - 1])) && (o[0] === 6 || o[0] === 2)) {
							n = 0;
							continue;
						}
						if (o[0] === 3 && (!a || o[1] > a[0] && o[1] < a[3])) {
							n.label = o[1];
							break;
						}
						if (o[0] === 6 && n.label < a[1]) {
							n.label = a[1], a = o;
							break;
						}
						if (a && n.label < a[2]) {
							n.label = a[2], n.ops.push(o);
							break;
						}
						a[2] && n.ops.pop(), n.trys.pop();
						continue;
				}
				o = t.call(e, n);
			} catch (e) {
				o = [6, e], i = 0;
			} finally {
				r = a = 0;
			}
			if (o[0] & 5) throw o[1];
			return {
				value: o[0] ? o[1] : void 0,
				done: !0
			};
		}
	};
	Object.defineProperty(e, "__esModule", { value: !0 }), e.ConoutConnection = void 0;
	var r = v("worker_threads"), i = S(), a = v("path"), o = b(), s = 1e3;
	e.ConoutConnection = function() {
		function e(e, t) {
			var n = this;
			this._conoutPipeName = e, this._useConptyDll = t, this._isDisposed = !1, this._onReady = new o.EventEmitter2();
			var i = { conoutPipeName: e }, s = __dirname.replace("node_modules.asar", "node_modules.asar.unpacked");
			this._worker = new r.Worker(a.join(s, "worker/conoutSocketWorker.js"), { workerData: i }), this._worker.on("message", function(e) {
				switch (e) {
					case 1:
						n._onReady.fire();
						return;
					default: console.warn("Unexpected ConoutWorkerMessage", e);
				}
			});
		}
		return Object.defineProperty(e.prototype, "onReady", {
			get: function() {
				return this._onReady.event;
			},
			enumerable: !1,
			configurable: !0
		}), e.prototype.dispose = function() {
			!this._useConptyDll && this._isDisposed || (this._isDisposed = !0, this._drainDataAndClose());
		}, e.prototype.connectSocket = function(e) {
			e.connect(i.getWorkerPipeName(this._conoutPipeName));
		}, e.prototype._drainDataAndClose = function() {
			var e = this;
			this._drainTimeout && clearTimeout(this._drainTimeout), this._drainTimeout = setTimeout(function() {
				return e._destroySocket();
			}, s);
		}, e.prototype._destroySocket = function() {
			return t(this, void 0, void 0, function() {
				return n(this, function(e) {
					switch (e.label) {
						case 0: return [4, this._worker.terminate()];
						case 1: return e.sent(), [2];
					}
				});
			});
		}, e;
	}();
})), w = /* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.argsToCommandLine = e.WindowsPtyAgent = void 0;
	var t = v("fs"), n = v("os"), r = v("path"), i = v("child_process"), a = v("net"), o = C(), s = y(), c, l, u = 1e3;
	e.WindowsPtyAgent = function() {
		function e(e, n, i, u, f, p, m, h, g, _) {
			var v = this;
			g === void 0 && (g = !1), _ === void 0 && (_ = !1), this._useConpty = h, this._useConptyDll = g, this._pid = 0, this._innerPid = 0, (this._useConpty === void 0 || this._useConpty === !0) && (this._useConpty = this._getWindowsBuildNumber() >= 18309), this._useConpty ? c ||= s.loadNativeModule("conpty").module : l ||= s.loadNativeModule("pty").module, this._ptyNative = this._useConpty ? c : l, u = r.resolve(u);
			var y = d(e, n), b;
			this._useConpty ? b = this._ptyNative.startProcess(e, f, p, m, this._generatePipeName(), _, this._useConptyDll) : (b = this._ptyNative.startProcess(e, y, i, u, f, p, m), this._pid = b.pid, this._innerPid = b.innerPid), this._fd = b.fd, this._pty = b.pty, this._outSocket = new a.Socket(), this._outSocket.setEncoding("utf8"), this._conoutSocketWorker = new o.ConoutConnection(b.conout, this._useConptyDll), this._conoutSocketWorker.onReady(function() {
				v._conoutSocketWorker.connectSocket(v._outSocket);
			}), this._outSocket.on("connect", function() {
				v._outSocket.emit("ready_datapipe");
			});
			var x = t.openSync(b.conin, "w");
			if (this._inSocket = new a.Socket({
				fd: x,
				readable: !1,
				writable: !0
			}), this._inSocket.setEncoding("utf8"), this._useConpty) {
				var S = this._ptyNative.connect(this._pty, y, u, i, this._useConptyDll, function(e) {
					return v._$onProcessExit(e);
				});
				this._innerPid = S.pid;
			}
		}
		return Object.defineProperty(e.prototype, "inSocket", {
			get: function() {
				return this._inSocket;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "outSocket", {
			get: function() {
				return this._outSocket;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "fd", {
			get: function() {
				return this._fd;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "innerPid", {
			get: function() {
				return this._innerPid;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(e.prototype, "pty", {
			get: function() {
				return this._pty;
			},
			enumerable: !1,
			configurable: !0
		}), e.prototype.resize = function(e, t) {
			if (this._useConpty) {
				if (this._exitCode !== void 0) throw Error("Cannot resize a pty that has already exited");
				this._ptyNative.resize(this._pty, e, t, this._useConptyDll);
				return;
			}
			this._ptyNative.resize(this._pid, e, t);
		}, e.prototype.clear = function() {
			this._useConpty && this._ptyNative.clear(this._pty, this._useConptyDll);
		}, e.prototype.kill = function() {
			var e = this;
			if (this._useConpty) this._useConptyDll ? (this._inSocket.destroy(), this._ptyNative.kill(this._pty, this._useConptyDll), this._outSocket.on("data", function() {
				e._conoutSocketWorker.dispose();
			})) : (this._inSocket.readable = !1, this._outSocket.readable = !1, this._getConsoleProcessList().then(function(e) {
				e.forEach(function(e) {
					try {
						process.kill(e);
					} catch {}
				});
			}), this._ptyNative.kill(this._pty, this._useConptyDll), this._conoutSocketWorker.dispose());
			else {
				var t = this._ptyNative.getProcessList(this._pid);
				this._ptyNative.kill(this._pid, this._innerPid), t.forEach(function(e) {
					try {
						process.kill(e);
					} catch {}
				});
			}
		}, e.prototype._getConsoleProcessList = function() {
			var e = this;
			return new Promise(function(t) {
				var n = i.fork(r.join(__dirname, "conpty_console_list_agent"), [e._innerPid.toString()]);
				n.on("message", function(e) {
					clearTimeout(a), t(e.consoleProcessList);
				});
				var a = setTimeout(function() {
					n.kill(), t([e._innerPid]);
				}, 5e3);
			});
		}, Object.defineProperty(e.prototype, "exitCode", {
			get: function() {
				if (this._useConpty) return this._exitCode;
				var e = this._ptyNative.getExitCode(this._innerPid);
				return e === -1 ? void 0 : e;
			},
			enumerable: !1,
			configurable: !0
		}), e.prototype._getWindowsBuildNumber = function() {
			var e = /(\d+)\.(\d+)\.(\d+)/g.exec(n.release()), t = 0;
			return e && e.length === 4 && (t = parseInt(e[3])), t;
		}, e.prototype._generatePipeName = function() {
			return "conpty-" + Math.random() * 1e7;
		}, e.prototype._$onProcessExit = function(e) {
			var t = this;
			this._exitCode = e, this._useConptyDll || (this._flushDataAndCleanUp(), this._outSocket.on("data", function() {
				return t._flushDataAndCleanUp();
			}));
		}, e.prototype._flushDataAndCleanUp = function() {
			var e = this;
			this._useConptyDll || (this._closeTimeout && clearTimeout(this._closeTimeout), this._closeTimeout = setTimeout(function() {
				return e._cleanUpProcess();
			}, u));
		}, e.prototype._cleanUpProcess = function() {
			this._useConptyDll || (this._inSocket.readable = !1, this._outSocket.readable = !1, this._outSocket.destroy());
		}, e;
	}();
	function d(e, t) {
		if (f(t)) return t.length === 0 ? e : d(e, []) + " " + t;
		var n = [e];
		Array.prototype.push.apply(n, t);
		for (var r = "", i = 0; i < n.length; i++) {
			i > 0 && (r += " ");
			var a = n[i], o = m(a[0] !== "\"", a[a.length - 1] !== "\""), s = a[0] !== "\"" && a[a.length - 1] !== "\"", c = a === "" || (a.indexOf(" ") !== -1 || a.indexOf("	") !== -1) && a.length > 1 && (o || s);
			c && (r += "\"");
			for (var l = 0, u = 0; u < a.length; u++) {
				var h = a[u];
				h === "\\" ? l++ : h === "\"" ? (r += p("\\", l * 2 + 1), r += "\"", l = 0) : (r += p("\\", l), l = 0, r += h);
			}
			c ? (r += p("\\", l * 2), r += "\"") : r += p("\\", l);
		}
		return r;
	}
	e.argsToCommandLine = d;
	function f(e) {
		return typeof e == "string";
	}
	function p(e, t) {
		for (var n = "", r = 0; r < t; r++) n += e;
		return n;
	}
	function m(e, t) {
		return e && !t || !e && t;
	}
})), T = /* @__PURE__ */ h(((e) => {
	var t = e && e.__extends || (function() {
		var e = function(t, n) {
			return e = Object.setPrototypeOf || { __proto__: [] } instanceof Array && function(e, t) {
				e.__proto__ = t;
			} || function(e, t) {
				for (var n in t) t.hasOwnProperty(n) && (e[n] = t[n]);
			}, e(t, n);
		};
		return function(t, n) {
			e(t, n);
			function r() {
				this.constructor = t;
			}
			t.prototype = n === null ? Object.create(n) : (r.prototype = n.prototype, new r());
		};
	})();
	Object.defineProperty(e, "__esModule", { value: !0 }), e.WindowsTerminal = void 0;
	var n = x(), r = w(), i = y(), a = "cmd.exe", o = "Windows Shell";
	e.WindowsTerminal = function(e) {
		t(s, e);
		function s(t, s, c) {
			var l = e.call(this, c) || this;
			l._checkType("args", s, "string", !0), s ||= [], t ||= a, c ||= {}, c.env = c.env || process.env, c.encoding && console.warn("Setting encoding on Windows is not supported");
			var u = i.assign({}, c.env);
			l._cols = c.cols || n.DEFAULT_COLS, l._rows = c.rows || n.DEFAULT_ROWS;
			var d = c.cwd || process.cwd(), f = c.name || u.TERM || o, p = l._parseEnv(u);
			return l._isReady = !1, l._deferreds = [], l._agent = new r.WindowsPtyAgent(t, s, p, d, l._cols, l._rows, !1, c.useConpty, c.useConptyDll, c.conptyInheritCursor), l._socket = l._agent.outSocket, l._pid = l._agent.innerPid, l._fd = l._agent.fd, l._pty = l._agent.pty, l._socket.on("ready_datapipe", function() {
				l._socket.once("data", function() {
					l._isReady || (l._isReady = !0, l._deferreds.forEach(function(e) {
						e.run();
					}), l._deferreds = []);
				}), l._socket.on("error", function(e) {
					if (l._close(), !(e.code && (~e.code.indexOf("errno 5") || ~e.code.indexOf("EIO"))) && l.listeners("error").length < 2) throw e;
				}), l._socket.on("close", function() {
					l.emit("exit", l._agent.exitCode), l._close();
				});
			}), l._file = t, l._name = f, l._readable = !0, l._writable = !0, l._forwardEvents(), l;
		}
		return s.prototype._write = function(e) {
			this._defer(this._doWrite, e);
		}, s.prototype._doWrite = function(e) {
			this._agent.inSocket.write(e);
		}, s.open = function(e) {
			throw Error("open() not supported on windows, use Fork() instead.");
		}, s.prototype.resize = function(e, t) {
			var n = this;
			if (e <= 0 || t <= 0 || isNaN(e) || isNaN(t) || e === Infinity || t === Infinity) throw Error("resizing must be done using positive cols and rows");
			this._deferNoArgs(function() {
				n._agent.resize(e, t), n._cols = e, n._rows = t;
			});
		}, s.prototype.clear = function() {
			var e = this;
			this._deferNoArgs(function() {
				e._agent.clear();
			});
		}, s.prototype.destroy = function() {
			var e = this;
			this._deferNoArgs(function() {
				e.kill();
			});
		}, s.prototype.kill = function(e) {
			var t = this;
			this._deferNoArgs(function() {
				if (e) throw Error("Signals not supported on windows.");
				t._close(), t._agent.kill();
			});
		}, s.prototype._deferNoArgs = function(e) {
			var t = this;
			if (this._isReady) {
				e.call(this);
				return;
			}
			this._deferreds.push({ run: function() {
				return e.call(t);
			} });
		}, s.prototype._defer = function(e, t) {
			var n = this;
			if (this._isReady) {
				e.call(this, t);
				return;
			}
			this._deferreds.push({ run: function() {
				return e.call(n, t);
			} });
		}, Object.defineProperty(s.prototype, "process", {
			get: function() {
				return this._name;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(s.prototype, "master", {
			get: function() {
				throw Error("master is not supported on Windows");
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(s.prototype, "slave", {
			get: function() {
				throw Error("slave is not supported on Windows");
			},
			enumerable: !1,
			configurable: !0
		}), s;
	}(n.Terminal);
})), E = /* @__PURE__ */ h(((e) => {
	var t = e && e.__extends || (function() {
		var e = function(t, n) {
			return e = Object.setPrototypeOf || { __proto__: [] } instanceof Array && function(e, t) {
				e.__proto__ = t;
			} || function(e, t) {
				for (var n in t) t.hasOwnProperty(n) && (e[n] = t[n]);
			}, e(t, n);
		};
		return function(t, n) {
			e(t, n);
			function r() {
				this.constructor = t;
			}
			t.prototype = n === null ? Object.create(n) : (r.prototype = n.prototype, new r());
		};
	})();
	Object.defineProperty(e, "__esModule", { value: !0 }), e.UnixTerminal = void 0;
	var n = v("fs"), r = v("path"), i = v("tty"), a = x(), o = y(), s = o.loadNativeModule("pty"), c = s.module, l = s.dir + "/spawn-helper";
	l = r.resolve(__dirname, l), l = l.replace("app.asar", "app.asar.unpacked"), l = l.replace("node_modules.asar", "node_modules.asar.unpacked");
	var u = "sh", d = "xterm", f = 200;
	e.UnixTerminal = function(e) {
		t(n, e);
		function n(t, n, r) {
			var s = e.call(this, r) || this;
			if (s._boundClose = !1, s._emittedClose = !1, typeof n == "string") throw Error("args as a string is not supported on unix.");
			n ||= [], t ||= u, r ||= {}, r.env = r.env || process.env, s._cols = r.cols || a.DEFAULT_COLS, s._rows = r.rows || a.DEFAULT_ROWS;
			var m = r.uid ?? -1, h = r.gid ?? -1, g = o.assign({}, r.env);
			r.env === process.env && s._sanitizeEnv(g);
			var _ = r.cwd || process.cwd();
			g.PWD = _;
			var v = r.name || g.TERM || d;
			g.TERM = v;
			var y = s._parseEnv(g), b = r.encoding === void 0 ? "utf8" : r.encoding, x = c.fork(t, n, y, _, s._cols, s._rows, m, h, b === "utf8", l, function(e, t) {
				if (!s._emittedClose) {
					if (s._boundClose) return;
					s._boundClose = !0;
					var n = setTimeout(function() {
						n = null, s._socket.destroy();
					}, f);
					s.once("close", function() {
						n !== null && clearTimeout(n), s.emit("exit", e, t);
					});
					return;
				}
				s.emit("exit", e, t);
			});
			return s._socket = new i.ReadStream(x.fd), b !== null && s._socket.setEncoding(b), s._writeStream = new p(x.fd, b || void 0), s._socket.on("error", function(e) {
				if (!(e.code && ~e.code.indexOf("EAGAIN")) && (s._close(), s._emittedClose || (s._emittedClose = !0, s.emit("close")), !(e.code && (~e.code.indexOf("errno 5") || ~e.code.indexOf("EIO"))) && s.listeners("error").length < 2)) throw e;
			}), s._pid = x.pid, s._fd = x.fd, s._pty = x.pty, s._file = t, s._name = v, s._readable = !0, s._writable = !0, s._socket.on("close", function() {
				s._emittedClose || (s._emittedClose = !0, s._close(), s.emit("close"));
			}), s._forwardEvents(), s;
		}
		return Object.defineProperty(n.prototype, "master", {
			get: function() {
				return this._master;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(n.prototype, "slave", {
			get: function() {
				return this._slave;
			},
			enumerable: !1,
			configurable: !0
		}), n.prototype._write = function(e) {
			this._writeStream.write(e);
		}, Object.defineProperty(n.prototype, "fd", {
			get: function() {
				return this._fd;
			},
			enumerable: !1,
			configurable: !0
		}), Object.defineProperty(n.prototype, "ptsName", {
			get: function() {
				return this._pty;
			},
			enumerable: !1,
			configurable: !0
		}), n.open = function(e) {
			var t = Object.create(n.prototype);
			e ||= {}, arguments.length > 1 && (e = {
				cols: arguments[1],
				rows: arguments[2]
			});
			var r = e.cols || a.DEFAULT_COLS, o = e.rows || a.DEFAULT_ROWS, s = e.encoding === void 0 ? "utf8" : e.encoding, l = c.open(r, o);
			return t._master = new i.ReadStream(l.master), s !== null && t._master.setEncoding(s), t._master.resume(), t._slave = new i.ReadStream(l.slave), s !== null && t._slave.setEncoding(s), t._slave.resume(), t._socket = t._master, t._pid = -1, t._fd = l.master, t._pty = l.pty, t._file = process.argv[0] || "node", t._name = process.env.TERM || "", t._readable = !0, t._writable = !0, t._socket.on("error", function(e) {
				if (t._close(), t.listeners("error").length < 2) throw e;
			}), t._socket.on("close", function() {
				t._close();
			}), t;
		}, n.prototype.destroy = function() {
			var e = this;
			this._close(), this._socket.once("close", function() {
				e.kill("SIGHUP");
			}), this._socket.destroy(), this._writeStream.dispose();
		}, n.prototype.kill = function(e) {
			try {
				process.kill(this.pid, e || "SIGHUP");
			} catch {}
		}, Object.defineProperty(n.prototype, "process", {
			get: function() {
				if (process.platform === "darwin") {
					var e = c.process(this._fd);
					return e === "kernel_task" ? this._file : e;
				}
				return c.process(this._fd, this._pty) || this._file;
			},
			enumerable: !1,
			configurable: !0
		}), n.prototype.resize = function(e, t) {
			if (e <= 0 || t <= 0 || isNaN(e) || isNaN(t) || e === Infinity || t === Infinity) throw Error("resizing must be done using positive cols and rows");
			c.resize(this._fd, e, t), this._cols = e, this._rows = t;
		}, n.prototype.clear = function() {}, n.prototype._sanitizeEnv = function(e) {
			delete e.TMUX, delete e.TMUX_PANE, delete e.STY, delete e.WINDOW, delete e.WINDOWID, delete e.TERMCAP, delete e.COLUMNS, delete e.LINES;
		}, n;
	}(a.Terminal);
	var p = function() {
		function e(e, t) {
			this._fd = e, this._encoding = t, this._writeQueue = [];
		}
		return e.prototype.dispose = function() {
			clearImmediate(this._writeImmediate), this._writeImmediate = void 0;
		}, e.prototype.write = function(e) {
			var t = typeof e == "string" ? Buffer.from(e, this._encoding) : Buffer.from(e);
			t.byteLength !== 0 && (this._writeQueue.push({
				buffer: t,
				offset: 0
			}), this._writeQueue.length === 1 && this._processWriteQueue());
		}, e.prototype._processWriteQueue = function() {
			var e = this;
			if (this._writeImmediate = void 0, this._writeQueue.length !== 0) {
				var t = this._writeQueue[0];
				n.write(this._fd, t.buffer, t.offset, function(n, r) {
					if (n) {
						"code" in n && n.code === "EAGAIN" ? e._writeImmediate = setImmediate(function() {
							return e._processWriteQueue();
						}) : (e._writeQueue.length = 0, console.error("Unhandled pty write error", n));
						return;
					}
					t.offset += r, t.offset >= t.buffer.byteLength && e._writeQueue.shift(), e._processWriteQueue();
				});
			}
		}, e;
	}();
})), D = /* @__PURE__ */ _((/* @__PURE__ */ h(((e) => {
	Object.defineProperty(e, "__esModule", { value: !0 }), e.native = e.open = e.createTerminal = e.fork = e.spawn = void 0;
	var t = y(), n = process.platform === "win32" ? T().WindowsTerminal : E().UnixTerminal;
	function r(e, t, r) {
		return new n(e, t, r);
	}
	e.spawn = r;
	function i(e, t, r) {
		return new n(e, t, r);
	}
	e.fork = i;
	function a(e, t, r) {
		return new n(e, t, r);
	}
	e.createTerminal = a;
	function o(e) {
		return n.open(e);
	}
	e.open = o, e.native = process.platform === "win32" ? null : t.loadNativeModule("pty").module;
})))(), 1);
async function O(e, t, n = 2) {
	let r = 0;
	for (; r <= n;) {
		try {
			let i = await fetch(e, t);
			if (i.ok || i.status < 500 && i.status !== 429 || r === n) return i;
		} catch (e) {
			if (r === n) throw e;
		}
		let i = 2 ** r * 500;
		await new Promise((e) => setTimeout(e, i)), r++;
	}
	throw Error("fetchWithRetry failed");
}
var k = c(import.meta.url), A = a.dirname(k), j = null, M = () => a.join(n.getPath("userData"), "synod-config.json");
async function N() {
	try {
		let e = await o.readFile(M(), "utf-8"), t = JSON.parse(e);
		return i.isEncryptionAvailable() && t.encrypted && t.data ? JSON.parse(i.decryptString(Buffer.from(t.data, "base64"))) : t;
	} catch {
		return {};
	}
}
r.handle("get-config", async () => {
	let e = { ...await N() };
	for (let t of Object.keys(e)) t.endsWith("_key") && e[t] && (e[t] = "***");
	return e;
}), r.handle("save-config", async (e, t) => {
	try {
		let e = await N();
		for (let n of Object.keys(t)) n.endsWith("_key") && t[n] === "***" && (t[n] = e[n]);
		let n = JSON.stringify(t, null, 2);
		if (i.isEncryptionAvailable()) {
			let e = i.encryptString(n);
			n = JSON.stringify({
				encrypted: !0,
				data: e.toString("base64")
			}, null, 2);
		}
		return await o.writeFile(M(), n, "utf-8"), !0;
	} catch {
		return !1;
	}
});
var P = () => a.join(n.getPath("userData"), "synod-threads.json");
r.handle("get-threads", async () => {
	try {
		let e = await o.readFile(P(), "utf-8"), t = JSON.parse(e);
		return i.isEncryptionAvailable() && t.encrypted && t.data ? JSON.parse(i.decryptString(Buffer.from(t.data, "base64"))) : t;
	} catch {
		return [];
	}
}), r.handle("save-threads", async (e, t) => {
	try {
		let e = JSON.stringify(t, null, 2);
		if (i.isEncryptionAvailable()) {
			let t = i.encryptString(e);
			e = JSON.stringify({
				encrypted: !0,
				data: t.toString("base64")
			}, null, 2);
		}
		return await o.writeFile(P(), e, "utf-8"), !0;
	} catch {
		return !1;
	}
}), r.handle("scan-tools", async () => {
	let e = [
		"ollama",
		"cursor",
		"codex",
		"opencode",
		"zcode",
		"hermes"
	];
	return new Promise((t) => {
		s(process.platform === "win32" ? "where.exe" : "which", e, (n, r) => {
			let i = r.split("\n").map((e) => e.trim()).filter((e) => e), a = {};
			for (let t of e) {
				let e = i.find((e) => e.toLowerCase().includes(`\\${t}.`) || e.toLowerCase().endsWith(`\\${t}`));
				e && (a[t] = e);
			}
			t(a);
		});
	});
}), r.handle("check-tool", async (e, t, n) => {
	if (n) try {
		return (await fetch(t)).ok;
	} catch {
		return !1;
	}
	return new Promise(async (e) => {
		if (a.isAbsolute(t)) {
			try {
				await o.access(t), e(!0);
			} catch {
				e(!1);
			}
			return;
		}
		s(t, ["--version"], (t, n, r) => {
			if (!t || n.length > 0 || r.length > 0) return e(!0);
			e(!1);
		});
	});
}), r.handle("execute-tool", async (e, t, n, r) => {
	if (n) try {
		let e = t.endsWith("/") ? t.slice(0, -1) : t, n = await fetch(`${e}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model: "llama3",
				messages: r,
				stream: !1
			})
		});
		if (!n.ok) return `HTTP Error: ${n.statusText}`;
		let i = await n.json();
		return i.message?.content || JSON.stringify(i);
	} catch (e) {
		return `Error: ${e.message}`;
	}
	let i = r[r.length - 1].content;
	return new Promise((e) => {
		s(t, [i], { timeout: 6e4 }, (t, n, r) => {
			e(t ? `Error: ${r || t.message}` : n || "Command executed successfully.");
		});
	});
}), r.handle("execute-cloud-tool", async (e, t, n) => {
	let r = await N(), i = r[`${t.id}_key`];
	if (!i) return `Error: Missing API Key for ${t.name}`;
	let a = r[`${t.id}_model`];
	try {
		if (t.id === "gemini") {
			let e = a || "gemini-1.5-flash", r = `${t.command}/v1beta/models/${e}:generateContent?key=${i}`, o = n.map((e) => ({
				role: e.role === "assistant" ? "model" : "user",
				parts: [{ text: e.content }]
			})), s = await O(r, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contents: o })
			});
			if (!s.ok) {
				let e = s.statusText;
				try {
					let t = await s.json();
					e = JSON.stringify(t);
				} catch {
					e = await s.text();
				}
				return `Error: Gemini API Error: ${e}`;
			}
			return (await s.json()).candidates?.[0]?.content?.parts?.[0]?.text || "No response generated.";
		}
		let e = "gpt-3.5-turbo", r = `${t.command}/chat/completions`;
		t.id === "openrouter" ? e = "meta-llama/llama-3.1-8b-instruct:free" : t.id === "nim" ? e = "meta/llama3-8b-instruct" : t.id === "openai" ? e = "gpt-4o-mini" : t.id === "groq" && (e = "llama3-8b-8192");
		let o = a || e, s = await O(r, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${i}`,
				"Content-Type": "application/json",
				"HTTP-Referer": "app://synod",
				"X-Title": "Synod App"
			},
			body: JSON.stringify({
				model: o,
				messages: n
			})
		});
		if (!s.ok) {
			let e = s.statusText;
			try {
				let t = await s.json();
				e = JSON.stringify(t);
			} catch {
				e = await s.text();
			}
			return `Error: ${t.name} API Error: ${e}`;
		}
		return (await s.json()).choices?.[0]?.message?.content || "No response generated.";
	} catch (e) {
		return `Error: ${e.message}`;
	}
});
var F = {};
r.on("terminal-create", (e, t) => {
	let n = process.env[process.platform === "win32" ? "COMSPEC" : "SHELL"] || (process.platform === "win32" ? "powershell.exe" : "bash"), r = D.spawn(n, [], {
		name: "xterm-color",
		cols: 80,
		rows: 30,
		cwd: process.env.HOME || process.cwd(),
		env: process.env
	});
	r.onData((n) => {
		e.sender.send("terminal-on-data", t, n);
	}), F[t] = r;
}), r.on("terminal-write", (e, t, n) => {
	F[t] && F[t].write(n);
}), r.on("terminal-resize", (e, t, n, r) => {
	if (F[t]) try {
		F[t].resize(n, r);
	} catch (e) {
		console.error("Failed to resize pty", e);
	}
}), r.on("terminal-kill", (e, t) => {
	let n = F[t];
	n && (n.kill(), delete F[t]);
}), r.on("stream-cloud-tool", async (e, t, n, r) => {
	let i = await N(), a = i[`${t.id}_key`];
	if (!a) {
		e.sender.send("stream-end", r, `Error: Missing API Key for ${t.name}`);
		return;
	}
	let o = i[`${t.id}_model`];
	try {
		if (t.id === "gemini") {
			let i = o || "gemini-1.5-flash", s = `${t.command}/v1beta/models/${i}:streamGenerateContent?alt=sse&key=${a}`, c = n.map((e) => ({
				role: e.role === "assistant" ? "model" : "user",
				parts: [{ text: e.content }]
			})), l = await O(s, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contents: c })
			});
			if (!l.ok) {
				let t = l.statusText;
				try {
					let e = await l.json();
					t = JSON.stringify(e);
				} catch {
					t = await l.text();
				}
				e.sender.send("stream-end", r, `Error: Gemini API Error: ${t}`);
				return;
			}
			let u = l.body.getReader(), d = new TextDecoder("utf-8");
			for (;;) {
				let { done: t, value: n } = await u.read();
				if (t) break;
				let i = d.decode(n, { stream: !0 }).split("\n");
				for (let t of i) if (t.startsWith("data: ") && !t.includes("data: [DONE]")) try {
					let n = JSON.parse(t.slice(6));
					n.candidates?.[0]?.content?.parts?.[0]?.text && e.sender.send("stream-chunk", r, n.candidates[0].content.parts[0].text);
				} catch {}
			}
			e.sender.send("stream-end", r);
			return;
		}
		let i = "gpt-3.5-turbo", s = `${t.command}/chat/completions`;
		t.id === "openrouter" ? i = "meta-llama/llama-3.1-8b-instruct:free" : t.id === "nim" ? i = "meta/llama3-8b-instruct" : t.id === "openai" ? i = "gpt-4o-mini" : t.id === "groq" && (i = "llama3-8b-8192");
		let c = o || i, l = await O(s, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${a}`,
				"Content-Type": "application/json",
				"HTTP-Referer": "app://synod",
				"X-Title": "Synod App"
			},
			body: JSON.stringify({
				model: c,
				messages: n,
				stream: !0
			})
		});
		if (!l.ok) {
			let t = l.statusText;
			try {
				let e = await l.json();
				t = JSON.stringify(e);
			} catch {
				t = await l.text();
			}
			e.sender.send("stream-end", r, `Error: API Error: ${t}`);
			return;
		}
		let u = l.body.getReader(), d = new TextDecoder("utf-8");
		for (;;) {
			let { done: t, value: n } = await u.read();
			if (t) break;
			let i = d.decode(n, { stream: !0 }).split("\n");
			for (let t of i) if (t.startsWith("data: ") && !t.includes("data: [DONE]")) try {
				let n = JSON.parse(t.slice(6));
				n.choices?.[0]?.delta?.content && e.sender.send("stream-chunk", r, n.choices[0].delta.content);
			} catch {}
		}
		e.sender.send("stream-end", r);
	} catch (t) {
		e.sender.send("stream-end", r, `Error: ${t.message}`);
	}
}), r.handle("window-minimize", (e) => (o.writeFileSync("debug.log", "Minimize called at " + (/* @__PURE__ */ new Date()).toISOString() + "\n", { flag: "a" }), j ? (j.minimize(), o.writeFileSync("debug.log", "Window minimized successfully\n", { flag: "a" }), "Success: Minimized") : (o.writeFileSync("debug.log", "Window NOT FOUND\n", { flag: "a" }), "Error: Window not found"))), r.handle("window-maximize", (e) => (o.writeFileSync("debug.log", "Maximize called at " + (/* @__PURE__ */ new Date()).toISOString() + "\n", { flag: "a" }), j ? j.isMaximized() ? (j.unmaximize(), "Success: Unmaximized") : (j.maximize(), "Success: Maximized") : "Error: Window not found")), r.handle("window-close", (e) => (o.writeFileSync("debug.log", "Close called at " + (/* @__PURE__ */ new Date()).toISOString() + "\n", { flag: "a" }), j && j.close(), n.quit(), "Success: Closed"));
function I() {
	j = new t({
		width: 1200,
		height: 800,
		frame: !1,
		backgroundColor: "#0a0a0a",
		autoHideMenuBar: !0,
		webPreferences: {
			preload: a.join(A, "preload.cjs"),
			nodeIntegration: !1,
			contextIsolation: !0
		}
	}), process.env.VITE_DEV_SERVER_URL ? (j.loadURL(process.env.VITE_DEV_SERVER_URL), j.webContents.openDevTools()) : j.loadFile(a.join(A, "../dist/index.html")), j.on("maximize", () => {
		j?.webContents.send("window-maximized", !0);
	}), j.on("unmaximize", () => {
		j?.webContents.send("window-maximized", !1);
	});
}
n.whenReady().then(I), n.on("window-all-closed", () => {
	process.platform !== "darwin" && n.quit();
}), n.on("activate", () => {
	t.getAllWindows().length === 0 && I();
});
//#endregion
export {};
