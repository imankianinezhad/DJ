// DJ IMAN — built-in Audio/Video Extractor (port of the Audio Extractor project)
// Uses yt-dlp, ffmpeg/ffprobe and Deno. Tools already on PATH are used; missing
// ones are downloaded once from their official GitHub releases into userData\bin.
const { app, ipcMain, dialog, shell, net, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');

const BIN = () => path.join(app.getPath('userData'), 'bin');
const CFG = () => path.join(app.getPath('userData'), 'extractor.json');
const EXE = process.platform === 'win32' ? '.exe' : '';
const SOURCES = {
  'yt-dlp': { url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp' + (process.platform === 'win32' ? '.exe' : ''), zip: false },
  ffmpeg: { url: 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', zip: true, files: ['ffmpeg', 'ffprobe'] },
  deno: { url: 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip', zip: true, files: ['deno'] }
};
const CODEC_EXT = { aac: 'm4a', alac: 'm4a', mp3: 'mp3', mp2: 'mp2', opus: 'opus', vorbis: 'ogg', flac: 'flac', ac3: 'ac3', eac3: 'eac3', dts: 'dts' };
const FORMATS = new Set(['original', 'wav', 'flac', 'mp3']);
const QUALITIES = new Set(['best', '2160', '1440', '1080', '720', '480', '360']);
const CONTAINERS = new Set(['mp4', 'mkv']);

let cfg = { outDir: '' };
const jobs = new Map(); // id -> {proc, cancelled}
let toolsBusy = null;

function loadCfg() {
  try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(CFG(), 'utf8'))); } catch (_) {}
  if (!cfg.outDir) cfg.outDir = path.join(app.getPath('music'), 'DJ IMAN');
}
function saveCfg() { try { fs.writeFileSync(CFG(), JSON.stringify(cfg)); } catch (_) {} }

function which(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d.replace(/"/g, ''), name + EXE);
    try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
  }
  return null;
}
function findTool(name) {
  const local = path.join(BIN(), name + EXE);
  if (fs.existsSync(local)) return local;
  return which(name);
}

async function download(url, dest, onProg) {
  const res = await net.fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
    onProg(total ? got / total * 100 : 0, got);
  }
  await new Promise((r, j) => out.end(e => e ? j(e) : r()));
  await fsp.rename(tmp, dest);
}
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let out = '', err = '';
    p.stdout && p.stdout.on('data', d => out += d);
    p.stderr && p.stderr.on('data', d => err += d);
    p.on('error', e => resolve({ code: -1, out, err: String(e) }));
    p.on('close', code => resolve({ code, out, err }));
  });
}
async function findFile(dir, name) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = await findFile(p, name); if (r) return r; }
    else if (e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}
async function installTool(key, onProg) {
  const src = SOURCES[key];
  await fsp.mkdir(BIN(), { recursive: true });
  if (!src.zip) {
    const dest = path.join(BIN(), key + EXE);
    await download(src.url, dest, onProg);
    if (process.platform !== 'win32') await fsp.chmod(dest, 0o755);
    return;
  }
  const zip = path.join(BIN(), key + '.zip');
  const tmpDir = path.join(BIN(), key + '-unz');
  await download(src.url, zip, onProg);
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = await run(tar, ['-xf', zip, '-C', tmpDir]);
  if (r.code !== 0) throw new Error('Could not unpack ' + key + ': ' + r.err);
  for (const f of src.files) {
    const p = await findFile(tmpDir, f + EXE);
    if (!p) throw new Error(f + ' not found in download');
    await fsp.copyFile(p, path.join(BIN(), f + EXE));
  }
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.rm(zip, { force: true });
}
// make sure the tools are present; needLink = yt-dlp + deno also needed
async function ensureTools(needLink, emit) {
  while (toolsBusy) await toolsBusy;
  let release; toolsBusy = new Promise(r => release = r);
  try {
    const want = needLink ? ['ffmpeg', 'yt-dlp', 'deno'] : ['ffmpeg'];
    for (const key of want) {
      const files = SOURCES[key].files || [key];
      if (files.every(f => findTool(f))) continue;
      emit({ status: 'tools', progress: 0, tool: key });
      await installTool(key, (pct) => emit({ status: 'tools', progress: Math.round(pct), tool: key }));
    }
    return { ytdlp: findTool('yt-dlp'), ffmpeg: findTool('ffmpeg'), ffprobe: findTool('ffprobe'), deno: findTool('deno') };
  } finally { toolsBusy = null; release(); }
}

