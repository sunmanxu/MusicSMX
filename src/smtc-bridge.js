'use strict';

// Windows 系统媒体控制（SMTC）桥：把 MusicSMX 的播放状态同步到 Windows 媒体会话，
// 让任务栏媒体卡片、媒体键、DeskBox 音乐格子等「系统级」界面能识别当前播放的歌，
// 并把系统那一侧按下的播放/暂停/上一首/下一首/拖动进度回传给渲染进程。
//
// 实现方式：子进程 MusicSMX.SMTC.exe（build/smtc/MusicSMX.SMTC.cs，csc 编译的 .NET
// Framework 程序）。Electron 本身不会把 Web Media Session 桥接到 Windows SMTC，
// 所以必须有一个原生进程持有 MediaPlayer + SMTC 会话；主进程通过 stdin 发 JSON 行
// 推状态，子进程通过 stdout 回事件。

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

const EXE_NAME = 'MusicSMX.SMTC.exe';

function resolveExePath() {
  const candidates = [
    // 打包版：extraResources 把 build/ 原样放到 resources/build/
    path.join(process.resourcesPath || '', 'build', 'smtc', 'out', EXE_NAME),
    // 开发版：项目根 build/smtc/out/
    path.join(__dirname, '..', 'build', 'smtc', 'out', EXE_NAME),
    path.join(process.env.PORTABLE_EXECUTABLE_DIR || '', 'resources', 'build', 'smtc', 'out', EXE_NAME)
  ];
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) return p; } catch (e) { /* 继续找 */ }
  }
  return null;
}

class SmtcBridge extends EventEmitter {
  constructor() {
    super();
    this.exePath = null;
    this.child = null;
    this.stopping = false;
    this.restartTimer = null;
    this.restartDelay = 1000;
    this.lastState = null;
    this.ready = false;
    this.warnedMissing = false;
  }

  start() {
    if (process.platform !== 'win32') return;
    if (this.child) return;
    this.stopping = false;

    if (!this.exePath) this.exePath = resolveExePath();
    if (!this.exePath) {
      if (!this.warnedMissing) {
        this.warnedMissing = true;
        console.warn('[smtc] 未找到', EXE_NAME, '，系统媒体会话不可用（先运行 npm run build:smtc）');
      }
      return;
    }

    let child;
    try {
      child = spawn(this.exePath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      console.warn('[smtc] 启动助手失败：', err && err.message);
      this.scheduleRestart();
      return;
    }
    this.child = child;

    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      // 助手每个事件一行 JSON；半行先留着等下一次数据
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) this.handleLine(line);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) console.warn('[smtc]', text);
    });

    child.on('error', (err) => {
      console.warn('[smtc] 助手进程错误：', err && err.message);
    });

    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      this.ready = false;
      if (this.stopping) return;
      console.warn('[smtc] 助手退出，code=', code, '，将自动重启');
      this.scheduleRestart();
    });

    // 进程起来后把最近一次状态补发一次，避免 MediaPlayer 还没就绪时丢状态
    setTimeout(() => {
      if (this.lastState && this.child) this.writeState(this.lastState);
    }, 300);
  }

  handleLine(line) {
    const raw = String(line || '').trim();
    if (!raw) return;
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.event === 'ready') {
      this.ready = true;
      this.restartDelay = 1000;
      this.emit('ready');
      return;
    }
    if (msg.event === 'button') {
      this.emit('button', String(msg.button || ''));
      return;
    }
    if (msg.event === 'seek') {
      this.emit('seek', Number(msg.positionMs) || 0);
      return;
    }
    if (msg.event === 'shuffle') {
      this.emit('shuffle', !!msg.enabled);
      return;
    }
    if (msg.event === 'repeat') {
      this.emit('repeat', String(msg.mode || ''));
      return;
    }
    if (msg.event === 'volume') {
      this.emit('volume', Number(msg.value));
      return;
    }
    if (msg.event === 'error') {
      console.warn('[smtc] 助手报错：', msg.message);
      return;
    }
    if (msg.event === 'warn') {
      console.warn('[smtc] 助手提示：', msg.message);
    }
  }

  // state: { title, artist, album, cover?, playing, positionMs, durationMs,
  //          canNext, canPrev, shuffle, repeat }
  // cover 省略表示「与上次相同」，避免每次进度更新都把几百 KB 的 base64 过一遍管道。
  update(state) {
    if (!state || typeof state !== 'object') return;
    this.lastState = state;
    if (!this.child) {
      this.start();
      return;
    }
    this.writeState(state);
  }

  writeState(state) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) return;
    try {
      this.child.stdin.write(JSON.stringify(Object.assign({ cmd: 'update' }, state)) + '\n');
    } catch (e) {
      // 管道断开时进程会收到 exit，交给重启逻辑处理
    }
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    const delay = this.restartDelay;
    this.restartDelay = Math.min(10000, this.restartDelay * 2);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, delay);
  }

  stop() {
    this.stopping = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch (e) { /* ignore */ }
    const killTimer = setTimeout(() => {
      try { child.kill(); } catch (e) { /* ignore */ }
    }, 400);
    child.once('exit', () => clearTimeout(killTimer));
  }
}

module.exports = SmtcBridge;
module.exports.resolveExePath = resolveExePath;
