const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function findLayoutRow(template, subjectId) {
  const rows = template?.tableLayout?.rows;
  if (!rows || !subjectId) return null;
  const hit = rows.find((r) => (r.type === 'subject' || r.type === 'text') && r.subjectId === subjectId);
  return hit || { type: 'subject', dynamic: true };
}

export const isHighestCol = (c) =>
  c?.type === 'highest' || /highest|top\s*(mark|score)/i.test(c?.label || c?.text || '');

export function layoutMarkColumns(template) {
  return (template?.tableLayout?.columns || [])
    .filter((c) => c.type === 'mark' || c.type === 'highest')
    .map((c) => ({
      key: c.key,
      label: c.label,
      maxMarks: c.maxMarks,
      type: isHighestCol(c) ? 'highest' : 'mark',
      excludeFromTotal: isHighestCol(c)
    }));
}

export const layoutScale = (template) => template?.tableLayout?.scale?.factor || 1;

/** Pre-selects the school subject for each template row by name (admin can change it). */
export function autoMapRows(layout, subjects = []) {
  if (!layout) return layout;
  const rows = layout.rows.map((r) => {
    if ((r.type !== 'subject' && r.type !== 'text') || r.subjectId) return r;
    const a = norm(r.label);
    const hit = subjects.find((s) => {
      const b = norm(s.name);
      return b === a || b.startsWith(a) || a.startsWith(b) || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4));
    });
    return hit ? { ...r, subjectId: hit.id } : r;
  });
  return { ...layout, rows };
}

export function buildContactLine(template, profile) {
  const h = template?.header || {};
  return [
    h.showAddress && profile?.schoolAddress,
    h.showPhone && profile?.schoolPhone && `Contact Number: ${profile.schoolPhone}`,
    h.showEmail && profile?.schoolEmail && `Email: ${profile.schoolEmail}`
  ].filter(Boolean).join(' | ');
}

export function buildExtras(template, d = {}) {
  const f = template?.studentFields || {};
  const out = [];
  if (f.admissionNo) out.push(['Admission No', d.admissionNumber || '-']);
  if (f.dob) out.push(['Date of Birth', d.dateOfBirth || '-']);
  if (f.fatherName) out.push(['Parent Name', d.parentName || '-']);
  return out;
}

export const gradeFromPercent = (pct) => {
  const n = Number(pct);
  if (isNaN(n)) return '-';
  if (n >= 91) return 'A1';
  if (n >= 81) return 'A2';
  if (n >= 71) return 'B1';
  if (n >= 61) return 'B2';
  if (n >= 51) return 'C1';
  if (n >= 41) return 'C2';
  if (n >= 33) return 'D';
  return 'E';
};