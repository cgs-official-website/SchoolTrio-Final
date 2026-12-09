// =========================================================================
// SchoolTrio Mobile - Fee Invoice PDF Generator
// 100% Web Parity with frontend/src/utils/feeDocuments.js
// Generates standard PDF 1.4 binary data and returns Base64 string
// =========================================================================

export interface StudentInfo {
  name?: string;
  admissionNumber?: string;
  className?: string;
  sectionName?: string;
}

export interface InvoiceInfo {
  id?: string;
  feeName?: string;
  name?: string;
  category?: string;
  feeCategory?: string;
  amount?: number | string;
  concession?: number | string;
  concessionAmount?: number | string;
  discount?: number | string;
  discountAmount?: number | string;
  paidAmount?: number | string;
  balance?: number | string;
  dueDate?: string;
  createdAt?: string;
  paidAt?: string;
  receiptNumber?: string;
  paymentMode?: string;
  transactionReference?: string;
  status?: string;
  isOverdue?: boolean;
  customData?: {
    academicYear?: string;
    concession?: number | string;
    concessionAmount?: number | string;
    paidAmount?: number | string;
    [key: string]: any;
  };
}

export interface GenerateInvoicePdfOptions {
  schoolName?: string;
  student?: StudentInfo;
  invoice: InvoiceInfo;
}

export interface GenerateLedgerPdfOptions {
  schoolName?: string;
  student?: StudentInfo;
  invoices: InvoiceInfo[];
  summary?: {
    totalInvoiced?: number;
    paid?: number;
    pending?: number;
    totalConcession?: number;
  };
}

export const getInvoiceConcession = (invoice: InvoiceInfo): number => {
  const raw =
    invoice?.concessionAmount ??
    invoice?.concession ??
    invoice?.discountAmount ??
    invoice?.discount ??
    invoice?.customData?.concessionAmount ??
    invoice?.customData?.concession ??
    0;
  const num = Number(raw);
  return isNaN(num) || num < 0 ? 0 : num;
};

export const getInvoiceBalance = (invoice: InvoiceInfo): number => {
  const statusLower = String(invoice?.status || '').toLowerCase();
  if (statusLower === 'paid' || statusLower === 'cancelled') return 0;
  if (invoice?.balance !== undefined && invoice?.balance !== null && String(invoice.balance) !== '') {
    const b = Number(invoice.balance);
    if (!isNaN(b)) return Math.max(0, b);
  }
  const amount = Number(invoice?.amount || 0) || 0;
  const concession = getInvoiceConcession(invoice);
  const paidAmt = Number(invoice?.paidAmount ?? invoice?.customData?.paidAmount ?? 0) || 0;
  return Math.max(0, amount - concession - paidAmt);
};

