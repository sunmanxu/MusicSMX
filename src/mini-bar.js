'use strict';

const $ = (id) => document.getElementById(id);
const barEl = $('bar');
const coverEl = $('cover');
const titleEl = $('title');
const subEl = $('sub');
const subNextEl = $('sub-next');
const metaEl = $('meta');
const headEl = $('head');
const modeEl = $('mode');
const icPlay = $('ic-play');
const icPause = $('ic-pause');
const glassBgEl = $('glass-bg');
const glassImgEl = $('glass-img');

const MODE_ICONS = {
  list: {
    title: '播放模式：列表循环',
    svg: '<svg viewBox="0 0 24 24" fill="none"><path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  },
  one: {
    title: '播放模式：单曲循环',
    svg: '<svg viewBox="0 0 24 24" fill="none"><path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="9" y="15.5" font-size="9" fill="currentColor" font-family="sans-serif" font-weight="700">1</text></svg>'
  },
  shuffle: {
    title: '播放模式：随机播放',
    svg: '<svg viewBox="0 0 24 24" fill="none">'
      + '<path d="M3 6.6h3.6c1.5 0 2.9.8 3.7 2l4.1 6.9c.8 1.2 2.2 2 3.7 2h1.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<path d="M3 17.5h3.6c1.5 0 2.9-.8 3.7-2l4.1-6.9c.8-1.2 2.2-2 3.7-2h1.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<path d="M17.6 4.1 20.1 6.6 17.6 9.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<path d="M17.6 15 20.1 17.5 17.6 20" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'
      + '</svg>'
  }
};

let lastMode = '';
let lastLyric = '';
let lastNext = '';
let lastIdx = -1;
let showLyrics = false;
let artistText = '';
let lastSettings = null;
let dragging = false;
// 双击海报/歌词回主界面的判定状态：拖动逻辑吃掉了原生 dblclick，只能按指针事件自己数
const tapInfo = { downAt: 0, moved: 0, x: 0, y: 0, onBack: false, lastAt: 0, lastX: 0, lastY: 0 };
let frosted = false;   // 系统亚克力是否可用（主进程告知）
let hasCover = false;  // 当前这首歌有没有封面：有封面就走"封面模糊底"，没有就退回纯玻璃底
let lastCover = '';

function setFrosted(on) {
  frosted = !!on;
  document.body.dataset.frosted = frosted ? '1' : '0';
  if (lastSettings) applySettings(lastSettings);
}

// 主题：主界面换主题色/底色时实时跟随（自定义背景色优先）
function applyTheme(t) {
  if (!t || typeof t !== 'object') return;
  const root = document.documentElement.style;
  const set = (name, val) => { if (val) root.setProperty(name, String(val)); };
  set('--accent', t.accent);
  set('--bg', t.posterBg || t.bg);
  set('--bg-elev', t.posterElev || t.bgElev);
  set('--text', t.text);
  set('--text-dim', t.textDim);
  set('--text-faint', t.textFaint);
  set('--border', t.border);
  set('--hover', t.hover);
  renderSub();
  if (lastSettings) applySettings(lastSettings);   // 底色取自主题时，换主题要重算底色
}

// 悬浮条设置：顶部横条 / 左右竖卡片各用一套尺寸与透明度
function applySettings(s) {
  if (!s || typeof s !== 'object') return;
  lastSettings = s;
  const edge = s.edge || 'top';
  document.body.dataset.edge = edge;
  const top = s.top || {};
  const side = s.side || {};
  const dims = (edge === 'left' || edge === 'right') ? side : top;
  const root = document.documentElement.style;
  root.setProperty('--gap', (typeof top.gap === 'number' ? top.gap : 0) + 'px');
  root.setProperty('--side-gap', (typeof side.gap === 'number' ? side.gap : 0) + 'px');
  root.setProperty('--side-w', (typeof side.width === 'number' ? side.width : 232) + 'px');
  const topH = typeof top.height === 'number' ? top.height : 64;
  root.setProperty('--top-h', topH + 'px');
  // 条被拉大时内容跟着放大：顶部按条高（64 为 1 倍），侧边按卡高（143 为 1 倍）
  const sideH = typeof side.height === 'number' ? side.height : 178;
  const heightScale = topH / 64;
  // 只在高度上缩放：左右拉宽/收窄不改变字号（宽度不够就让长歌词自己省略，不缩字）
  const uiScale = Math.min(1.7, Math.max(1, heightScale));
  root.setProperty('--ui-scale', String(uiScale));
  // 按钮最多放大 1.35 倍，给歌名/歌词留出位置
  root.setProperty('--btn-scale', String(Math.min(1.35, uiScale)));
  // 条被拉大时内容跟着放大：顶部按条高（64 为 1 倍），侧边按卡高（178 为 1 倍）
  // 侧边卡片：480×178 是最大尺寸（= 1 倍）
  // 字号只跟卡高走（下限 0.8），卡片往内缩时宁可让长歌词变省略号，也不把字缩成蚂蚁
  const sideW = typeof side.width === 'number' ? side.width : 480;
  const sScale = Math.min(1, Math.max(0.8, sideH / 178));
  // 封面只跟高度缩，左右缩短时保持大图（太窄会挤文字，但用户更在意封面不缩水）
  const sCover = Math.min(1, Math.max(0.7, sideH / 178));
  root.setProperty('--s-scale', String(sScale));
  root.setProperty('--s-cover', String(sCover));
  // 条够高就多显示一句歌词（当前句 + 下一句），矮条只留单行
  const barH = (edge === 'left' || edge === 'right')
    ? (typeof side.height === 'number' ? side.height : 178)
    : topH;
  document.body.classList.toggle('tall', barH >= (edge === 'left' || edge === 'right' ? 140 : 88));

  const a = Math.max(0.35, Math.min(1, typeof dims.opacity === 'number' ? dims.opacity : 0.94));
  // 玻璃层分两种情况：
  //  有封面 —— 封面模糊层已经负责"磨砂"的质感，底色直接做成近乎不透明的深色玻璃（0.96），
  //            只让封面的彩色微光透出来。这里不能留太多透明度：桌面上的白字/亮色会
  //            隔着 6%~10% 的玻璃透成一层灰字，看着更像"没擦干净"。
  //  无封面 —— 没有东西可糊，就退回按用户透明度设置的半透明主题色玻璃。
  // （之前靠系统亚克力糊桌面：材质画在整块窗口矩形上，条一收起就在屏幕边留一块玻璃板）
  const glassA = hasCover
    ? 0.98
    : Math.min(0.88, a * 0.9);
  if (s.bgColor && /^#[0-9a-f]{6}$/i.test(s.bgColor)) {
    const r = parseInt(s.bgColor.slice(1, 3), 16);
    const g = parseInt(s.bgColor.slice(3, 5), 16);
    const b = parseInt(s.bgColor.slice(5, 7), 16);
    root.setProperty('--bar-bg', `rgba(${r},${g},${b},${a})`);
    root.setProperty('--bar-glass', `rgba(${r},${g},${b},${glassA})`);
    root.setProperty('--border', `rgba(255,255,255,${0.16 * a + 0.04})`);
  } else {
    const base = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#12141a';
    // 正则必须带捕获组：之前写成 /^#[0-9a-f]{6}$/ 但没分组，m[1] 是 undefined，
    // 这一行一崩，下面的 showLyrics 永远赋不上值 —— 条上就一直不出歌词。
    const m = base.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?![0-9a-f])/i);
    if (m) {
      const r = parseInt(m[1], 16);
      const g = parseInt(m[2], 16);
      const b = parseInt(m[3], 16);
      root.setProperty('--bar-bg', `rgba(${r},${g},${b},${a})`);
      root.setProperty('--bar-glass', `rgba(${r},${g},${b},${glassA})`);
    } else {
      root.setProperty('--bar-bg', base);
      root.setProperty('--bar-glass', base);
    }
  }
  showLyrics = !!s.showLyrics;
  if (!showLyrics) lastLyric = '';
  renderSub();
  renderPin();
}

