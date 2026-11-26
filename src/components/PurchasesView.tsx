import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Plus, RefreshCw, Search, X } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { formatDateTime, money, parsePurchaseEvent, type ParsedPurchase } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

export const PurchasesView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [detailPurchase, setDetailPurchase] = useState<ParsedPurchase | null>(null);

  // Create purchase form
  const [showForm, setShowForm] = useState(false);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [supplier, setSupplier] = useState('');
  const [barcode, setBarcode] = useState('');
  const [itemName, setItemName] = useState('');
  const [qty, setQty] = useState('1');
  const [unitPrice, setUnitPrice] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (selectedBranch) {
      setBranchFilter(selectedBranch);
      setFormBranch(selectedBranch);
    }
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      setBranches(st.branches);
      if (!formBranch && st.branches[0]?.code) setFormBranch(st.branches[0].code);
      const res = await client.mobileOperations(branchFilter || 'ALL', 'Purchase', {
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        limit: 500,
      });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل المشتريات', 'Failed to load purchases'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, fromDate, toDate, formBranch, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const parsedPurchases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.map(parsePurchaseEvent).filter((p) => {
      if (!q) return true;
      return (
        p.invoiceNo.toLowerCase().includes(q) ||
        p.supplierName.toLowerCase().includes(q) ||
        p.items.some((i) => i.name.toLowerCase().includes(q) || i.barcode.toLowerCase().includes(q))
      );
    });
  }, [events, search]);

  const totalSpent = useMemo(() => parsedPurchases.reduce((a, b) => a + b.total, 0), [parsedPurchases]);

  const submitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formBranch) return;
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const qNum = Number(qty) || 1;
      const uNum = Number(unitPrice) || 0;
      const total = qNum * uNum;
      const inv = invoiceNo.trim() || `PUR-${Date.now().toString().slice(-6)}`;
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: formBranch,
        entityType: 'Purchase',
        operation: 'Create',
        payload: {
          Purchase: {
            InvoiceNo: inv,
            SupplierName: supplier.trim() || 'مورد',
            Total: total,
            CreatedAt: new Date().toISOString(),
          },
          Items: [
            {
              Barcode: barcode.trim(),
              Name: itemName.trim() || barcode.trim(),
              Quantity: qNum,
              UnitPrice: uNum,
              Total: total,
            },
          ],
          BranchCode: formBranch,
        },
      });
      setMessage(tr(english, `تم تسجيل فاتورة المشتريات #${inv} وتحديث رصيد المخزن.`, `Purchase #${inv} recorded.`));
      setShowForm(false);
      setInvoiceNo('');
      setSupplier('');
      setBarcode('');
      setItemName('');
      setQty('1');
      setUnitPrice('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تسجيل الفاتورة', 'Failed to record purchase'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'فواتير المشتريات', 'Purchase Invoices')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'مشتريات البضائع من الموردين وتفاصيل الأصناف وتكلفة كل صنف', 'Supplier purchase invoices, item quantities, unit costs & totals')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
            style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'تسجيل فاتورة مشتريات', 'New purchase invoice')}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2 rounded-xl border cursor-pointer glass-card"
            style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ borderColor: 'var(--border)' }}>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold border outline-none"
            style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From')}</label>
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To')}</label>
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
        </div>
        <div>
          <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث برقم الفاتورة أو المورد', 'Search invoice # or supplier')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(english, 'ابحث...', 'Search...')} className="w-full rounded-xl ps-8 pe-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
          </div>
        </div>
      </div>

      {/* Totals strip */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'عدد فواتير المشتريات', 'Purchase Invoices')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--cyan)' }}>{parsedPurchases.length}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card" style={{ borderColor: 'color-mix(in srgb, var(--gold) 40%, transparent)' }}>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي المشتريات', 'Total Purchases')}</div>
          <div className="text-xl font-bold mt-1" style={{ color: 'var(--gold)' }}>{money(totalSpent)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
      </div>

      {showForm && (
        <form onSubmit={submitPurchase} className="rounded-2xl p-4 border glass-card space-y-3" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'تسجيل فاتورة مشتريات جديدة', 'Record Purchase Invoice')}</h3>
            <button type="button" onClick={() => setShowForm(false)} className="text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إغلاق', 'Close')}</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <select value={formBranch} onChange={(e) => setFormBranch(e.target.value)} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
            </select>
            <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder={tr(english, 'رقم الفاتورة', 'Invoice #')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input required value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder={tr(english, 'اسم المورد', 'Supplier name')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input required value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder={tr(english, 'الباركود', 'Barcode')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder={tr(english, 'اسم الصنف', 'Item name')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <div className="grid grid-cols-2 gap-2">
              <input required type="number" min="1" step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={tr(english, 'الكمية', 'Qty')} className="rounded-xl px-2 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
              <input required type="number" min="0" step="any" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} placeholder={tr(english, 'التكلفة', 'Cost')} className="rounded-xl px-2 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            </div>
          </div>
          <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer" style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}>
            {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'تسجيل الفاتورة', 'Save Purchase')}
          </button>
        </form>
      )}

      {message && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>{message}</div>}
      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      {/* Table */}
      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-3 px-3 text-start">{tr(english, 'رقم الفاتورة', 'Invoice #')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'المورد', 'Supplier')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'التاريخ والوقت', 'Date & Time')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الأصناف والكميات', 'Items & Qty')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الإجمالي', 'Total')}</th>
                <th className="py-3 px-3 text-center">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {parsedPurchases.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد فواتير مشتريات', 'No purchase invoices')}
                  </td>
                </tr>
              ) : (
                parsedPurchases.map((p) => (
                  <tr
                    key={p.eventId}
                    onClick={() => setDetailPurchase(p)}
                    className="border-b cursor-pointer hover:bg-white/5"
                    style={{ borderColor: 'color-mix(in srgb, var(--border) 50%, transparent)' }}
                  >
                    <td className="py-3 px-3 font-bold font-mono" style={{ color: 'var(--cyan)' }}>{p.invoiceNo}</td>
                    <td className="py-3 px-3 font-semibold" style={{ color: 'var(--text-primary)' }}>{p.supplierName}</td>
                    <td className="py-3 px-3">{branchNameMap.get(p.branchCode.toUpperCase()) || p.branchCode}</td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(p.createdAt)}</td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-muted)' }}>
                      {p.items.length} ({p.items.reduce((a, b) => a + b.quantity, 0)})
                    </td>
                    <td className="py-3 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(p.total)} {tr(english, 'ج.م', 'EGP')}</td>
                    <td className="py-3 px-3 text-center">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setDetailPurchase(p);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {tr(english, 'عرض', 'Open')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Purchase Detail Modal */}
      {detailPurchase && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setDetailPurchase(null)}>
          <div
            className="w-full max-w-2xl rounded-2xl p-5 border glass-card space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)', backgroundColor: 'var(--surface)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <div>
                <h3 className="text-lg font-bold" style={{ color: 'var(--cyan)' }}>
                  {tr(english, 'تفاصيل فاتورة المشتريات', 'Purchase Invoice Details')} #{detailPurchase.invoiceNo}
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'المورد:', 'Supplier:')} {detailPurchase.supplierName} · {branchNameMap.get(detailPurchase.branchCode.toUpperCase()) || detailPurchase.branchCode} · {formatDateTime(detailPurchase.createdAt)}
                </p>
              </div>
              <button type="button" onClick={() => setDetailPurchase(null)} className="p-1.5 rounded-lg cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الكمية', 'Qty')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'تكلفة الوحدة', 'Unit Cost')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الإجمالي', 'Total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailPurchase.items.map((item, idx) => (
                    <tr key={idx} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 40%, transparent)' }}>
                      <td className="py-2 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2 px-3 font-medium">{item.name}</td>
                      <td className="py-2 px-3">{item.quantity}</td>
                      <td className="py-2 px-3">{money(item.unitPrice)}</td>
                      <td className="py-2 px-3 font-bold" style={{ color: 'var(--gold)' }}>{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-end text-lg font-bold" style={{ color: 'var(--gold)' }}>
              {tr(english, 'إجمالي الفاتورة:', 'Invoice Total:')} {money(detailPurchase.total)} {tr(english, 'ج.م', 'EGP')}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
