import React from 'react';

const cell = 'border border-black px-2 py-1.5';

const LayoutReportCard = React.forwardRef(function LayoutReportCard(
  { template, schoolName, examName, academicYear, classLabel, studentName, report = {},
    extras = [], contactLine = '', logoUrl = '', sample = false, ...rest },
  ref
) {
  const layout = template?.tableLayout;
  if (!layout) return null;

  const cols = layout.columns || [];
  const nCols = cols.length;
  const totalSpan = nCols + 1;
  const factor = layout.scale?.factor || 1;
  const marks = Object.values(report.marks || {});
  const entryFor = (row) => (row.subjectId ? marks.find((m) => m.subjectId === row.subjectId) : null);
  const sampleMarks = (c) => Math.round((c.maxMarks || 0) * 0.8);
  const sampleTotal = Math.round(cols.filter((c) => c.type === 'mark').reduce((s, c) => s + sampleMarks(c), 0) * factor);

  const cellValue = (row, col) => {
    if (sample) return col.type === 'mark' ? sampleMarks(col) : col.type === 'total' ? sampleTotal : 'A2';
    const e = entryFor(row);
    if (!e) return '';
    if (e.isAbsent) return 'AB';
    if (e.isExempt) return 'EX';
    if (col.type === 'mark') return e.componentMarks?.[col.key] ?? '';
    if (col.type === 'total') return typeof e.obtained === 'number' ? e.obtained : '';
    return e.grade && e.grade !== '-' ? e.grade : '';
  };

  const firstSummary = cols.findIndex((c) => c.type !== 'mark');
  const lead = firstSummary < 0 ? totalSpan : 1 + firstSummary;
  const att = report.attendanceSummary;
  const attendanceText = sample
    ? '90 / 100 (90.0%)'
    : att ? `${att.present} / ${att.totalSessions} (${Number(att.percentage || 0).toFixed(1)}%)` : '';
  const nameSpan = Math.max(1, Math.ceil(nCols / 2));
  
  const examSubjectIds = new Set(marks.map((m) => m.subjectId).filter(Boolean));
  const gradeOnlyIds = new Set(
    layout.rows.filter((r) => r.type === 'text' && r.subjectId).map((r) => r.subjectId)
  );
  const examSubjectRows = marks
    .filter((m) => m.subjectId && !gradeOnlyIds.has(m.subjectId))
    .map((m) => ({ type: 'subject', label: m.subjectName || m.title, subjectId: m.subjectId }));

  let rowsToRender = [];
  let subjectsInserted = false;
  layout.rows.forEach((r) => {
    if (r.type === 'subject') {
      if (sample) { rowsToRender.push(r); return; }
      if (!subjectsInserted) { rowsToRender.push(...examSubjectRows); subjectsInserted = true; }
      return;
    }
    if (r.type === 'text' && !sample) {
      if (r.subjectId && examSubjectIds.has(r.subjectId)) rowsToRender.push(r);
      return;
    }
    rowsToRender.push(r);
  });

  if (!sample) {
    rowsToRender = rowsToRender.filter((r, i) =>
      r.type !== 'heading' ||
      rowsToRender.slice(i + 1).some((x) => x.type === 'text' || x.type === 'attendance')
    );
  }

  return (
    <div
      ref={ref}
      {...rest}
      className="bg-white text-black max-w-[794px] mx-auto p-6 shrink-0"
      style={{ fontFamily: "'Times New Roman', serif" }}
    >
      <table className="w-full border-collapse text-sm">
        <tbody>
          <tr>
            <td colSpan={totalSpan} className={`${cell} text-center font-bold text-lg`}>
              {logoUrl && <img src={logoUrl} alt="" crossOrigin="anonymous" className="h-14 w-14 object-contain mx-auto mb-1" />}
              <div className="uppercase">{schoolName}</div>
              <div className="uppercase">{examName}{academicYear ? ` (${academicYear})` : ''}</div>
              {contactLine && <div className="text-xs font-normal mt-1">{contactLine}</div>}
            </td>
          </tr>
          <tr>
            <td className={`${cell} font-bold uppercase`}>{layout.nameLabel}</td>
            <td className={`${cell} font-bold`} colSpan={nameSpan}>{studentName}</td>
            <td className={`${cell} font-bold text-center`} colSpan={Math.max(1, nCols - nameSpan)}>{classLabel}</td>
          </tr>
          {extras.length > 0 && (
            <tr>
              <td colSpan={totalSpan} className={`${cell} text-xs`}>
                <div className="flex flex-wrap gap-x-8 gap-y-1">
                  {extras.map(([k, v]) => (<span key={k}><b>{k}:</b> {v}</span>))}
                </div>
              </td>
            </tr>
          )}
          <tr>
            <td colSpan={totalSpan} className={`${cell} text-center font-bold uppercase`}>{layout.headerBand}</td>
          </tr>
          <tr>
            <td className={`${cell} font-bold uppercase`}>{layout.subjectHeader}</td>
            {cols.map((c) => (<td key={c.key} className={`${cell} font-bold text-center uppercase`}>{c.text}</td>))}
          </tr>

          {rowsToRender.map((row, i) => {
            if (row.type === 'subject') {
              return (
                <tr key={i}>
                  <td className={`${cell} font-bold uppercase`}>{row.label}</td>
                  {cols.map((c) => (<td key={c.key} className={`${cell} text-center font-semibold`}>{cellValue(row, c)}</td>))}
                </tr>
              );
            }
            if (row.type === 'grandTotal') {
              return (
                <tr key={i}>
                  <td colSpan={lead} className={`${cell} text-right font-bold uppercase`}>{row.label}</td>
                  {firstSummary >= 0 && cols.slice(firstSummary).map((c) => (
                    <td key={c.key} className={`${cell} text-center font-bold`}>
                      {sample ? (c.type === 'total' ? sampleTotal * 4 : c.type === 'grade' ? 'A2' : '')
                        : c.type === 'total' ? (report.totalObtained ?? '')
                        : c.type === 'grade' ? (report.overallGrade || '') : ''}
                    </td>
                  ))}
                </tr>
              );
            }
            if (row.type === 'heading') {
              return (<tr key={i}><td colSpan={totalSpan} className={`${cell} text-center font-bold uppercase`}>{row.label}</td></tr>);
            }
            
            let value = '';
            if (row.type === 'attendance') {
              value = attendanceText;
            } else if (sample) {
              value = 'A2';
            } else {
              const entry = marks.find((m) => m.subjectId === row.subjectId);
              if (entry) {
                value = entry.isAbsent ? 'AB' : entry.isExempt ? 'EX' : (entry.remarks || '');
              }
            }

            return (
              <tr key={i}>
                <td className={`${cell} font-bold uppercase`}>{row.label}</td>
                <td colSpan={Math.max(1, nCols)} className={`${cell} font-semibold`}>{value}</td>
              </tr>
            );
          })}

          <tr>
            <td colSpan={totalSpan} className={`${cell}`}>
              <div className="flex justify-between pt-12 px-2">
                {(layout.signatures.length ? layout.signatures : (template.footer?.signatures || [])).map((s, i) => (
                  <span key={i} className="font-bold uppercase text-center">{s}</span>
                ))}
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
});

export default LayoutReportCard;