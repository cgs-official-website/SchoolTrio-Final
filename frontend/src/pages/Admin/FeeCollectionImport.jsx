import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { apiClient } from '../../api/client.js';

const KEYS = { admno: 'admissionNumber', admissionno: 'admissionNumber', category: 'category', feecategory: 'category',
  month: 'month', paymode: 'payMode', paiddate: 'paidDate', invoiceref: 'receiptNumber', amount: 'amount',
  concessionamount: 'concession', refno: 'reference', bank: 'bank', remark: 'remark' };
const clean = (v) => String(v).toLowerCase().replace(/[^a-z]/g, '');
const btn = 'px-4 py-2 rounded-xl text-sm font-bold border border-slate-200 dark:border-slate-700 disabled:opacity-40';

const isoDate = (v) => {
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  const m = String(v).trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

export default function FeeCollectionImport() {
  const [rows, setRows] = useState([]);
  const [result, setResult] = useState(null);
  const [fixAmounts, setFix] = useState(false);
  const [academicYear, setYear] = useState('2026-27');
  const [busy, setBusy] = useState('');

  const run = async (dryRun) => {
    const students = new Map();
    rows.forEach((r) => students.set(r.admissionNumber, [...(students.get(r.admissionNumber) || []), r]));
    const batches = [[]];
    students.forEach((list) => {
      if (batches.at(-1).length + list.length > 100) batches.push([]);
      batches.at(-1).push(...list);
    });

    const total = { imported: 0, skipped: 0, errors: [], dryRun };
    try {
      for (const [i, batch] of batches.filter((b) => b.length).entries()) {
        setBusy(`Batch ${i + 1} of ${batches.length}...`);
        const res = await apiClient('/api/v1/invoices/import-payments', {
          method: 'POST',
          body: JSON.stringify({ academicYear, dryRun, fixAmounts, rows: batch })
        });
        total.imported += res.data.imported;
        total.skipped += res.data.skipped;
        total.errors.push(...res.data.errors);
      }
      setResult(total);
    } catch (error) {
      toast.error(error.message || 'Import failed. It is safe to run again.');
    } finally {
      setBusy('');
    }
  };

  const readFile = async (file) => {
    if (!file) return;
    const book = XLSX.read(await file.arrayBuffer());
    const grid = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' });
    const top = grid.findIndex((r) => r.some((c) => KEYS[clean(c)] === 'admissionNumber'));
    if (top < 0) return toast.error('ADM. NO. column not found.');
    const keys = grid[top].map((h) => KEYS[clean(h)]);
    const data = grid.slice(top + 1).map((cells, i) => {
      const row = { rowNumber: top + i + 2 };
      keys.forEach((k, c) => k && (row[k] = cells[c]));
      row.admissionNumber = String(row.admissionNumber || '').trim();
      row.paidDate = isoDate(row.paidDate);
      return row;
    }).filter((r) => r.admissionNumber);
    setRows(data);
    setResult(null);
  };

  const downloadErrors = () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(result.errors), 'Rejected');
    XLSX.writeFile(book, 'Rejected_Payments.xlsx');
  };

  return (
    <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 text-sm">
      <p className="font-bold">Bulk import payments</p>
      <div className="flex flex-wrap gap-3 items-center">
        <input type="file" accept=".xls,.xlsx" disabled={!!busy} onChange={(e) => readFile(e.target.files[0])} />
        <label>Year <input className="w-24 border rounded px-2 py-1" value={academicYear} onChange={(e) => { setYear(e.target.value); setResult(null); }} /></label>
        <label><input type="checkbox" checked={fixAmounts} onChange={(e) => { setFix(e.target.checked); setResult(null); }} /> Correct fee amounts</label>
        <button type="button" className={btn} disabled={!rows.length || !!busy} onClick={() => run(true)}>Preview {rows.length} rows</button>
        {result?.dryRun && result.imported > 0 && (
          <button type="button" className={btn} disabled={!!busy} onClick={() => run(false)}>Import {result.imported} payments</button>
        )}
      </div>
      {busy && <p>{busy}</p>}
      {result && (
        <p>
          {result.imported} {result.dryRun ? 'ready' : 'imported'}, {result.skipped} already paid, {result.errors.length} rejected{' '}
          {result.errors.length > 0 && <button type="button" className={btn} onClick={downloadErrors}>Download rejected</button>}
        </p>
      )}
    </div>
  );
}