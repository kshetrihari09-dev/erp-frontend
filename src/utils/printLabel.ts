/**
 * printLabel.ts — the label printed on a sales invoice, from its server-issued print number.
 *   1 → "ORIGINAL BILL" · 2 → "COPY OF ORIGINAL - 1" · 3 → "COPY OF ORIGINAL - 2" · …
 * The print number itself is owned by the backend (POST /sales/:id/prints); this only formats it.
 * Keep in sync with printLabel() in erp-unified-backend/src/services/salePrintService.js.
 */
export const printLabel = (printNo: number): string =>
  printNo <= 1 ? 'ORIGINAL BILL' : `COPY OF ORIGINAL - ${printNo - 1}`