// 图钉按钮显示：钉住时常亮 + 文案提示
function renderPin() {
  const pinEl = $('pin');
  if (!pinEl) return;
  const pinned = !!(lastSettings && lastSettings.pin);
  pinEl.classList.toggle('pinned', pinned);
  pinEl.title = pinned ? '已钉住：常驻显示（点击取消）' : '钉住：常驻显示，不自动缩回';
}

function renderSub() {
  const tall = document.body.classList.contains('tall');
  if (showLyrics && lastLyric) {
    subEl.textContent = lastLyric;
    subEl.classList.add('lyric');
    // 下一句只在条被拖高（body.tall）时才显示，矮条保持单行
    subNextEl.textContent = (lastNext && lastNext !== lastLyric) ? lastNext : '';
    // 与任务栏/桌面歌词同一套上下槽逻辑：句序奇数把「正在唱的那句」换到下槽，
    // 换句时两行都在原位换内容，眼球不用重排
    const swap = tall && !!subNextEl.textContent && lastIdx >= 0 && (lastIdx % 2 === 1);
    document.body.dataset.swap = swap ? '1' : '0';
  } else {
    subEl.textContent = artistText;
    subEl.classList.remove('lyric');
    subNextEl.textContent = '';
    document.body.dataset.swap = '0';
  }
}

