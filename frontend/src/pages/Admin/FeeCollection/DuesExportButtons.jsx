import React from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { LuFileSpreadsheet as ExcelIcon, LuDownload as PdfIcon } from 'react-icons/lu';
import { downloadExcel } from '../../../utils/excelExport';

const pdfMoney = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const buttonClass =
    'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed';

/**
 * Excel and PDF download of exactly the rows on screen.
 * columns: [{ key, label, value(row, index), money? }]
 */
export default function DuesExportButtons({ title, fileName, schoolName = '', columns, rows }) {
    const safeName = fileName.replace(/[^a-z0-9-_]+/gi, '_');

    const exportExcel = () => {
        const data = rows.map((r, i) => Object.fromEntries(columns.map((c) => [c.key, c.value(r, i)])));
        downloadExcel({
            fileName: safeName,
            sheetName: 'Dues',
            // downloadExcel adds its own S.No column
            columns: columns.filter((c) => c.key !== 'sno').map((c) => ({ key: c.key, label: c.label, value: (r) => r[c.key] })),
            rows: data
        });
    };

    const exportPdf = () => {
        const doc = new jsPDF({ orientation: 'landscape' });
        doc.setFontSize(14);
        doc.text(schoolName || 'School Fee Collection', 14, 15);
        doc.setFontSize(11);
        doc.text(title, 14, 22);
        autoTable(doc, {
            startY: 27,
            styles: { fontSize: 8 },
            headStyles: { fillColor: [71, 85, 105] },
            head: [columns.map((c) => c.label)],
            body: rows.map((r, i) => columns.map((c) => (c.money ? pdfMoney(c.value(r, i)) : String(c.value(r, i) ?? ''))))
        });
        doc.save(`${safeName}.pdf`);
    };

    return (
        <div className="flex items-center gap-2">
            <button type="button" onClick={exportExcel} disabled={!rows.length} className={buttonClass}><ExcelIcon size={14} /> Excel</button>
            <button type="button" onClick={exportPdf} disabled={!rows.length} className={buttonClass}><PdfIcon size={14} /> PDF</button>
        </div>
    );
}
