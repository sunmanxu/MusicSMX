// 在线搜歌引擎：内置 music-dl 助手（KTakeMusicDL.exe）。
//
// 助手是个本地 HTTP 服务：启动时把随机端口写进 ready 文件，之后按
//   /ktake-<uuid>/music/search?q=&type=song&sources=...
//   /ktake-<uuid>/music/download?id=&source=&name=&artist=&stream=1
//   /ktake-<uuid>/music/lyric?id=&source=&name=&artist=&format=lrc
// 提供聚合搜索与下载。它只认 /ktake-<uuid>/music 这种路径前缀（否则直接退出），
// 所以这里自己生成 uuid 拼前缀。

const fsSync = require('fs');
const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

// 实测可用的音源：咪咕返回最快最全，酷狗、酷我次之，QQ 多为翻唱。
// 网易云/千千/汽水/Apple 当前返回空，默认不勾。
const SOURCES = ['migu', 'kugou', 'kuwo', 'qq'];
const DEFAULT_SOURCES = ['migu', 'kugou', 'kuwo'];

const USER_AGENT = 'MusicSMX (local music player)';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function decodeEntities(input) {
  if (!input || !input.includes('&')) return input || '';
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#43;/g, '+')
    .replace(/&amp;/g, '&');
}

function resolveCoverUrl(raw, baseUrl) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('//')) return 'https:' + v;
  try { return new URL(v, baseUrl).toString(); } catch (e) { return ''; }
}

// 解析搜索结果页里的 <li class="song-card"> 卡片
function parseCards(html, baseUrl) {
  const out = [];
  const seen = new Set();
  const tagRe = /<li\b[^>]*class="[^"]*\bsong-card\b[^"]*"[^>]*>/gi;
  const attrRe = /(data-[a-z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const attrs = {};
    attrRe.lastIndex = 0;
    let am;
    while ((am = attrRe.exec(tag)) !== null) {
      attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? '');
    }
    const id = String(attrs['data-id'] || '').trim();
    const source = String(attrs['data-source'] || '').trim().toLowerCase();
    if (!id || !source) continue;
    if (source === 'fivesing') continue;           // 5sing 是伴奏站，不混进来
    const key = source + '::' + id;
    if (seen.has(key)) continue;
    seen.add(key);
    const dur = Number(attrs['data-duration'] || 0);
    out.push({
      id,
      source,
      title: String(attrs['data-name'] || '').trim() || '未知歌曲',
      artist: String(attrs['data-artist'] || '').trim() || '未知歌手',
      album: String(attrs['data-album'] || '').trim(),
      duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0,
      cover: resolveCoverUrl(attrs['data-cover'], baseUrl),
      extra: attrs['data-extra'] || ''
    });
  }
  return out;
}

