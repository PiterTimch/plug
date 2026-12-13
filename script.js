const fileInput = document.querySelector('#fileInput');
const uploadPanel = document.querySelector('#uploadPanel');
const results = document.querySelector('#results');
const errorBox = document.querySelector('#error');
const matchesBox = document.querySelector('#matches');
const apiKeyInput = document.querySelector('#apiKey');
const apiSettings = document.querySelector('#apiSettings');
const providerSelect = document.querySelector('#searchProvider');
const savedKey = localStorage.getItem('braveSearchApiKey') || '';
apiKeyInput.value = savedKey;
providerSelect.value = localStorage.getItem('searchProvider') || 'openalex';
let serverKeyConfigured = false;
fetch('/api/status').then(response => response.json()).then(data => {
  serverKeyConfigured = Boolean(data.configured);
  updateKeyStatus();
}).catch(() => updateKeyStatus());
updateKeyStatus();

if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

document.querySelector('#browseButton').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => fileInput.files[0] && inspectFile(fileInput.files[0]));
document.querySelector('#resetButton').addEventListener('click', reset);
document.querySelector('#saveKey').addEventListener('click', saveKey);
document.querySelector('#saveProvider').addEventListener('click', saveProvider);
apiKeyInput.addEventListener('keydown', event => event.key === 'Enter' && saveKey());
providerSelect.addEventListener('change', updateKeyStatus);

for (const eventName of ['dragenter', 'dragover']) uploadPanel.addEventListener(eventName, event => {
  event.preventDefault();
  uploadPanel.classList.add('dragging');
});

for (const eventName of ['dragleave', 'drop']) uploadPanel.addEventListener(eventName, event => {
  event.preventDefault();
  uploadPanel.classList.remove('dragging');
});

uploadPanel.addEventListener('drop', event => {
  const file = event.dataTransfer.files[0];
  if (file) inspectFile(file);
});

function saveKey() {
  const key = apiKeyInput.value.trim();
  if (key) localStorage.setItem('braveSearchApiKey', key);
  else localStorage.removeItem('braveSearchApiKey');
  localStorage.setItem('searchProvider', providerSelect.value);
  updateKeyStatus();
  apiSettings.open = false;
}

function saveProvider() {
  localStorage.setItem('searchProvider', providerSelect.value);
  updateKeyStatus();
  apiSettings.open = false;
}

function updateKeyStatus() {
  const isBrave = providerSelect.value === 'brave';
  const keyIsSaved = !isBrave || Boolean(localStorage.getItem('braveSearchApiKey')) || serverKeyConfigured;
  document.querySelector('#keyStatus').classList.toggle('configured', keyIsSaved);
  document.querySelector('#keyStatus').setAttribute('aria-label', keyIsSaved ? 'Налаштовано' : 'Потрібен API-ключ');
  document.querySelector('#providerSummary').textContent = isBrave ? 'Пошук у вебі · Brave' : 'Пошук наукових робіт · OpenAlex';
  document.querySelector('#braveKeyFields').hidden = !isBrave;
  document.querySelector('#providerInfo').textContent = isBrave
    ? 'Шукає у вебіндексі Brave. Для роботи потрібен API-ключ.'
    : 'Безкоштовний пошук серед наукових публікацій та анотацій. Звичайні вебсторінки не індексуються.';
}

async function inspectFile(file) {
  errorBox.hidden = true;
  results.hidden = true;
  if (file.size > 20 * 1024 * 1024) return showError('Файл завеликий. Максимальний розмір — 20 МБ.');
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'doc'].includes(extension)) return showError('Оберіть файл у форматі PDF, DOCX або DOC.');
  if (extension === 'doc') return showError('Збережіть документ у форматі DOCX або PDF, щоб перевірити його.');
  if (providerSelect.value === 'brave' && !localStorage.getItem('braveSearchApiKey') && !serverKeyConfigured) {
    apiSettings.open = true;
    apiSettings.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return showError('Додайте ключ Brave Search API або виберіть безкоштовний пошук OpenAlex.');
  }

  uploadPanel.classList.add('loading');
  const heading = uploadPanel.querySelector('h2');
  const previousHeading = heading.textContent;
  heading.textContent = 'Зчитуємо документ…';
  try {
    const segments = extension === 'pdf' ? await readPdf(file) : await readDocx(file);
    const excerpts = selectExcerpts(segments);
    if (!excerpts.length) throw new Error('Не знайдено текстових фрагментів для пошуку. PDF зі сканованими сторінками потрібно спершу розпізнати через OCR.');
    heading.textContent = 'Шукаємо відкриті джерела…';
    const response = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: providerSelect.value, apiKey: localStorage.getItem('braveSearchApiKey') || '', excerpts, totalWords: segments.reduce((sum, segment) => sum + countWords(segment.text), 0) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Не вдалося завершити пошук.');
    renderResults(file, data);
  } catch (error) {
    showError(error.message || 'Не вдалося прочитати файл або виконати пошук.');
  } finally {
    heading.textContent = previousHeading;
    uploadPanel.classList.remove('loading');
  }
}

