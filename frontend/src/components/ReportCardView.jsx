import React from 'react';
import { LuPencil as Edit3 } from 'react-icons/lu';
import { isHighestCol } from '../utils/reportLayout';
import { resolveColumns, resolveTotalConfig } from '../utils/column-roles';

const lc = (s) => String(s || '').toLowerCase();
const isTotalName = (l) =>
  l.startsWith('total') || l.includes('total/') || l.includes('/total') || l.includes('aggregate');

function labelFor(m, examName) {
  const title = String(m.title || '');
  const prefix = examName ? `${examName} - ` : '';
  const isExamRow = prefix && title.startsWith(prefix);
  const rest = isExamRow ? title.slice(prefix.length) : title;
  if (m.subjectName) {
    return isExamRow || lc(rest) === lc(m.subjectName) ? m.subjectName : `${m.subjectName} (${rest})`;
  }
  return rest || 'Assessment';
}

// Value of one cell for the default (non-docx) table
function colValue(e, colName, template) {
  const lower = lc(colName);
  if (lower.includes('max')) return e.max ?? '-';
  if (lower.includes('grade')) return e.grade && e.grade !== '-' ? e.grade : '-';
  if (e.isAbsent) return 'AB';
  if (e.isExempt) return 'EX';
  if (!isTotalName(lower) && e.componentMarks && typeof e.componentMarks === 'object') {
    const comp = (template.assessmentComponents || []).find((c) => {
      const k = lc(c.key);
      const l = lc(c.label);
      if (k.includes('total') || k.includes('grade') || l.includes('total') || l.includes('grade')) return false;
      return (l && lower.includes(l)) || (k && lower.includes(k));
    });
    if (comp && e.componentMarks[comp.key] !== undefined) return e.componentMarks[comp.key];
    const clean = lower.split('/')[0].trim().replace(/[^a-z0-9]/g, '_');
    if (clean) {
      for (const [k, v] of Object.entries(e.componentMarks)) {
        const kl = lc(k);
        if (kl === clean || kl.startsWith(clean)) return v;
      }
    }
  }
  return e.obtained !== undefined ? e.obtained : '-';
}

const cell = 'border border-slate-400 p-2';

