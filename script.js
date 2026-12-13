const fileInput = document.querySelector('#fileInput');
const uploadPanel = document.querySelector('#uploadPanel');
const results = document.querySelector('#results');
const errorBox = document.querySelector('#error');
const matchesBox = document.querySelector('#matches');

if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

document.querySelector('#browseButton').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => fileInput.files[0] && inspectFile(fileInput.files[0]));
document.querySelector('#resetButton').addEventListener('click', reset);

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

async function inspectFile(file) {
  errorBox.hidden = true;
  results.hidden = true;
  if (file.size > 20 * 1024 * 1024) return showError('Файл завеликий. Максимальний розмір — 20 МБ.');
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'doc'].includes(extension)) return showError('Оберіть файл у форматі PDF, DOCX або DOC.');
  if (extension === 'doc') return showError('Формат DOC не підтримується браузером. Збережіть документ як DOCX або PDF і спробуйте ще раз.');

  uploadPanel.classList.add('loading');
  const heading = uploadPanel.querySelector('h2');
  const previousHeading = heading.textContent;
  heading.textContent = 'Читаємо документ…';
  try {
    const text = extension === 'pdf' ? await readPdf(file) : await readDocx(file);
    const analysis = findRepeatedText(text);
    renderResults(file, analysis);
  } catch (error) {
    showError(error.message || 'Не вдалося прочитати файл. Перевірте, чи він не пошкоджений.');
  } finally {
    heading.textContent = previousHeading;
    uploadPanel.classList.remove('loading');
  }
}

async function readDocx(file) {
  if (!window.mammoth) throw new Error('Не вдалося завантажити засіб читання DOCX. Перевірте підключення до інтернету.');
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return result.value;
}

async function readPdf(file) {
  if (!window.pdfjsLib) throw new Error('Не вдалося завантажити засіб читання PDF. Перевірте підключення до інтернету.');
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map(item => item.str).join(' '));
  }
  return pages.join('\n\n');
}

function findRepeatedText(rawText) {
  const text = rawText.replace(/\r/g, '').trim();
  if (!text) throw new Error('У документі не знайдено тексту. Можливо, PDF містить лише скановані зображення.');
  const paragraphs = text.split(/\n\s*\n|\n/).map(value => value.trim()).filter(value => value.length >= 45);
  const normalized = value => value.toLocaleLowerCase('uk').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const entries = new Map();
  paragraphs.forEach((paragraph, index) => {
    const key = normalized(paragraph);
    if (key.length >= 45) {
      const existing = entries.get(key) || { text: paragraph, occurrences: [] };
      existing.occurrences.push(index + 1);
      entries.set(key, existing);
    }
  });
  const duplicateEntries = [...entries.values()].filter(entry => entry.occurrences.length > 1);
  const duplicatedCharacters = duplicateEntries.reduce((sum, entry) => sum + entry.text.length * (entry.occurrences.length - 1), 0);
  const percentage = Math.min(100, Math.round(duplicatedCharacters / text.length * 100));
  return { percentage, duplicates: duplicateEntries, paragraphCount: paragraphs.length, textLength: text.length };
}

function renderResults(file, analysis) {
  document.querySelector('#fileName').textContent = file.name;
  document.querySelector('#fileMeta').textContent = `${formatBytes(file.size)} · ${analysis.paragraphCount} абзаців`;
  document.querySelector('#score').textContent = `${analysis.percentage}%`;
  document.querySelector('#ringScore').textContent = `${analysis.percentage}%`;
  document.querySelector('#scoreRing').style.setProperty('--score', `${analysis.percentage * 3.6}deg`);
  document.querySelector('#matchCount').textContent = `${analysis.duplicates.length} ${pluralize(analysis.duplicates.length, 'фрагмент', 'фрагменти', 'фрагментів')}`;
  matchesBox.replaceChildren();
  if (!analysis.duplicates.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Повторюваних фрагментів не знайдено.';
    matchesBox.append(empty);
  }
  analysis.duplicates.forEach((entry, index) => {
    const card = document.createElement('article');
    card.className = 'match-card';
    const label = document.createElement('div');
    label.className = 'match-location';
    label.innerHTML = `<span class="match-number">${String(index + 1).padStart(2, '0')}</span><span>Абзац ${entry.occurrences.join(' · абзац ')}</span>`;
    const excerpt = document.createElement('p');
    excerpt.textContent = entry.text.length > 300 ? `${entry.text.slice(0, 300)}…` : entry.text;
    const count = document.createElement('span');
    count.className = 'occurrence-count';
    count.textContent = `${entry.occurrences.length} рази`;
    card.append(label, excerpt, count);
    matchesBox.append(card);
  });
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