async function readDocx(file) {
  if (!window.mammoth) throw new Error('Не вдалося завантажити засіб читання DOCX. Перевірте інтернет-з’єднання.');
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return result.value.split(/\n+/).map((text, index) => ({ text: text.trim(), location: `Абзац ${index + 1}` })).filter(segment => segment.text);
}

async function readPdf(file) {
  if (!window.pdfjsLib) throw new Error('Не вдалося завантажити засіб читання PDF. Перевірте інтернет-з’єднання.');
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const segments = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const rows = new Map();
    for (const item of content.items) {
      if (!item.str?.trim()) continue;
      const y = Math.round(item.transform[5]);
      const row = rows.get(y) || [];
      row.push({ x: item.transform[4], text: item.str });
      rows.set(y, row);
    }
    const orderedRows = [...rows.entries()].sort((a, b) => b[0] - a[0]);
    orderedRows.forEach(([, items], index) => {
      const text = items.sort((a, b) => a.x - b.x).map(item => item.text).join(' ').replace(/\s+/g, ' ').trim();
      if (text) segments.push({ text, location: `Сторінка ${pageNumber}, рядок ${index + 1}` });
    });
  }
  return segments;
}

function selectExcerpts(segments) {
  const candidates = [];
  let wordStart = 0;
  for (const segment of segments) {
    const sentences = segment.text.match(/[^.!?]+[.!?]?/g) || [];
    for (const sentence of sentences) {
      const text = sentence.trim();
      const words = countWords(text);
      if (words >= 10 && text.length <= 800) candidates.push({ text, location: segment.location, wordStart });
      wordStart += words;
    }
  }
  const limit = 30;
  if (candidates.length <= limit) return candidates;
  return Array.from({ length: limit }, (_, index) => candidates[Math.floor(index * (candidates.length - 1) / (limit - 1))]);
}

function countWords(text) {
  return (text.match(/[\p{L}\p{N}’'-]+/gu) || []).length;
}

function renderResults(file, data) {
  document.querySelector('#fileName').textContent = file.name;
  document.querySelector('#fileMeta').textContent = `${formatBytes(file.size)} · перевірено ${data.checked} фрагментів у ${data.provider}`;
  document.querySelector('#score').textContent = `${data.percentage}%`;
  document.querySelector('#ringScore').textContent = `${data.percentage}%`;
  document.querySelector('#scoreRing').style.setProperty('--score', `${data.percentage * 3.6}deg`);
  document.querySelector('#matchCount').textContent = `${data.matches.length} ${pluralize(data.matches.length, 'джерело', 'джерела', 'джерел')}`;
  matchesBox.replaceChildren();
  if (!data.matches.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Пошукова видача не знайшла підтверджених збігів у перевірених фрагментах.';
    matchesBox.append(empty);
  }
  for (const [index, match] of data.matches.entries()) {
    const card = document.createElement('article');
    card.className = 'match-card';
    const label = document.createElement('div');
    label.className = 'match-location';
    label.innerHTML = `<span class="match-number">${String(index + 1).padStart(2, '0')}</span>`;
    const location = document.createElement('span');
    location.textContent = match.location;
    label.append(location);
    const title = document.createElement('a');
    title.className = 'source-link';
    title.href = match.url;
    title.target = '_blank';
    title.rel = 'noreferrer';
    title.textContent = match.title;
    const excerpt = document.createElement('p');
    excerpt.className = 'document-excerpt';
    excerpt.textContent = match.excerpt;
    const evidence = document.createElement('p');
    evidence.className = 'source-excerpt';
    evidence.textContent = match.snippet;
    const confidence = document.createElement('span');
    confidence.className = 'occurrence-count';
    confidence.textContent = `Збіг фрагмента: ${match.overlap}%`;
    card.append(label, title, excerpt, evidence, confidence);
    matchesBox.append(card);
  }
  results.hidden = false;
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function reset() {
  results.hidden = true;
  errorBox.hidden = true;
  fileInput.value = '';
  uploadPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function formatBytes(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

function pluralize(value, one, few, many) {
  const lastTwo = value % 100;
  const last = value % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}
