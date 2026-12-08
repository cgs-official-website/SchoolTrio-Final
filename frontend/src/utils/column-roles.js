export const DEFAULT_SCALE = [[91, 'A1'], [81, 'A2'], [71, 'B1'], [61, 'B2'], [51, 'C1'], [41, 'C2'], [33, 'D'], [0, 'E']];

const HIGHEST = /highest|top\s*(mark|score)/i;
export const isHighestName = (c) => HIGHEST.test(c?.label || c?.text || '');

export const round1 = (n) => Math.round(n * 10) / 10;

const num = (v) =>
  v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v);

export function gradeFor(pct, scale = DEFAULT_SCALE) {
  const n = Number(pct);
  if (isNaN(n)) return '';
  const hit = scale.find(([min]) => n >= min);
  return hit ? hit[1] : 'E';
}

export function resolveColumns(columns = []) {
  return columns.map((c) => (c.type === 'highest' ? { ...c, type: 'mark' } : c));
}

export const typedColumns = (columns = []) => resolveColumns(columns).filter((c) => c.type === 'mark');

export function resolveTotalConfig(columns = [], totalConfig = null) {
  const cols = resolveColumns(columns);
  const marks = cols.filter((c) => c.type === 'mark');
  const totalCol = cols.find((c) => c.type === 'total');
  if (totalConfig && Array.isArray(totalConfig.sources)) {
    return {
      method: totalConfig.method === 'tick' ? 'tick' : 'formula',
      sources: totalConfig.sources.filter((k) => marks.some((m) => m.key === k)),
      max: Number(totalConfig.max) || Number(totalCol?.maxMarks) || 0
    };
  }
  return {
    method: 'formula',
    sources: marks.filter((m) => !isHighestName(m)).map((m) => m.key),
    max: Number(totalCol?.maxMarks) || 0
  };
}

export function computeColumns(columns = [], typed = {}, totalConfig = null, scale = DEFAULT_SCALE) {
  const cols = resolveColumns(columns);
  const cfg = resolveTotalConfig(cols, totalConfig);
  const values = { ...typed };

  const src = cols.filter((c) => c.type === 'mark' && cfg.sources.includes(c.key));
  const vals = src.map((c) => num(typed[c.key]));
  const ready = src.length > 0 && vals.every((v) => v !== null);
  const srcMax = src.reduce((s, c) => s + (Number(c.maxMarks) || 0), 0);
  const sum = ready ? vals.reduce((a, b) => a + b, 0) : null;

  let obtained = null;
  let max = null;
  if (cfg.method === 'tick') {
    max = srcMax || null;
    if (ready) obtained = round1(sum);
  } else {
    max = cfg.max || srcMax || null;
    if (ready) obtained = cfg.max && srcMax ? round1((sum / srcMax) * cfg.max) : round1(sum);
  }

  const pct = obtained !== null && max ? (obtained / max) * 100 : null;

  cols.filter((c) => c.type === 'total').forEach((c) => { values[c.key] = obtained === null ? '' : obtained; });
  cols.filter((c) => c.type === 'grade').forEach((c) => { values[c.key] = pct === null ? '' : gradeFor(pct, scale); });

  return { values, obtained, max, percentage: pct === null ? null : round1(pct) };
}

export function validateTableLayout(layout) {
  const problems = [];
  if (!layout?.columns) return problems;
  const cols = resolveColumns(layout.columns);
  const cfg = resolveTotalConfig(cols, layout.totalConfig);
  cols
    .filter((c) => c.type === 'mark'
      && (!isHighestName(c) || cfg.sources.includes(c.key))
      && !(Number(c.maxMarks) > 0))
    .forEach((c) => problems.push(`Enter a Max for "${c.text || c.label}"`));
  if (cfg.sources.length === 0) problems.push('Tick at least one column for the Total');
  if (cfg.method === 'formula' && !(cfg.max > 0)) problems.push('Enter what the Total is out of');
  return problems;
}

export function totalPreview(columns = [], totalConfig = null) {
  const cols = resolveColumns(columns);
  const cfg = resolveTotalConfig(cols, totalConfig);
  const src = cols.filter((c) => c.type === 'mark' && cfg.sources.includes(c.key));
  if (!src.length) return 'No columns ticked yet';
  const srcMax = src.reduce((s, c) => s + (Number(c.maxMarks) || 0), 0);
  const names = src.map((c) => `${c.label} (${c.maxMarks || '?'})`).join(' + ');
  if (cfg.method === 'tick') return `${names} = ${srcMax}`;
  if (cfg.max > 0 && srcMax > 0) {
    return `${names} = ${srcMax}, scaled to ${cfg.max} (×${Math.round((cfg.max / srcMax) * 100) / 100})`;
  }
  return `${names} = ${srcMax}, plain sum`;
}