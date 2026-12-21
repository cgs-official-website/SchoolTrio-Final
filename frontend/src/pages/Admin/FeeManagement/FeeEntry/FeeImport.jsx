import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { apiClient } from '../../../../api/client.js';
import { inputClass } from '../FeeMaster/components';

const HEADERS = ['SL No', 'Admission No', 'Student Name', 'Class - Section', 'Student Type',
  'Fee Category', 'Student Category', 'Month', 'Amount', 'Concession'];
const KEYS = {
  admno: 'admissionNumber', admissionno: 'admissionNumber', classsection: 'classSection',
  studenttype: 'studentType', category: 'feeCategory', feecategory: 'feeCategory',
  studentcategory: 'studentCategory', month: 'month', amount: 'amount',
  concession: 'concession', concessionamount: 'concession'
};
const clean = (v) => String(v).toLowerCase().replace(/[^a-z]/g, '');
const BATCH_ROWS = 25;
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const btn = 'px-4 py-2 rounded-xl text-sm font-bold border border-slate-200 dark:border-slate-700 disabled:opacity-40';

function makeBatches(data) {
  const byStudent = new Map();
  data.forEach((r) => byStudent.set(r.admissionNumber, [...(byStudent.get(r.admissionNumber) || []), r]));
  const batches = [[]];
  byStudent.forEach((list) => {
    const current = batches[batches.length - 1];
    if (current.length && current.length + list.length > BATCH_ROWS) batches.push([]);
    batches[batches.length - 1].push(...list);
  });
  return batches.filter((b) => b.length);
}

export default function FeeImport({ onDone }) {
  const now = new Date();
  const thisYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const years = [thisYear - 1, thisYear, thisYear + 1].map((y) => `${y}-${String(y + 1).slice(2)}`);

  const [open, setOpen] = useState(false);
  const [academicYear, setYear] = useState(years[1]);
  const [afterConcession, setAfterConcession] = useState(true);
  const [rows, setRows] = useState([]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState('');

  const send = async (data, dryRun) => {
    const batches = makeBatches(data);
    const total = { dryRun, fees: 0, rowsOk: 0, fee: 0, concession: 0, errors: [] };
    try {
      for (const [i, batch] of batches.entries()) {
        setBusy(`${dryRun ? 'Checking' : 'Importing'} batch ${i + 1} of ${batches.length}...`);
        const res = await apiClient('/api/v1/fee-entries/import', {
          method: 'POST',
          body: JSON.stringify({ academicYear, dryRun, amountAfterConcession: afterConcession, rows: batch })
        });
        total.fees += res.data.valid;
        total.rowsOk += res.data.rowsOk;
        total.fee += res.data.totalFee;
        total.concession += res.data.totalConcession;
        total.errors.push(...res.data.errors);
      }
      setResult(total);
      if (!dryRun) {
        toast.success(`${total.fees} fees imported.`);
        await onDone();
      }
    } catch (error) {
      setResult(total);
      toast.error(`Stopped: ${error.message || 'request failed'}. Upload again to continue; saved rows are skipped.`);
    } finally {
      setBusy('');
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
        row.admissionNumber = String(row.admissionNumber || '').trim();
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

  const downloadErrors = () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(result.errors), 'Rejected');
    XLSX.writeFile(book, 'Rejected_Fee_Entries.xlsx');
  };

  const template = () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([HEADERS]), 'Fees');
    XLSX.writeFile(book, 'Fee_Import_Template.xlsx');
  };

  const accounted = result ? result.rowsOk + result.errors.length : 0;

  return (
    <div className="mb-4">
      <div className="flex justify-end">
        <button type="button" className={btn} onClick={() => setOpen(!open)}>Bulk Import</button>
      </div>

      {open && (
        <div className="mt-3 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 text-sm">
          <div className="flex flex-wrap gap-3 items-center">
            <select className={`${inputClass} !w-40`} value={academicYear} disabled={!!busy}
              onChange={(e) => { setYear(e.target.value); setResult(null); setRows([]); }}>
              {years.map((y) => <option key={y}>{y}</option>)}
            </select>
            <label>
              <input type="checkbox" checked={afterConcession} disabled={!!busy}
                onChange={(e) => { setAfterConcession(e.target.checked); setResult(null); setRows([]); }} />
              {' '}Amount is after concession (old software report)
            </label>
            <input type="file" accept=".xls,.xlsx,.csv" disabled={!!busy}
              onChange={(e) => { readFile(e.target.files[0]); e.target.value = ''; }} />
            <button type="button" className={btn} onClick={template}>Download template</button>
          </div>

          {busy && <p>{busy}</p>}

          {result && (
            <div className="space-y-1">
              <p className="font-semibold">
                {result.fees} fees {result.dryRun ? 'ready to import' : 'imported'} from {result.rowsOk} rows
                · fee total {money(result.fee)} · concession {money(result.concession)}
              </p>
              <p>
                {result.errors.length} rejected · file has {rows.length} rows
                {rows.length > 0 && accounted !== rows.length && (
                  <span className="text-red-600"> · {rows.length - accounted} rows not accounted for, run again</span>
                )}
              </p>
              {result.errors.length > 0 && (
                <>
                  <ul className="max-h-40 overflow-y-auto text-red-600">
                    {result.errors.slice(0, 50).map((e, i) => (
                      <li key={i}>Row {e.row} ({e.admissionNumber}, {e.category} {e.month}): {e.reason}</li>
                    ))}
                  </ul>
                  <button type="button" className={btn} onClick={downloadErrors}>Download all rejected rows</button>
                </>
              )}
            </div>
          )}

          {rows.length > 0 && result?.dryRun && result.fees > 0 && !busy && (
            <button type="button" className={btn} onClick={() => send(rows, false)}>
              Import {result.fees} fees
            </button>
          )}
        </div>
      )}
    </div>
  );
}