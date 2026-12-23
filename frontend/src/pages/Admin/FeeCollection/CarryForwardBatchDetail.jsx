import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getYearCarryForwardBatchDetail } from '../../../api/invoices';
import { downloadExcel, formatExportDate } from '../../../utils/excelExport';
import {
  LuX as CloseIcon,
  LuSearch as Search,
  LuLoader as Loader,
  LuDownload as Download,
  LuFileSpreadsheet as FileSpreadsheet,
  LuExternalLink as OpenIcon,
  LuRotateCcw as RotateCcw,
  LuCircleAlert as AlertCircle,
  LuShieldCheck as ShieldCheck
} from 'react-icons/lu';
import toast from 'react-hot-toast';

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const pdfMoney = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const FILTER_OPTIONS = [
  { id: 'ALL', label: 'All' },
  { id: 'CARRIED', label: 'Carried' },
  { id: 'PENDING', label: 'Still pending' },
  { id: 'PAID', label: 'Paid since' },
  { id: 'WRITTEN_OFF', label: 'Written off' }
];

const formatDate = (value) => {
  if (!value) return '—';
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

/**
 * Reusable batch detail content (renders both inside the Batch Detail modal/drawer AND
 * as the read-only "Opening balance (carried from <year>)" section on target-year views).
 */
export function BatchDetailContent({
  batchId,
  schoolName = '',
  mode = 'drawer', // 'drawer' | 'openingBalance'
  hasEditPermission = false,
  onOpenInCollection = null,
  onRequestReverse = null,
  onClose = null,
  refreshKey = 0
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState(mode === 'openingBalance' ? 'CARRIED' : 'ALL');

  const fetchDetail = useCallback(async () => {
    if (!batchId) return;
    setLoading(true);
    setError('');
    try {
      const res = await getYearCarryForwardBatchDetail(batchId);
      setDetail(res?.data || null);
    } catch (err) {
      setDetail(null);
      setError(err?.message || 'Failed to load batch details.');
    } finally {
      setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    fetchDetail();
  }, [fetchDetail, refreshKey]);

  const batch = detail?.batch || null;
  const recon = detail?.reconciliation || null;
  const allItems = useMemo(() => (Array.isArray(detail?.items) ? detail.items : []), [detail]);

  const counts = useMemo(() => ({
    ALL: allItems.length,
    CARRIED: allItems.filter((i) => i.entryType === 'CARRIED_FORWARD').length,
    PENDING: allItems.filter((i) => i.entryType === 'CARRIED_FORWARD' && i.carriedInvoice?.status === 'Pending').length,
    PAID: allItems.filter((i) => i.entryType === 'CARRIED_FORWARD' && i.carriedInvoice?.status === 'Paid').length,
    WRITTEN_OFF: allItems.filter((i) => i.entryType === 'WRITE_OFF').length
  }), [allItems]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allItems.filter((item) => {
      if (filter === 'CARRIED' && item.entryType !== 'CARRIED_FORWARD') return false;
      if (filter === 'WRITTEN_OFF' && item.entryType !== 'WRITE_OFF') return false;
      if (filter === 'PENDING' && !(item.entryType === 'CARRIED_FORWARD' && item.carriedInvoice?.status === 'Pending')) return false;
      if (filter === 'PAID' && !(item.entryType === 'CARRIED_FORWARD' && item.carriedInvoice?.status === 'Paid')) return false;

      if (q) {
        const hay = [
          item.studentName,
          item.admissionNumber,
          item.classSection,
          item.originalInvoice?.feeName,
          item.carriedInvoice?.feeName
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allItems, filter, search]);

  const handleExportExcel = () => {
    if (!visibleItems.length || !batch) {
      toast.error('No records to export.');
      return;
    }
    const routeTag = `${batch.fromYear?.label || ''}_to_${batch.toYear?.label || ''}`;
    downloadExcel({
      fileName: `YearEnd_Batch_${routeTag}`,
      sheetName: 'Carry Forward Details',
      columns: [
        { key: 'studentName', label: 'Student Name', value: (r) => r.studentName },
        { key: 'admissionNumber', label: 'Admission No', value: (r) => r.admissionNumber },
        { key: 'classSection', label: 'Class & Section', value: (r) => r.classSection || '—' },
        { key: 'studentStatus', label: 'Student Status', value: (r) => r.studentStatus || 'Active' },
        { key: 'type', label: 'Decision', value: (r) => (r.entryType === 'WRITE_OFF' ? 'Written Off' : 'Carried Forward') },
        { key: 'origFee', label: 'Original Fee', value: (r) => r.originalInvoice?.feeName || '' },
        { key: 'origYear', label: 'Original Year', value: (r) => r.originalInvoice?.academicYearLabel || '' },
        { key: 'origDue', label: 'Original Due Date', value: (r) => formatExportDate(r.originalInvoice?.dueDate) },
        { key: 'origNet', label: 'Net Amount', value: (r) => (r.entryType === 'WRITE_OFF' ? r.writeOff?.amount : r.originalInvoice?.netAmount) || 0 },
        { key: 'newDue', label: 'New Due Date', value: (r) => formatExportDate(r.carriedInvoice?.dueDate) },
        { key: 'newStatus', label: 'Current Status', value: (r) => (r.entryType === 'WRITE_OFF' ? `Write-off (${r.writeOff?.status})` : r.carriedInvoice?.status || '') },
        { key: 'reason', label: 'Write-off / Payment Note', value: (r) => (r.entryType === 'WRITE_OFF' ? r.writeOff?.reason : r.carriedInvoice?.receiptNumber ? `Receipt ${r.carriedInvoice.receiptNumber}` : '') }
      ],
      rows: visibleItems
    });
  };

  const handleExportPdf = () => {
    if (!visibleItems.length || !batch) {
      toast.error('No records to export.');
      return;
    }
    const doc = new jsPDF({ orientation: 'landscape' });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(schoolName || 'School Fee Collection', 14, 15);
    doc.setFontSize(11);
    doc.text(
      mode === 'openingBalance'
        ? `Opening Balance (Carried from ${batch.fromYear?.label || ''} to ${batch.toYear?.label || ''})`
        : `Carry-Forward Batch Detail: ${batch.fromYear?.label || ''} -> ${batch.toYear?.label || ''}`,
      14,
      22
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(
      `Opening Balance: ${pdfMoney(recon?.totalCarriedExpected)} | Collected: ${pdfMoney(recon?.totalCollected)} | Pending: ${pdfMoney(recon?.totalPending)} | Written Off: ${pdfMoney(recon?.totalWrittenOff)}`,
      14,
      28
    );

    autoTable(doc, {
      startY: 33,
      styles: { fontSize: 8 },
      headStyles: { fillColor: [71, 85, 105] },
      head: [[
        'Student',
        'Adm No',
        'Class / Sec',
        'Original Fee',
        'Orig Due',
        'Net Amount',
        'New Due',
        'Status',
        'Details / Reason'
      ]],
      body: visibleItems.map((r) => [
        r.studentName,
        r.admissionNumber,
        r.classSection || '-',
        `${r.originalInvoice?.feeName || ''} (${r.originalInvoice?.academicYearLabel || ''})`,
        formatDate(r.originalInvoice?.dueDate),
        pdfMoney(r.entryType === 'WRITE_OFF' ? r.writeOff?.amount : r.originalInvoice?.netAmount),
        r.carriedInvoice ? formatDate(r.carriedInvoice.dueDate) : '-',
        r.entryType === 'WRITE_OFF' ? `Written Off (${r.writeOff?.status})` : (r.carriedInvoice?.status || '-'),
        r.entryType === 'WRITE_OFF'
          ? (r.writeOff?.reason || '-')
          : (r.carriedInvoice?.receiptNumber ? `Receipt ${r.carriedInvoice.receiptNumber}` : '-')
      ])
    });

    const tag = `${batch.fromYear?.label || ''}_${batch.toYear?.label || ''}`.replace(/[^a-z0-9-_]+/gi, '_');
    doc.save(`CarryForward_Batch_${tag}.pdf`);
  };

  if (loading) {
    return (
      <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader size={18} className="animate-spin" /> Loading carry-forward details…
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 text-center text-sm text-red-600 dark:text-red-400 flex flex-col items-center gap-2">
        <AlertCircle size={20} />
        <span>{error}</span>
      </div>
    );
  }

  if (!batch) return null;

  return (
    <div className="space-y-4">
      {/* Header summary */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck size={18} className="text-primary-600 shrink-0" />
            {mode === 'openingBalance'
              ? `Opening balance (carried from ${batch.fromYear?.label})`
              : `Batch Detail: ${batch.fromYear?.label} → ${batch.toYear?.label}`}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Applied {formatDate(batch.createdAt)} by {batch.createdByName || 'Administrator'}
            {batch.notes ? ` · ${batch.notes}` : ''}
            {mode === 'openingBalance' ? ' · Tracked separately from this year’s own fee income.' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={visibleItems.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <FileSpreadsheet size={13} /> Excel
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={visibleItems.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
          >
            <Download size={13} /> PDF
          </button>
          {batch.status === 'APPLIED' && hasEditPermission && onRequestReverse && (
            <button
              type="button"
              disabled={!batch.canReverse}
              title={batch.reverseBlockReason || 'Reverse this carry-forward batch'}
              onClick={() => onRequestReverse(batch)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RotateCcw size={13} /> Reverse batch
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close batch detail"
              className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <CloseIcon size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Reconciliation line */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <MetricBox label="Opening Balance (Carried)" value={money(recon?.totalCarriedExpected)} hint={`${recon?.carriedCount || 0} invoices`} tone="indigo" />
        <MetricBox label="Collected Since" value={money(recon?.totalCollected)} hint={`${recon?.paidCount || 0} paid`} tone="emerald" />
        <MetricBox label="Still Pending" value={money(recon?.totalPending)} hint={`${recon?.pendingCount || 0} pending`} tone="amber" />
        <MetricBox label="Written Off" value={money(recon?.totalWrittenOff)} hint={`${recon?.writtenOffCount || 0} write-offs`} tone="slate" />
      </div>

      {/* Reversal status notice when blocked */}
      {batch.status === 'APPLIED' && !batch.canReverse && batch.reverseBlockReason && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-4 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-2">
          <AlertCircle size={15} className="shrink-0" />
          <span>{batch.reverseBlockReason}</span>
        </div>
      )}

      {/* Search & Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                filter === opt.id
                  ? 'bg-primary-600 border-primary-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {opt.label} ({counts[opt.id] ?? 0})
            </button>
          ))}
        </div>

        <div className="relative min-w-[240px] flex-1 sm:flex-none">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search student, adm no., fee…"
            className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Items table */}
      {visibleItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
          No matching records in this filter.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700">
          <table className="w-full text-xs text-left border-collapse min-w-max">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 font-bold uppercase tracking-wider text-slate-500">
                <th className="px-3.5 py-2.5">Student</th>
                <th className="px-3.5 py-2.5">Class / Sec</th>
                <th className="px-3.5 py-2.5">Original Fee</th>
                <th className="px-3.5 py-2.5 text-right">Net Amount</th>
                <th className="px-3.5 py-2.5">Target / Status</th>
                <th className="px-3.5 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => {
                const isWO = item.entryType === 'WRITE_OFF';
                const isPaid = item.carriedInvoice?.status === 'Paid';
                return (
                  <tr key={item.id} className="border-t border-slate-100 dark:border-slate-800 align-top">
                    <td className="px-3.5 py-2.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-slate-900 dark:text-white">{item.studentName}</span>
                        {item.studentStatus && item.studentStatus !== 'Active' && (
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                            {item.studentStatus}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500">Adm {item.admissionNumber || '—'}</p>
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-300">
                      {item.classSection || '—'}
                      {item.lastEnrollment?.academicYearLabel ? (
                        <span className="block text-[10px] text-slate-400">({item.lastEnrollment.academicYearLabel})</span>
                      ) : null}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <p className="font-semibold text-slate-800 dark:text-slate-100">{item.originalInvoice?.feeName}</p>
                      <p className="text-[11px] text-slate-500">
                        {item.originalInvoice?.academicYearLabel} · Due {formatDate(item.originalInvoice?.dueDate)}
                      </p>
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-black tabular-nums text-slate-900 dark:text-white">
                      {money(isWO ? item.writeOff?.amount : item.originalInvoice?.netAmount)}
                    </td>
                    <td className="px-3.5 py-2.5">
                      {isWO ? (
                        <div>
                          <span className="px-2 py-0.5 rounded-full font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                            Written Off ({item.writeOff?.status})
                          </span>
                          <p className="text-[11px] text-slate-500 mt-0.5 max-w-[220px] truncate" title={item.writeOff?.reason}>
                            {item.writeOff?.reason}
                          </p>
                        </div>
                      ) : (
                        <div>
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold ${
                              isPaid
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
                            }`}
                          >
                            {item.carriedInvoice?.status}
                          </span>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Due {formatDate(item.carriedInvoice?.dueDate)}
                            {item.carriedInvoice?.receiptNumber ? ` · Receipt ${item.carriedInvoice.receiptNumber}` : ''}
                          </p>
                        </div>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      {onOpenInCollection && item.studentId && (
                        <button
                          type="button"
                          onClick={() => onOpenInCollection(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-primary-300 dark:border-primary-700 text-primary-700 dark:text-primary-300 font-bold hover:bg-primary-50 dark:hover:bg-primary-900/20"
                        >
                          <OpenIcon size={12} /> Open in Collection
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function CarryForwardBatchDetailModal(props) {
  if (!props.batchId) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 max-w-5xl w-full p-5 sm:p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <BatchDetailContent {...props} mode="drawer" />
      </div>
    </div>
  );
}

function MetricBox({ label, value, hint, tone = 'slate' }) {
  const tones = {
    indigo: 'text-indigo-700 dark:text-indigo-300',
    emerald: 'text-emerald-700 dark:text-emerald-300',
    amber: 'text-amber-700 dark:text-amber-300',
    slate: 'text-slate-700 dark:text-slate-200'
  };
  return (
    <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 px-3.5 py-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`text-base font-black tabular-nums mt-0.5 ${tones[tone]}`}>{value}</p>
      {hint && <p className="text-[11px] text-slate-500 mt-0.5">{hint}</p>}
    </div>
  );
}
