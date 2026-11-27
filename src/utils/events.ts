import type { MobileEvent } from '../types';

export function asRec(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function getStr(obj: Record<string, unknown> | undefined, ...keys: string[]): string {
  if (!obj) return '';
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return '';
}

export function getNum(obj: Record<string, unknown> | undefined, ...keys: string[]): number {
  if (!obj) return 0;
  for (const k of keys) {
    const v = obj[k];
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export function money(v: unknown): string {
  const num = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0;
  const safe = Number.isFinite(num) ? num : 0;
  return safe.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

export function formatDateTime(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

export function timeOnly(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '—';
  const idx = iso.indexOf('T');
  const part = idx >= 0 ? iso.slice(idx + 1, idx + 6) : iso.slice(0, 5);
  return /^\d{2}:\d{2}$/.test(part) ? part : iso.slice(0, 16);
}

export interface InvoiceItemLine {
  barcode: string;
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export function extractItems(payload: Record<string, unknown>): InvoiceItemLine[] {
  const raw = payload.Items ?? payload.items;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((x) => asRec(x))
    .filter((x): x is Record<string, unknown> => !!x)
    .map((item) => {
      const barcode = getStr(item, 'Barcode', 'barcode');
      const name = getStr(item, 'Name', 'name') || barcode;
      const quantity = getNum(item, 'Quantity', 'quantity');
      const unitPrice = getNum(item, 'UnitPrice', 'unitPrice', 'Price', 'price');
      const total = getNum(item, 'Total', 'total') || quantity * unitPrice;
      return { barcode, name, quantity, unitPrice, total };
    });
}

export interface ParsedSale {
  eventId: string;
  branchCode: string;
  invoiceNo: string;
  originalInvoiceNo: string;
  isReturn: boolean;
  createdAt: string;
  cashier: string;
  paymentMethod: string;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  items: InvoiceItemLine[];
}

export function parseSaleEvent(e: MobileEvent): ParsedSale {
  const p = e.payload;
  const sale = asRec(p.Sale) || asRec(p.sale) || p;
  const items = extractItems(p);
  const subtotal =
    getNum(sale, 'Subtotal', 'subtotal') || items.reduce((sum, i) => sum + i.total, 0);
  const discount = getNum(sale, 'Discount', 'discount');
  const tax = getNum(sale, 'Tax', 'tax');
  const total = getNum(sale, 'Total', 'total') || Math.max(0, subtotal - discount + tax);
  const isReturn =
    e.entityType === 'Return' || sale.IsReturn === true || sale.isReturn === true;
  return {
    eventId: e.eventId,
    branchCode: e.branchCode,
    invoiceNo: getStr(sale, 'InvoiceNo', 'invoiceNo', 'InvoiceNumber', 'invoiceNumber') || e.eventId,
    originalInvoiceNo: getStr(p, 'OriginalInvoiceNo', 'originalInvoiceNo'),
    isReturn,
    createdAt: getStr(sale, 'CreatedAt', 'createdAt') || e.createdAt,
    cashier:
      getStr(sale, 'CashierName', 'cashierName') ||
      getStr(p, 'CashierName', 'cashierName', 'EmployeeName', 'employeeName', 'UserName', 'userName') ||
      '—',
    paymentMethod: getStr(sale, 'PaymentMethod', 'paymentMethod') || 'Cash',
    subtotal,
    discount,
    tax,
    total,
    items,
  };
}

export interface ParsedPurchase {
  eventId: string;
  branchCode: string;
  invoiceNo: string;
  supplierName: string;
  createdAt: string;
  total: number;
  items: InvoiceItemLine[];
}

export function parsePurchaseEvent(e: MobileEvent): ParsedPurchase {
  const p = e.payload;
  const pur = asRec(p.Purchase) || asRec(p.purchase) || p;
  const items = extractItems(p);
  const total =
    getNum(pur, 'Total', 'total') || items.reduce((sum, i) => sum + i.total, 0);
  return {
    eventId: e.eventId,
    branchCode: e.branchCode,
    invoiceNo: getStr(pur, 'InvoiceNo', 'invoiceNo') || e.eventId,
    supplierName: getStr(pur, 'SupplierName', 'supplierName') || '—',
    createdAt: getStr(pur, 'CreatedAt', 'createdAt') || e.createdAt,
    total,
    items,
  };
}
