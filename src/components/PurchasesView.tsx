import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { createClient } from '../api';
import { tr, trErrMessage } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { formatDateTime12, formatQty, getNum, getStr, latestPurchaseEvents, parsePurchaseEvent, type ParsedPurchase } from '../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../utils/mobileOps';
import { isManagerOrAbove, isOwnerOrAdmin } from '../utils/permissions';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

interface CatalogProduct {
  barcode: string;
  sku: string;
  name: string;
  purchasePrice: number;
  salePrice: number;
  isWeighed: boolean;
}

interface DraftRow {
  barcode: string;
  name: string;
  quantity: number;
  isWeighed: boolean;
  unitPrice: number;
}

function makePurchaseInvoiceNo(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `P-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`;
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
  const [productEvents, setProductEvents] = useState<MobileEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [purchaseEditSyncWarning, setPurchaseEditSyncWarning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [detailPurchase, setDetailPurchase] = useState<(ParsedPurchase & { user: string }) | null>(null);
  // Stable per-line requestId across retry attempts of the SAME edit (same invoice, barcode and
  // delta), keyed so a retry after a partial failure re-sends the same requestId instead of a
  // fresh crypto.randomUUID() each time. Without this, retrying a partially-failed batch could
  // bypass the server's requestId-based dedup and double-apply an already-succeeded stock
  // adjustment. A genuinely different edit (a different delta for the same line) still gets its
  // own fresh id, since the key includes the delta value.
  const purchaseEditRequestIdsRef = useRef<Map<string, string>>(new Map());
  const [editQtys, setEditQtys] = useState<number[]>([]);

  // Desktop PurchasesPage multi-line invoice builder
  const [showForm, setShowForm] = useState(false);
  const [formBranch, setFormBranch] = useState(selectedBranch || '');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [qtyInput, setQtyInput] = useState('');
  const [draftRows, setDraftRows] = useState<DraftRow[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Quick Add Product modal ("إضافة منتج جديد")
  const [showAddProd, setShowAddProd] = useState(false);
  const [npName, setNpName] = useState('');
  const [npBarcode, setNpBarcode] = useState('');
  const [npSku, setNpSku] = useState('');
  const [npBuy, setNpBuy] = useState('');
  const [npSell, setNpSell] = useState('');
  const [npWeighed, setNpWeighed] = useState(false);

  const canOwnerEdit = isOwnerOrAdmin(session.role);
  // تعديل كمية فاتورة مشتريات موجودة مقصور على المدير فما فوق، بنفس قيد تطبيق الويندوز
  // (Session.IsManager في PurchasesHistory.cs) — الكاشير يقدر يشوف الفاتورة بس مش يعدّلها.
  const canEditPurchaseQty = isManagerOrAbove(session.role);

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
      const validBranches = filterRealBranches(st.branches);
      setBranches(validBranches);
      if (!formBranch && validBranches[0]?.code) setFormBranch(validBranches[0].code);
      const target = branchFilter || 'ALL';
      const [res, prodRes, editRes] = await Promise.all([
        fetchMobileOperationsCompat(client, validBranches, target, 'Purchase', {
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 500,
        }),
        fetchMobileOperationsCompat(client, validBranches, target, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, validBranches, target, 'PurchaseEdit', {
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 500,
        }).catch(() => null),
      ]);
      setPurchaseEditSyncWarning(editRes === null);
      setEvents([...res.events, ...(editRes?.events ?? [])].sort((a, b) => (b.id || 0) - (a.id || 0)));
      setProductEvents(prodRes.events);
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر تحميل المشتريات', 'Failed to load purchases'));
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

  const catalog = useMemo(() => {
    const map = new Map<string, CatalogProduct>();
    for (const ev of productEvents) {
      const p = ev.payload;
      const bc = getStr(p, 'Barcode', 'barcode');
      if (!bc || map.has(bc)) continue;
      map.set(bc, {
        barcode: bc,
        sku: getStr(p, 'Sku', 'sku'),
        name: getStr(p, 'Name', 'name') || bc,
        purchasePrice: getNum(p, 'PurchasePrice', 'purchasePrice'),
        salePrice: getNum(p, 'SalePrice', 'salePrice'),
        isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
      });
    }
    return map;
  }, [productEvents]);

  const findProduct = (code: string): CatalogProduct | undefined => {
    const trimmed = code.trim();
    if (!trimmed) return undefined;
    if (catalog.has(trimmed)) return catalog.get(trimmed);
    for (const p of catalog.values()) {
      if (p.sku && p.sku.toLowerCase() === trimmed.toLowerCase()) return p;
    }
    return undefined;
  };

  const parsedPurchases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return latestPurchaseEvents(events)
      .map((ev) => {
        const parsed = parsePurchaseEvent(ev);
        const p = ev.payload;
        const user =
          getStr(p, 'EmployeeName', 'employeeName', 'UserName', 'userName', 'CashierName', 'cashierName') ||
          '—';
        return { ...parsed, user };
      })
      .filter((p) => {
        if (!q) return true;
        return (
          p.invoiceNo.toLowerCase().includes(q) ||
          p.user.toLowerCase().includes(q) ||
          p.supplierName.toLowerCase().includes(q) ||
          p.items.some((i) => i.name.toLowerCase().includes(q) || i.barcode.toLowerCase().includes(q))
        );
      });
  }, [events, search]);

  const totalItemsQty = useMemo(() => parsedPurchases.reduce((a, b) => a + b.totalQty, 0), [parsedPurchases]);

  const addDraftRow = () => {
    setError(null);
    const code = barcodeInput.trim();
    const qNum = Number(qtyInput);
    if (!code || !Number.isFinite(qNum) || qNum <= 0) {
      setError(tr(english, 'أدخل الباركود والكمية.', 'Enter barcode and quantity.'));
      return;
    }
    const prod = findProduct(code);
    if (!prod) {
      setError(tr(english, 'المنتج غير موجود. استخدم إضافة منتج جديد أولاً.', 'Product not found. Use Add new product first.'));
      return;
    }
    setDraftRows((prev) => {
      const idx = prev.findIndex((r) => r.barcode === prod.barcode);
      if (idx >= 0) {
        return prev.map((r, i) => (i === idx ? { ...r, quantity: r.quantity + qNum } : r));
      }
      // Default the unit cost to the product's known purchase price; the user can
      // still edit it per row before saving the invoice.
      return [...prev, { barcode: prod.barcode, name: prod.name, quantity: qNum, isWeighed: prod.isWeighed, unitPrice: Number(prod.purchasePrice) || 0 }];
    });
    setBarcodeInput('');
    setQtyInput('');
  };

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftRow();
    }
  };

  const saveInvoice = async () => {
    if (!formBranch) {
      setError(tr(english, 'اختر الفرع أولاً. لو مفيش فرع في القائمة، اطلب من حساب الإدارة (جولد) إضافة فرع.', 'Select a branch first. If none is listed, ask the gold admin account to add one.'));
      return;
    }
    if (draftRows.length === 0) {
      setError(tr(english, 'أضف منتجات إلى الفاتورة أولاً.', 'Add products to the invoice first.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const invNo = makePurchaseInvoiceNo();
      const nowIso = new Date().toISOString();
      const whName = branchNameMap.get(formBranch.toUpperCase()) || formBranch;
      const staff = session.displayName || session.username;
      const invoiceTotal = draftRows.reduce((sum, r) => sum + r.quantity * (Number(r.unitPrice) || 0), 0);
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: formBranch,
        entityType: 'Purchase',
        operation: 'Create',
        payload: {
          Purchase: {
            InvoiceNo: invNo,
            Total: invoiceTotal,
            CreatedAt: nowIso,
          },
          BranchCode: formBranch,
          WarehouseName: whName,
          UserName: staff,
          EmployeeName: staff,
          Items: draftRows.map((r) => ({
            Barcode: r.barcode,
            Name: r.name,
            Quantity: r.quantity,
            UnitPrice: Number(r.unitPrice) || 0,
            Total: r.quantity * (Number(r.unitPrice) || 0),
          })),
        },
      });
      setMessage(tr(english, `تم حفظ الفاتورة (${invNo}) وتحديث كميات المخزن.`, `Invoice ${invNo} saved and stock updated.`));
      setDraftRows([]);
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر حفظ الفاتورة', 'Failed to save purchase'));
    } finally {
      setSubmitting(false);
    }
  };

  const openPurchaseDetail = (p: ParsedPurchase & { user: string }) => {
    setDetailPurchase(p);
    setEditQtys(p.items.map((it) => it.quantity));
  };

  const savePurchaseQtyEdits = async () => {
    if (!detailPurchase) return;
    if (!canEditPurchaseQty) {
      // حماية إضافية هنا بخلاف إخفاء الزر: السيرفر برضه بيرفض هذا النوع من الكاشير
      // (PurchaseEdit مش ضمن CASHIER_WRITE_TYPES)، فهذا مجرد تحقق سريع لرسالة أوضح.
      setError(tr(english, 'تعديل كمية فاتورة المشتريات متاح للمدير فما فوق فقط.', 'Editing purchase invoice quantities is available to managers and above only.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const skippedBarcodes: string[] = [];
      // كان هذا بيبعث حدث "StockAdjustment" عام منفصل لكل صنف اتغيّر، فالمخزون يتصحّح لكن صف
      // الفاتورة (الكمية/الإجمالي) في جدول المشتريات المحلي على باقي الأجهزة ما كانش بيتحدّث —
      // لأن معالج الويندوز لتسوية المخزون بيحرّك الرصيد فقط من غير أي معرفة بأي فاتورة. دلوقتي
      // بنبني حدث "PurchaseEdit" واحد شامل لكل التعديلات، بنفس شكل اللي بيبعته تطبيق الويندوز
      // الأصلي (PurchasesHistory.cs): Purchase = بيانات الفاتورة، Items = كل أصناف الفاتورة
      // بالكميات الجديدة (لعرضها فورًا على أي جهاز بيقرأ الأحداث)، Adjustments = فروق الكمية فقط
      // للأصناف اللي اتغيّرت (عشان معالج الويندوز يطبّقها كحركة مخزون ويحدّث سطر الفاتورة محليًا).
      const newItems = detailPurchase.items.map((orig, i) => {
        const nextQty = Number(editQtys[i] ?? orig.quantity);
        if (!Number.isFinite(nextQty) || nextQty < 0) {
          skippedBarcodes.push(orig.barcode);
          return orig;
        }
        return { ...orig, quantity: nextQty, total: nextQty * orig.unitPrice };
      });
      const adjustments = detailPurchase.items
        .map((orig, i) => ({ barcode: orig.barcode, name: orig.name, delta: newItems[i].quantity - orig.quantity }))
        .filter((a) => Math.abs(a.delta) > 0.0001);
      if (adjustments.length === 0) {
        setMessage(tr(english, 'لا توجد تغييرات في الكميات لحفظها.', 'No quantity changes to save.'));
        setDetailPurchase(null);
        return;
      }
      const newTotal = newItems.reduce((sum, it) => sum + it.quantity * it.unitPrice, 0);
      const staff = session.displayName || session.username;
      // Stable requestId per (invoice, full set of deltas): a retry of this exact batch after a
      // partial failure resends the same id, so the server's dedup prevents double-applying an
      // already-succeeded edit; a later, genuinely different edit gets a fresh id.
      const key = `${detailPurchase.invoiceNo}:${adjustments.map((a) => `${a.barcode}=${a.delta}`).join(',')}`;
      let requestId = purchaseEditRequestIdsRef.current.get(key);
      if (!requestId) {
        requestId = crypto.randomUUID();
        purchaseEditRequestIdsRef.current.set(key, requestId);
      }
      await client.createMobileOperation({
        requestId,
        branchCode: detailPurchase.branchCode,
        entityType: 'PurchaseEdit',
        operation: 'Create',
        payload: {
          Purchase: {
            InvoiceNo: detailPurchase.invoiceNo,
            Total: newTotal,
            CreatedAt: detailPurchase.createdAt,
          },
          BranchCode: detailPurchase.branchCode,
          Items: newItems.map((it) => ({ Barcode: it.barcode, Name: it.name, Quantity: it.quantity, UnitPrice: it.unitPrice, Total: it.total })),
          Adjustments: adjustments.map((a) => ({ Barcode: a.barcode, Name: a.name, Delta: a.delta })),
          EditedAt: new Date().toISOString(),
          UserName: staff,
          DisplayName: staff,
          EmployeeName: staff,
        },
      });
      if (skippedBarcodes.length > 0) {
        setMessage(
          tr(
            english,
            `تم حفظ التعديلات الصحيحة. تم تجاهل أصناف بكميات غير صالحة: ${skippedBarcodes.join('، ')}`,
            `Valid changes saved. Ignored invalid quantities for: ${skippedBarcodes.join(', ')}`,
          ),
        );
      } else {
        setMessage(tr(english, 'تم حفظ تعديلات كميات فاتورة المشتريات وتحديث المخزن.', 'Purchase quantities updated and synced to stock.'));
      }
      setDetailPurchase(null);
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر حفظ التعديلات', 'Failed to update quantities'));
    } finally {
      setSubmitting(false);
    }
  };

  const saveNewProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = npName.trim();
    const cleanBarcode = npBarcode.trim();
    const buy = Number(npBuy);
    const sell = Number(npSell);
    if (!cleanName || !cleanBarcode) {
      setError(tr(english, 'اسم المنتج والباركود مطلوبان.', 'Product name and barcode are required.'));
      return;
    }
    if (!Number.isFinite(buy) || buy < 0 || !Number.isFinite(sell) || sell < 0) {
      setError(tr(english, 'أدخل سعر الشراء وسعر البيع بشكل صحيح.', 'Enter valid purchase and sale prices.'));
      return;
    }
    if (catalog.has(cleanBarcode)) {
      setError(tr(english, 'هذا الباركود مستخدم بالفعل.', 'This barcode already exists.'));
      return;
    }
    const targetBranch = formBranch || (branchFilter !== 'ALL' ? branchFilter : branches[0]?.code) || '';
    if (!targetBranch) {
      setError(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: targetBranch,
        entityType: 'Product',
        operation: 'Upsert',
        payload: {
          Barcode: cleanBarcode,
          Name: cleanName,
          Sku: npSku.trim(),
          PurchasePrice: buy,
          SalePrice: sell,
          IsWeighed: npWeighed,
          IsActive: true,
          OwnerEdit: canOwnerEdit,
        },
      });
      setMessage(tr(english, 'تمت إضافة المنتج بنجاح.', 'Product added successfully.'));
      setBarcodeInput(cleanBarcode);
      setShowAddProd(false);
      setNpName('');
      setNpBarcode('');
      setNpSku('');
      setNpBuy('');
      setNpSell('');
      setNpWeighed(false);
      await load();
    } catch (err) {
      setError(trErrMessage(english, err, 'تعذّر حفظ المنتج.', 'Failed to save product.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'فواتير المشتريات', 'Purchases')}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'إضافة أصناف الفاتورة بالباركود والكمية وتحديث رصيد المخزن وسجل فواتير المشتريات', 'Build purchase invoices by barcode & qty matching desktop Purchases & History')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddProd(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
            style={{ color: 'var(--cyan)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            {tr(english, 'إضافة منتج جديد', 'Add new product')}
          </button>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'إضافة مشتريات', 'Add purchases')}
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

      {purchaseEditSyncWarning && (
        <div className="rounded-xl border p-3 text-xs" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))', color: 'var(--text-secondary)' }}>
          {tr(english, 'تعذر تحميل تحديثات تعديل فواتير المشتريات من الخادم. ستظهر الفواتير الأصلية حتى يتم تحديث خدمة المزامنة.', 'Purchase invoice edit updates are not available from the server yet. Original invoices remain visible until the sync service is updated.')}
        </div>
      )}

      {/* Desktop PurchasesPage Invoice Builder Overlay Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setShowForm(false)}>
          <div
            className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-3xl p-6 border mobile-modal space-y-4"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'إضافة مشتريات — فاتورة جديدة', 'Add Purchases — New Invoice')}</h3>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {tr(english, 'اضغط Enter أو "إضافة صنف" لإدراج الصنف ثم اضغط "حفظ الفاتورة"', 'Press Enter or Add item to append line, then Save invoice')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                aria-label={tr(english, 'إغلاق', 'Close')}
                className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع المستلم', 'Branch')}</label>
              <select value={formBranch} onChange={(e) => setFormBranch(e.target.value)} className="w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold outline-none glass-input">
                {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الباركود / SKU', 'Barcode / SKU')}</label>
              <input
                list="purchases-catalog-list"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={tr(english, 'امسح أو اكتب الباركود', 'Scan or type barcode')}
                className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input font-mono"
              />
              <datalist id="purchases-catalog-list">
                {[...catalog.values()].map((p) => (
                  <option key={p.barcode} value={p.barcode}>{p.name}</option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الكمية', 'Quantity')}</label>
              <input
                type="number"
                min="0.001"
                step="any"
                value={qtyInput}
                onChange={(e) => setQtyInput(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="1"
                className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={addDraftRow}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer btn-glass whitespace-nowrap"
                style={{ borderColor: 'color-mix(in srgb, var(--cyan) 45%, var(--border))', color: 'var(--cyan)' }}
              >
                {tr(english, 'إضافة صنف', 'Add item')}
              </button>
              <button
                type="button"
                disabled={submitting || draftRows.length === 0}
                onClick={saveInvoice}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-45 whitespace-nowrap"
              >
                {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ الفاتورة', 'Save invoice')}
              </button>
            </div>
          </div>

          {draftRows.length > 0 && (
            <div className="rounded-xl overflow-hidden glass-inset">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'المنتج', 'Product')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الكمية', 'Quantity')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'سعر الوحدة', 'Unit cost')}</th>
                    <th className="py-2.5 px-3 text-center font-bold">{tr(english, 'حذف', 'Remove')}</th>
                  </tr>
                </thead>
                <tbody>
                  {draftRows.map((row) => (
                    <tr key={row.barcode}>
                      <td className="py-2.5 px-3 font-mono" style={{ color: 'var(--cyan)' }}>{row.barcode}</td>
                      <td className="py-2.5 px-3 font-semibold" style={{ color: 'var(--text-primary)' }}>{row.name}</td>
                      <td className="py-2.5 px-3 font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>{formatQty(row.quantity, row.isWeighed, english)}</td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={row.unitPrice}
                          onChange={(e) => {
                            const next = Number(e.target.value);
                            setDraftRows((prev) => prev.map((x) => (x.barcode === row.barcode ? { ...x, unitPrice: Number.isFinite(next) ? next : 0 } : x)));
                          }}
                          className="w-24 rounded-lg px-2 py-1 text-xs outline-none glass-input tabular-nums"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => setDraftRows((prev) => prev.filter((x) => x.barcode !== row.barcode))}
                          className="p-1.5 rounded-lg btn-glass cursor-pointer"
                          style={{ color: 'var(--status-error)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </div>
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

      {/* History Filters */}
      <div className="rounded-2xl p-4 border glass-card grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع', 'Branch')}</label>
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="w-full rounded-xl px-3.5 py-2 text-xs font-semibold outline-none glass-input"
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'من تاريخ', 'From')}</label>
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input" />
        </div>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إلى تاريخ', 'To')}</label>
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full rounded-xl px-3.5 py-2 text-xs outline-none glass-input" />
        </div>
        <div>
          <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>{tr(english, 'بحث برقم الفاتورة أو المستخدم أو الصنف', 'Search invoice #, user or item')}</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(english, 'ابحث...', 'Search...')} className="w-full rounded-xl ps-9 pe-3.5 py-2 text-xs outline-none glass-input" />
          </div>
        </div>
      </div>

      {/* Totals strip */}
      <div className="grid grid-cols-2 gap-3.5">
        <div className="rounded-2xl p-4 border glass-card">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'سجل فواتير المشتريات', 'Purchase invoices log')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--cyan)' }}>{parsedPurchases.length}</div>
        </div>
        <div className="rounded-2xl p-4 border glass-card-gold">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إجمالي الكمية المضافة', 'Total Qty Added')}</div>
          <div className="text-2xl font-black mt-1 tabular-nums" style={{ color: 'var(--gold)' }}>{formatQty(totalItemsQty)}</div>
        </div>
      </div>

      {/* History Table matching desktop PurchasesHistory.cs */}
      <div className="rounded-2xl border glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start glass-table">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'رقم الفاتورة', 'Invoice no.')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'التاريخ', 'Date')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'المستخدم', 'User')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'الفرع', 'Branch')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'عدد الأصناف', 'Items')}</th>
                <th className="py-3.5 px-4 text-start font-bold">{tr(english, 'إجمالي الكمية', 'Total qty')}</th>
                <th className="py-3.5 px-4 text-center font-bold">{tr(english, 'التفاصيل', 'Open')}</th>
              </tr>
            </thead>
            <tbody>
              {parsedPurchases.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                    {loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد فواتير مشتريات', 'No purchase invoices')}
                  </td>
                </tr>
              ) : (
                parsedPurchases.map((p) => (
                  <tr
                    key={p.eventId}
                    onClick={() => openPurchaseDetail(p)}
                    className="cursor-pointer"
                  >
                    <td className="py-3 px-4 font-bold font-mono" style={{ color: 'var(--cyan)' }}>{p.invoiceNo}</td>
                    <td className="py-3 px-4 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime12(p.createdAt, english)}</td>
                    <td className="py-3 px-4 font-semibold" style={{ color: 'var(--text-primary)' }}>{p.user}</td>
                    <td className="py-3 px-4">{branchNameMap.get(p.branchCode.toUpperCase()) || p.branchCode}</td>
                    <td className="py-3 px-4 tabular-nums">{p.items.length}</td>
                    <td className="py-3 px-4 font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>{formatQty(p.totalQty)}</td>
                    <td className="py-3 px-4 text-center">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          openPurchaseDetail(p);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cursor-pointer btn-glass"
                        style={{ color: 'var(--cyan)' }}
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

      {/* Solid Android Purchase Detail Modal with Qty Editing */}
      {detailPurchase && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailPurchase(null)}>
          <div
            className="w-full max-w-2xl rounded-3xl p-6 border mobile-modal space-y-4 max-h-[90vh] overflow-y-auto"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <div>
                <h3 className="text-lg font-extrabold" style={{ color: 'var(--cyan)' }}>
                  {tr(english, 'فاتورة رقم:', 'Invoice:')} <span className="font-mono">{detailPurchase.invoiceNo}</span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {formatDateTime12(detailPurchase.createdAt, english)} · {branchNameMap.get(detailPurchase.branchCode.toUpperCase()) || detailPurchase.branchCode} · {detailPurchase.user}
                </p>
              </div>
              <button type="button" onClick={() => setDetailPurchase(null)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden glass-inset">
              <table className="w-full text-xs glass-table">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">{tr(english, 'المنتج', 'Product')}</th>
                    <th className="py-2.5 px-3 text-start font-bold">
                      {canEditPurchaseQty ? tr(english, 'الكمية (قابلة للتعديل)', 'Quantity (editable)') : tr(english, 'الكمية', 'Quantity')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {detailPurchase.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2.5 px-3 font-medium">{item.name}</td>
                      <td className="py-2.5 px-3">
                        {canEditPurchaseQty ? (
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editQtys[idx] ?? item.quantity}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setEditQtys((prev) => prev.map((q, j) => (j === idx ? (Number.isFinite(val) ? val : 0) : q)));
                            }}
                            className="w-24 rounded-lg px-2.5 py-1 text-xs font-extrabold tabular-nums glass-input outline-none"
                            style={{ color: 'var(--gold)' }}
                          />
                        ) : (
                          <span className="font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>{formatQty(item.quantity)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canEditPurchaseQty ? (
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" disabled={submitting} onClick={savePurchaseQtyEdits} className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss disabled:opacity-50">
                  {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ تعديل الكميات', 'Save qty edits')}
                </button>
              </div>
            ) : (
              <p className="text-xs pt-1 text-end" style={{ color: 'var(--text-muted)' }}>
                {tr(english, 'تعديل الكميات متاح للمدير فما فوق فقط.', 'Editing quantities is available to managers and above only.')}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Solid Android Quick Add New Product Modal */}
      {showAddProd && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4" onClick={() => setShowAddProd(false)}>
          <form
            onSubmit={saveNewProduct}
            className="w-full max-w-md rounded-3xl p-6 border mobile-modal space-y-3.5"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-3.5" style={{ borderColor: 'var(--hairline)' }}>
              <h3 className="text-base font-extrabold" style={{ color: 'var(--gold)' }}>{tr(english, 'إضافة منتج', 'Add Product')}</h3>
              <button type="button" onClick={() => setShowAddProd(false)} className="p-2 rounded-xl cursor-pointer border bg-rose-500/15 border-rose-500/45 text-rose-500 hover:bg-rose-500/25 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input required value={npName} onChange={(e) => setNpName(e.target.value)} placeholder={tr(english, 'اسم المنتج', 'Product name')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input" />
            <input required value={npBarcode} onChange={(e) => setNpBarcode(e.target.value)} placeholder={tr(english, 'الباركود', 'Barcode')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input font-mono" />
            <input value={npSku} onChange={(e) => setNpSku(e.target.value)} placeholder={tr(english, 'SKU / كود المنتج', 'SKU / Product code')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input font-mono" />
            <div className="grid grid-cols-2 gap-3">
              <input required type="number" min="0" step="any" value={npBuy} onChange={(e) => setNpBuy(e.target.value)} placeholder={tr(english, 'سعر الشراء', 'Purchase price')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums" />
              <input required type="number" min="0" step="any" value={npSell} onChange={(e) => setNpSell(e.target.value)} placeholder={tr(english, 'سعر البيع', 'Sale price')} className="w-full rounded-xl px-3.5 py-2.5 text-xs outline-none glass-input tabular-nums" />
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold pt-1" style={{ color: 'var(--text-primary)' }}>
              <input type="checkbox" checked={npWeighed} onChange={(e) => setNpWeighed(e.target.checked)} className="accent-amber-400 w-4 h-4 rounded" />
              {tr(english, 'وزن (يُباع بالكيلو، والكمية تظهر بـ كجم)', 'Sold by weight (kg)')}
            </label>
            <button type="submit" disabled={submitting} className="w-full py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
              {submitting ? tr(english, 'جاري الحفظ...', 'Saving...') : tr(english, 'حفظ', 'Save')}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

