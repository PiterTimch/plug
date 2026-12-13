const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const port = Number(process.env.PORT || 3000);
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (request.method === 'POST' && url.pathname === '/api/scan') return scan(request, response);
  if (request.method === 'GET' && url.pathname === '/api/status') return sendJson(response, 200, { configured: Boolean(process.env.BRAVE_SEARCH_API_KEY) });
  if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { error: 'Метод не підтримується.' });
  const requestedPath = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const filePath = path.resolve(root, `.${requestedPath}`);
  if (!filePath.startsWith(root + path.sep)) return sendJson(response, 403, { error: 'Доступ заборонено.' });
  fs.readFile(filePath, (error, data) => {
    if (error) return sendJson(response, 404, { error: 'Файл не знайдено.' });
    response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : data);
  });
});

server.listen(port, () => process.stdout.write(`Сторінка доступна: http://localhost:${port}\n`));

async function scan(request, response) {
  let payload;
  try {
    payload = await readJson(request);
  } catch {
    return sendJson(response, 400, { error: 'Не вдалося прочитати запит.' });
  }
  const apiKey = String(payload.apiKey || process.env.BRAVE_SEARCH_API_KEY || '').trim();
  const excerpts = Array.isArray(payload.excerpts) ? payload.excerpts : [];
  const totalWords = Number(payload.totalWords || 0);
  if (!apiKey) return sendJson(response, 400, { error: 'Додайте ключ Brave Search API. Його можна отримати безкоштовно в кабінеті Brave Search API.' });
  if (!excerpts.length || excerpts.length > 30 || totalWords <= 0) return sendJson(response, 400, { error: 'У документі недостатньо тексту для перевірки.' });
  try {
    const checks = await mapLimit(excerpts, 3, excerpt => searchExcerpt(apiKey, excerpt));
    const matches = checks.filter(Boolean);
    const percentage = Math.min(100, Math.round(matches.length / excerpts.length * 100));
    return sendJson(response, 200, { percentage, matches: matches.map(({ wordIndexes, ...match }) => match), checked: excerpts.length, provider: 'Brave Search' });
  } catch (error) {
    return sendJson(response, error.status || 502, { error: error.message || 'Пошук джерел тимчасово недоступний.' });
  }
}

async function searchExcerpt(apiKey, excerpt) {
  const words = String(excerpt.text || '').match(/[\p{L}\p{N}’'-]+/gu) || [];
  if (words.length < 9) return null;
  const query = `"${words.slice(0, 12).join(' ')}"`;
  const endpoint = new URL('https://api.search.brave.com/res/v1/web/search');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('count', '5');
  const cyrillic = (excerpt.text.match(/[\u0400-\u04ff]/g) || []).length;
  const latin = (excerpt.text.match(/[a-z]/gi) || []).length;
  endpoint.searchParams.set('search_lang', cyrillic > latin ? 'uk' : 'en');
  const result = await fetch(endpoint, { headers: { 'X-Subscription-Token': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (result.status === 401 || result.status === 403) throw Object.assign(new Error('Brave Search відхилив ключ. Перевірте його в налаштуваннях.'), { status: 401 });
  if (result.status === 429) throw Object.assign(new Error('Перевищено ліміт запитів Brave Search. Спробуйте пізніше.'), { status: 429 });
  if (!result.ok) throw Object.assign(new Error('Brave Search тимчасово недоступний. Спробуйте пізніше.'), { status: 502 });
  const data = await result.json();
  const candidates = data.web?.results || [];
  for (const candidate of candidates) {
    const snippet = [candidate.description, ...(candidate.extra_snippets || [])].filter(Boolean).join(' ');
    const overlap = calculateOverlap(words, snippet);
    if (overlap < 0.55) continue;
    const wordIndexes = words.slice(0, 12).map((_, index) => index);
    return { location: excerpt.location, excerpt: excerpt.text, title: candidate.title || candidate.url, url: candidate.url, snippet, overlap: Math.round(overlap * 100), wordIndexes };
  }
  return null;
}

function calculateOverlap(words, text) {
  const sourceWords = new Set((text.toLocaleLowerCase('uk').match(/[\p{L}\p{N}’'-]+/gu) || []).map(word => word.replace(/[’'-]/g, '')));
  const checkedWords = words.slice(0, 12).map(word => word.toLocaleLowerCase('uk').replace(/[’'-]/g, '')).filter(word => word.length > 2);
  if (!checkedWords.length) return 0;
  return checkedWords.filter(word => sourceWords.has(word)).length / checkedWords.length;
}

async function mapLimit(items, limit, callback) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await callback(items[index]);
    }
  }));
  return results;
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > 2_000_000) {
        reject(new Error('Запит завеликий.'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(data));
}