// 封面同时喂给两块：封面小图 + 铺满整条卡片的模糊底（磨砂玻璃的来源）
function setGlassCover(src) {
  if (src) {
    if (glassImgEl.getAttribute('src') !== src) glassImgEl.src = src;
    glassBgEl.classList.add('on');
    hasCover = true;
  } else {
    glassBgEl.classList.remove('on');
    hasCover = false;
  }
  if (lastSettings) applySettings(lastSettings);   // 有无封面决定玻璃层压多厚
}

function render(state) {
  const s = state || {};
  titleEl.textContent = s.title || '未在播放';
  artistText = s.artist || '';
  metaEl.title = s.title ? (s.title + (s.artist ? ' — ' + s.artist : '')) : '';
  renderSub();

  const playing = !!s.playing;
  icPlay.toggleAttribute('hidden', playing);   // SVG 没有 hidden 的 IDL 语义，必须 toggleAttribute
  icPause.toggleAttribute('hidden', !playing);
  $('play').title = playing ? '暂停' : '播放';

  const mode = MODE_ICONS[s.mode] ? s.mode : 'list';
  if (mode !== lastMode) {
    modeEl.innerHTML = MODE_ICONS[mode].svg;
    modeEl.title = MODE_ICONS[mode].title;
    lastMode = mode;
  }
  modeEl.classList.toggle('active', mode !== 'list');

  // 图钉按钮跟着设置走（主窗口/设置面板改了也会同步过来）
  renderPin();

  const coverSrc = (s.cover && /^data:image/.test(s.cover)) ? s.cover : '';
  if (coverSrc) {
    let img = coverEl.querySelector('img');
    if (!img) {
      coverEl.textContent = '';
      img = document.createElement('img');
      coverEl.appendChild(img);
    }
    if (img.src !== coverSrc) img.src = coverSrc;
  } else {
    coverEl.textContent = '';
    const ph = document.createElement('span');
    ph.className = 'ph';
    ph.textContent = '♪';
    coverEl.appendChild(ph);
  }
  if (coverSrc !== lastCover) {
    lastCover = coverSrc;
    setGlassCover(coverSrc);
  }
}

// 滑出/收回：只切 class，动画交给 CSS transform（合成器帧率，窗口本身不移动）
function setExpanded(on) {
  barEl.classList.toggle('open', !!on);
  document.body.classList.toggle('collapsed', !on);
}

// 双击海报或歌词 → 回主界面
function showMainFromBar() {
  if (window.mini && typeof window.mini.showMain === 'function') window.mini.showMain();
}
function backToMain(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  showMainFromBar();
}
coverEl.addEventListener('dblclick', backToMain);
metaEl.addEventListener('dblclick', backToMain);

