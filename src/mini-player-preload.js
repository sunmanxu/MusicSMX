'use strict';

// 托盘迷你播放窗的 preload：只暴露取状态 / 发控制 / 关闭三个能力。
try {
  const { contextBridge, ipcRenderer } = require('electron');
  contextBridge.exposeInMainWorld('mini', {
    // 订阅主进程推来的最新播放状态
    onState: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-state', (_e, state) => cb(state));
    },
    // 订阅主题变量（accent/底色/文字色），让小窗颜色跟随主界面主题
    onTheme: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-theme', (_e, theme) => cb(theme));
    },
    // 播放控制：toggle-play / prev / next / cycle-mode / volume(0~1)
    control: (action, value) => ipcRenderer.send('mini-control', action, value),
    // 打开主界面 / 退出（复用托盘菜单通道）
    showMain: () => ipcRenderer.send('mini-show-main'),
    quit: () => ipcRenderer.send('mini-quit'),
    // 收起小窗
    close: () => ipcRenderer.send('mini-close'),
    // 收起顶部贴边条（与托盘小窗的 close 分开，否者会互相误关）
    closeBar: () => ipcRenderer.send('mini-bar-close'),
    // 悬浮条自身的设置（宽度/透明度/底色/停靠边/歌词开关）
    onBarSettings: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-bar-settings', (_e, s) => cb(s));
    },
    // 展开 / 收起（主进程判光标位置，渲染端只负责 CSS 动画）
    onBarExpanded: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-bar-expanded', (_e, on) => cb(!!on));
    },
    onBarLyric: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-bar-lyric', (_e, text) => cb(text));
    },
    // 系统亚克力（磨砂玻璃）是否可用：可用就叠更淡的玻璃底，让 DWM 的模糊透出来
    onBarFrosted: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('mini-bar-frosted', (_e, on) => cb(!!on));
    },
    barReady: () => ipcRenderer.send('mini-bar-ready'),
    // 图钉：钉住 = 常驻展开，不再自动缩回屏幕边缘
    setPin: (on) => ipcRenderer.send('mini-bar-pin', !!on),
    // 拖动：窗口没有系统边框，按下后由主进程按光标位置摆窗口，松手吸附到最近边缘
    dragStart: () => ipcRenderer.send('mini-bar-drag-start'),
    dragEnd: () => ipcRenderer.send('mini-bar-drag-end'),
    // 边缘拉伸：dir = 'w' 改宽 / 'h' 改高 / 'both' 两个一起
    resizeStart: (dir) => ipcRenderer.send('mini-bar-resize-start', dir),
    resizeEnd: () => ipcRenderer.send('mini-bar-resize-end')
  });
} catch (e) {
  console.error('[mini] preload 失败:', e);
}