const safeName = (n, d = 'audio') => ((n || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().replace(/^[ .]+|[ .]+$/g, '').replace(/\s+/g, ' ').slice(0, 150) || d);
function uniquePath(dir, stem, ext) {
  let p = path.join(dir, `${stem}.${ext}`), n = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${stem} (${n++}).${ext}`);
  return p;
}
function videoFormat(q, c) {
  const h = q === 'best' ? '' : `[height<=${q}]`;
  const f = c === 'mp4' ? `bv*${h}[ext=mp4]+ba[ext=m4a]/b${h}[ext=mp4]/bv*${h}+ba/b${h}` : `bv*${h}+ba/b${h}`;
  return f + (h ? '/bv*+ba/b' : '');
}
function envWith(tools) {
  const extra = [tools.deno, tools.ffmpeg].filter(Boolean).map(p => path.dirname(p));
  return { ...process.env, PATH: [...extra, process.env.PATH || ''].join(path.delimiter), PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
}

async function extractLocal(job, src, opts, tools, emit) {
  emit({ status: 'processing', progress: 100 });
  const pr = await run(tools.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', src]);
  if (pr.code !== 0) throw new Error('E_PROBE');
  const streams = (JSON.parse(pr.out || '{}').streams || []).filter(s => s.codec_type === 'audio');
  if (!streams.length) throw new Error('E_NOAUDIO');
  const stemBase = safeName(path.parse(src).name);
  const files = [];
  for (let i = 0; i < streams.length; i++) {
    if (job.cancelled) throw new Error('E_CANCEL');
    const s = streams[i], codec = s.codec_name || '';
    const stem = streams.length > 1 ? `${stemBase} (track ${i + 1})` : stemBase;
    const base = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-map', `0:a:${i}`, '-vn', '-sn', '-dn', '-map_metadata', '0'];
    let out, args;
    if (opts.format === 'flac') { out = uniquePath(cfg.outDir, stem, 'flac'); args = ['-c:a', 'flac', '-compression_level', '8']; }
    else if (opts.format === 'wav') { const hi = /s32|flt|dbl/.test(s.sample_fmt || ''); out = uniquePath(cfg.outDir, stem, 'wav'); args = ['-c:a', hi ? 'pcm_s24le' : 'pcm_s16le']; }
    else if (opts.format === 'mp3') { out = uniquePath(cfg.outDir, stem, 'mp3'); args = ['-c:a', 'libmp3lame', '-b:a', '320k']; }
    else { out = uniquePath(cfg.outDir, stem, codec.startsWith('pcm_') ? 'wav' : (CODEC_EXT[codec] || 'mka')); args = ['-c:a', 'copy']; }
    let r = await runJob(job, tools.ffmpeg, [...base, ...args, out]);
    if (r.code !== 0 && opts.format === 'original') {
      await fsp.rm(out, { force: true });
      out = uniquePath(cfg.outDir, stem, 'mka');
      r = await runJob(job, tools.ffmpeg, [...base, '-c:a', 'copy', out]);
    }
    if (r.code !== 0 || !fs.existsSync(out)) { await fsp.rm(out, { force: true }); throw new Error(job.cancelled ? 'E_CANCEL' : 'E_FFMPEG'); }
    files.push(out);
  }
  return files;
}
function runJob(job, cmd, args, opts = {}, onLine) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    job.proc = p;
    let err = '', buf = '';
    p.stdout.on('data', d => {
      buf += d.toString('utf8');
      let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); onLine && onLine(line); }
    });
    p.stderr.on('data', d => { err += d.toString('utf8'); if (err.length > 20000) err = err.slice(-10000); });
    p.on('error', e => resolve({ code: -1, err: String(e) }));
    p.on('close', code => { if (buf && onLine) onLine(buf); job.proc = null; resolve({ code, err }); });
  });
}
async function extractUrl(job, opts, tools, emit) {
  emit({ status: 'info', progress: 0 });
  const args = ['--no-playlist', '--newline', '--progress', '--encoding', 'utf-8', '--windows-filenames',
    '--progress-template', 'download:DLP %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    '--print', 'after_move:FILE %(filepath)s', '--no-simulate',
    '--ffmpeg-location', path.dirname(tools.ffmpeg), '-P', cfg.outDir, '-P', 'temp:' + path.join(app.getPath('temp'), 'dj-iman-dl', job.id),
    '-o', '%(title).150B.%(ext)s'];
  if (opts.kind === 'video') args.push('-f', videoFormat(opts.quality, opts.container), '--merge-output-format', opts.container);
  else {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', opts.format === 'original' ? 'best' : opts.format);
    if (opts.format === 'mp3') args.push('--audio-quality', '320K');
  }
  args.push('--', opts.url);
  const files = []; let part = 0, lastTotal = null;
  const r = await runJob(job, tools.ytdlp, args, { env: envWith(tools) }, (line) => {
    if (line.startsWith('DLP ')) {
      const [, d, t, te] = line.split(' ');
      const total = Number(t) || Number(te) || 0;
      if (total !== lastTotal && Number(d) < total / 2) { part++; lastTotal = total; }
      const pct = total ? Math.min(100, Number(d) / total * 100) : 0;
      emit({ status: pct >= 99.9 ? 'processing' : 'downloading', progress: Math.round(pct * 10) / 10, part: opts.kind === 'video' ? part : 0 });
    } else if (line.startsWith('FILE ')) files.push(line.slice(5).trim());
  });
  if (job.cancelled) throw new Error('E_CANCEL');
  if (r.code !== 0) {
    const m = (r.err.match(/ERROR:.*$/gm) || []).pop() || r.err.trim().split('\n').pop() || 'yt-dlp failed';
    if (/Sign in to confirm|not a bot/i.test(m)) throw new Error('E_BOT');
    if (/Requested format is not available/i.test(m)) throw new Error('E_FORMAT');
    if (/Unsupported URL/i.test(m)) throw new Error('E_URL');
    throw new Error(m.replace(/^ERROR:\s*/, ''));
  }
  return files.filter(f => fs.existsSync(f));
}

function register() {
  loadCfg();
  const sendTo = (wc, id) => (ev) => { if (!wc.isDestroyed()) wc.send('ex-event', { id, ...ev }); };
  const describe = async (files) => Promise.all(files.map(async p => ({ path: p, name: path.basename(p), size: (await fsp.stat(p)).size })));
  const start = (wc, id, label, fn) => {
    const job = { id, cancelled: false, proc: null };
    jobs.set(id, job);
    const emit = sendTo(wc, id);
    emit({ status: 'queued', progress: 0, label });
    (async () => {
      try {
        await fsp.mkdir(cfg.outDir, { recursive: true });
        const files = await fn(job, emit);
        if (!files.length) throw new Error('E_NOFILE');
        emit({ status: 'done', progress: 100, files: await describe(files) });
      } catch (e) {
        emit({ status: job.cancelled ? 'cancelled' : 'error', error: String(e.message || e) });
      } finally { jobs.delete(id); fsp.rm(path.join(app.getPath('temp'), 'dj-iman-dl', id), { recursive: true, force: true }).catch(() => {}); }
    })();
  };
  ipcMain.handle('ex-url', (e, o) => {
    const opts = {
      url: String(o.url || '').trim(), kind: o.kind === 'video' ? 'video' : 'audio',
      format: FORMATS.has(o.format) ? o.format : 'original', quality: QUALITIES.has(String(o.quality)) ? String(o.quality) : 'best',
      container: CONTAINERS.has(o.container) ? o.container : 'mp4'
    };
    if (!/^https?:\/\//i.test(opts.url)) throw new Error('E_URL');
    const id = 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    start(e.sender, id, opts.url, async (job, emit) => extractUrl(job, opts, await ensureTools(true, emit), emit));
    return id;
  });
  ipcMain.handle('ex-file', async (e, o) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Video / Audio', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'ts', 'm4v', 'flv', 'wmv', 'mpg', 'mpeg', '3gp', 'm4a', 'opus', 'ogg', 'wav', 'flac', 'mp3'] }, { name: '*', extensions: ['*'] }] });
    if (r.canceled) return [];
    const format = FORMATS.has(o && o.format) ? o.format : 'original';
    return r.filePaths.map(p => {
      const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      start(e.sender, id, path.basename(p), async (job, emit) => extractLocal(job, p, { format }, await ensureTools(false, emit), emit));
      return id;
    });
  });
  ipcMain.handle('ex-cancel', (_e, id) => { const j = jobs.get(id); if (j) { j.cancelled = true; try { j.proc && j.proc.kill(); } catch (_) {} } return true; });
  ipcMain.handle('ex-get-dir', () => cfg.outDir);
  ipcMain.handle('ex-set-dir', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: ['openDirectory', 'createDirectory'], defaultPath: cfg.outDir });
    if (!r.canceled && r.filePaths[0]) { cfg.outDir = r.filePaths[0]; saveCfg(); }
    return cfg.outDir;
  });
  ipcMain.handle('ex-open-dir', async () => { await fsp.mkdir(cfg.outDir, { recursive: true }); return shell.openPath(cfg.outDir); });
  ipcMain.handle('ex-show', (_e, p) => { if (typeof p === 'string') shell.showItemInFolder(p); return true; });
}
module.exports = { register };
