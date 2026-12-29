import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ClipboardList, Edit3, Eye, History, Plus, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { asRec, extractItems, formatDateTime12, formatQty, getNum, getStr, money } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  initialLowStockOnly?: boolean;
  initialShowAddProduct?: boolean;
}

interface StockMovement {
  id: string;
  type: string;
  branchCode: string;
  delta: number;
  createdAt: string;
  reference: string;
}

interface ProductSummary {
  barcode: string;
  sku: string;
  name: string;
  purchasePrice: number;
  salePrice: number;
  isWeighed: boolean;
  minStock: number;
  stockByBranch: Record<string, number>;
  movements: StockMovement[];
}

export const InventoryView: React.FC<Props> = ({
  session,
  english,
  selectedBranch,
  onSelectBranch,
  onSessionUpdate,
  initialLowStockOnly = false,
  initialShowAddProduct = false,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);

  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [search, setSearch] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(initialLowStockOnly);
  const [events, setEvents] = useState<MobileEvent[]>([]);
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<ProductSummary | null>(null);
  const [showStockReport, setShowStockReport] = useState(false);

  // Add/Edit Product form (matching desktop ProductEditor.cs)
  const [showProdForm, setShowProdForm] = useState(initialShowAddProduct);
  const [editingBarcode, setEditingBarcode] = useState<string | null>(null);
  const [pBarcode, setPBarcode] = useState('');
  const [pSku, setPSku] = useState('');
  const [pName, setPName] = useState('');
  const [pBuy, setPBuy] = useState('');
  const [pSell, setPSell] = useState('');
  const [pWeighed, setPWeighed] = useState(false);
  const [pMinStock, setPMinStock] = useState('3');

  // Stock adjustment form
  const [showAdjForm, setShowAdjForm] = useState(false);
  const [adjBranch, setAdjBranch] = useState(selectedBranch || '');
  const [adjBarcode, setAdjBarcode] = useState('');
  const [adjDelta, setAdjDelta] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (selectedBranch) {
      setBranchFilter(selectedBranch);
      setAdjBranch(selectedBranch);
    }
  }, [selectedBranch]);

  useEffect(() => {
    setLowStockOnly(initialLowStockOnly);
  }, [initialLowStockOnly]);

  useEffect(() => {
    if (initialShowAddProduct) setShowProdForm(true);
  }, [initialShowAddProduct]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await client.status();
      const validBranches = filterRealBranches(st.branches);
      setBranches(validBranches);
      if (!adjBranch && validBranches[0]?.code) setAdjBranch(validBranches[0].code);
      const targetScope = branchFilter && branchFilter !== 'ALL' ? branchFilter : 'ALL';
      const [prodRes, allOps] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, targetScope, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, validBranches, targetScope, undefined, { limit: 1000 }),
      ]);
      setProductEvents(prodRes.events);
      setEvents(allOps.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل المخزن', 'Failed to load inventory'));
    } finally {
      setLoading(false);
    }
  }, [client, adjBranch, branchFilter, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const catalog = useMemo(() => {
    const map = new Map<string, ProductSummary>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const barcode = getStr(p, 'Barcode', 'barcode');
      if (!barcode) continue;
      if (!map.has(barcode)) {
        map.set(barcode, {
          barcode,
          sku: getStr(p, 'Sku', 'sku'),
          name: getStr(p, 'Name', 'name') || barcode,
          purchasePrice: getNum(p, 'PurchasePrice', 'purchasePrice'),
          salePrice: getNum(p, 'SalePrice', 'salePrice'),
          isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
          minStock: getNum(p, 'MinStock', 'minStock') || 3,
          stockByBranch: {},
          movements: [],
        });
      }
    }

    const ensure = (barcode: string, fallbackName = ''): ProductSummary => {
      let item = map.get(barcode);
      if (!item) {
        item = {
          barcode,
          sku: '',
          name: fallbackName || barcode,
          purchasePrice: 0,
          salePrice: 0,
          isWeighed: false,
          minStock: 3,
          stockByBranch: {},
          movements: [],
        };
        map.set(barcode, item);
      }
      return item;
    };

    const addMove = (barcode: string, name: string, branchCode: string, delta: number, type: string, createdAt: string, reference: string) => {
      if (!barcode || !branchCode || !Number.isFinite(delta) || delta === 0) return;
      const bc = branchCode.toUpperCase();
      const prod = ensure(barcode, name);
      prod.stockByBranch[bc] = (prod.stockByBranch[bc] || 0) + delta;
      prod.movements.push({ id: `${bc}-${type}-${createdAt}-${prod.movements.length}`, type, branchCode: bc, delta, createdAt, reference });
    };

    const ordered = [...events].reverse();
    for (const ev of ordered) {
      const p = ev.payload;
      const bc = ev.branchCode;
      if (ev.entityType === 'Purchase') {
        const pur = asRec(p.Purchase) || asRec(p.purchase) || p;
        const ref = getStr(pur, 'InvoiceNo', 'invoiceNo') || ev.eventId;
        const dt = getStr(pur, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) addMove(it.barcode, it.name, bc, it.quantity, english ? 'Purchase' : 'مشتريات', dt, ref);
      } else if (ev.entityType === 'PurchaseEdit') {
        const pur = asRec(p.Purchase) || asRec(p.purchase) || p;
        const ref = getStr(pur, 'InvoiceNo', 'invoiceNo') || ev.eventId;
        const dt = getStr(p, 'EditedAt', 'editedAt') || ev.createdAt;
        const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : [];
        for (const raw of adjustments) {
          const adjustment = asRec(raw);
          if (!adjustment) continue;
          const barcode = getStr(adjustment, 'Barcode', 'barcode');
          const delta = getNum(adjustment, 'Delta', 'delta');
          if (!barcode || delta === 0) continue;
          const name = getStr(adjustment, 'Name', 'name') || barcode;
          addMove(barcode, name, bc, delta, english ? 'Purchase edit' : 'تعديل مشتريات', dt, ref);
        }
      } else if (ev.entityType === 'Sale') {
        const sale = asRec(p.Sale) || asRec(p.sale) || p;
        const ref = getStr(sale, 'InvoiceNo', 'invoiceNo') || ev.eventId;
        const dt = getStr(sale, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) addMove(it.barcode, it.name, bc, -Math.abs(it.quantity), english ? 'Sale' : 'مبيعات', dt, ref);
      } else if (ev.entityType === 'Return') {
        const sale = asRec(p.Sale) || asRec(p.sale) || p;
        const ref = getStr(sale, 'InvoiceNo', 'invoiceNo') || ev.eventId;
        const dt = getStr(sale, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) addMove(it.barcode, it.name, bc, Math.abs(it.quantity), english ? 'Return' : 'مرتجع', dt, ref);
      } else if (ev.entityType === 'Transfer') {
        const fromBc = getStr(p, 'FromBranchCode', 'fromBranchCode') || bc;
        const toBc = getStr(p, 'ToBranchCode', 'toBranchCode', 'DestinationBranchCode');
        const dt = getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt;
        for (const it of extractItems(p)) {
          addMove(it.barcode, it.name, fromBc, -Math.abs(it.quantity), english ? 'Transfer Out' : 'تحويل صادر', dt, `${fromBc} → ${toBc}`);
          if (toBc) addMove(it.barcode, it.name, toBc, Math.abs(it.quantity), english ? 'Transfer In' : 'تحويل وارد', dt, `${fromBc} → ${toBc}`);
        }
      } else if (ev.entityType === 'StockAdjustment') {
        const barcode = getStr(p, 'Barcode', 'barcode');
        const delta = getNum(p, 'delta', 'Delta');
        const reason = getStr(p, 'reason', 'Reason') || (english ? 'Adjustment' : 'تسوية');
        addMove(barcode, barcode, bc, delta, english ? 'Adjustment' : 'تسوية مخزون', ev.createdAt, reason);
      }
    }

    for (const prod of map.values()) {
      prod.movements.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }
    return [...map.values()];
  }, [productEvents, events, english]);

  const getQtyForFilter = useCallback(
    (prod: ProductSummary) => {
      if (branchFilter === 'ALL') {
        return Object.values(prod.stockByBranch).reduce((a, b) => a + b, 0);
      }
      return prod.stockByBranch[branchFilter.toUpperCase()] || 0;
    },
    [branchFilter]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((p) => {
      if (q && !p.barcode.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q) && !p.sku.toLowerCase().includes(q)) return false;
      if (lowStockOnly && getQtyForFilter(p) > p.minStock) return false;
      return true;
    });
  }, [catalog, search, lowStockOnly, getQtyForFilter]);

  // Desktop StockReportDialog: sorted ascending by quantity
  const stockReportRows = useMemo(() => {
    return [...catalog]
      .map((p) => ({ product: p, qty: getQtyForFilter(p) }))
      .sort((a, b) => a.qty - b.qty);
  }, [catalog, getQtyForFilter]);

  const openNewProduct = () => {
    setEditingBarcode(null);
    setPBarcode('');
    setPSku('');
    setPName('');
    setPBuy('');
    setPSell('');
    setPWeighed(false);
    setPMinStock('3');
    setShowProdForm(true);
    setShowAdjForm(false);
  };

  const openEditProduct = (prod: ProductSummary) => {
    setEditingBarcode(prod.barcode);
    setPBarcode(prod.barcode);
    setPSku(prod.sku);
    setPName(prod.name);
    setPBuy(String(prod.purchasePrice));
    setPSell(String(prod.salePrice));
    setPWeighed(prod.isWeighed);
    setPMinStock(String(prod.minStock));
    setShowProdForm(true);
    setShowAdjForm(false);
  };

  const saveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBarcode = pBarcode.trim();
    const cleanName = pName.trim();
    const purchasePrice = Number(pBuy);
    const salePrice = Number(pSell);
    if (!cleanName || !cleanBarcode) {
      setError(tr(english, 'اسم المنتج والباركود مطلوبان.', 'Product name and barcode are required.'));
      return;
    }
    if (!Number.isFinite(purchasePrice) || purchasePrice < 0 || !Number.isFinite(salePrice) || salePrice < 0) {
      setError(tr(english, 'أدخل سعر الشراء وسعر البيع بشكل صحيح.', 'Enter valid purchase and sale prices.'));
      return;
    }
    const targetBranch = (branchFilter !== 'ALL' ? branchFilter : branches[0]?.code) || '';
    if (!targetBranch) {
      setError(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: targetBranch,
        entityType: 'Product',
        operation: 'Upsert',
        payload: {
          Barcode: cleanBarcode,
          Name: cleanName,
          Sku: pSku.trim(),
          PurchasePrice: purchasePrice,
          SalePrice: salePrice,
          IsWeighed: pWeighed,
          MinStock: Number(pMinStock) || 3,
          IsActive: true,
          OwnerEdit: true,
        },
      });
      setMessage(
        editingBarcode
          ? tr(english, 'تم حفظ تعديل المنتج ومزامنته مع الفروع.', 'Product updated and synced.')
          : tr(english, 'تمت إضافة المنتج وتعميمه على فروع الشركة.', 'Product added and synced across company branches.')
      );
      setShowProdForm(false);
      setEditingBarcode(null);
      setPBarcode('');
      setPSku('');
      setPName('');
      setPBuy('');
      setPSell('');
      setPWeighed(false);
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر حفظ المنتج', 'Failed to save product'));
    } finally {
      setSubmitting(false);
    }
  };

  const saveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjBranch) return;
    const deltaValue = Number(adjDelta) || 0;
    if (deltaValue === 0) {
      setError(tr(english, 'فرق الكمية لا يمكن أن يكون صفرًا.', 'Quantity delta cannot be zero.'));
      return;
    }
    if (Math.abs(deltaValue) > 1_000_000) {
      setError(tr(english, 'فرق الكمية كبير بشكل غير معقول. تأكد من الرقم المدخل.', 'That quantity delta looks unreasonably large. Please double-check the number.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: adjBranch,
        entityType: 'StockAdjustment',
        operation: 'Create',
        payload: {
          Barcode: adjBarcode.trim(),
          delta: deltaValue,
          reason: adjReason.trim() || 'تسوية جرد',
        },
      });
      setMessage(tr(english, 'تم تسجيل تسوية المخزون بنجاح.', 'Stock adjustment saved.'));
      setShowAdjForm(false);
      setAdjBarcode('');
      setAdjDelta('');
      setAdjReason('');
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر حفظ التسوية', 'Failed to adjust stock'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'المخزن', 'Stock & Inventory')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'كتالوج المنتجات الموحد وأرصدة المخازن وحركة الصنف وتقارير المخزن', 'Catalog, stock balances, weighed items (kg), item log & stock report')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowStockReport(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
            style={{ color: 'var(--gold)' }}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            {tr(english, 'تقارير المخزن', 'Stock reports')}
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAdjForm(true);
              setShowProdForm(false);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
            style={{ color: 'var(--cyan)' }}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {tr(english, 'تسوية مخزون', 'Adjust stock')}
          </button>
          <button
            type="button"
            onClick={openNewProduct}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'إضافة منتج', 'Add product')}
          </button>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="p-2.5 rounded-xl cursor-pointer btn-glass"
            style={{ color: 'var(--cyan)' }}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'جميع فروع الشركة', 'All company branches')}</option>
            {branches.map((b) => (
              <option key={b.code} value={b.code}>{b.name || b.code}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث بالباركود أو SKU أو اسم المنتج', 'Search barcode, SKU or name')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(english, 'ابحث عن منتج...', 'Search products...')}
              className="w-full rounded-xl ps-8 pe-3 py-2 text-xs outline-none glass-input"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 cursor-pointer py-2 text-xs font-bold" style={{ color: lowStockOnly ? 'var(--status-error)' : 'var(--text-primary)' }}>
          <input type="checkbox" checked={lowStockOnly} onChange={(e) => setLowStockOnly(e.target.checked)} className="accent-amber-400" />
          <AlertTriangle className="w-4 h-4" style={{ color: 'var(--gold)' }} />
          {tr(english, 'الأصناف التي وصلت لحد التنبيه فقط', 'Low stock alert items only')}
        </label>
      </div>

      {/* Add/Edit Product Overlay Modal */}
      {showProdForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowProdForm(false)}>
          <form
            onSubmit={saveProduct}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>
                {editingBarcode
                  ? tr(english, 'تعديل منتج', 'Edit Product')
                  : tr(english, 'إضافة منتج', 'Add Product')}
              </h3>
              <button
                type="button"
                onClick={() => setShowProdForm(false)}
                aria-label={tr(english, 'إغلاق', 'Close')}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <input required value={pName} onChange={(e) => setPName(e.target.value)} placeholder={tr(english, 'اسم المنتج', 'Product name')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
              <input required readOnly={!!editingBarcode} value={pBarcode} onChange={(e) => setPBarcode(e.target.value)} placeholder={tr(english, 'الباركود', 'Barcode')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input read-only:opacity-65 font-mono" />
              <input value={pSku} onChange={(e) => setPSku(e.target.value)} placeholder={tr(english, 'SKU / كود المنتج', 'SKU / Product code')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input font-mono" />
              <input required type="number" min="0" step="any" value={pBuy} onChange={(e) => setPBuy(e.target.value)} placeholder={tr(english, 'سعر الشراء', 'Purchase price')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
              <input required type="number" min="0" step="any" value={pSell} onChange={(e) => setPSell(e.target.value)} placeholder={tr(english, 'سعر البيع', 'Sale price')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
              <input type="number" min="0" value={pMinStock} onChange={(e) => setPMinStock(e.target.value)} placeholder={tr(english, 'حد التنبيه (اختياري)', 'Min stock (optional)')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              <input type="checkbox" checked={pWeighed} onChange={(e) => setPWeighed(e.target.checked)} className="accent-amber-400" />
              {tr(english, 'وزن (يُباع بالكيلو، والكمية في الكاشير تظهر بـ كجم)', 'Sold by weight (kg — quantity shown as kg)')}
            </label>
            <div>
              <button type="submit" disabled={submitting} className="w-full sm:w-auto px-6 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ', 'Save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Adjustment Overlay Modal */}
      {showAdjForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowAdjForm(false)}>
          <form
            onSubmit={saveAdjustment}
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--cyan) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--cyan)' }}>{tr(english, 'تسوية رصيد المخزن للفرع', 'Branch Stock Adjustment')}</h3>
              <button
                type="button"
                onClick={() => setShowAdjForm(false)}
                aria-label={tr(english, 'إغلاق', 'Close')}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select value={adjBranch} onChange={(e) => setAdjBranch(e.target.value)} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input">
                {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
              </select>
              <input required value={adjBarcode} onChange={(e) => setAdjBarcode(e.target.value)} placeholder={tr(english, 'الباركود', 'Barcode')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input font-mono" />
              <input required type="number" step="any" value={adjDelta} onChange={(e) => setAdjDelta(e.target.value)} placeholder={tr(english, 'فرق الكمية (+ أو -)', 'Quantity delta')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
              <input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} placeholder={tr(english, 'سبب التسوية', 'Reason')} className="rounded-xl px-3 py-2.5 text-xs outline-none glass-input" />
            </div>
            <button type="submit" disabled={submitting} className="w-full sm:w-auto px-6 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-cyan-gloss">
              {tr(english, 'حفظ التسوية', 'Save adjustment')}
            </button>
          </form>
        </div>
      )}

      {message && (
        <div className="p-3.5 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-online) 50%, transparent)', color: 'var(--status-online)' }}>
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl border text-xs glass-card flex items-center justify-between gap-2" style={{ borderColor: 'color-mix(in srgb, var(--status-error) 50%, transparent)', color: 'var(--status-error)' }}>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="p-1.5 rounded-lg cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inventory Table */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'المنتج', 'Product')}</th>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'الكمية المتاحة', 'Available Qty')}</th>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'توزيع الفروع', 'Branches Stock')}</th>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'سعر الشراء', 'Purchase Price')}</th>
                <th className="py-3.5 px-3 text-start font-bold">{tr(english, 'سعر البيع', 'Sale Price')}</th>
                <th className="py-3.5 px-3 text-center font-bold">{tr(english, 'الإجراءات', 'Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد منتجات مطابقة', 'No matching products')}
                  </td>
                </tr>
              ) : (
                filteredProducts.map((p) => {
                  const qty = getQtyForFilter(p);
                  const isLow = qty <= p.minStock;
                  const branchStockPairs = Object.entries(p.stockByBranch).filter(([, v]) => v !== 0);
                  return (
                    <tr key={p.barcode} onClick={() => setSelectedProduct(p)} className="cursor-pointer">
                      <td className="py-3 px-3 font-mono font-semibold" style={{ color: 'var(--cyan)' }}>
                        <div>{p.barcode}</div>
                        {p.sku && <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>SKU: {p.sku}</div>}
                      </td>
                      <td className="py-3 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>
                        <span>{p.name}</span>
                        {p.isWeighed && (
                          <span className="ms-2 text-[11px] font-semibold" style={{ color: 'var(--gold)' }}>
                            · {tr(english, 'كجم', 'kg')}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-extrabold" style={{ color: isLow ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {formatQty(qty, p.isWeighed, english)}
                      </td>
                      <td className="py-3 px-3" style={{ color: 'var(--text-muted)' }}>
                        {branchStockPairs.length > 0
                          ? branchStockPairs.map(([bc, v]) => `${bc}: ${formatQty(v, p.isWeighed, english)}`).join(' · ')
                          : '—'}
                      </td>
                      <td className="py-3 px-3">{money(p.purchasePrice)}</td>
                      <td className="py-3 px-3 font-extrabold" style={{ color: 'var(--gold)' }}>{money(p.salePrice)}</td>
                      <td className="py-3 px-3 text-center">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openEditProduct(p);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer btn-glass"
                            style={{ color: 'var(--cyan)' }}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            {tr(english, 'تعديل', 'Edit')}
                          </button>
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setSelectedProduct(p);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer btn-glass"
                            style={{ color: 'var(--gold)' }}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {tr(english, 'حركة الصنف', 'History')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Desktop StockReportDialog Modal */}
      {showStockReport && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowStockReport(false)}>
          <div
            className="w-full max-w-3xl rounded-3xl p-6 border mobile-modal space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>
                  {tr(english, 'تقارير المخزن', 'Stock reports')}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'مرتّبة من الأقل كمية إلى الأكثر، عشان تلاحظ بسرعة إيه اللي قرب يخلص.', "Sorted from the lowest quantity to the highest, so you can spot what's about to run out.")}
                </p>
              </div>
              <button type="button" onClick={() => setShowStockReport(false)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-2xl glass-inset overflow-hidden">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'المنتج', 'Product')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'النطاق', 'Scope')}</th>
                    <th className="py-2.5 px-3 text-start">{tr(english, 'الكمية المتاحة', 'Available qty')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stockReportRows.map(({ product, qty }) => (
                    <tr key={product.barcode}>
                      <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--cyan)' }}>{product.barcode}</td>
                      <td className="py-2.5 px-3 font-semibold">{product.name}</td>
                      <td className="py-2.5 px-3" style={{ color: 'var(--text-muted)' }}>
                        {branchFilter === 'ALL' ? tr(english, 'كل الفروع', 'All branches') : branchNameMap.get(branchFilter.toUpperCase()) || branchFilter}
                      </td>
                      <td className="py-2.5 px-3 font-extrabold" style={{ color: qty <= product.minStock ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {formatQty(qty, product.isWeighed, english)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Product Details & Movement History Modal */}
      {selectedProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setSelectedProduct(null)}>
          <div
            className="w-full max-w-2xl rounded-3xl p-6 border mobile-modal space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--gold)' }}>{selectedProduct.name}</h3>
                <p className="text-xs font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'باركود:', 'Barcode:')} {selectedProduct.barcode}
                  {selectedProduct.sku ? ` · SKU: ${selectedProduct.sku}` : ''}
                  {selectedProduct.isWeighed ? ` · ${tr(english, 'وزن (كجم)', 'Weighed (kg)')}` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedProduct(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3.5 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'سعر الشراء', 'Purchase Price')}</div>
                <div className="text-base font-extrabold mt-0.5">{money(selectedProduct.purchasePrice)} {tr(english, 'ج.م', 'EGP')}</div>
              </div>
              <div className="p-3.5 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'سعر البيع الموحد', 'Unified Sale Price')}</div>
                <div className="text-base font-extrabold mt-0.5" style={{ color: 'var(--gold)' }}>{money(selectedProduct.salePrice)} {tr(english, 'ج.م', 'EGP')}</div>
              </div>
              <div className="p-3.5 rounded-2xl glass-inset">
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي الكمية بالشركة', 'Total Company Qty')}</div>
                <div className="text-base font-extrabold mt-0.5" style={{ color: 'var(--cyan)' }}>
                  {formatQty(Object.values(selectedProduct.stockByBranch).reduce((a, b) => a + b, 0), selectedProduct.isWeighed, english)}
                </div>
              </div>
            </div>

            {/* Per-branch availability */}
            <div>
              <h4 className="text-xs font-bold mb-2" style={{ color: 'var(--text-primary)' }}>
                {tr(english, 'الرصيد المتاح حسب الفرع', 'Availability by Branch')}
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {branches.map((b) => {
                  const q = selectedProduct.stockByBranch[b.code.toUpperCase()] || 0;
                  return (
                    <div key={b.code} className="p-3 rounded-xl glass-inset flex items-center justify-between text-xs">
                      <span className="truncate">{b.name || b.code}</span>
                      <span className="font-extrabold" style={{ color: q <= selectedProduct.minStock ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {formatQty(q, selectedProduct.isWeighed, english)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Movement log */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <History className="w-4 h-4" style={{ color: 'var(--cyan)' }} />
                <h4 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  {tr(english, 'سجل حركة المخزون', 'Stock Movement History')}
                </h4>
              </div>
              <div className="rounded-2xl glass-inset overflow-hidden">
                <table className="w-full text-xs glass-table">
                  <thead>
                    <tr style={{ color: 'var(--text-muted)' }}>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'النوع', 'Type')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'الفرع', 'Branch')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'الكمية', 'Qty')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'المرجع', 'Reference')}</th>
                      <th className="py-2.5 px-3 text-start">{tr(english, 'التاريخ', 'Date')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedProduct.movements.length === 0 ? (
                      <tr><td colSpan={5} className="py-5 text-center" style={{ color: 'var(--text-muted)' }}>{tr(english, 'لا توجد حركات مسجلة', 'No movements')}</td></tr>
                    ) : (
                      selectedProduct.movements.map((mv) => (
                        <tr key={mv.id}>
                          <td className="py-2 px-3 font-medium">{mv.type}</td>
                          <td className="py-2 px-3">{branchNameMap.get(mv.branchCode) || mv.branchCode}</td>
                          <td className="py-2 px-3 font-bold" style={{ color: mv.delta >= 0 ? 'var(--status-online)' : 'var(--status-error)' }}>
                            {mv.delta >= 0 ? `+${formatQty(mv.delta, selectedProduct.isWeighed, english)}` : formatQty(mv.delta, selectedProduct.isWeighed, english)}
                          </td>
                          <td className="py-2 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{mv.reference}</td>
                          <td className="py-2 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(mv.createdAt, english)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

