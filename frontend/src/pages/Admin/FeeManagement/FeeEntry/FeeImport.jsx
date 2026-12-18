import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { apiClient } from '../../../../api/client.js';
import { inputClass } from '../FeeMaster/components';

const HEADERS = ['SL No', 'Admission No', 'Student Name', 'Class - Section', 'Student Type',
  'Fee Category', 'Student Category', 'Month', 'Amount', 'Concession'];
const KEYS = {
  admissionno: 'admissionNumber', admno: 'admissionNumber',   classsection: 'classSection',
  studenttype: 'studentType', feecategory: 'feeCategory', studentcategory: 'studentCategory',
  month: 'month', amount: 'amount', concession: 'concession'
};
const clean = (v) => String(v).toLowerCase().replace(/[^a-z]/g, '');
const btn = 'px-4 py-2 rounded-xl text-sm font-bold border border-slate-200 dark:border-slate-700 disabled:opacity-40';

export default function FeeImport({ onDone }) {
  const now = new Date();
  const thisYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const years = [thisYear - 1, thisYear, thisYear + 1].map((y) => `${y}-${String(y + 1).slice(2)}`);

  const [open, setOpen] = useState(false);
  const [academicYear, setYear] = useState(years[1]);
  const [rows, setRows] = useState([]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const send = async (data, dryRun) => {
    setBusy(true);
    const total = { valid: 0, errors: [], dryRun };
    try {
      for (let i = 0; i < data.length; i += 200) {
        const res = await apiClient('/api/v1/fee-entries/import', {
          method: 'POST',
          body: JSON.stringify({ academicYear, dryRun, rows: data.slice(i, i + 200) })
        });
        total.valid += res.data.valid;
        total.errors.push(...res.data.errors);
      }
      setResult(total);
      if (!dryRun) {
        toast.success(`${total.valid} fees imported.`);
        setRows([]);
        await onDone();
      }
    } catch (error) {
      toast.error(error.message || 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (file) => {
    if (!file) return;
    setResult(null);
    setRows([]);
    const book = XLSX.read(await file.arrayBuffer());
    const grid = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', raw: false });
    const top = grid.findIndex((r) => r.some((c) => KEYS[clean(c)] === 'admissionNumber'));
    if (top < 0) return toast.error('Admission No column not found.');

    const keys = grid[top].map((h) => KEYS[clean(h)]);
    const data = grid.slice(top + 1)
      .map((cells, i) => {
        const row = { rowNumber: top + i + 2 };
        keys.forEach((k, c) => k && (row[k] = cells[c]));
        const value = String(row.classSection || '').trim();
        const dash = Math.max(value.lastIndexOf('-'), value.lastIndexOf('–'));
        row.className = dash < 0 ? value : value.slice(0, dash).trim();
        row.sectionName = dash < 0 ? '' : value.slice(dash + 1).trim();
        delete row.classSection;
        return row;
      })
      .filter((r) => r.admissionNumber);
    if (!data.length) return toast.error('No data rows found.');
    setRows(data);
    await send(data, true);
  };

  const template = () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([HEADERS]), 'Fees');
    XLSX.writeFile(book, 'Fee_Import_Template.xlsx');
  };

  return (
    <div className="mb-4">
      <div className="flex justify-end">
        <button type="button" className={btn} onClick={() => setOpen(!open)}>Bulk Import</button>
      </div>

      {open && (
        <div className="mt-3 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
          <div className="flex flex-wrap gap-3 items-center">
            <select
              className={`${inputClass} !w-40`}
              value={academicYear}
              disabled={busy}
              onChange={(e) => { setYear(e.target.value); setRows([]); setResult(null); }}
            >
              {years.map((y) => <option key={y}>{y}</option>)}
            </select>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={busy}
              onChange={(e) => { readFile(e.target.files[0]); e.target.value = ''; }}
            />
            <button type="button" className={btn} onClick={template}>Download template</button>
          </div>

          {busy && <p className="text-sm">Processing...</p>}

          {result && (
            <>
              <p className="text-sm font-semibold">
                {result.valid} {result.dryRun ? 'ready to import' : 'imported'}, {result.errors.length} rejected
              </p>
              <ul className="max-h-48 overflow-y-auto text-sm text-red-600">
                {result.errors.map((e) => (
                  <li key={e.row}>Row {e.row} ({e.admissionNumber}): {e.message}</li>
                ))}
              </ul>
            </>
          )}

          {rows.length > 0 && result?.dryRun && result.valid > 0 && (
            <button type="button" className={btn} disabled={busy} onClick={() => send(rows, false)}>
              Import {result.valid} fees
            </button>
          )}
        </div>
      )}
    </div>
  );
}