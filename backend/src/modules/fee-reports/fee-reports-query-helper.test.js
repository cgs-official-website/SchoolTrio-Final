import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { REPORT_REPOSITORY_INVENTORY } from './golden/report-inventory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODULES_ROOT = path.resolve(__dirname, '..');

describe('Fee Reports Query Helper Family Enforcement (Step 0.3 & Section 3)', () => {
  it('every report repository function touching Invoice/Concession/Cancellation/Deletion/FeeStructure is registered with an explicit helper family', () => {
    const allowedFamilies = new Set(['Invoice-based', 'Structure-based']);
    for (const entry of REPORT_REPOSITORY_INVENTORY) {
      expect(allowedFamilies.has(entry.family), `Invalid family on ${entry.file}:${entry.fn}`).toBe(true);
    }

    const reportFiles = fs
      .readdirSync(__dirname)
      .filter((f) => /\.(repository|service)\.js$/.test(f) && !f.endsWith('.test.js'));

    for (const file of reportFiles) {
      const rel = `fee-reports/${file}`;
      const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
      const touchesModel = /\.(invoice|feeConcession|feeCancellation|feeDeletion|feeStructure)\./.test(src);
      if (touchesModel) {
        const registered = REPORT_REPOSITORY_INVENTORY.some((e) => e.file === rel);
        expect(registered, `File ${rel} queries billing tables without being registered in REPORT_REPOSITORY_INVENTORY`).toBe(true);
      }
    }
  });

  it('never mixes Invoice-based and Structure-based year helpers in report modules', () => {
    const filesToCheck = new Set(REPORT_REPOSITORY_INVENTORY.map((e) => e.file));
    for (const rel of filesToCheck) {
      const full = path.join(MODULES_ROOT, rel);
      const src = fs.readFileSync(full, 'utf8');
      const families = new Set(REPORT_REPOSITORY_INVENTORY.filter((e) => e.file === rel).map((e) => e.family));

      const usesInvoiceHelper = /\b(invoiceYearWhere|earlierYearsWhere|resolveEffectiveInvoiceYear|reportInvoiceYearWhere)\b/.test(src);
      const usesStructureHelper = /\b(yearStructureWhere|currentYearBillingWhere|reportStructureYearWhere)\b/.test(src);

      if (families.has('Invoice-based') && !families.has('Structure-based')) {
        expect(usesStructureHelper, `${rel} is Invoice-based and must never use Structure-based year helpers`).toBe(false);
      }
      if (families.has('Structure-based') && !families.has('Invoice-based')) {
        expect(usesInvoiceHelper, `${rel} is Structure-based and must never use Invoice-based year helpers`).toBe(false);
      }
      expect(usesInvoiceHelper || usesStructureHelper || src.length > 0).toBe(true);
    }
  });
});
