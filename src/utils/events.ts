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

export function formatDateTime12(iso: unknown, english = false): string {
  if (typeof iso !== 'string' || !iso.trim()) return '—';
  const raw = iso.trim();
  let year: number;
  let month: number;
  let day: number;
  let hour24: number;
  let minute: number;

  const naiveMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
  if (naiveMatch) {
    year = Number(naiveMatch[1]);
    month = Number(naiveMatch[2]);
    day = Number(naiveMatch[3]);
    hour24 = naiveMatch[4] !== undefined ? Number(naiveMatch[4]) : 0;
    minute = naiveMatch[5] !== undefined ? Number(naiveMatch[5]) : 0;
  } else {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw.slice(0, 16).replace('T', ' ');
    year = d.getFullYear();
    month = d.getMonth() + 1;
    day = d.getDate();
    hour24 = d.getHours();
    minute = d.getMinutes();
  }

  const p2 = (n: number) => String(n).padStart(2, '0');
  const isPm = hour24 >= 12;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const period = english ? (isPm ? 'PM' : 'AM') : isPm ? 'مساءً' : 'صباحًا';
  const datePart = `${year}-${p2(month)}-${p2(day)}`;
  const timePart = `${p2(hour12)}:${p2(minute)}`;
  return `${datePart} ${timePart} ${period}`;
}

export function timeOnly(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '—';
  const idx = iso.indexOf('T');
  const part = idx >= 0 ? iso.slice(idx + 1, idx + 6) : iso.slice(0, 5);
  return /^\d{2}:\d{2}$/.test(part) ? part : iso.slice(0, 16);
}

export function formatQty(qty: number, isWeighed?: boolean, english?: boolean): string {
  const safe = Number.isFinite(qty) ? qty : 0;
  const formatted = safe.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: isWeighed ? 3 : 2,
  });
  return isWeighed ? `${formatted} ${english ? 'kg' : 'كجم'}` : formatted;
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
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .map((x) => asRec(x))
      .filter((x): x is Record<string, unknown> => !!x)
      .map((item) => {
        const barcode = getStr(item, 'Barcode', 'barcode');
        const name = getStr(item, 'Name', 'name') || barcode;
        const quantity = getNum(item, 'Quantity', 'quantity');
        const unitPrice = getNum(item, 'UnitPrice', 'unitPrice', 'Price', 'price', 'SalePrice', 'salePrice');
        const total = getNum(item, 'Total', 'total') || quantity * unitPrice;
        return { barcode, name, quantity, unitPrice, total };
      });
  }

  // Desktop TransfersPage sends Barcode, Name, Quantity, SalePrice at payload root
  const rootBarcode = getStr(payload, 'Barcode', 'barcode');
  const rootQty = getNum(payload, 'Quantity', 'quantity');
  if (rootBarcode && rootQty > 0) {
    const rootName = getStr(payload, 'Name', 'name') || rootBarcode;
    const unitPrice = getNum(payload, 'SalePrice', 'salePrice', 'UnitPrice', 'unitPrice');
    return [
      {
        barcode: rootBarcode,
        name: rootName,
        quantity: rootQty,
        unitPrice,
        total: rootQty * unitPrice,
      },
    ];
  }

  return [];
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
  totalQty: number;
  items: InvoiceItemLine[];
}

export function parsePurchaseEvent(e: MobileEvent): ParsedPurchase {
  const p = e.payload;
  const pur = asRec(p.Purchase) || asRec(p.purchase) || p;
  const items = extractItems(p);
  const total =
    getNum(pur, 'Total', 'total') || items.reduce((sum, i) => sum + i.total, 0);
  const totalQty = items.reduce((sum, i) => sum + i.quantity, 0);
  return {
    eventId: e.eventId,
    branchCode: e.branchCode,
    invoiceNo: getStr(pur, 'InvoiceNo', 'invoiceNo') || e.eventId,
    supplierName: getStr(pur, 'SupplierName', 'supplierName') || '—',
    createdAt: getStr(pur, 'CreatedAt', 'createdAt') || e.createdAt,
    total,
    totalQty,
    items,
  };
}

/**
 * Return the newest snapshot for each branch/invoice pair.
 * PurchaseEdit events are append-only snapshots, so they replace the original
 * Purchase in invoice lists and financial purchase totals.
 */
export function latestPurchaseEvents(events: MobileEvent[]): MobileEvent[] {
  const latest = new Map<string, MobileEvent>();
  const ordered = [...events].sort((a, b) => (a.id || 0) - (b.id || 0));
  for (const event of ordered) {
    if (event.entityType !== 'Purchase' && event.entityType !== 'PurchaseEdit') continue;
    const parsed = parsePurchaseEvent(event);
    const key = `${parsed.branchCode.toUpperCase()}:${parsed.invoiceNo.toLowerCase()}`;
    latest.set(key, event);
  }
  return [...latest.values()].sort((a, b) => (b.id || 0) - (a.id || 0));
}