const fmtDate = (v?: string | null): string => {
  if (!v) return '-';
  const d = new Date(v.includes('T') ? v : `${v}T00:00:00`);
  if (isNaN(d.getTime())) return String(v);
  const day = d.getDate().toString().padStart(2, '0');
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const rupees = (n?: number | string): string => {
  const num = Number(n || 0);
  return `Rs. ${num.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};

/** Academic year of an invoice: saved on the invoice, else worked out from its due date (April - March). */
export const academicYearOf = (invoice: InvoiceInfo): string => {
  const saved = invoice?.customData?.academicYear;
  if (saved) return saved;
  const rawDue = String(invoice?.dueDate || '').slice(0, 10);
  const d = new Date(`${rawDue}T00:00:00Z`);
  if (isNaN(d.getTime())) return '-';
  const start = d.getUTCMonth() < 3 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
  return `${start}-${start + 1}`;
};

export const feeTitle = (invoice: InvoiceInfo): string => {
  return invoice.feeName || invoice.name || 'School Fee';
};

export const safe = (v?: string | null): string => {
  return String(v || 'document').replace(/[^a-z0-9-_]+/gi, '_');
};

// Pure JavaScript Base64 encoder for binary/UTF-8 data (0 dependencies)
function stringToBase64(str: string): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let i = 0;
  const len = str.length;

  while (i < len) {
    const c1 = str.charCodeAt(i++) & 0xff;
    if (i === len) {
      out += chars.charAt(c1 >> 2);
      out += chars.charAt((c1 & 0x3) << 4);
      out += '==';
      break;
    }
    const c2 = str.charCodeAt(i++) & 0xff;
    if (i === len) {
      out += chars.charAt(c1 >> 2);
      out += chars.charAt(((c1 & 0x3) << 4) | ((c2 & 0xf0) >> 4));
      out += chars.charAt((c2 & 0xf) << 2);
      out += '=';
      break;
    }
    const c3 = str.charCodeAt(i++) & 0xff;
    out += chars.charAt(c1 >> 2);
    out += chars.charAt(((c1 & 0x3) << 4) | ((c2 & 0xf0) >> 4));
    out += chars.charAt(((c2 & 0xf) << 2) | ((c3 & 0xc0) >> 6));
    out += chars.charAt(c3 & 0x3f);
  }
  return out;
}

/**
 * Builds the standard PDF 1.4 file content matching web jsPDF autoTable layout.
 */
export function buildInvoicePdfString({ schoolName, student, invoice }: GenerateInvoicePdfOptions): {
  fileName: string;
  base64: string;
} {
  const isPaid = String(invoice.status || '').toLowerCase() === 'paid';
  const title = feeTitle(invoice);
  const ay = academicYearOf(invoice);
  const invDueDate = fmtDate(invoice.dueDate);
  const invCreatedAt = fmtDate(invoice.createdAt);
  const invId = String(invoice.id || '').slice(0, 8).toUpperCase();
  const amtFormatted = rupees(invoice.amount);
  const studentDisplayName = student?.name || '-';
  const admissionNo = student?.admissionNumber || '-';
  const classDisplayName = [student?.className, student?.sectionName].filter(Boolean).join(' - ') || '-';

  const fileName = `Invoice_${safe(studentDisplayName)}_${safe(title)}_${safe(ay)}.pdf`;

  // Standard A4 dimensions in PDF points (72 points/inch, 25.4 mm/inch)
  const W = 595.28;
  const H = 841.89;
  const mm = 2.83465;
  const toY = (yMm: number) => (H - yMm * mm).toFixed(2);

  const streams: string[] = [];

  const addText = (
    text: string,
    font: string,
    size: number,
    xMm: number,
    yMm: number,
    align: 'left' | 'center' | 'right' = 'left',
    r = 0,
    g = 0,
    b = 0
  ) => {
    const clean = String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    let xPt = xMm * mm;
    if (align === 'center') {
      const approxW = clean.length * size * 0.52;
      xPt = (W - approxW) / 2;
    } else if (align === 'right') {
      const approxW = clean.length * size * 0.52;
      xPt = xMm * mm - approxW;
    }
    const yPt = toY(yMm);
    streams.push(`BT /${font} ${size} Tf ${r} ${g} ${b} rg 1 0 0 1 ${xPt.toFixed(2)} ${yPt} Tm (${clean}) Tj ET`);
  };

  const fillRect = (xMm: number, yMm: number, wMm: number, hMm: number, r: number, g: number, b: number) => {
    streams.push(
      `${r} ${g} ${b} rg ${(xMm * mm).toFixed(2)} ${(H - (yMm + hMm) * mm).toFixed(2)} ${(wMm * mm).toFixed(2)} ${(
        hMm * mm
      ).toFixed(2)} re f`
    );
  };

  // 1. School name (16pt bold centered at y=18mm)
  addText(schoolName || 'School', 'F2', 16, 105, 18, 'center', 0.1, 0.1, 0.1);

  // 2. Title (12pt bold centered at y=27mm)
  addText('FEE INVOICE', 'F2', 12, 105, 27, 'center', 0.2, 0.2, 0.2);

  // 3. Gray divider line at y=31mm
  streams.push(`0.784 0.784 0.784 RG 1 w ${(14 * mm).toFixed(2)} ${toY(31)} m ${(196 * mm).toFixed(2)} ${toY(31)} l S`);

  // 4. Student info (left column, y=40mm)
  addText(`Student: ${studentDisplayName}`, 'F1', 10, 14, 40, 'left', 0.15, 0.15, 0.15);
  addText(`Admission No: ${admissionNo}`, 'F1', 10, 14, 46, 'left', 0.15, 0.15, 0.15);
  addText(`Class: ${classDisplayName}`, 'F1', 10, 14, 52, 'left', 0.15, 0.15, 0.15);

  // 5. Invoice info (right column, y=40mm)
  addText(`Invoice No: ${invId || '-'}`, 'F1', 10, 196, 40, 'right', 0.15, 0.15, 0.15);
  addText(`Invoice Date: ${invCreatedAt}`, 'F1', 10, 196, 46, 'right', 0.15, 0.15, 0.15);
  addText(`Due Date: ${invDueDate}`, 'F1', 10, 196, 52, 'right', 0.15, 0.15, 0.15);
  addText(`Academic Year: ${ay}`, 'F1', 10, 196, 58, 'right', 0.15, 0.15, 0.15);

  // 6. Table Layout (matching jsPDF autotable styles)
  const tableY = 66;
  const col1 = 14;
  const col2 = 84;
  const col3 = 122;
  const col4 = 158;
  const w4 = 38;
  const rowH = 8;

  // Table Header (Color: [147, 100, 150] -> 0.576, 0.392, 0.588)
  fillRect(14, tableY, 182, rowH, 0.576, 0.392, 0.588);
  addText('Fee Details', 'F2', 10, col1 + 3, tableY + 5.5, 'left', 1, 1, 1);
  addText('Academic Year', 'F2', 10, col2 + 2, tableY + 5.5, 'left', 1, 1, 1);
  addText('Due Date', 'F2', 10, col3 + 2, tableY + 5.5, 'left', 1, 1, 1);
  addText('Amount', 'F2', 10, col4 + w4 - 3, tableY + 5.5, 'right', 1, 1, 1);

  // Body Row
  const bodyY = tableY + rowH;
  streams.push(`0.9 0.9 0.9 RG 0.5 w ${(14 * mm).toFixed(2)} ${toY(bodyY + rowH)} m ${(196 * mm).toFixed(2)} ${toY(bodyY + rowH)} l S`);
  addText(title, 'F1', 10, col1 + 3, bodyY + 5.5, 'left', 0.1, 0.1, 0.1);
  addText(ay, 'F1', 10, col2 + 2, bodyY + 5.5, 'left', 0.1, 0.1, 0.1);
  addText(invDueDate, 'F1', 10, col3 + 2, bodyY + 5.5, 'left', 0.1, 0.1, 0.1);
  addText(amtFormatted, 'F1', 10, col4 + w4 - 3, bodyY + 5.5, 'right', 0.1, 0.1, 0.1);

  // Footer Row (Total)
  const footY = bodyY + rowH;
  fillRect(14, footY, 182, rowH, 0.941, 0.941, 0.941);
  addText('Total', 'F2', 10, col3 + 2, footY + 5.5, 'left', 0.08, 0.08, 0.08);
  addText(amtFormatted, 'F2', 10, col4 + w4 - 3, footY + 5.5, 'right', 0.08, 0.08, 0.08);

  // 7. Status & Notes Section
  const statusY = footY + rowH + 10;
  addText(
    `Status: ${isPaid ? 'PAID' : 'PAYMENT PENDING'}`,
    'F2',
    10,
    14,
    statusY,
    'left',
    isPaid ? 0.02 : 0.85,
    isPaid ? 0.59 : 0.45,
    isPaid ? 0.41 : 0.03
  );

  if (isPaid) {
    const paidDate = fmtDate(invoice.paidAt);
    const recText = invoice.receiptNumber
      ? `Receipt No: ${invoice.receiptNumber}${paidDate !== '-' ? ` · Paid ${paidDate}` : ''}`
      : 'Fully Settled';
    addText(recText, 'F1', 9, 14, statusY + 6, 'left', 0.4, 0.4, 0.4);
    if (invoice.paymentMode) {
      addText(`Payment Mode: ${invoice.paymentMode}`, 'F1', 9, 14, statusY + 11, 'left', 0.4, 0.4, 0.4);
    }
  } else {
    addText('Please pay at the school office before the due date.', 'F1', 10, 14, statusY + 7, 'left', 0.25, 0.25, 0.25);
  }

  const contentStream = streams.join('\n');
  const base64 = serializePdfPages([contentStream]);

  return { fileName, base64 };
}

/**
 * Serializes one or more A4 PDF content streams into a valid PDF 1.4 Base64 string.
 */
function serializePdfPages(pageStreams: string[]): string {
  const W = 595.28;
  const H = 841.89;
  const pages = pageStreams.length > 0 ? pageStreams : [''];

  // Object layout:
  // 1 = Catalog, 2 = Pages, 3 = F1 (Helvetica), 4 = F2 (Helvetica-Bold)
  // For each page i (0..N-1): pageObj = 5 + i*2, contentObj = 6 + i*2
  const totalObjects = 4 + pages.length * 2;
  const objects: string[] = new Array(totalObjects + 1);
  const kidRefs = pages.map((_, idx) => `${5 + idx * 2} 0 R`).join(' ');

  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${kidRefs}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';

  pages.forEach((stream, idx) => {
    const pageObjId = 5 + idx * 2;
    const contentObjId = 6 + idx * 2;
    objects[pageObjId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${contentObjId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`;
    objects[contentObjId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  const headerStr = '%PDF-1.4\n%\xFF\xFF\xFF\xFF\n';
  const bodyChunks: string[] = [headerStr];
  let curOffset = headerStr.length;
  const offsets: number[] = [];

  for (let i = 1; i <= totalObjects; i++) {
    offsets[i] = curOffset;
    const objStr = `${i} 0 obj\n${objects[i]}\nendobj\n`;
    bodyChunks.push(objStr);
    curOffset += objStr.length;
  }

  const xrefOffset = curOffset;
  let xrefStr = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= totalObjects; i++) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  bodyChunks.push(xrefStr);

  return stringToBase64(bodyChunks.join(''));
}

const cleanPdfAscii = (text: string): string => {
  return String(text || '')
    .replace(/[\u20B9]/g, 'Rs. ')
    .replace(/[\u00B7\u2022]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
};

const truncateText = (text: string, maxLen: number): string => {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 3))}...`;
};

/**
 * Builds a complete multi-page-capable Student Fee Ledger PDF matching the web Fees & Payments portal.
 */
export function buildLedgerPdfString({
  schoolName,
  student,
  invoices,
  summary,
}: GenerateLedgerPdfOptions): {
  fileName: string;
  base64: string;
} {
  const W = 595.28;
  const H = 841.89;
  const mm = 2.83465;
  const toY = (yMm: number) => (H - yMm * mm).toFixed(2);

  const studentDisplayName = student?.name || '-';
  const admissionNo = student?.admissionNumber || '-';
  const classDisplayName = [student?.className, student?.sectionName].filter(Boolean).join(' - ') || '-';
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const generatedOn = fmtDate(todayIso);

  const fileName = `Fee_Ledger_${safe(studentDisplayName)}_${todayIso}.pdf`;

  const liveInvoices = (invoices || []).filter(
    i => String(i?.status || '').toLowerCase() !== 'cancelled'
  );

  let calcTotalInvoiced = 0;
  let calcTotalConcession = 0;
  let calcTotalPaid = 0;
  let calcTotalBalance = 0;

  const rows = liveInvoices.map(inv => {
    const amount = Number(inv?.amount || 0) || 0;
    const concession = getInvoiceConcession(inv);
    const netAmount = Math.max(0, amount - concession);
    const isPaid = String(inv?.status || '').toLowerCase() === 'paid';
    const balance = getInvoiceBalance(inv);
    const isOverdue =
      !isPaid &&
      (Boolean(inv?.isOverdue) || (Boolean(inv?.dueDate) && String(inv.dueDate).slice(0, 10) < todayIso));
    const statusLabel = isPaid ? 'Paid' : isOverdue ? 'Overdue' : 'Pending';

    calcTotalInvoiced += amount;
    calcTotalConcession += concession;
    calcTotalPaid += isPaid ? netAmount : Math.max(0, netAmount - balance);
    calcTotalBalance += balance;

    return {
      title: truncateText(feeTitle(inv), 28),
      subLine: `${inv?.createdAt ? `Invoiced ${fmtDate(inv.createdAt)}` : 'Standard'}${
        inv?.customData?.academicYear ? ` - AY ${inv.customData.academicYear}` : ''
      }`,
      dueDate: fmtDate(inv?.dueDate),
      amount,
      concession,
      balance,
      statusLabel,
      isPaid,
      isOverdue,
    };
  });

  const totalInvoiced = summary?.totalInvoiced !== undefined ? summary.totalInvoiced : calcTotalInvoiced;
  const totalPaid = summary?.paid !== undefined ? summary.paid : calcTotalPaid;
  const totalOutstanding = summary?.pending !== undefined ? summary.pending : calcTotalBalance;

  const pageStreams: string[] = [];
  let streams: string[] = [];

  const addText = (
    text: string,
    font: 'F1' | 'F2',
    size: number,
    xMm: number,
    yMm: number,
    align: 'left' | 'center' | 'right' = 'left',
    r = 0,
    g = 0,
    b = 0
  ) => {
    const clean = cleanPdfAscii(text);
    let xPt = xMm * mm;
    if (align === 'center') {
      const approxW = clean.length * size * 0.50;
      xPt = (W - approxW) / 2;
    } else if (align === 'right') {
      const approxW = clean.length * size * 0.50;
      xPt = xMm * mm - approxW;
    }
    const yPt = toY(yMm);
    streams.push(`BT /${font} ${size} Tf ${r} ${g} ${b} rg 1 0 0 1 ${xPt.toFixed(2)} ${yPt} Tm (${clean}) Tj ET`);
  };

  const fillRect = (xMm: number, yMm: number, wMm: number, hMm: number, r: number, g: number, b: number) => {
    streams.push(
      `${r} ${g} ${b} rg ${(xMm * mm).toFixed(2)} ${(H - (yMm + hMm) * mm).toFixed(2)} ${(wMm * mm).toFixed(2)} ${(
        hMm * mm
      ).toFixed(2)} re f`
    );
  };

  const drawTableHeader = (yMm: number) => {
    // Columns: Fee Details (14..78), Due Date (79..104), Amount (105..131), Concession (132..154), Balance (155..178), Status (179..196)
    fillRect(14, yMm, 182, 8.5, 0.576, 0.392, 0.588);
    addText('Fee Details', 'F2', 8.5, 16.5, yMm + 5.7, 'left', 1, 1, 1);
    addText('Due Date', 'F2', 8.5, 79, yMm + 5.7, 'left', 1, 1, 1);
    addText('Amount', 'F2', 8.5, 129, yMm + 5.7, 'right', 1, 1, 1);
    addText('Concession', 'F2', 8.5, 152, yMm + 5.7, 'right', 1, 1, 1);
    addText('Balance', 'F2', 8.5, 175, yMm + 5.7, 'right', 1, 1, 1);
    addText('Status', 'F2', 8.5, 193.5, yMm + 5.7, 'right', 1, 1, 1);
  };

  const drawFirstPageHeader = () => {
    addText(schoolName || 'School', 'F2', 16, 105, 17, 'center', 0.1, 0.1, 0.1);
    addText('STUDENT FEE LEDGER', 'F2', 11.5, 105, 25, 'center', 0.576, 0.392, 0.588);
    streams.push(`0.82 0.82 0.85 RG 1 w ${(14 * mm).toFixed(2)} ${toY(29)} m ${(196 * mm).toFixed(2)} ${toY(29)} l S`);

    // Student & Generation Info
    addText(`Student: ${studentDisplayName}`, 'F1', 9.5, 14, 37, 'left', 0.15, 0.15, 0.15);
    addText(`Admission No: ${admissionNo}`, 'F1', 9.5, 14, 42.5, 'left', 0.15, 0.15, 0.15);
    addText(`Class: ${classDisplayName}`, 'F1', 9.5, 14, 48, 'left', 0.15, 0.15, 0.15);

    addText(`Generated On: ${generatedOn}`, 'F1', 9.5, 196, 37, 'right', 0.15, 0.15, 0.15);
    addText(`Total Records: ${rows.length}`, 'F1', 9.5, 196, 42.5, 'right', 0.15, 0.15, 0.15);

    // Summary Strip (y=54..69)
    fillRect(14, 54, 182, 14, 0.97, 0.96, 0.98);
    streams.push(
      `0.88 0.84 0.90 RG 0.7 w ${(14 * mm).toFixed(2)} ${toY(54)} m ${(196 * mm).toFixed(2)} ${toY(54)} l ${(
        196 * mm
      ).toFixed(2)} ${toY(68)} l ${(14 * mm).toFixed(2)} ${toY(68)} l closepath S`
    );

    addText('TOTAL INVOICED', 'F2', 7.5, 18, 59, 'left', 0.45, 0.45, 0.5);
    addText(rupees(totalInvoiced), 'F2', 11, 18, 64.5, 'left', 0.08, 0.1, 0.15);

    addText('PAID AMOUNT', 'F2', 7.5, 82, 59, 'left', 0.45, 0.45, 0.5);
    addText(rupees(totalPaid), 'F2', 11, 82, 64.5, 'left', 0.02, 0.55, 0.38);

    addText('OUTSTANDING BALANCE', 'F2', 7.5, 192, 59, 'right', 0.45, 0.45, 0.5);
    addText(
      rupees(totalOutstanding),
      'F2',
      11,
      192,
      64.5,
      'right',
      totalOutstanding > 0 ? 0.85 : 0.02,
      totalOutstanding > 0 ? 0.42 : 0.55,
      totalOutstanding > 0 ? 0.04 : 0.38
    );
  };

  drawFirstPageHeader();
  let curY = 74;
  drawTableHeader(curY);
  curY += 8.5;

  const rowH = 11;
  const maxPageY = 268;

  if (rows.length === 0) {
    fillRect(14, curY, 182, 12, 0.98, 0.98, 0.99);
    addText('No fee invoices recorded for this student yet.', 'F1', 9.5, 105, curY + 7.5, 'center', 0.45, 0.45, 0.5);
    curY += 12;
  } else {
    rows.forEach((row, idx) => {
      if (curY + rowH > maxPageY) {
        addText(`Page ${pageStreams.length + 1}`, 'F1', 8, 196, 285, 'right', 0.5, 0.5, 0.55);
        pageStreams.push(streams.join('\n'));
        streams = [];
        curY = 18;
        addText(`${schoolName || 'School'} - Fee Ledger (${studentDisplayName})`, 'F2', 10, 14, curY, 'left', 0.25, 0.25, 0.3);
        curY += 6;
        drawTableHeader(curY);
        curY += 8.5;
      }

      if (idx % 2 === 1) {
        fillRect(14, curY, 182, rowH, 0.985, 0.985, 0.99);
      }
      streams.push(
        `0.92 0.92 0.94 RG 0.5 w ${(14 * mm).toFixed(2)} ${toY(curY + rowH)} m ${(196 * mm).toFixed(2)} ${toY(
          curY + rowH
        )} l S`
      );

      addText(row.title, 'F2', 8.5, 16.5, curY + 4.5, 'left', 0.1, 0.12, 0.16);
      addText(truncateText(row.subLine, 34), 'F1', 7, 16.5, curY + 8.6, 'left', 0.45, 0.48, 0.54);
      addText(row.dueDate, 'F1', 8.5, 79, curY + 6.5, 'left', 0.2, 0.22, 0.28);
      addText(rupees(row.amount), 'F1', 8.5, 129, curY + 6.5, 'right', 0.1, 0.12, 0.16);
      addText(row.concession > 0 ? rupees(row.concession) : '-', 'F1', 8.5, 152, curY + 6.5, 'right', 0.35, 0.38, 0.45);
      addText(rupees(row.balance), 'F2', 8.5, 175, curY + 6.5, 'right', 0.1, 0.12, 0.16);

      const sR = row.isPaid ? 0.02 : row.isOverdue ? 0.82 : 0.78;
      const sG = row.isPaid ? 0.56 : row.isOverdue ? 0.15 : 0.44;
      const sB = row.isPaid ? 0.38 : row.isOverdue ? 0.15 : 0.03;
      addText(row.statusLabel, 'F2', 8.5, 193.5, curY + 6.5, 'right', sR, sG, sB);

      curY += rowH;
    });
  }

  // Total Footer Row
  if (curY + 18 > 280) {
    addText(`Page ${pageStreams.length + 1}`, 'F1', 8, 196, 285, 'right', 0.5, 0.5, 0.55);
    pageStreams.push(streams.join('\n'));
    streams = [];
    curY = 20;
  }

  fillRect(14, curY, 182, 9, 0.941, 0.941, 0.95);
  addText('Total', 'F2', 9, 16.5, curY + 6, 'left', 0.08, 0.08, 0.1);
  addText(rupees(totalInvoiced), 'F2', 8.5, 129, curY + 6, 'right', 0.08, 0.08, 0.1);
  addText(calcTotalConcession > 0 ? rupees(calcTotalConcession) : '-', 'F2', 8.5, 152, curY + 6, 'right', 0.08, 0.08, 0.1);
  addText(rupees(totalOutstanding), 'F2', 8.5, 175, curY + 6, 'right', 0.08, 0.08, 0.1);

  const noteY = curY + 16;
  addText(
    totalOutstanding > 0
      ? 'Payments are collected at the school office. Please settle pending dues before the due date.'
      : 'All fee invoices for this student ledger are fully settled.',
    'F1',
    8.5,
    14,
    noteY,
    'left',
    0.35,
    0.38,
    0.45
  );
  addText(`Page ${pageStreams.length + 1}`, 'F1', 8, 196, 285, 'right', 0.5, 0.5, 0.55);

  pageStreams.push(streams.join('\n'));

  const base64 = serializePdfPages(pageStreams);
  return { fileName, base64 };
}

