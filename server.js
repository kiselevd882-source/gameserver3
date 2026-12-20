const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = process.env.PORT || 3000;
const PASS = process.env.ADMIN_PASSWORD || 'changeme';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_OWNER = process.env.GITHUB_OWNER || 'kiselevd882-source';
const GH_REPO = process.env.GITHUB_REPO || 'gameserver';
const GH_BRANCH = process.env.GITHUB_BRANCH || 'main';
const USE_GH = Boolean(GH_TOKEN);
const MAX_BODY = 25 * 1024 * 1024;

const ROOT = __dirname;
const GD = path.join(ROOT, 'games');
const DB = path.join(ROOT, 'games.json');
if (!USE_GH) {
  fs.mkdirSync(GD, { recursive: true });
  if (!fs.existsSync(DB)) fs.writeFileSync(DB, '[]');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.pck': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2'
};

const send = (res, code, b, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b));
};

const readBody = req => new Promise((ok, no) => {
  const chunks = [];
  let n = 0;
  req.on('data', c => {
    n += c.length;
    if (n > MAX_BODY) {
      no(new Error('Файл слишком большой (лимит 25 МБ)'));
      req.destroy();
    } else {
      chunks.push(c);
    }
  });
  req.on('end', () => {
    try {
      ok(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch (e) {
      no(e);
    }
  });
});

const BACK = '<a href="/" style="position:fixed;right:8px;bottom:8px;z-index:99999;background:#26323f;color:#e9e4d6;font:13px sans-serif;padding:6px 10px;border:1px solid #4a5a6a;border-radius:4px;text-decoration:none;opacity:.9">← Все игры</a>';
const injectBack = html => (/<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, x => x + BACK) : BACK + html);

const wrapJs = (title, code) =>
  '<!doctype html><html lang="ru"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>' + title.replace(/[<>&"]/g, '') + '</title>' +
  '<style>html,body{margin:0;height:100%;background:#161d25;display:grid;place-items:center;overflow:hidden}</style>' +
  '</head><body><canvas id="game" width="800" height="600"></canvas><script>' +
  code +
  '</script></body></html>';
async function ghReq(filePath, opts = {}) {
  const host = 'api.' + 'github.com';
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = 'https://' + host + '/repos/' + GH_OWNER + '/' + GH_REPO + '/contents/' + encodedPath + (opts.query || '');
  const r = await fetch(url, {
    method: opts.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + GH_TOKEN,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'gameserver-app',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (r.status === 404) return null;
  const data = await r.json();
  if (!r.ok) throw new Error(data.message || 'GitHub API error');
  return data;
}

async function ghGetBuffer(filePath) {
  const data = await ghReq(filePath, { query: '?ref=' + encodeURIComponent(GH_BRANCH) });
  if (!data || Array.isArray(data)) return null;
  if (data.content) {
    return { sha: data.sha, buf: Buffer.from(data.content, 'base64') };
  }
  if (data.download_url) {
    const r = await fetch(data.download_url, {
      headers: { Authorization: 'Bearer ' + GH_TOKEN, 'User-Agent': 'gameserver-app' }
    });
    if (!r.ok) return null;
    return { sha: data.sha, buf: Buffer.from(await r.arrayBuffer()) };
  }
  return null;
}

async function ghPutBuffer(filePath, buf, message, sha) {
  const body = {
    message,
    content: buf.toString('base64'),
    branch: GH_BRANCH
  };
  if (sha) body.sha = sha;
  return ghReq(filePath, { method: 'PUT', body });
}

async function ghDeleteRecursive(targetPath, message) {
  const item = await ghReq(targetPath, { query: '?ref=' + encodeURIComponent(GH_BRANCH) });
  if (!item) return;
  if (Array.isArray(item)) {
    for (const child of item) {
      await ghDeleteRecursive(child.path, message);
    }
    return;
  }
  await ghReq(targetPath, {
    method: 'DELETE',
    body: { message, sha: item.sha, branch: GH_BRANCH }
  });
}

async function loadGames() {
  if (!USE_GH) return { list: JSON.parse(fs.readFileSync(DB, 'utf8')), sha: null };
  const f = await ghGetBuffer('games.json');
  if (!f) return { list: [], sha: null };
  const text = f.buf.toString('utf8').trim();
  const parsed = text ? JSON.parse(text) : [];
  return { list: Array.isArray(parsed) ? parsed : [], sha: f.sha };
}

async function saveGames(list, sha, message) {
  const buf = Buffer.from(JSON.stringify(list, null, 1), 'utf8');
  if (!USE_GH) {
    fs.writeFileSync(DB, buf);
    return;
  }
  await ghPutBuffer('games.json', buf, message, sha);
}

function collectFiles(dir, base = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__MACOSX') continue;
    const full = path.join(dir, entry.name);
    const rel = base ? base + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, rel));
    } else if (entry.isFile()) {
      out.push({ full, rel });
    }
  }
  return out;
}

function unpackZip(zipBuf) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-zip-'));
  try {
    const zipPath = path.join(tmp, 'game.zip');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(outDir);
    fs.writeFileSync(zipPath, zipBuf);
    execFileSync('tar', ['-xf', zipPath, '-C', outDir]);

    let root = outDir;
    const top = fs.readdirSync(root).filter(n => n !== '__MACOSX');
    if (top.length === 1 && fs.statSync(path.join(root, top[0])).isDirectory()) {
      root = path.join(root, top[0]);
    }
    const files = collectFiles(root);
    const hasIndex = files.some(f => f.rel.toLowerCase() === 'index.html');
    if (!hasIndex) throw new Error('В корне архива должен быть index.html');
    return files.map(f => ({ rel: f.rel, buf: fs.readFileSync(f.full) }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function safeRelPath(raw) {
  const norm = path.posix.normalize('/' + raw).slice(1);
  if (!norm || norm.includes('..')) return null;
  return norm;
}
async function readGameAsset(slug, subPath) {
  if (!subPath) {
    if (!USE_GH) {
      const single = path.join(GD, slug + '.html');
      if (fs.existsSync(single)) return { ext: '.html', buf: fs.readFileSync(single), redirectDir: false };
      const idx = path.join(GD, slug, 'index.html');
      if (fs.existsSync(idx)) return { redirectDir: true };
      return null;
    }
    const single = await ghGetBuffer('games/' + slug + '.html');
    if (single) return { ext: '.html', buf: single.buf, redirectDir: false };
    const idx = await ghGetBuffer('games/' + slug + '/index.html');
    if (idx) return { redirectDir: true };
    return null;
  }

  const clean = safeRelPath(subPath);
  if (!clean) return null;
  if (!USE_GH) {
    const target = path.join(GD, slug, clean);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
    return { ext: path.extname(clean).toLowerCase(), buf: fs.readFileSync(target), redirectDir: false };
  }
  const f = await ghGetBuffer('games/' + slug + '/' + clean);
  if (!f) return null;
  return { ext: path.extname(clean).toLowerCase(), buf: f.buf, redirectDir: false };
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    if (req.method === 'GET' && p === '/') {
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'index.html')), 'text/html; charset=utf-8');
    }

    if (req.method === 'GET' && p === '/api/games') {
      const { list } = await loadGames();
      return send(res, 200, list);
    }

    const m = p.match(/^\/play\/([a-z0-9]+)(?:\/(.*))?$/);
    if (req.method === 'GET' && m) {
      const slug = m[1];
      const hasSlash = m[2] !== undefined;
      const sub = m[2] === '' ? 'index.html' : m[2];
      const asset = await readGameAsset(slug, hasSlash ? sub : null);
      if (!asset) return send(res, 404, 'Нет такой игры или файла', 'text/plain; charset=utf-8');
      if (asset.redirectDir) {
        res.writeHead(302, { Location: '/play/' + slug + '/' });
        return res.end();
      }
      if (asset.ext === '.html' || asset.ext === '.htm') {
        return send(res, 200, injectBack(asset.buf.toString('utf8')), 'text/html; charset=utf-8');
      }
      return send(res, 200, asset.buf, MIME[asset.ext] || 'application/octet-stream');
    }

    if (req.method === 'POST' && (p === '/api/games' || p === '/api/add')) {
      const b = await readBody(req);
      if (b.password !== PASS) return send(res, 403, { error: 'Неверный пароль' });

      const title = String(b.title || b.t || '').trim().slice(0, 60);
      if (!title) return send(res, 400, { error: 'Укажи название игры' });

      const fileName = String(b.fileName || '').toLowerCase();
      const ext = path.extname(fileName) || '.html';
      const slug = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

      if (ext === '.zip' && b.dataBase64) {
        const files = unpackZip(Buffer.from(String(b.dataBase64), 'base64'));
        if (USE_GH) {
          for (const f of files) {
            await ghPutBuffer('games/' + slug + '/' + f.rel, f.buf, 'Add ' + slug + '/' + f.rel);
          }
        } else {
          for (const f of files) {
            const dest = path.join(GD, slug, f.rel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, f.buf);
          }
        }
      } else {
        let html = String(b.html || '');
        if (ext === '.js' && html.trim()) {
          html = wrapJs(title, html);
        }
        if (!/<html|<canvas|<script|<body/i.test(html)) {
          return send(res, 400, { error: 'Нужен .html, .js или .zip с index.html' });
        }
        const buf = Buffer.from(html, 'utf8');
        if (USE_GH) {
          await ghPutBuffer('games/' + slug + '.html', buf, 'Add game ' + slug);
        } else {
          fs.writeFileSync(path.join(GD, slug + '.html'), buf);
        }
      }

      const { list, sha } = await loadGames();
      const desc = String(b.desc || b.d || '').slice(0, 300);
      const entry = {
        slug,
        title,
        t: title,
        kind: String(b.kind || '').slice(0, 40),
        desc,
        d: desc,
        how: String(b.how || '').slice(0, 200)
      };
      if (b.ascii) entry.ascii = b.ascii;
      list.push(entry);
      await saveGames(list, sha, 'Update games.json (+' + slug + ')');
      return send(res, 200, { ok: 1, slug, github: USE_GH ? 'ok' : 'local' });
    }

    if (req.method === 'POST' && p === '/api/delete') {
      const b = await readBody(req);
      if (b.password !== PASS) return send(res, 403, { error: 'Неверный пароль' });
      const slug = String(b.slug || '');
      if (!/^[a-z0-9]+$/.test(slug)) return send(res, 400, { error: 'Плохой id' });
      const { list, sha } = await loadGames();
      await saveGames(list.filter(g => g.slug !== slug), sha, 'Update games.json (-' + slug + ')');
      if (USE_GH) {
        await ghDeleteRecursive('games/' + slug + '.html', 'Delete game ' + slug);
        await ghDeleteRecursive('games/' + slug, 'Delete game folder ' + slug);
      } else {
        try { fs.unlinkSync(path.join(GD, slug + '.html')); } catch (e) {}
        try { fs.rmSync(path.join(GD, slug), { recursive: true, force: true }); } catch (e) {}
      }
      return send(res, 200, { ok: 1 });
    }

    send(res, 404, 'Не найдено', 'text/plain; charset=utf-8');
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message || 'Ошибка запроса' });
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log('Полка игр: http://localhost:' + PORT);
  console.log(PASS === 'changeme' ? 'ВНИМАНИЕ: поменяй пароль, задай переменную ADMIN_PASSWORD' : 'Пароль задан.');
  if (USE_GH) console.log('GitHub: ' + GH_REPO + ', ветка ' + GH_BRANCH);
});