// ---------- 拖动 ----------
// 窗口是 focusable:false + 无系统边框，拖不了系统标题栏；按下就把光标锚点交给主进程，
// 由主进程按光标每 16ms 摆窗口，松手时主进程判断要不要吸附到上/左/右。
function beginDrag(e) {
  if (e.button !== 0) return;
  if (e.target.closest('button')) return;   // 按的是按钮，不拖
  e.preventDefault();                        // 别让浏览器把海报当成可拖文件往外拖
  dragging = true;
  document.body.style.cursor = 'grabbing';
  // 双击判定要用的按下信息（见 finishDrag）：拖动这边 preventDefault + 指针捕获，
  // 浏览器原生的 dblclick 根本派发不到海报上，只能自己按「两次原地按下」数出来。
  tapInfo.downAt = Date.now();
  tapInfo.moved = 0;
  tapInfo.x = e.screenX;
  tapInfo.y = e.screenY;
  tapInfo.onBack = !!(e.target && e.target.closest && e.target.closest('#cover, #meta'));
  // 指针捕获：拖到条窗口外面再松手也能收到 pointerup。之前用 mouseup 时，
  // 鼠标一旦滑出这个小窗口就收不到松手事件，条会一直粘着光标，得再点一下才落定。
  try { barEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  if (window.mini && typeof window.mini.dragStart === 'function') window.mini.dragStart();
}
function finishDrag() {
  if (!dragging) return;
  dragging = false;
  document.body.style.cursor = '';
  if (window.mini && typeof window.mini.dragEnd === 'function') window.mini.dragEnd();
  // 双击海报 / 歌词 → 收回悬浮条并把主界面叫回来
  // 判定：两次都在海报或歌词上、每次位移 < 6px（拖拽时窗口跟着光标走，用屏幕坐标算位移）、间隔 < 420ms
  const now = Date.now();
  if (tapInfo.onBack && tapInfo.moved < 6 && (now - tapInfo.downAt) < 700) {
    const nearPrev = tapInfo.lastAt && (now - tapInfo.lastAt) < 420
      && Math.abs(tapInfo.x - tapInfo.lastX) < 12 && Math.abs(tapInfo.y - tapInfo.lastY) < 12;
    if (nearPrev) {
      tapInfo.lastAt = 0;
      showMainFromBar();
    } else {
      tapInfo.lastAt = now;
      tapInfo.lastX = tapInfo.x;
      tapInfo.lastY = tapInfo.y;
    }
  } else {
    tapInfo.lastAt = 0; // 拖动过或者按在别处：这次不算点击，双击窗口重新计数
  }
}
barEl.addEventListener('pointerdown', beginDrag);
barEl.addEventListener('pointerup', finishDrag);
barEl.addEventListener('pointercancel', finishDrag);
window.addEventListener('blur', finishDrag);
// 拖动时窗口跟着光标走，页面内的坐标几乎不动，所以位移用屏幕坐标累计
window.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const d = Math.abs(e.screenX - tapInfo.x) + Math.abs(e.screenY - tapInfo.y);
  if (d > tapInfo.moved) tapInfo.moved = d;
});

// ---------- 边缘拉伸 ----------
// 右/底/右下角三块热区（右侧停靠时右换成左），按住拖就能改宽/改高，松手把尺寸存进配置
let resizing = '';
function beginResize(e, dir) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  resizing = dir;
  try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  if (window.mini && typeof window.mini.resizeStart === 'function') window.mini.resizeStart(dir);
}
function finishResize() {
  if (!resizing) return;
  resizing = '';
  if (window.mini && typeof window.mini.resizeEnd === 'function') window.mini.resizeEnd();
}
[['rz-r', 'r'], ['rz-l', 'l'], ['rz-b', 'b'], ['rz-br', 'br']].forEach((pair) => {
  const el = $(pair[0]);
  if (!el) return;
  el.addEventListener('pointerdown', (e) => beginResize(e, pair[1]));
  el.addEventListener('pointerup', finishResize);
  el.addEventListener('pointercancel', finishResize);
});
// 兜底：任何元素（尤其海报 <img>）都不允许触发浏览器原生拖拽，否则会拖出一个"影子图"
document.addEventListener('dragstart', (e) => e.preventDefault());

coverEl.addEventListener('click', (e) => { e.stopPropagation(); });

$('mode').addEventListener('click', () => window.mini && window.mini.control('cycle-mode'));
// 图钉：钉住后条常驻展开，不再自动缩回屏幕边缘；再点一下恢复自动收起
$('pin').addEventListener('click', (e) => {
  e.stopPropagation();
  const next = !(lastSettings && lastSettings.pin);
  if (lastSettings) lastSettings.pin = next;
  renderPin();
  if (window.mini && typeof window.mini.setPin === 'function') window.mini.setPin(next);
});
$('prev').addEventListener('click', () => window.mini && window.mini.control('prev'));
$('play').addEventListener('click', () => window.mini && window.mini.control('toggle-play'));
$('next').addEventListener('click', () => window.mini && window.mini.control('next'));

if (window.mini) {
  if (typeof window.mini.onState === 'function') window.mini.onState(render);
  if (typeof window.mini.onTheme === 'function') window.mini.onTheme(applyTheme);
  if (typeof window.mini.onBarSettings === 'function') window.mini.onBarSettings(applySettings);
  if (typeof window.mini.onBarFrosted === 'function') window.mini.onBarFrosted(setFrosted);
  if (typeof window.mini.onBarExpanded === 'function') window.mini.onBarExpanded(setExpanded);
  if (typeof window.mini.onBarLyric === 'function') window.mini.onBarLyric((data) => {
    if (data && typeof data === 'object') {
      lastLyric = String(data.cur || '');
      lastNext = String(data.next || '');
      lastIdx = isFinite(Number(data.idx)) ? Number(data.idx) : -1;
    } else {
      lastLyric = String(data || '');
      lastNext = '';
      lastIdx = -1;
    }
    renderSub();
  });
  if (typeof window.mini.barReady === 'function') window.mini.barReady();
}