const ReportCardView = React.forwardRef(function ReportCardView(
  {
    template, profile, logoUrl = '', examName = '',
    student = {}, marks = {},
    totalObtained = 0, totalMax = 0, percentage = 0, overallGrade = '-',
    attendanceSummary = null, remarks = '',
    onEditMark = null,
    ...rest
  },
  ref
) {
  const t = template;
  const theme = t.themeColor;
  const entries = Object.entries(marks || {}).map(([id, m]) => ({ id, ...m, label: labelFor(m, examName) }));
  const layout = t.tableLayout || null;
  const attendanceText = attendanceSummary
    ? `${attendanceSummary.present} / ${attendanceSummary.totalSessions}`
    : '- / -';

  const edit = (e) => onEditMark && onEditMark({
    assessment: { id: e.id, title: e.label, totalMarks: e.max },
    currentMarks: typeof e.obtained === 'number' ? e.obtained : ''
  });

  const EditBtn = ({ e }) => onEditMark ? (
    <button
      data-html2canvas-ignore
      onClick={() => edit(e)}
      className="opacity-0 group-hover:opacity-100 p-1 hover:bg-slate-200 rounded text-slate-500 hover:text-primary-600 transition-all print:hidden"
      title="Admin Override Marks"
    >
      <Edit3 size={13} />
    </button>
  ) : null;

  const Th = ({ children, left }) => (
    <th className={`${cell} ${left ? 'text-left' : 'text-center'}`}>{children}</th>
  );

  /* ---------------- Uploaded-docx table ---------------- */
  const renderLayoutTable = () => {
    const cols = resolveColumns(layout.columns || []);
    const cfg = resolveTotalConfig(cols, layout.totalConfig);
    const nCols = cols.length;
    const totalSpan = nCols + 1;
    const totalCol = cols.find((c) => c.type === 'total');
    const totalKey = totalCol
      ? totalCol.key
      : (cfg.method === 'tick' && cfg.sources.length === 1 ? cfg.sources[0] : null);
    const isSummary = (c) => c.type === 'total' || c.type === 'grade' || c.key === totalKey;
    const firstSummary = cols.findIndex(isSummary);
    const lead = firstSummary < 0 ? totalSpan : 1 + firstSummary;

    const claimed = new Set(
      layout.rows.filter((r) => (r.type === 'subject' || r.type === 'text') && r.subjectId).map((r) => r.subjectId)
    );
    const entryFor = (r) => (r.subjectId ? entries.find((e) => e.subjectId === r.subjectId) : null);
    // exam subjects that no docx row is mapped to still appear, so the total always matches
    const extras = entries
      .filter((e) => !e.subjectId || !claimed.has(e.subjectId))
      .map((e) => ({ type: 'subject', label: e.label, entry: e }));

    let body = [];
    let extrasDone = false;
    layout.rows.forEach((r) => {
      if (r.type !== 'subject' && !extrasDone) { body.push(...extras); extrasDone = true; }
      if (r.type === 'subject' || r.type === 'text') {
        const entry = entryFor(r);
        if (entry) body.push({ ...r, entry });
      } else {
        body.push(r);
      }
    });
    if (!extrasDone) body.push(...extras);
    body = body.filter((r) => !(r.type === 'attendance' && t.studentFields?.attendance === false));
    body = body.filter((r, i) =>
      r.type !== 'heading' || body.slice(i + 1).some((x) => x.type === 'text' || x.type === 'attendance')
    );

    const markCell = (e, c) => {
      if (isHighestCol(c)) return e.componentMarks?.[c.key] ?? '';
      if (c.type === 'mark') return e.isAbsent ? 'AB' : e.isExempt ? 'EX' : (e.componentMarks?.[c.key] ?? '');
      if (c.type === 'total') return e.isAbsent ? 'AB' : e.isExempt ? 'EX' : (typeof e.obtained === 'number' ? e.obtained : '');
      return e.grade && e.grade !== '-' ? e.grade : '';
    };

    return (
      <table className="w-full border-collapse font-sans text-sm">
        <thead>
          <tr className="text-white" style={{ backgroundColor: theme }}>
            <Th left>{layout.subjectHeader || 'Subject'}</Th>
            {cols.map((c) => <Th key={c.key}>{c.text}</Th>)}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => {
            if (r.type === 'subject') {
              const e = r.entry;
              return (
                <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                  <td className={`${cell} font-medium`}>{r.label}</td>
                  {cols.map((c) => (
                    <td key={c.key} className={`${cell} text-center font-bold`}>
                      <div className="flex items-center justify-center gap-1.5 group">
                        <span className={markCell(e, c) === 'AB' ? 'text-red-600 font-black' : ''}>{markCell(e, c)}</span>
                      </div>
                    </td>
                  ))}
                </tr>
              );
            }
            if (r.type === 'text') {
              const e = r.entry;
              const v = e.isAbsent ? 'AB' : e.isExempt ? 'EX' : (e.remarks || '');
              return (
                <tr key={i}>
                  <td className={`${cell} font-medium`}>{r.label}</td>
                  <td colSpan={Math.max(1, nCols)} className={`${cell} font-semibold`}>{v}</td>
                </tr>
              );
            }
            if (r.type === 'attendance') {
              return (
                <tr key={i}>
                  <td className={`${cell} font-medium`}>{r.label}</td>
                  <td colSpan={Math.max(1, nCols)} className={`${cell} font-semibold`}>{attendanceText}</td>
                </tr>
              );
            }
            if (r.type === 'heading') {
              return (
                <tr key={i} className="bg-slate-100">
                  <td colSpan={totalSpan} className={`${cell} text-center font-bold uppercase`}>{r.label}</td>
                </tr>
              );
            }
            if (r.type === 'grandTotal') {
              return (
                <tr key={i} className="bg-slate-100 font-bold">
                  <td colSpan={lead} className={`${cell} text-right uppercase`}>{r.label}</td>
                  {firstSummary >= 0 && cols.slice(firstSummary).map((c) => (
                    <td key={c.key} className={`${cell} text-center`} style={{ color: theme }}>
                      {c.key === totalKey ? totalObtained : c.type === 'grade' ? (overallGrade || '-') : ''}
                    </td>
                  ))}
                </tr>
              );
            }
            return null;
          })}
        </tbody>
      </table>
    );
  };

  /* ---------------- Default table (also used for custom columns without a docx layout) ---------------- */
  const renderDefaultTable = () => {
    const style = t.grading?.style || 'marks_and_grades';
    const cols = Array.isArray(t.grading?.columns) && t.grading.columns.length > 0
      ? t.grading.columns
      : [
          'Subject', 'Max Marks',
          ...(['marks', 'marks_and_grades'].includes(style) ? ['Marks Obtained'] : []),
          ...(['grades', 'marks_and_grades'].includes(style) ? ['Grade'] : [])
        ];
    const hasTotalCol = cols.some((c, i) => i > 0 && isTotalName(lc(c)));
    const isEditCol = (c, i) => {
      const l = lc(c);
      if (i === 0 || l.includes('max') || l.includes('grade')) return false;
      return hasTotalCol ? isTotalName(l) : true;
    };

    return (
      <table className="w-full border-collapse font-sans text-sm">
        <thead>
          <tr className="text-white" style={{ backgroundColor: theme }}>
            {cols.map((c, i) => <Th key={i} left={i === 0}>{c}</Th>)}
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={e.id} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
              {cols.map((c, ci) => {
                if (ci === 0) return <td key={ci} className={`${cell} font-medium`}>{e.label}</td>;
                const v = colValue(e, c, t);
                return (
                  <td key={ci} className={`${cell} text-center font-bold`}>
                    <div className="flex items-center justify-center gap-1.5 group">
                      <span className={v === 'AB' ? 'text-red-600 font-black' : ''}>{v}</span>
                      {isEditCol(c, ci) && <EditBtn e={e} />}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          {(t.grading?.showTotal || t.grading?.showPercentage) && (
            <tr className="bg-slate-100 font-bold">
              {cols.map((c, ci) => {
                if (ci === 0) return <td key={ci} className={`${cell} text-right`}>TOTAL</td>;
                const l = lc(c);
                if (l.includes('grade')) return <td key={ci} className={`${cell} text-center`} style={{ color: theme }}>{overallGrade || '-'}</td>;
                if (l.includes('max')) return <td key={ci} className={`${cell} text-center`}>{totalMax}</td>;
                if (isTotalName(l) || !hasTotalCol) {
                  return <td key={ci} className={`${cell} text-center`} style={{ color: theme }}>{totalObtained}</td>;
                }
                let sum = 0; let has = false;
                entries.forEach((e) => {
                  const v = colValue(e, c, t);
                  if (v !== '-' && v !== '' && !isNaN(Number(v))) { sum += Number(v); has = true; }
                });
                return <td key={ci} className={`${cell} text-center`} style={{ color: theme }}>{has ? sum : '-'}</td>;
              })}
            </tr>
          )}
        </tbody>
      </table>
    );
  };

  const field = (label, value) => (
    <div className="flex justify-between border-b border-slate-200 pb-1">
      <span className="font-bold text-slate-600 text-sm">{label}:</span>
      <span className="font-bold text-slate-900 text-sm">{value || '-'}</span>
    </div>
  );

  return (
    <div
      ref={ref}
      {...rest}
      className="bg-white shadow-xl max-w-[794px] min-h-[1123px] mx-auto flex flex-col print:shadow-none print:break-after-page"
      style={{ fontFamily: "'Times New Roman', serif" }}
    >
      {/* Header */}
      <div className="p-8 pb-4 flex items-center border-b-[3px]" style={{ borderColor: theme }}>
        {t.header.showLogo && logoUrl && (
          <img src={logoUrl} alt="School logo" crossOrigin="anonymous" className="w-24 h-24 rounded-full object-contain shrink-0" />
        )}
        <div className="flex-1 text-center">
          <h1 className="text-3xl font-black uppercase" style={{ color: theme }}>
            {t.header.schoolName || profile?.schoolName || 'YOUR SCHOOL NAME'}
          </h1>
          <div className="text-sm mt-2 text-slate-700">
            {t.header.showAddress && profile?.schoolAddress && <span>{profile.schoolAddress}<br /></span>}
            <span className="font-medium">
              {t.header.showPhone && profile?.schoolPhone && <span>Contact Number: {profile.schoolPhone}</span>}
              {t.header.showPhone && t.header.showEmail && profile?.schoolPhone && profile?.schoolEmail && <span> | </span>}
              {t.header.showEmail && profile?.schoolEmail && <span>Email: {profile.schoolEmail}</span>}
            </span>
          </div>
        </div>
      </div>

      {/* Title */}
      <div className="py-6 text-center">
        <h2 className="text-2xl font-bold uppercase underline decoration-2 underline-offset-4" style={{ textDecorationColor: theme }}>
          {t.header.title}
        </h2>
        <p className="text-md font-semibold text-slate-600 mt-2">{t.header.subtitle}</p>
      </div>

      {/* Student details */}
      <div className="px-10 pb-8">
        <div className="grid grid-cols-2 gap-x-12 gap-y-3 p-4 rounded-xl border border-slate-300 bg-slate-50 font-sans">
          {field('Student Name', student.name)}
          {field('Class & Section', student.className)}
          {t.studentFields?.admissionNo && field('Admission No', student.admissionNumber)}
          {t.studentFields?.dob && field('Date of Birth', student.dateOfBirth)}
          {t.studentFields?.fatherName && field('Parent Name', student.parentName)}
          {t.studentFields?.attendance && field('Attendance', attendanceText)}
        </div>
      </div>

      {/* Marks table + summary */}
      <div className="px-10 flex-1">
        {layout ? renderLayoutTable() : renderDefaultTable()}

        <div className="mt-6 flex justify-between items-center p-4 bg-slate-50 border border-slate-300 rounded-xl font-sans print:bg-white">
          <div className="flex items-center gap-6">
            <div>
              <span className="text-xs font-bold text-slate-500 uppercase">Total Marks:</span>
              <p className="text-lg font-black text-slate-900">{totalObtained} / {totalMax}</p>
            </div>
            <div className="border-l border-slate-300 pl-6">
              <span className="text-xs font-bold text-slate-500 uppercase">Grade:</span>
              <p className="text-lg font-black" style={{ color: theme }}>{overallGrade || '-'}</p>
            </div>
          </div>
          {t.grading?.showPercentage !== false && (
            <div className="text-right">
              <span className="text-xs font-bold text-slate-500 uppercase">Percentage:</span>
              <p className="text-2xl font-black" style={{ color: theme }}>{percentage}%</p>
            </div>
          )}
        </div>
      </div>

      {/* Remarks */}
      {t.footer?.remarks && (
        <div className="px-10 mt-8">
          <div className="border-2 border-slate-300 p-4 rounded-xl min-h-[80px]">
            <span className="font-bold text-sm text-slate-700 block mb-1">Class Teacher's Remarks:</span>
            {remarks ? (
              <span className="text-sm font-medium italic text-slate-600 block">{remarks}</span>
            ) : (
              <>
                <span className="block h-8 border-b border-dashed border-slate-300"></span>
                <span className="block h-8 border-b border-dashed border-slate-300 mt-2"></span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="px-10 pt-16 pb-8 mt-auto flex flex-col font-sans">
        {(() => {
          const sigs = layout?.signatures?.length ? layout.signatures : (t.footer?.signatures || []);
          return (
            <div
              className="grid w-full mb-8 gap-4"
              style={{ gridTemplateColumns: `repeat(${Math.max(sigs.length, 1)}, minmax(0, 1fr))` }}
            >
              {sigs.map((sig, i) => (
                <div key={i} className="flex flex-col items-center">
                  <div className="w-full max-w-[8rem] border-b-2 border-slate-900 mb-2"></div>
                  <span className="text-xs font-bold text-slate-600 uppercase text-center">{sig}</span>
                </div>
              ))}
            </div>
          );
        })()}
        {t.footer?.gradingScaleText && (
          <div className="border-t border-slate-300 pt-4 text-center">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-widest block mb-1">Grading Scale</span>
            <p className="text-xs text-slate-600 font-medium">{t.footer.gradingScaleText}</p>
          </div>
        )}
      </div>
    </div>
  );
});

export default ReportCardView;