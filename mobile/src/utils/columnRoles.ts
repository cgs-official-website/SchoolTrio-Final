// @ts-nocheck
/* eslint-disable */
// Port of frontend/src/utils/column-roles.js (website) so the app computes
// report-card Total / Grade exactly the way the report card template defines it.

export const DEFAULT_SCALE: Array<[number, string]> = [
    [91, 'A1'],
    [81, 'A2'],
    [71, 'B1'],
    [61, 'B2'],
    [51, 'C1'],
    [41, 'C2'],
    [33, 'D'],
    [0, 'E'],
];

const HIGHEST = /highest|top\s*(mark|score)/i;
export const isHighestName = (c: any): boolean => HIGHEST.test(c?.label || c?.text || '');

export const round1 = (n: number): number => Math.round(n * 10) / 10;

const num = (v: any): number | null =>
    v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v);

export function gradeFor(pct: any, scale: Array<[number, string]> = DEFAULT_SCALE): string {
    const n = Number(pct);
    if (isNaN(n)) return '';
    const hit = scale.find(([min]) => n >= min);
    return hit ? hit[1] : 'E';
}

export function resolveColumns(columns: any[] = []): any[] {
    return columns.map((c) => (c.type === 'highest' ? { ...c, type: 'mark' } : c));
}

export const typedColumns = (columns: any[] = []) =>
    resolveColumns(columns).filter((c) => c.type === 'mark');

export function resolveTotalConfig(columns: any[] = [], totalConfig: any = null) {
    const cols = resolveColumns(columns);
    const marks = cols.filter((c) => c.type === 'mark');
    const totalCol = cols.find((c) => c.type === 'total');
    if (totalConfig && Array.isArray(totalConfig.sources)) {
        return {
            method: totalConfig.method === 'tick' ? 'tick' : 'formula',
            sources: totalConfig.sources.filter((k: string) => marks.some((m) => m.key === k)),
            max: Number(totalConfig.max) || Number(totalCol?.maxMarks) || 0,
        };
    }
    return {
        method: 'formula',
        sources: marks.filter((m) => !isHighestName(m)).map((m) => m.key),
        max: Number(totalCol?.maxMarks) || 0,
    };
}

export function computeColumns(
    columns: any[] = [],
    typed: Record<string, any> = {},
    totalConfig: any = null,
    scale: Array<[number, string]> = DEFAULT_SCALE
) {
    const cols = resolveColumns(columns);
    const cfg = resolveTotalConfig(cols, totalConfig);
    const values: Record<string, any> = { ...typed };

    const src = cols.filter((c) => c.type === 'mark' && cfg.sources.includes(c.key));
    const vals = src.map((c) => num(typed[c.key]));
    const ready = src.length > 0 && vals.every((v) => v !== null);
    const srcMax = src.reduce((s, c) => s + (Number(c.maxMarks) || 0), 0);
    const sum = ready ? vals.reduce((a: number, b: any) => a + b, 0) : null;

    let obtained: number | null = null;
    let max: number | null = null;
    if (cfg.method === 'tick') {
        max = srcMax || null;
        if (ready) obtained = round1(sum as number);
    } else {
        max = cfg.max || srcMax || null;
        if (ready) obtained = cfg.max && srcMax ? round1(((sum as number) / srcMax) * cfg.max) : round1(sum as number);
    }

    const pct = obtained !== null && max ? (obtained / max) * 100 : null;

    cols.filter((c) => c.type === 'total').forEach((c) => {
        values[c.key] = obtained === null ? '' : obtained;
    });
    cols.filter((c) => c.type === 'grade').forEach((c) => {
        values[c.key] = pct === null ? '' : gradeFor(pct, scale);
    });

    return { values, obtained, max, percentage: pct === null ? null : round1(pct) };
}

// Mirrors web findLayoutRow(): which template row applies to this subject.
export function findLayoutRow(template: any, subjectId: any) {
    const rows = template?.tableLayout?.rows;
    if (!rows || !subjectId) return null;
    const hit = rows.find(
        (r: any) => (r.type === 'subject' || r.type === 'text') && r.subjectId === subjectId
    );
    return hit || { type: 'subject', dynamic: true };
}
