import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Eye, Plus, RefreshCw, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { extractItems, formatDateTime12, formatQty, getNum, getStr, type InvoiceItemLine } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { clearStableRequestId, getStableRequestId } from '../utils/idempotency';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

interface ParsedTransfer {
  eventId: string;
  reference: string;
  fromBranch: string;
  fromWarehouse: string;
  toBranch: string;
  toWarehouse: string;
  status: string;
  createdAt: string;
  items: InvoiceItemLine[];
}

interface CatalogProduct {
  barcode: string;
  name: string;
  salePrice: number;
  isWeighed: boolean;
}

function makeTransferRef(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `TRF-OUT-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`;
}

export const TransfersView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [detailTransfer, setDetailTransfer] = useState<ParsedTransfer | null>(null);

  // Create transfer form matching desktop TransfersPage
  const [showForm, setShowForm] = useState(false);
  const [fromBranch, setFromBranch] = useState(selectedBranch || '');
  const [toBranch, setToBranch] = useState('');
  const [barcode, setBarcode] = useState('');
  const [itemName, setItemName] = useState('');
  const [qty, setQty] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  // A8: stable requestId across retries of the same submission - see utils/idempotency.ts.
  // (Deliberately excludes `reference`/CreatedAt below, which are freshly generated every call
  // and would defeat stability exactly like the trap utils/idempotency.ts warns about.)
  const transferRequestIdsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (selectedBranch) {
      setBranchFilter(selectedBranch);
      setFromBranch(selectedBranch);
    }
  }, [selectedBranch]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      const validBranches = filterRealBranches(st.branches);
      setBranches(validBranches);
      // Functional updates so filling in a default "from"/"to" branch doesn't make
      // `load` depend on fromBranch/toBranch — otherwise every manual change to those
      // dropdowns would change `load`'s identity and trigger a redundant full refetch.
      setFromBranch((prev) => prev || validBranches[0]?.code || prev);
      setToBranch((prev) => prev || validBranches[1]?.code || prev);
      const target = branchFilter || 'ALL';
      const [res, prodRes] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, target, 'Transfer', { limit: 300 }),
        fetchMobileOperationsCompat(client, validBranches, target, 'Product', { limit: 1000 }),
      ]);
      setEvents(res.events);
      setProductEvents(prodRes.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل التحويلات', 'Failed to load transfers'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const productCatalog = useMemo(() => {
    const map = new Map<string, CatalogProduct>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const bc = getStr(p, 'Barcode', 'barcode');
      if (!bc || map.has(bc)) continue;
      map.set(bc, {
        barcode: bc,
        name: getStr(p, 'Name', 'name') || bc,
        salePrice: getNum(p, 'SalePrice', 'salePrice'),
        isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
      });
    }
    return map;
  }, [productEvents]);

  const transfers: ParsedTransfer[] = useMemo(() => {
    const filterUpper = branchFilter && branchFilter !== 'ALL' ? branchFilter.toUpperCase() : '';
    return events.map((ev) => {
      const p = ev.payload;
      const fromBc = (getStr(p, 'FromBranchCode', 'fromBranchCode') || ev.branchCode).toUpperCase();
      const toBc = getStr(p, 'ToBranchCode', 'toBranchCode', 'DestinationBranchCode').toUpperCase() || '—';
      const rawStatus = getStr(p, 'Status', 'status');
      let status = rawStatus;
      if (!status) {
        if (filterUpper && toBc === filterUpper && fromBc !== filterUpper) {
          status = tr(english, 'مستلم من فرع آخر', 'Received from another branch');
        } else {
          status = tr(english, 'تم التحويل', 'Transferred');
        }
      }
      return {
        eventId: ev.eventId,
        reference: getStr(p, 'Reference', 'reference') || ev.eventId,
        fromBranch: fromBc,
        fromWarehouse: getStr(p, 'FromWarehouseName', 'fromWarehouseName'),
        toBranch: toBc,
        toWarehouse: getStr(p, 'ToWarehouseName', 'toWarehouseName'),
        status,
        createdAt: getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt,
        items: extractItems(p),
      };
    });
  }, [events, branchFilter, english]);

  const handleBarcodeChange = (val: string) => {
    setBarcode(val);
    const match = productCatalog.get(val.trim());
    if (match) {
      setItemName(match.name);
    }
  };

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromBranch || !toBranch || fromBranch === toBranch) {
      setError(tr(english, 'اختر فرعين مختلفين للتحويل', 'Choose two different branches'));
      return;
    }
    const cleanBarcode = barcode.trim();
    const numQty = Number(qty);
    if (!cleanBarcode) {
      setError(tr(english, 'أدخل باركود المنتج.', 'Enter product barcode.'));
      return;
    }
    if (!Number.isFinite(numQty) || numQty <= 0) {
      setError(tr(english, 'الكمية غير صحيحة.', 'Invalid quantity.'));
      return;
    }

    const matchedProd = productCatalog.get(cleanBarcode);
    const cleanName = itemName.trim() || matchedProd?.name || cleanBarcode;
    const salePrice = matchedProd?.salePrice || 0;
    const fromWhName = branchNameMap.get(fromBranch.toUpperCase()) || fromBranch;
    const toWhName = branchNameMap.get(toBranch.toUpperCase()) || toBranch;
    const reference = makeTransferRef();
    const transferKey = JSON.stringify({ fromBranch, toBranch, cleanBarcode, numQty });

    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      await client.createMobileOperation({
        requestId: getStableRequestId(transferRequestIdsRef, transferKey),
        branchCode: fromBranch,
        entityType: 'Transfer',
        operation: 'Create',
        payload: {
          FromBranchCode: fromBranch,
          FromWarehouseName: fromWhName,
          ToBranchCode: toBranch,
          ToWarehouseName: toWhName,
          Barcode: cleanBarcode,
          Name: cleanName,
          SalePrice: salePrice,
          Quantity: numQty,
          Reference: reference,
          Status: 'تم التحويل',
          CreatedAt: new Date().toISOString(),
          Items: [
            {
              Barcode: cleanBarcode,
              Name: cleanName,
              Quantity: numQty,
              SalePrice: salePrice,
            },
          ],
        },
      });
      clearStableRequestId(transferRequestIdsRef, transferKey);
      setMessage(
        tr(
          english,
          `تم خصم الكمية وإرسال التحويل إلى فرع «${toWhName}». سيظهر في مخزنه عند مزامنته.`,
          `Quantity deducted and transfer sent to «${toWhName}».`
        )
      );
      setShowForm(false);
      setBarcode('');
      setItemName('');
      setQty('1');
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تنفيذ التحويل', 'Transfer failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'التحويلات بين المخازن والفروع', 'Warehouse & Branch Transfers')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'تحويل البضائع بين الفروع ومزامنتها تلقائياً مع تطبيقات الكمبيوتر', 'Transfer goods between branches synced cleanly with desktop')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="rounded-xl px-3.5 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>

          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'تحويل جديد', 'New transfer')}
          </button>
          <button type="button" onClick={load} disabled={loading} className="p-2.5 rounded-xl cursor-pointer btn-glass" style={{ color: 'var(--cyan)' }}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <form
            onSubmit={submitTransfer}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'تحويل أصناف بين فروع الشركة', 'Transfer Items Between Branches')}</h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                aria-label={tr(english, 'إغلاق', 'Close')}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select value={fromBranch} onChange={(e) => setFromBranch(e.target.value)} className="rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input">
                {branches.map((b) => <option key={b.code} value={b.code}>{tr(english, 'من:', 'From:')} {b.name || b.code}</option>)}
              </select>
              <select value={toBranch} onChange={(e) => setToBranch(e.target.value)} className="rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input">
                <option value="">{tr(english, 'إلى فرع...', 'To branch...')}</option>
                {branches.filter((b) => b.code !== fromBranch).map((b) => <option key={b.code} value={b.code}>{tr(english, 'إلى:', 'To:')} {b.name || b.code}</option>)}
              </select>
              <div>
                <input
                  required
                  list="transfer-products-datalist"
                  value={barcode}
                  onChange={(e) => handleBarcodeChange(e.target.value)}
                  placeholder={tr(english, 'الباركود', 'Barcode')}
                  className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input font-mono"
                />
                <datalist id="transfer-products-datalist">
                  {[...productCatalog.values()].map((p) => (
                    <option key={p.barcode} value={p.barcode}>{p.name}</option>
                  ))}
                </datalist>
              </div>
              <input value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder={tr(english, 'اسم المنتج', 'Product name')} className="rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input" />
              <input required type="number" min="0.001" step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={tr(english, 'الكمية', 'Quantity')} className="rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums sm:col-span-2" />
            </div>
            <button type="submit" disabled={submitting} className="w-full sm:w-auto px-6 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
              {submitting ? tr(english, 'جاري التحويل...', 'Transferring...') : tr(english, 'تنفيذ التحويل', 'Transfer')}
            </button>
          </form>
        </div>
      )}

      {message && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs font-semibold glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المنتج والكمية', 'Product & Qty')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'من', 'From')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'إلى', 'To')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الحالة', 'Status')}</th>
                <th className="py-3.5 px-4 text-center font-bold">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {transfers.length === 0 ? (
                <tr><td colSpan={6} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>{loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد تحويلات مسجلة', 'No transfers')}</td></tr>
              ) : (
                transfers.map((t) => {
                  const fromLabel = `${branchNameMap.get(t.fromBranch) || t.fromBranch}${t.fromWarehouse ? ` - ${t.fromWarehouse}` : ''}`;
                  const toLabel = `${branchNameMap.get(t.toBranch) || t.toBranch}${t.toWarehouse ? ` - ${t.toWarehouse}` : ''}`;
                  return (
                    <tr
                      key={t.eventId}
                      onClick={() => setDetailTransfer(t)}
                      className="cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(t.createdAt, english)}</td>
                      <td className="py-3 px-4 font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {t.items.map((i) => `${i.name} (${formatQty(i.quantity, productCatalog.get(i.barcode)?.isWeighed, english)})`).join('، ') || '—'}
                      </td>
                      <td className="py-3 px-4 font-semibold" style={{ color: 'var(--cyan)' }}>{fromLabel}</td>
                      <td className="py-3 px-4 font-semibold" style={{ color: 'var(--gold)' }}>{toLabel}</td>
                      <td className="py-3 px-4 font-bold" style={{ color: 'var(--status-online)' }}>
                        {t.status}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button type="button" onClick={(ev) => { ev.stopPropagation(); setDetailTransfer(t); }} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cursor-pointer btn-glass" style={{ color: 'var(--cyan)' }}>
                          <Eye className="w-3.5 h-3.5" />
                          {tr(english, 'عرض', 'View')}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {detailTransfer && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailTransfer(null)}>
          <div className="w-full max-w-xl rounded-3xl p-6 border mobile-modal space-y-4" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <div className="flex items-center gap-2.5">
                <ArrowLeftRight className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                <div>
                  <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'تفاصيل التحويل', 'Transfer Details')}</h3>
                  <p className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>{detailTransfer.reference}</p>
                </div>
              </div>
              <button type="button" onClick={() => setDetailTransfer(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'من فرع / مخزن', 'From Branch')}</div>
                <div className="font-bold mt-1" style={{ color: 'var(--cyan)' }}>
                  {branchNameMap.get(detailTransfer.fromBranch) || detailTransfer.fromBranch}
                  {detailTransfer.fromWarehouse ? ` - ${detailTransfer.fromWarehouse}` : ''}
                </div>
              </div>
              <div className="p-3.5 rounded-xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى فرع / مخزن', 'To Branch')}</div>
                <div className="font-bold mt-1" style={{ color: 'var(--gold)' }}>
                  {branchNameMap.get(detailTransfer.toBranch) || detailTransfer.toBranch}
                  {detailTransfer.toWarehouse ? ` - ${detailTransfer.toWarehouse}` : ''}
                </div>
              </div>
            </div>
            <div className="rounded-xl overflow-hidden glass-inset">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الكمية', 'Quantity')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailTransfer.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2.5 px-3 font-medium">{item.name}</td>
                      <td className="py-2.5 px-3 font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>
                        {formatQty(item.quantity, productCatalog.get(item.barcode)?.isWeighed, english)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

