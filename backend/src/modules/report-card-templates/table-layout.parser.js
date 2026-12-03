import * as cheerio from 'cheerio';

const clean = (s) => String(s || '').replace(/[\u00a0\s]+/g, ' ').trim();
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const isMarkText = (x) => /\/\s*\d+/.test(x);

function parseColumn(text, idx) {
  const m = text.match(/^(.*?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/);
  const label = (m ? m[1] : text).trim();
  const lower = label.toLowerCase();
  let type = 'mark';
  if (/highest|top\s*(mark|score)/.test(lower)) type = 'highest';
  else if (lower.startsWith('grade')) type = 'grade';
  else if (lower.startsWith('total')) type = 'total';
  return { key: slug(label) || `col_${idx}`, label, text, type, maxMarks: m ? Number(m[2]) : null };
}

export function parseTableLayout(html = '') {
  if (!html) return null;
  const $ = cheerio.load(html);
  const texts = (r) => r.map((c) => c.text).filter(Boolean);
  const isHeaderRow = (r) => {
    const t = texts(r);
    return t.length >= 3 && (/^subjects?\b/i.test(t[0]) || t.filter(isMarkText).length >= 2);
  };

   // Flatten the whole document in order: tables -> their rows, paragraphs -> single-cell rows
  const rows = [];
  $('body').children().each((_, el) => {
    const tag = (el.tagName || el.name || '').toLowerCase();
    if (tag === 'table') {
      $(el).find('tr').toArray()
        .filter((tr) => $(tr).closest('table').get(0) === el)
        .forEach((tr) => {
          rows.push($(tr).children('td,th').toArray().map((td) => ({
            text: clean($(td).text()),
            colspan: Number($(td).attr('colspan') || 1)
          })));
        });
    } else {
      const text = clean($(el).text());
      if (text) rows.push([{ text, colspan: 1 }]);
    }
  });

  const headerIdx = rows.findIndex(isHeaderRow);
  if (headerIdx < 0) return null;

  const cells = rows[headerIdx].filter((c) => c.text);
  const firstIsLabel = !isMarkText(cells[0].text) && !/^(total|grade)/i.test(cells[0].text);
  const subjectHeader = firstIsLabel ? cells[0].text : 'SUBJECTS';
  const headerCells = firstIsLabel ? cells.slice(1) : cells;

  const columns = [];
  const seen = new Set();
  headerCells.forEach((c, i) => {
    const col = parseColumn(c.text, i);
    if (seen.has(col.key)) col.key = `${col.key}_${i}`;
    seen.add(col.key);
    columns.push(col);
  });

  const markSum = columns.filter((c) => c.type === 'mark').reduce((s, c) => s + (c.maxMarks || 0), 0);
  const totalMax = columns.find((c) => c.type === 'total')?.maxMarks || markSum;
  const factor = markSum > 0 ? totalMax / markSum : 1;

  const title = [];
  let headerBand = '';
  let nameLabel = 'NAME OF THE STUDENT';
  rows.slice(0, headerIdx).forEach((r) => {
    const t = texts(r);
    if (!t.length) return;
    const joined = t.join(' ');
    if (/name of the student/i.test(joined)) nameLabel = t[0];
    else if (/report card/i.test(joined)) headerBand = t[0];
    else title.push(...t);
  });

  const layoutRows = [];
  let signatures = [];
  let phase = 'subjects';
  rows.slice(headerIdx + 1).forEach((r) => {
    const t = texts(r);
    if (!t.length) return;
    const joined = t.join(' ');
    const signCells = t.filter((x) => /\bsign\b/i.test(x));
    if (signCells.length >= 2) { signatures = signCells; return; }
    if (/grand\s*total/i.test(joined)) {
      layoutRows.push({ type: 'grandTotal', label: t.find((x) => /grand/i.test(x)) || 'GRAND TOTAL' });
      phase = 'after';
      return;
    }
    if (/grade\s*obtained/i.test(joined)) {
      layoutRows.push({ type: 'heading', label: t[0] });
      phase = 'text';
      return;
    }
    const label = t[0];
    if (phase === 'subjects') layoutRows.push({ type: 'subject', label, subjectId: null });
    else if (/attend/i.test(label)) layoutRows.push({ type: 'attendance', label });
    else layoutRows.push({ type: 'text', label, subjectId: null });
  });

  return {
    version: 1, title, headerBand: headerBand || 'REPORT CARD', nameLabel, subjectHeader,
    columns, rows: layoutRows, signatures, scale: { markSum, totalMax, factor }
  };
}