// 按文件头判断扩展名（服务器给的文件名经常不可靠）
function sniffExt(buf) {
  if (!buf || buf.length < 4) return null;
  const b = buf;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'mp3';          // ID3
  if (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0) return 'mp3';                   // MPEG 帧
  if (b[0] === 0x66 && b[1] === 0x4C && b[2] === 0x61 && b[3] === 0x43) return 'flac';
  if (b[0] === 0x4F && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'ogg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'wav';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'm4a';
  return null;
}

function sanitizeName(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

class MusicDL {
  constructor({ exePath, workDir }) {
    this.exePath = exePath;
    this.workDir = workDir;
    this.child = null;
    this.base = null;          // http://127.0.0.1:port/ktake-xxx/music
    this.starting = null;
  }

  get available() { return !!this.exePath && fsSync.existsSync(this.exePath); }

  async _spawn() {
    await fs.mkdir(path.join(this.workDir, 'data', 'downloads'), { recursive: true });
    const id = randomUUID();
    const basePath = '/ktake-' + id + '/music';
    const ready = path.join(this.workDir, '.port-' + id);
    const dirFile = path.join(this.workDir, 'download-directory.json');
    try { await fs.writeFile(dirFile, JSON.stringify(this.defaultDir || '')); } catch (e) {}

    // 继承环境变量，但清掉外部可能带的 MUSIC_DL_*（助手会优先读它们）
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('MUSIC_DL_'))
    );
    env.KTAKE_MUSIC_DL_DIRECTORY_FILE = dirFile;

    const proc = spawn(this.exePath, [basePath, ready], {
      cwd: this.workDir,
      env,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe']
    });
    this.child = proc;
    let stderr = '';
    proc.stderr.on('data', c => { stderr = (stderr + c.toString('utf8')).slice(-2000); });
    proc.stdin.on('error', () => {});
    proc.on('close', () => { if (this.child === proc) { this.child = null; this.base = null; this.starting = null; } });

    for (let i = 0; i < 400 && this.child === proc; i++) {
      const content = await fs.readFile(ready, 'utf8').catch(() => '');
      if (/^\d{1,5}\s*$/.test(content) && Number(content) > 0 && Number(content) <= 65535) {
        await fs.rm(ready, { force: true }).catch(() => {});
        return 'http://127.0.0.1:' + Number(content) + basePath;
      }
      await sleep(80);
    }
    await fs.rm(ready, { force: true }).catch(() => {});
    throw new Error(stderr.trim().split(/[\r\n]+/).pop() || '搜歌引擎启动失败');
  }

  async baseUrl() {
    if (this.base) return this.base;
    if (!this.available) throw new Error('搜歌引擎缺少文件（bin/KTakeMusicDL.exe）');
    if (!this.starting) {
      this.starting = this._spawn()
        .then(url => { this.base = url; return url; })
        .catch(err => { this.starting = null; throw err; });
    }
    return this.starting;
  }

  async search(query, sources) {
    const q = String(query || '').trim();
    if (!q) return [];
    const base = await this.baseUrl();
    const params = new URLSearchParams({ q, type: 'song' });
    const list = (Array.isArray(sources) && sources.length ? sources : DEFAULT_SOURCES)
      .map(s => String(s || '').trim().toLowerCase())
      .filter(s => SOURCES.includes(s));
    for (const s of (list.length ? list : DEFAULT_SOURCES)) params.append('sources', s);
    const res = await fetch(base + '/search?' + params.toString(), {
      signal: AbortSignal.timeout(40000),
      headers: { 'User-Agent': USER_AGENT }
    });
    if (!res.ok) throw new Error('搜索失败（HTTP ' + res.status + '）');
    return parseCards(await res.text(), base);
  }

  // 流式播放用的直链（渲染层直接塞给 <audio>）
  async streamUrl(track) {
    const base = await this.baseUrl();
    const p = this._trackParams(track);
    p.set('stream', '1');
    return base + '/download?' + p.toString();
  }

  async lyric(track) {
    const base = await this.baseUrl();
    const p = this._trackParams(track);
    p.set('format', 'lrc');
    try {
      const res = await fetch(base + '/lyric?' + p.toString(), {
        signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': USER_AGENT }
      });
      if (!res.ok) return '';
      const text = await res.text();
      return /\[\d{1,6}:[0-5]?\d/.test(text) ? text : '';
    } catch (e) { return ''; }
  }

  _trackParams(track) {
    const p = new URLSearchParams({
      id: String(track.id || ''),
      source: String(track.source || ''),
      name: String(track.title || ''),
      artist: String(track.artist || '未知歌手').slice(0, 300),
      album: String(track.album || '').slice(0, 300)
    });
    if (Number(track.duration) > 0) p.set('duration', String(Math.floor(track.duration)));
    const extra = track.extra;
    if (typeof extra === 'string' && extra && extra !== 'null' && extra.length <= 16384) p.set('extra', extra);
    return p;
  }

  // 下载到 dir，命名「歌手 - 歌名.ext」，返回 {file, lyricFile, bytes, ext}
  async download(track, dir, { onProgress } = {}) {
    const base = await this.baseUrl();
    const p = this._trackParams(track);
    p.set('stream', '1');
    const res = await fetch(base + '/download?' + p.toString(), {
      signal: AbortSignal.timeout(180000),
      headers: { 'User-Agent': USER_AGENT }
    });
    if (!res.ok) throw new Error('下载失败（HTTP ' + res.status + '）');
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (/json|text|html/.test(type)) throw new Error('这个音源没有返回可播放音频');
    const total = Number(res.headers.get('content-length') || 0);

    const tmp = path.join(dir, '.smxdl-' + randomUUID() + '.part');
    await fs.mkdir(dir, { recursive: true });
    const fh = await fs.open(tmp, 'wx');
    const reader = res.body.getReader();
    let bytes = 0;
    let head = null;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        if (!head) head = Buffer.from(value.slice(0, 12));
        bytes += value.length;
        if (bytes > 200 * 1024 * 1024) throw new Error('音频文件过大（超过 200MB）');
        await fh.write(value);
        if (onProgress && total > 0) onProgress(Math.min(100, Math.round(bytes / total * 100)));
      }
    } finally {
      await fh.close().catch(() => {});
    }
    if (!bytes) { await fs.rm(tmp, { force: true }).catch(() => {}); throw new Error('音频下载为空'); }

    const ext = sniffExt(head) || 'mp3';
    const title = sanitizeName(track.title) || '未命名';
    const artist = sanitizeName(track.artist);
    const stem = sanitizeName(artist && artist !== '未知歌手' ? artist + ' - ' + title : title) || '未命名';
    let file = path.join(dir, stem + '.' + ext);
    for (let i = 2; fsSync.existsSync(file); i++) file = path.join(dir, stem + ' (' + i + ').' + ext);
    await fs.rename(tmp, file);

    // 歌词：优先用引擎给的 LRC，落在同名 .lrc
    let lyricFile = null;
    try {
      const lrc = await this.lyric(track);
      if (lrc) {
        lyricFile = file.slice(0, -path.extname(file).length) + '.lrc';
        await fs.writeFile(lyricFile, lrc, 'utf8');
      }
    } catch (e) {}

    return { file, lyricFile, bytes, ext };
  }

  stop() {
    const proc = this.child;
    this.child = null;
    this.base = null;
    this.starting = null;
    if (!proc) return;
    try { proc.stdin.end(); } catch (e) {}
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          if (process.platform === 'win32' && proc.pid) {
            spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          } else { proc.kill(); }
        } catch (e) {}
      }
    }, 2500).unref?.();
  }
}

module.exports = { MusicDL, SOURCES, DEFAULT_SOURCES, parseCards };