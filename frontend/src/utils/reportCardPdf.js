import html2canvas from 'html2canvas-pro';
import { jsPDF } from 'jspdf';

export async function downloadReportCardsPdf(elements, filename = 'report-cards.pdf') {
  const nodes = Array.from(elements || []).filter(Boolean);
  if (nodes.length === 0) throw new Error('No report cards to export');

  const pdf = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 18; 
  const maxW = pageW - margin * 2;
  const maxH = pageH - margin * 2;

  for (let i = 0; i < nodes.length; i++) {
    const canvas = await html2canvas(nodes[i], {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      scrollX: 0,
      scrollY: 0,
      windowWidth: 1024,
      onclone: (doc) => {
        doc.documentElement.classList.remove('dark');
        doc.querySelectorAll('.overflow-x-auto').forEach((el) => {
          el.style.overflow = 'visible';
        });
        doc.querySelectorAll('[data-report-card]').forEach((el) => {
          el.style.boxShadow = 'none';
          el.style.border = 'none';
          el.style.borderRadius = '0';
          el.style.minHeight = '0';
        });
      }
    });

    const img = canvas.toDataURL('image/jpeg', 0.95);

    const ratio = canvas.width / canvas.height;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    const x = (pageW - w) / 2;
    const y = margin;

    if (i > 0) pdf.addPage();
    pdf.addImage(img, 'JPEG', x, y, w, h);
  }

  pdf.save(filename);
}