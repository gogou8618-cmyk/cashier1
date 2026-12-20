import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { createClient } from '../../api';
import { tr, trErrMessage } from '../../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../../types';
import { extractItems, formatDateTime12, getNum, getStr, money } from '../../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../../utils/mobileOps';
import { isOwnerOrAdmin } from '../../utils/permissions';
import { DesktopIcon } from '../DesktopIcon';

interface StockItemRow {
  barcode: string;
  sku: string;
  name: string;
  warehouseName: string;
  quantity: number;
  minStock: number;
  purchasePrice: number;
  salePrice: number;
  isWeighed: boolean;
}

interface MovementRow {
  dateText: string;
  typeText: string;
  qtyText: string;
  reference: string;
  routeText: string;
}

// =========================================================================
// 4. WINDOWS STOCK PAGE (StockPage.xaml & .cs + StockReportDialog + Alert Filter)
// =========================================================================
export const DesktopStockPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
  initialLowStockOnly?: boolean;
  initialShowAddProduct?: boolean;
}> = ({
  session,
  english,
  darkTheme,
  selectedBranch,
  onSessionUpdate,
  initialLowStockOnly = false,
  initialShowAddProduct = false,
}) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [rows, setRows] = useState<StockItemRow[]>([]);
  const [movesByBarcode, setMovesByBarcode] = useState<Map<string, MovementRow[]>>(new Map());
  const [search, setSearch] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(initialLowStockOnly);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  // Dialogs: StockReport, Movements, ProductEditor (Add / Edit)
  const [showStockReport, setShowStockReport] = useState(false);
  const [movementsModal, setMovementsModal] = useState<StockItemRow | null>(null);
  const [editorModal, setEditorModal] = useState<{
    mode: 'add' | 'edit';
    barcode: string;
    sku: string;
    name: string;
    purchasePrice: string;
    salePrice: string;
    minStock: string;
    isWeighed: boolean;
    error?: string;
  } | null>(
    initialShowAddProduct
      ? { mode: 'add', barcode: '', sku: '', name: '', purchasePrice: '0', salePrice: '0', minStock: '3', isWeighed: false }
      : null
  );

  const loadStock = useCallback(async () => {
    setLoading(true);
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || '';
      const branchName = real.find((b) => b.code === branch)?.name || branch;
      const whLabel = tr(english, `مخزن ${branchName}`, `${branchName} Warehouse`);

      const [prodOps, allOps] = await Promise.all([
        fetchMobileOperationsCompat(client, real, branch, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 1000 }),
      ]);

      const map = new Map<string, StockItemRow>();
      for (const ev of prodOps.events) {
        const p = ev.payload;
        const bc = getStr(p, 'Barcode', 'barcode');
        if (!bc) continue;
        const mStock = getNum(p, 'MinStock', 'minStock');
        map.set(bc, {
          barcode: bc,
          sku: getStr(p, 'Sku', 'sku'),
          name: getStr(p, 'Name', 'name') || bc,
          warehouseName: whLabel,
          quantity: 0,
          minStock: mStock > 0 ? mStock : 3,
          purchasePrice: getNum(p, 'PurchasePrice', 'purchasePrice', 'CostPrice', 'costPrice'),
          salePrice: getNum(p, 'SalePrice', 'salePrice'),
          isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
        });
      }

      const mvMap = new Map<string, MovementRow[]>();
      const pushMove = (bc: string, typeText: string, qty: number, ref: string, dateIso: string, route = '—') => {
        if (!bc) return;
        const row = map.get(bc);
        if (row) row.quantity += qty;
        if (!mvMap.has(bc)) mvMap.set(bc, []);
        mvMap.get(bc)!.push({
          dateText: formatDateTime12(dateIso, english),
          typeText,
          qtyText: `${qty >= 0 ? '+' : ''}${qty}`,
          reference: ref || '—',
          routeText: route,
        });
      };

      for (const ev of allOps.events) {
        const p = ev.payload;
        const items = extractItems(p);
        const dateIso = ev.createdAt || getStr(p, 'CreatedAt', 'createdAt');
        if (ev.entityType === 'Purchase') {
          const pur = (p.Purchase ?? p.purchase ?? p) as Record<string, unknown>;
          const ref = getStr(pur, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8);
          for (const it of items) pushMove(it.barcode, tr(english, 'مشتريات', 'Purchase'), it.quantity, ref, dateIso);
        } else if (ev.entityType === 'PurchaseEdit') {
          const pur = (p.Purchase ?? p.purchase ?? p) as Record<string, unknown>;
          const ref = getStr(pur, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8);
          const editDate = getStr(p, 'EditedAt', 'editedAt') || ev.createdAt;
          const adjustments = Array.isArray(p.Adjustments) ? p.Adjustments : [];
          for (const raw of adjustments) {
            if (!raw || typeof raw !== 'object') continue;
            const adjustment = raw as Record<string, unknown>;
            pushMove(
              getStr(adjustment, 'Barcode', 'barcode'),
              tr(english, 'تعديل مشتريات', 'Purchase edit'),
              getNum(adjustment, 'Delta', 'delta'),
              ref,
              editDate
            );
          }
        } else if (ev.entityType === 'Sale') {
          const s = (p.Sale ?? p.sale ?? p) as Record<string, unknown>;
          const ref = getStr(s, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8);
          for (const it of items) pushMove(it.barcode, tr(english, 'بيع', 'Sale'), -it.quantity, ref, dateIso);
        } else if (ev.entityType === 'Return') {
          const ref = getStr(p, 'ReturnNo', 'returnNo', 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8);
          for (const it of items) pushMove(it.barcode, tr(english, 'مرتجع', 'Return'), it.quantity, ref, dateIso);
        } else if (ev.entityType === 'Transfer') {
          const from = getStr(p, 'FromBranchCode', 'fromBranchCode').toUpperCase();
          const to = getStr(p, 'ToBranchCode', 'toBranchCode').toUpperCase();
          const ref = getStr(p, 'Reference', 'reference') || ev.eventId.slice(0, 8);
          const route = `${from || '—'} → ${to || '—'}`;
          for (const it of items) {
            if (from === branch.toUpperCase()) pushMove(it.barcode, tr(english, 'تحويل صادر', 'Transfer out'), -it.quantity, ref, dateIso, route);
            if (to === branch.toUpperCase()) pushMove(it.barcode, tr(english, 'تحويل وارد', 'Transfer in'), it.quantity, ref, dateIso, route);
          }
        } else if (ev.entityType === 'StockAdjustment') {
          pushMove(
            getStr(p, 'Barcode', 'barcode'),
            tr(english, 'جرد / تسوية', 'Adjustment'),
            getNum(p, 'Delta', 'delta', 'Quantity', 'quantity'),
            ev.eventId.slice(0, 8),
            dateIso
          );
        }
      }

      setRows(Array.from(map.values()));
      setMovesByBarcode(mvMap);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [client, english, selectedBranch]);

  useEffect(() => {
    loadStock();
  }, [loadStock]);

  const alertCount = useMemo(() => rows.filter((r) => r.quantity <= r.minStock).length, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter(
      (x) =>
        (!lowStockOnly || x.quantity <= x.minStock) &&
        (!q || x.name.toLowerCase().includes(q) || x.barcode.toLowerCase().includes(q) || x.sku.toLowerCase().includes(q))
    );
    return lowStockOnly ? [...list].sort((a, b) => a.quantity - b.quantity) : [...list].sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [lowStockOnly, rows, search]);

  const sortedForReport = useMemo(() => [...rows].sort((a, b) => a.quantity - b.quantity), [rows]);

  const saveProduct = async () => {
    if (!editorModal) return;
    const bc = editorModal.barcode.trim();
    const nm = editorModal.name.trim();
    const pur = parseFloat(editorModal.purchasePrice) || 0;
    const sale = parseFloat(editorModal.salePrice) || 0;
    const min = parseFloat(editorModal.minStock) || 3;
    if (!bc || !nm) {
      setEditorModal({ ...editorModal, error: tr(english, 'الباركود واسم المنتج إجباريان.', 'Barcode and name are required.') });
      return;
    }
    if (editorModal.mode === 'add' && rows.some((r) => r.barcode === bc)) {
      setEditorModal({ ...editorModal, error: tr(english, 'هذا الباركود مستخدم بالفعل.', 'Barcode already exists.') });
      return;
    }
    if (!selectedBranch) {
      setEditorModal({ ...editorModal, error: tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.') });
      return;
    }
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: selectedBranch || '',
        entityType: 'Product',
        operation: 'Upsert',
        payload: {
          Barcode: bc,
          Sku: editorModal.sku.trim(),
          Name: nm,
          PurchasePrice: pur,
          SalePrice: sale,
          MinStock: min,
          IsWeighed: editorModal.isWeighed,
        },
      });
      setMsg(editorModal.mode === 'add' ? tr(english, 'تمت إضافة المنتج بنجاح.', 'Product added successfully.') : tr(english, 'تم حفظ تعديلات المنتج.', 'Product updated.'));
      setEditorModal(null);
      await loadStock();
    } catch (err) {
      setEditorModal({ ...editorModal, error: trErrMessage(english, err, 'تعذر حفظ المنتج.', 'Failed to save product.') });
    }
  };

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'المخزن', 'Inventory')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'إدارة كميات المنتجات وتعديل بيانات المنتج.', 'Manage product quantities and edit item details.')}
        </p>
      </div>

      {/* Exact StockPage.xaml Toolbar */}
      <div className="rounded-2xl border p-3 flex flex-wrap items-center justify-between gap-2 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setEditorModal({ mode: 'add', barcode: '', sku: '', name: '', purchasePrice: '0', salePrice: '0', minStock: '3', isWeighed: false })
            }
            className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            {tr(english, 'إضافة منتج جديد', 'Add new product')}
          </button>

          <button
            type="button"
            onClick={() => setShowStockReport(true)}
            className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer win-btn-slate"
          >
            {tr(english, 'تقارير المخزن', 'Stock reports')}
          </button>

          {/* New requested addition: Low Stock Alert Filter ToggleButton */}
          <button
            type="button"
            onClick={() => setLowStockOnly((v) => !v)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-bold cursor-pointer transition-all ${
              lowStockOnly ? 'backdrop-blur-md' : 'btn-glass'
            }`}
            style={
              lowStockOnly
                ? {
                    backgroundColor: 'color-mix(in srgb, var(--status-error) 16%, transparent)',
                    borderColor: 'var(--status-error)',
                    color: 'var(--status-error)',
                  }
                : undefined
            }
          >
            <AlertTriangle className="w-4 h-4" style={{ color: 'var(--status-warning)' }} />
            <span>{tr(english, 'الأصناف التي وصلت لحد التنبيه فقط', 'Low stock alert items only')}</span>
            {alertCount > 0 && (
              <span
                className="px-2 py-0.5 rounded-md border text-[11px] font-extrabold tabular-nums"
                style={{
                  borderColor: 'color-mix(in srgb, var(--status-error) 60%, transparent)',
                  backgroundColor: 'color-mix(in srgb, var(--status-error) 14%, transparent)',
                  color: 'var(--status-error)',
                }}
              >
                {alertCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr(english, 'بحث في المخزن', 'Search inventory')}
            className="w-60 h-9 rounded-xl px-3 text-xs outline-none glass-input"
          />
          <button
            type="button"
            onClick={loadStock}
            className="px-4 h-9 rounded-xl text-xs font-bold cursor-pointer win-btn-slate"
          >
            {tr(english, 'بحث / تحديث', 'Search / Refresh')}
          </button>
        </div>
      </div>

      {msg && <div className="text-xs font-bold" style={{ color: 'var(--status-online)' }}>{msg}</div>}

      {/* DataGrid matching StockPage.xaml columns */}
      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-3 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-2">{tr(english, 'الباركود', 'Barcode')}</span>
          <span className="col-span-1">SKU</span>
          <span className="col-span-3">{tr(english, 'المنتج', 'Product')}</span>
          <span className="col-span-2">{tr(english, 'المخزن', 'Warehouse')}</span>
          <span className="col-span-1">{tr(english, 'الرصيد', 'Stock')}</span>
          <span className="col-span-1">{tr(english, 'سعر البيع', 'Sale price')}</span>
          <span className="col-span-1 text-center">{tr(english, 'حركة الصنف', 'Movements')}</span>
          <span className="col-span-1 text-center">{tr(english, 'تعديل', 'Edit')}</span>
        </div>
        <div className="divide-y divide-slate-400/15 max-h-[520px] overflow-y-auto">
          {loading ? (
            <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'جارٍ التحميل...', 'Loading...')}</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد أصناف مطابقة', 'No matching products')}</div>
          ) : (
            filtered.map((r) => {
              const isLow = r.quantity <= r.minStock;
              return (
                <div key={r.barcode} className="grid grid-cols-12 px-4 py-2.5 text-xs items-center hover:bg-[var(--row-hover)] transition-colors">
                  <span className="col-span-2 font-mono truncate">{r.barcode}</span>
                  <span className="col-span-1 font-mono truncate" style={{ color: mutedColor }}>{r.sku || '—'}</span>
                  <span className="col-span-3 font-bold truncate">{r.name}</span>
                  <span className="col-span-2 truncate" style={{ color: mutedColor }}>{r.warehouseName}</span>
                  <span className="col-span-1 font-extrabold tabular-nums" style={{ color: isLow ? 'var(--status-error)' : 'var(--status-online)' }}>
                    {isLow ? `${r.quantity} (≤ ${r.minStock})` : r.quantity}
                  </span>
                  <span className="col-span-1 font-bold tabular-nums">{money(r.salePrice)}</span>
                  <div className="col-span-1 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setMovementsModal(r)}
                      className="p-1.5 rounded-lg cursor-pointer btn-glass"
                      title={tr(english, 'حركة الصنف', 'Movements')}
                    >
                      <Clock className="w-4 h-4" style={{ color: 'var(--cyan)' }} />
                    </button>
                  </div>
                  <div className="col-span-1 flex justify-center">
                    <button
                      type="button"
                      onClick={() =>
                        setEditorModal({
                          mode: 'edit',
                          barcode: r.barcode,
                          sku: r.sku,
                          name: r.name,
                          purchasePrice: String(r.purchasePrice),
                          salePrice: String(r.salePrice),
                          minStock: String(r.minStock),
                          isWeighed: r.isWeighed,
                        })
                      }
                      className="p-1.5 rounded-lg cursor-pointer hover:bg-[var(--row-hover)]"
                      title={tr(english, 'تعديل المنتج', 'Edit product')}
                    >
                      <Pencil className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* StockReportDialog Modal */}
      {showStockReport && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setShowStockReport(false)}>
          <div className="w-full max-w-3xl rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">{tr(english, 'تقارير المخزن', 'Stock reports')}</h3>
              <button type="button" onClick={() => setShowStockReport(false)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs" style={{ color: mutedColor }}>
              {tr(english, 'مرتّبة من الأقل كمية إلى الأكثر، عشان تلاحظ بسرعة إيه اللي قرب يخلص.', 'Sorted from lowest quantity to highest.')}
            </p>
            <div className="rounded-xl border overflow-hidden glass-inset" style={{ borderColor: cardBorder }}>
              <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b" style={{ borderColor: cardBorder }}>
                <span className="col-span-3">{tr(english, 'الباركود', 'Barcode')}</span>
                <span className="col-span-4">{tr(english, 'المنتج', 'Product')}</span>
                <span className="col-span-3">{tr(english, 'المخزن', 'Warehouse')}</span>
                <span className="col-span-2 text-end">{tr(english, 'الكمية المتاحة', 'Available')}</span>
              </div>
              <div className="divide-y divide-slate-400/15 max-h-96 overflow-y-auto">
                {sortedForReport.map((r) => {
                  const low = r.quantity <= r.minStock;
                  return (
                    <div key={r.barcode} className="grid grid-cols-12 px-3 py-2 text-xs">
                      <span className="col-span-3 font-mono">{r.barcode}</span>
                      <span className="col-span-4 font-bold truncate">{r.name}</span>
                      <span className="col-span-3 truncate" style={{ color: mutedColor }}>{r.warehouseName}</span>
                      <span className="col-span-2 text-end font-bold tabular-nums" style={{ color: low ? 'var(--status-error)' : 'var(--status-online)' }}>
                        {low ? `${r.quantity} (≤ ${r.minStock})` : r.quantity}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setShowStockReport(false)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Item Movements Modal */}
      {movementsModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setMovementsModal(null)}>
          <div className="w-full max-w-3xl rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold">{tr(english, 'حركة الصنف', 'Item movements')} — {movementsModal.name}</h3>
                <div className="text-xs mt-0.5" style={{ color: mutedColor }}>
                  {tr(english, 'الباركود', 'Barcode')}: {movementsModal.barcode} • {tr(english, 'الرصيد الحالي', 'Current stock')}: {movementsModal.quantity}
                </div>
              </div>
              <button type="button" onClick={() => setMovementsModal(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="rounded-xl border overflow-hidden glass-inset" style={{ borderColor: cardBorder }}>
              <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b" style={{ borderColor: cardBorder }}>
                <span className="col-span-3">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
                <span className="col-span-2">{tr(english, 'النوع', 'Type')}</span>
                <span className="col-span-2">{tr(english, 'الكمية', 'Qty')}</span>
                <span className="col-span-2">{tr(english, 'المرجع', 'Ref')}</span>
                <span className="col-span-3">{tr(english, 'من / إلى', 'From / To')}</span>
              </div>
              <div className="divide-y divide-slate-400/15 max-h-80 overflow-y-auto">
                {(movesByBarcode.get(movementsModal.barcode) ?? []).length === 0 ? (
                  <div className="py-8 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد حركات مسجلة لهذا الصنف.', 'No movements recorded.')}</div>
                ) : (
                  (movesByBarcode.get(movementsModal.barcode) ?? []).map((m, i) => (
                    <div key={i} className="grid grid-cols-12 px-3 py-2 text-xs">
                      <span className="col-span-3 truncate" style={{ color: mutedColor }}>{m.dateText}</span>
                      <span className="col-span-2 font-semibold">{m.typeText}</span>
                      <span className="col-span-2 font-bold tabular-nums">{m.qtyText}</span>
                      <span className="col-span-2 font-mono truncate">{m.reference}</span>
                      <span className="col-span-3 truncate" style={{ color: mutedColor }}>{m.routeText}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setMovementsModal(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ProductEditor Modal (Add / Edit) */}
      {editorModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setEditorModal(null)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">
              {editorModal.mode === 'add' ? tr(english, 'إضافة منتج جديد', 'Add new product') : tr(english, 'تعديل المنتج', 'Edit product')}
            </h3>
            <div className="space-y-2.5 text-xs">
              <div>
                <div className="mb-1 font-semibold">{tr(english, 'الباركود', 'Barcode')}</div>
                <input
                  type="text"
                  disabled={editorModal.mode === 'edit'}
                  value={editorModal.barcode}
                  onChange={(e) => setEditorModal({ ...editorModal, barcode: e.target.value })}
                  className="w-full h-9 rounded-xl px-3 outline-none glass-input"
                />
              </div>
              <div>
                <div className="mb-1 font-semibold">SKU</div>
                <input
                  type="text"
                  value={editorModal.sku}
                  onChange={(e) => setEditorModal({ ...editorModal, sku: e.target.value })}
                  className="w-full h-9 rounded-xl px-3 outline-none glass-input"
                />
              </div>
              <div>
                <div className="mb-1 font-semibold">{tr(english, 'اسم المنتج', 'Product name')}</div>
                <input
                  type="text"
                  value={editorModal.name}
                  onChange={(e) => setEditorModal({ ...editorModal, name: e.target.value })}
                  className="w-full h-9 rounded-xl px-3 outline-none glass-input"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="mb-1 font-semibold">{tr(english, 'سعر الشراء', 'Cost')}</div>
                  <input
                    type="number"
                    value={editorModal.purchasePrice}
                    onChange={(e) => setEditorModal({ ...editorModal, purchasePrice: e.target.value })}
                    className="w-full h-9 rounded-xl px-2 text-center outline-none glass-input"
                  />
                </div>
                <div>
                  <div className="mb-1 font-semibold">{tr(english, 'سعر البيع', 'Sale price')}</div>
                  <input
                    type="number"
                    value={editorModal.salePrice}
                    onChange={(e) => setEditorModal({ ...editorModal, salePrice: e.target.value })}
                    className="w-full h-9 rounded-xl px-2 text-center outline-none glass-input"
                  />
                </div>
                <div>
                  <div className="mb-1 font-semibold">{tr(english, 'حد التنبيه', 'Min stock')}</div>
                  <input
                    type="number"
                    value={editorModal.minStock}
                    onChange={(e) => setEditorModal({ ...editorModal, minStock: e.target.value })}
                    className="w-full h-9 rounded-xl px-2 text-center outline-none glass-input"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editorModal.isWeighed}
                  onChange={(e) => setEditorModal({ ...editorModal, isWeighed: e.target.checked })}
                />
                <span className="font-semibold">{tr(english, 'يباع بالوزن (كجم)', 'Sold by weight (kg)')}</span>
              </label>
            </div>
            {editorModal.error && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{editorModal.error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditorModal(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إلغاء', 'Cancel')}
              </button>
              <button type="button" onClick={saveProduct} className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                {tr(english, 'حفظ', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 5. WINDOWS PURCHASES PAGE (PurchasesPage.xaml + PurchasesHistory.cs)
// =========================================================================
interface PurchaseDraftRow {
  barcode: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

interface PurchaseHistEntry {
  eventId: string;
  invoiceNo: string;
  date: string;
  user: string;
  items: Array<{ barcode: string; name: string; quantity: number; unitPrice: number }>;
  totalQty: number;
}

export const DesktopPurchasesPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [catalog, setCatalog] = useState<Array<{ barcode: string; sku: string; name: string; purchasePrice: number }>>([]);
  const [barcode, setBarcode] = useState('');
  const [qty, setQty] = useState('');
  const [rows, setRows] = useState<PurchaseDraftRow[]>([]);
  const [history, setHistory] = useState<PurchaseHistEntry[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [histModal, setHistModal] = useState<{ entry: PurchaseHistEntry; edited: Array<{ barcode: string; name: string; quantity: string; original: number }> } | null>(null);
  const [showAddProd, setShowAddProd] = useState(false);
  const [newProd, setNewProd] = useState({ barcode: '', name: '', purchasePrice: '', salePrice: '', minStock: '3', isWeighed: false, error: '' });

  const loadData = useCallback(async () => {
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || '';
      const [prodOps, purOps] = await Promise.all([
        fetchMobileOperationsCompat(client, real, branch, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, real, branch, 'Purchase', { limit: 500 }),
      ]);

      const cMap = new Map<string, { barcode: string; sku: string; name: string; purchasePrice: number }>();
      for (const ev of prodOps.events) {
        const bc = getStr(ev.payload, 'Barcode', 'barcode');
        if (!bc) continue;
        cMap.set(bc, {
          barcode: bc,
          sku: getStr(ev.payload, 'Sku', 'sku'),
          name: getStr(ev.payload, 'Name', 'name') || bc,
          purchasePrice: getNum(ev.payload, 'PurchasePrice', 'purchasePrice', 'CostPrice', 'costPrice'),
        });
      }
      setCatalog(Array.from(cMap.values()));

      const hList: PurchaseHistEntry[] = [];
      for (const ev of purOps.events) {
        const pur = (ev.payload.Purchase ?? ev.payload.purchase ?? ev.payload) as Record<string, unknown>;
        const items = extractItems(ev.payload);
        hList.push({
          eventId: ev.eventId,
          invoiceNo: getStr(pur, 'InvoiceNo', 'invoiceNo') || `P-${ev.eventId.slice(0, 6)}`,
          date: formatDateTime12(ev.createdAt, english),
          user: getStr(ev.payload, 'UserName', 'userName') || session.displayName || session.username,
          items: items.map((it) => ({ barcode: it.barcode, name: it.name, quantity: it.quantity, unitPrice: it.unitPrice })),
          totalQty: items.reduce((a, b) => a + b.quantity, 0),
        });
      }
      setHistory(hList);
    } catch {
      // ignore
    }
  }, [client, english, selectedBranch, session.displayName, session.username]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const addRow = () => {
    const clean = (v: string) =>
      v
        .trim()
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[٫،,]/g, '.');
    const code = clean(barcode);
    const q = parseFloat(clean(qty));
    if (!code || !Number.isFinite(q) || q <= 0) {
      setMsg(tr(english, 'أدخل الباركود والكمية.', 'Enter barcode and quantity.'));
      return;
    }
    const lower = code.toLowerCase();
    const p = catalog.find((x) => x.barcode.toLowerCase() === lower || x.sku.toLowerCase() === lower || x.name.toLowerCase() === lower);
    if (!p) {
      setMsg(tr(english, 'المنتج غير موجود. استخدم إضافة منتج جديد أولاً.', 'Product not found. Use Add new product first.'));
      return;
    }
    setMsg(null);
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.barcode === p.barcode);
      if (idx >= 0) return prev.map((r, i) => (i === idx ? { ...r, quantity: r.quantity + q } : r));
      return [...prev, { barcode: p.barcode, name: p.name, quantity: q, unitPrice: p.purchasePrice }];
    });
    setBarcode('');
    setQty('');
  };

  const saveInvoice = async () => {
    if (rows.length === 0) {
      setMsg(tr(english, 'أضف منتجات إلى الفاتورة أولاً.', 'Add items to invoice first.'));
      return;
    }
    if (!selectedBranch) {
      setMsg(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    const total = rows.reduce((a, r) => a + r.quantity * r.unitPrice, 0);
    // استخدمنا سابقًا آخر 6 أرقام فقط من Date.now() (تتكرر كل ~16.7 دقيقة)، فلو جهازين/فرعين
    // أنشآ فاتورة استلام بضاعة في نفس النافذة الزمنية يتولّد نفس رقم الفاتورة. مراجعة خارجية
    // لاحظت ده (نفس مشكلة رقم فاتورة البيع المُصلَحة بنفس الأسلوب)، وهنا الأثر أخطر شوية: جهاز
    // الاستقبال بيطابق صف Purchase محليًا بـ(BranchId, InvoiceNo) فلو حصل تصادم هيدمج فاتورتين
    // مختلفتين تمامًا تحت رقم واحد في عرض سجل المشتريات (مش فقدان كمية مخزون، لأن حركة المخزون
    // نفسها بتتطابق بمرجع مشتق من EventId لكل صنف، مش برقم الفاتورة).
    const invNo = `P-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: selectedBranch || '',
        entityType: 'Purchase',
        operation: 'Create',
        payload: {
          Purchase: { InvoiceNo: invNo, Total: total, CreatedAt: new Date().toISOString() },
          UserName: session.displayName || session.username,
          Items: rows.map((r) => ({
            Barcode: r.barcode,
            Name: r.name,
            Quantity: r.quantity,
            UnitPrice: r.unitPrice,
            Total: r.quantity * r.unitPrice,
          })),
        },
      });
      setRows([]);
      setMsg(tr(english, 'تم حفظ الفاتورة وتحديث كميات المخزن.', 'Invoice saved and inventory updated.'));
      await loadData();
    } catch (err) {
      setMsg(trErrMessage(english, err, 'تعذر حفظ الفاتورة.', 'Failed to save purchase.'));
    }
  };

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'استلام فاتورة', 'Receive invoice')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'استلام المنتجات من الشركة أو التاجر وتحديث كميات المخزن.', 'Receive products from suppliers and update warehouse stock.')}
        </p>
      </div>

      {/* Exact PurchasesPage.xaml Top Toolbar */}
      <div className="rounded-2xl border p-3 flex flex-wrap items-center justify-between gap-2 glass-card" style={{ borderColor: cardBorder }}>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addRow()}
            placeholder={tr(english, 'الباركود', 'Barcode')}
            className="w-56 h-10 rounded-xl px-3 text-xs outline-none glass-input"
          />
          <input
            type="number"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addRow()}
            placeholder={tr(english, 'الكمية', 'Quantity')}
            className="w-32 h-10 rounded-xl px-3 text-xs outline-none glass-input"
          />
          <button
            type="button"
            onClick={addRow}
            className="px-4 h-10 rounded-xl text-xs font-bold cursor-pointer win-btn-slate"
          >
            {tr(english, 'إضافة سطر', 'Add line')}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button type="button" onClick={saveInvoice} className="px-4 h-10 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
            {tr(english, 'حفظ الفاتورة', 'Save invoice')}
          </button>
          <button
            type="button"
            onClick={() => setShowAddProd(true)}
            className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
          >
            <Plus className="w-4 h-4" />
            <span>{tr(english, 'إضافة منتج جديد', 'Add new product')}</span>
          </button>
        </div>
      </div>

      {msg && <div className="text-xs font-bold" style={{ color: 'var(--cyan)' }}>{msg}</div>}

      {/* Editable Current Purchase Items Grid */}
      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-3">{tr(english, 'الباركود', 'Barcode')}</span>
          <span className="col-span-4">{tr(english, 'المنتج', 'Product')}</span>
          <span className="col-span-2 text-center">{tr(english, 'الكمية', 'Quantity')}</span>
          <span className="col-span-2 text-center">{tr(english, 'سعر الشراء للوحدة', 'Unit cost')}</span>
          <span className="col-span-1 text-end" />
        </div>
        <div className="divide-y divide-slate-400/15 min-h-[160px] max-h-64 overflow-y-auto">
          {rows.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: mutedColor }}>
              {tr(english, 'اكتب الباركود والكمية ثم اضغط Enter أو إضافة سطر', 'Enter barcode and quantity then press Enter')}
            </div>
          ) : (
            rows.map((r) => (
              <div key={r.barcode} className="grid grid-cols-12 px-4 py-2 text-xs items-center">
                <span className="col-span-3 font-mono">{r.barcode}</span>
                <span className="col-span-4 font-bold truncate">{r.name}</span>
                <span className="col-span-2 text-center font-bold tabular-nums">{r.quantity}</span>
                <div className="col-span-2 text-center">
                  <input
                    type="number"
                    step="any"
                    value={r.unitPrice}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      setRows((prev) => prev.map((x) => (x.barcode === r.barcode ? { ...x, unitPrice: val } : x)));
                    }}
                    className="w-24 h-8 rounded-lg px-2 text-center font-bold outline-none glass-input"
                  />
                </div>
                <div className="col-span-1 text-end">
                  <button
                    type="button"
                    onClick={() => setRows((prev) => prev.filter((x) => x.barcode !== r.barcode))}
                    className="cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--status-error)' }}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Purchase History Table matching PurchasesHistory.cs */}
      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <h2 className="text-base font-bold">{tr(english, 'سجل فواتير المشتريات', 'Purchase invoices log')}</h2>
        <div className="rounded-xl border overflow-hidden glass-inset" style={{ borderColor: cardBorder }}>
          <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b" style={{ borderColor: cardBorder }}>
            <span className="col-span-3">{tr(english, 'رقم الفاتورة', 'Invoice no.')}</span>
            <span className="col-span-3">{tr(english, 'التاريخ', 'Date')}</span>
            <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
            <span className="col-span-1 text-center">{tr(english, 'الأصناف', 'Items')}</span>
            <span className="col-span-1 text-center">{tr(english, 'الكمية', 'Qty')}</span>
            <span className="col-span-2 text-end" />
          </div>
          <div className="divide-y divide-slate-400/15 max-h-60 overflow-y-auto">
            {history.map((h) => (
              <div key={h.eventId} className="grid grid-cols-12 px-3 py-2 text-xs items-center">
                <span className="col-span-3 font-mono font-semibold truncate">{h.invoiceNo}</span>
                <span className="col-span-3 truncate" style={{ color: mutedColor }}>{h.date}</span>
                <span className="col-span-2 truncate">{h.user}</span>
                <span className="col-span-1 text-center tabular-nums">{h.items.length}</span>
                <span className="col-span-1 text-center font-bold tabular-nums">{h.totalQty}</span>
                <div className="col-span-2 text-end">
                  <button
                    type="button"
                    onClick={() =>
                      setHistModal({
                        entry: h,
                        edited: h.items.map((it) => ({
                          barcode: it.barcode,
                          name: it.name,
                          quantity: String(it.quantity),
                          original: it.quantity,
                        })),
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer btn-glass"
                  >
                    <Eye className="w-3.5 h-3.5" style={{ color: 'var(--cyan)' }} />
                    <span>{tr(english, 'عرض / تعديل', 'View / Edit')}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Purchase History Edit/View Modal */}
      {histModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setHistModal(null)}>
          <div className="w-full max-w-xl rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">{tr(english, 'فاتورة مشتريات', 'Purchase invoice')} — {histModal.entry.invoiceNo}</h3>
            <div className="text-xs" style={{ color: mutedColor }}>{histModal.entry.date}</div>
            <div className="rounded-xl border overflow-hidden glass-inset" style={{ borderColor: cardBorder }}>
              <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b" style={{ borderColor: cardBorder }}>
                <span className="col-span-4">{tr(english, 'الباركود', 'Barcode')}</span>
                <span className="col-span-5">{tr(english, 'المنتج', 'Product')}</span>
                <span className="col-span-3 text-end">{tr(english, 'الكمية', 'Quantity')}</span>
              </div>
              <div className="divide-y divide-slate-400/15 max-h-60 overflow-y-auto">
                {histModal.edited.map((l, idx) => (
                  <div key={l.barcode} className="grid grid-cols-12 px-3 py-2 text-xs items-center">
                    <span className="col-span-4 font-mono">{l.barcode}</span>
                    <span className="col-span-5 font-semibold truncate">{l.name}</span>
                    <div className="col-span-3 text-end">
                      <input
                        type="number"
                        value={l.quantity}
                        onChange={(e) =>
                          setHistModal({
                            ...histModal,
                            edited: histModal.edited.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)),
                          })
                        }
                        className="w-24 h-8 rounded-lg px-2 text-center font-bold outline-none glass-input"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setHistModal(null)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'إغلاق', 'Close')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!selectedBranch) {
                    setMsg(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
                    return;
                  }
                  for (const l of histModal.edited) {
                    const nextQ = parseFloat(l.quantity) || 0;
                    const delta = nextQ - l.original;
                    if (delta !== 0) {
                      await client.createMobileOperation({
                        requestId: crypto.randomUUID(),
                        branchCode: selectedBranch || '',
                        entityType: 'StockAdjustment',
                        operation: 'Adjust',
                        payload: { Barcode: l.barcode, Delta: delta, Reason: `PurchaseEdit ${histModal.entry.invoiceNo}` },
                      });
                    }
                  }
                  setHistModal(null);
                  setMsg(tr(english, 'تم تعديل الفاتورة وتحديث رصيد المخزن.', 'Invoice updated and stock adjusted.'));
                  await loadData();
                }}
                className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'حفظ التعديل', 'Save changes')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Add Product modal from PurchasesPage */}
      {showAddProd && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setShowAddProd(false)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 55%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">{tr(english, 'إضافة منتج جديد', 'Add new product')}</h3>
            <div className="space-y-2 text-xs">
              <input type="text" placeholder={tr(english, 'الباركود', 'Barcode')} value={newProd.barcode} onChange={(e) => setNewProd({ ...newProd, barcode: e.target.value, error: '' })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
              <input type="text" placeholder={tr(english, 'اسم المنتج', 'Name')} value={newProd.name} onChange={(e) => setNewProd({ ...newProd, name: e.target.value, error: '' })} className="w-full h-9 rounded-xl px-3 outline-none glass-input" />
              <div className="grid grid-cols-2 gap-2">
                <input type="number" placeholder={tr(english, 'سعر الشراء', 'Purchase price')} value={newProd.purchasePrice} onChange={(e) => setNewProd({ ...newProd, purchasePrice: e.target.value })} className="h-9 rounded-xl px-3 outline-none glass-input" />
                <input type="number" placeholder={tr(english, 'سعر البيع', 'Sale price')} value={newProd.salePrice} onChange={(e) => setNewProd({ ...newProd, salePrice: e.target.value })} className="h-9 rounded-xl px-3 outline-none glass-input" />
              </div>
              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newProd.isWeighed}
                  onChange={(e) => setNewProd({ ...newProd, isWeighed: e.target.checked })}
                />
                <span className="font-semibold">{tr(english, 'يباع بالوزن (كجم)', 'Sold by weight (kg)')}</span>
              </label>
              {newProd.error && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{newProd.error}</div>}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddProd(false)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">{tr(english, 'إلغاء', 'Cancel')}</button>
              <button
                type="button"
                onClick={async () => {
                  const bc = newProd.barcode.trim();
                  const nm = newProd.name.trim();
                  if (!bc || !nm) {
                    setNewProd((prev) => ({ ...prev, error: tr(english, 'الباركود واسم المنتج إجباريان.', 'Barcode and name are required.') }));
                    return;
                  }
                  if (catalog.some((c) => c.barcode.toLowerCase() === bc.toLowerCase())) {
                    setNewProd((prev) => ({ ...prev, error: tr(english, 'هذا الباركود مستخدم بالفعل.', 'Barcode already exists.') }));
                    return;
                  }
                  if (!selectedBranch) {
                    setNewProd((prev) => ({ ...prev, error: tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.') }));
                    return;
                  }
                  await client.createMobileOperation({
                    requestId: crypto.randomUUID(),
                    branchCode: selectedBranch || '',
                    entityType: 'Product',
                    operation: 'Upsert',
                    payload: {
                      Barcode: bc,
                      Name: nm,
                      PurchasePrice: parseFloat(newProd.purchasePrice) || 0,
                      SalePrice: parseFloat(newProd.salePrice) || 0,
                      MinStock: parseFloat(newProd.minStock) || 3,
                      IsWeighed: newProd.isWeighed,
                    },
                  });
                  setShowAddProd(false);
                  setNewProd({ barcode: '', name: '', purchasePrice: '', salePrice: '', minStock: '3', isWeighed: false, error: '' });
                  setMsg(tr(english, 'تمت إضافة المنتج بنجاح.', 'Product added.'));
                  await loadData();
                }}
                className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'حفظ', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 6. WINDOWS TRANSFERS PAGE (TransfersPage.xaml & .cs exact parity)
// =========================================================================
export const DesktopTransfersPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [fromCode, setFromCode] = useState(selectedBranch || '');
  const [toCode, setToCode] = useState('');
  const [barcode, setBarcode] = useState('');
  const [qty, setQty] = useState('');
  const [catalog, setCatalog] = useState<Array<{ barcode: string; sku: string; name: string }>>([]);
  const [transfers, setTransfers] = useState<Array<{ id: string; date: string; name: string; qty: number; from: string; to: string; status: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      setBranches(real);
      const defFrom = fromCode || real[0]?.code || '';
      if (!fromCode) setFromCode(defFrom);
      if (!toCode) setToCode((real.find((b) => b.code !== defFrom) ?? real[0])?.code || '');

      const [ops, prodOps] = await Promise.all([
        fetchMobileOperationsCompat(client, real, defFrom, 'Transfer', { limit: 300 }),
        fetchMobileOperationsCompat(client, real, defFrom, 'Product', { limit: 1000 }),
      ]);
      const pMap = new Map<string, { barcode: string; sku: string; name: string }>();
      for (const ev of prodOps.events) {
        const bc = getStr(ev.payload, 'Barcode', 'barcode');
        if (!bc) continue;
        pMap.set(bc, {
          barcode: bc,
          sku: getStr(ev.payload, 'Sku', 'sku'),
          name: getStr(ev.payload, 'Name', 'name') || bc,
        });
      }
      setCatalog(Array.from(pMap.values()));

      setTransfers(
        ops.events.map((ev) => {
          const items = extractItems(ev.payload);
          const f = getStr(ev.payload, 'FromBranchCode', 'fromBranchCode');
          const t = getStr(ev.payload, 'ToBranchCode', 'toBranchCode');
          return {
            id: ev.eventId,
            date: formatDateTime12(ev.createdAt, english),
            name: items[0]?.name || getStr(ev.payload, 'Name', 'name') || getStr(ev.payload, 'Barcode', 'barcode') || '—',
            qty: items[0]?.quantity || getNum(ev.payload, 'Quantity', 'quantity'),
            from: f || '—',
            to: t || '—',
            status: tr(english, 'تم التحويل', 'Transferred'),
          };
        })
      );
    } catch {
      // ignore
    }
  }, [client, english, fromCode, toCode]);

  useEffect(() => {
    load();
  }, [load]);

  const execute = async () => {
    if (!fromCode || !toCode || fromCode === toCode) {
      setMsg(tr(english, 'اختر مخزنين مختلفين.', 'Select two different warehouses.'));
      return;
    }
    const cleanQty = qty
      .trim()
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[٫،,]/g, '.');
    const q = parseFloat(cleanQty);
    const key = barcode.trim();
    if (!Number.isFinite(q) || q <= 0 || !key) {
      setMsg(tr(english, 'أدخل الباركود وكمية صحيحة.', 'Enter valid barcode and quantity.'));
      return;
    }
    const lower = key.toLowerCase();
    const matched = catalog.find(
      (c) => c.barcode.toLowerCase() === lower || c.sku.toLowerCase() === lower || c.name.toLowerCase() === lower
    );
    if (!matched) {
      setMsg(tr(english, 'المنتج غير موجود. تأكد من الباركود أو اسم المنتج.', 'Product not found.'));
      return;
    }
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: fromCode,
        entityType: 'Transfer',
        operation: 'Create',
        payload: {
          FromBranchCode: fromCode,
          ToBranchCode: toCode,
          Barcode: matched.barcode,
          Name: matched.name,
          Quantity: q,
          Items: [{ Barcode: matched.barcode, Name: matched.name, Quantity: q, UnitPrice: 0, Total: 0 }],
        },
      });
      setBarcode('');
      setQty('');
      setMsg(tr(english, 'تم التحويل بنجاح.', 'Transfer completed.'));
      await load();
    } catch (err) {
      setMsg(trErrMessage(english, err, 'تعذر التحويل.', 'Transfer failed.'));
    }
  };

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'تحويلات المخزون', 'Inventory transfers')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'نقل كمية من مخزن إلى مخزن آخر مع تسجيل الحركة', 'Move quantities between warehouses with tracking')}
        </p>
      </div>

      <div className="rounded-2xl border p-4 flex flex-wrap items-center gap-2 glass-card" style={{ borderColor: cardBorder }}>
        <select value={fromCode} onChange={(e) => setFromCode(e.target.value)} className="w-48 h-10 rounded-xl px-3 text-xs font-semibold outline-none glass-input">
          {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
        </select>
        <select value={toCode} onChange={(e) => setToCode(e.target.value)} className="w-48 h-10 rounded-xl px-3 text-xs font-semibold outline-none glass-input">
          {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
        </select>
        <input type="text" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder={tr(english, 'باركود / اسم المنتج', 'Barcode / Product')} className="w-52 h-10 rounded-xl px-3 text-xs outline-none glass-input" />
        <input type="number" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={tr(english, 'الكمية', 'Qty')} className="w-28 h-10 rounded-xl px-3 text-xs outline-none glass-input" />
        <button type="button" onClick={execute} className="px-5 h-10 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
          {tr(english, 'تنفيذ التحويل', 'Execute transfer')}
        </button>
      </div>

      {msg && <div className="text-xs font-bold" style={{ color: 'var(--cyan)' }}>{msg}</div>}

      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-3">{tr(english, 'التاريخ', 'Date')}</span>
          <span className="col-span-3">{tr(english, 'الصنف', 'Product')}</span>
          <span className="col-span-1 text-center">{tr(english, 'الكمية', 'Qty')}</span>
          <span className="col-span-2">{tr(english, 'من', 'From')}</span>
          <span className="col-span-2">{tr(english, 'إلى', 'To')}</span>
          <span className="col-span-1 text-end">{tr(english, 'الحالة', 'Status')}</span>
        </div>
        <div className="divide-y divide-slate-400/15 max-h-96 overflow-y-auto">
          {transfers.map((t) => (
            <div key={t.id} className="grid grid-cols-12 px-4 py-2 text-xs">
              <span className="col-span-3 truncate" style={{ color: mutedColor }}>{t.date}</span>
              <span className="col-span-3 font-bold truncate">{t.name}</span>
              <span className="col-span-1 text-center font-bold tabular-nums">{t.qty}</span>
              <span className="col-span-2 truncate">{t.from}</span>
              <span className="col-span-2 truncate">{t.to}</span>
              <span className="col-span-1 text-end font-semibold" style={{ color: 'var(--status-online)' }}>{t.status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

// =========================================================================
// 7 & 8. SHOP PURCHASE & TRADER PAYMENT (enforcing Open Shift check + Shift Reset)
// =========================================================================
function findActiveOpenShiftStart(
  events: MobileEvent[],
  latestShiftStatus?: string,
  latestShiftStartedAt?: string,
  targetUser?: string | string[]
): number | null {
  const userTargets = new Set(
    (Array.isArray(targetUser) ? targetUser : [targetUser])
      .map((v) => (v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const shiftEvs = events
    .filter((ev) => ev.entityType === 'Shift')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  for (const ev of shiftEvs) {
    const p = ev.payload as Record<string, unknown>;
    const sh = (p.Shift ?? p.shift ?? p) as Record<string, unknown>;
    const evUser = (ev.userName || getStr(p, 'UserName', 'userName') || getStr(sh, 'UserName', 'userName')).trim().toLowerCase();
    if (userTargets.size && !userTargets.has(evUser)) continue;
    const action = getStr(sh, 'Action', 'action', 'Status', 'status', 'State', 'state').trim().toLowerCase();
    const isClosed = action.includes('close') || action.includes('end') || action.includes('closed') || Boolean(getStr(sh, 'EndedAt', 'endedAt', 'ClosedAt', 'closedAt'));
    if (isClosed || ev.operation.toLowerCase() === 'close') return null;
    if (action.includes('open') || action.includes('start') || ev.operation.toLowerCase() === 'start') {
      const t = new Date(getStr(sh, 'StartedAt', 'startedAt') || ev.createdAt).getTime();
      return Number.isFinite(t) ? t : Date.now();
    }
  }

  if (latestShiftStatus === 'Open' && latestShiftStartedAt) {
    const t = new Date(latestShiftStartedAt).getTime();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export const DesktopShopPurchasePanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [rows, setRows] = useState<Array<{ id: string; desc: string; amount: number; user: string; time: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const isOwner = isOwnerOrAdmin(session.role);

  const load = useCallback(async () => {
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || '';
      const [ops, summary] = await Promise.all([
        fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 600 }),
        client.mobileSummary(branch).catch(() => null),
      ]);

      const meUser = (session.username || '').trim().toLowerCase();
      const meDisplay = (session.displayName || '').trim().toLowerCase();
      const openStart = findActiveOpenShiftStart(
        ops.events,
        (isOwner ? summary?.latestShift : summary?.userLatestShift)?.status,
        (isOwner ? summary?.latestShift : summary?.userLatestShift)?.startedAt,
        isOwner ? undefined : [session.username, session.displayName]
      );

      const mapped = ops.events
        .filter((ev) => ev.entityType === 'Expense' || ev.entityType === 'ShopPurchase')
        .filter((ev) => {
          const evMs = new Date(ev.createdAt).getTime();
          if (!isOwner) {
            if (openStart === null) return false;
            if (Number.isFinite(evMs) && evMs < openStart) return false;
          }

          const ex = (ev.payload.Expense ?? ev.payload.expense ?? ev.payload) as Record<string, unknown>;
          const evUser = (
            getStr(ev.payload, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
            getStr(ex, 'UserName', 'userName')
          ).trim().toLowerCase();
          if (!isOwner && evUser && evUser !== meUser && evUser !== meDisplay) return false;
          const desc = getStr(ex, 'Description', 'description', 'Notes', 'notes');
          return ev.entityType === 'ShopPurchase' || desc.startsWith('شراء منتج للمحل:');
        })
        .map((ev) => {
          const ex = (ev.payload.Expense ?? ev.payload.expense ?? ev.payload) as Record<string, unknown>;
          return {
            id: ev.eventId,
            desc: getStr(ex, 'Description', 'description', 'Notes', 'notes'),
            amount: getNum(ex, 'Amount', 'amount', 'Total', 'total'),
            user:
              getStr(ev.payload, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
              session.displayName ||
              session.username,
            time: formatDateTime12(ev.createdAt, english),
          };
        });

      setRows(mapped);
    } catch {
      // ignore
    }
  }, [client, english, isOwner, selectedBranch, session.displayName, session.username]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    const branch = selectedBranch || '';
    if (!branch) {
      setMsg(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    const summary = await client.mobileSummary(branch).catch(() => null);
    const activeShift = summary?.userLatestShift;
    if (!isOwner && activeShift?.status !== 'Open') {
      setMsg(tr(english, 'ابدأ شفت جديد أولاً.', 'Start a new shift first.'));
      return;
    }
    const val = parseFloat(amount);
    if (!Number.isFinite(val) || val <= 0 || !description.trim()) {
      setMsg(tr(english, 'أدخل وصف الشراء والمبلغ بشكل صحيح.', 'Enter a valid description and amount.'));
      return;
    }
    const nowIso = new Date().toISOString();
    const desc = `شراء منتج للمحل: ${description.trim()}`;
    await client.createMobileOperation({
      requestId: crypto.randomUUID(),
      branchCode: branch,
      entityType: 'ShopPurchase',
      operation: 'Create',
      payload: {
        ProductName: description.trim(),
        Description: desc,
        Quantity: 1,
        Price: val,
        Total: val,
        Amount: val,
        UserName: session.username,
        DisplayName: session.displayName,
        CreatedAt: nowIso,
      },
    });
    setDescription('');
    setAmount('');
    setMsg(tr(english, 'تم تسجيل شراء المنتج للمحل.', 'Shop purchase recorded.'));
    await load();
  };

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'شراء منتج للمحل', 'Shop purchase')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(
            english,
            'مصروف دفعه الكاشير لشراء منتج أو احتياج خارجي للمحل. تظهر عمليات الشفت الحالي فقط وتنتقل لسجل المصروفات بعد تقفيل الشفت.',
            'Cashier expense for shop needs. Current shift transactions only; archived in Expenses Log on shift close.'
          )}
        </p>
      </div>

      <div className="rounded-2xl border p-4 space-y-3 glass-card" style={{ borderColor: cardBorder }}>
        <h2 className="text-base font-bold">{tr(english, 'بيانات المصروف', 'Expense details')}</h2>
        <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr(english, 'وصف الشراء', 'Purchase description')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={tr(english, 'المبلغ', 'Amount')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <button type="button" onClick={save} className="px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
          {tr(english, 'حفظ عملية شراء المنتج للمحل', 'Save shop purchase')}
        </button>
        {msg && (
          <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-bold glass-inset" style={{ color: 'var(--gold)' }}>
            <span>{msg}</span>
            <button type="button" onClick={() => setMsg(null)} className="w-6 h-6 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
          </div>
        )}
      </div>

      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-5">{tr(english, 'الوصف', 'Description')}</span>
          <span className="col-span-2 text-center">{tr(english, 'المبلغ', 'Amount')}</span>
          <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
          <span className="col-span-3 text-end">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
        </div>
        <div className="divide-y divide-slate-400/15 max-h-80 overflow-y-auto">
          {rows.map((r) => (
            <div key={r.id} className="grid grid-cols-12 px-4 py-2 text-xs">
              <span className="col-span-5 font-semibold truncate">{r.desc}</span>
              <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.amount)}</span>
              <span className="col-span-2 truncate" style={{ color: mutedColor }}>{r.user}</span>
              <span className="col-span-3 text-end" style={{ color: mutedColor }}>{r.time}</span>
            </div>
          ))}
          {rows.length === 0 && (
            <div className="py-8 text-center text-xs" style={{ color: mutedColor }}>
              {tr(english, 'لا توجد عمليات شراء في الشفت الحالي.', 'No shop purchases in current shift.')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const DesktopTraderPaymentPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [traderName, setTraderName] = useState('');
  const [company, setCompany] = useState('');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [rows, setRows] = useState<Array<{ id: string; desc: string; amount: number; user: string; time: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const isOwner = isOwnerOrAdmin(session.role);

  const load = useCallback(async () => {
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || '';
      const [ops, summary] = await Promise.all([
        fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 600 }),
        client.mobileSummary(branch).catch(() => null),
      ]);

      const meUser = (session.username || '').trim().toLowerCase();
      const meDisplay = (session.displayName || '').trim().toLowerCase();
      const openStart = findActiveOpenShiftStart(
        ops.events,
        (isOwner ? summary?.latestShift : summary?.userLatestShift)?.status,
        (isOwner ? summary?.latestShift : summary?.userLatestShift)?.startedAt,
        isOwner ? undefined : [session.username, session.displayName]
      );

      const mapped = ops.events
        .filter((ev) => ev.entityType === 'Expense' || ev.entityType === 'TraderPayment')
        .filter((ev) => {
          const evMs = new Date(ev.createdAt).getTime();
          if (!isOwner) {
            if (openStart === null) return false;
            if (Number.isFinite(evMs) && evMs < openStart) return false;
          }

          const ex = (ev.payload.Expense ?? ev.payload.expense ?? ev.payload) as Record<string, unknown>;
          const evUser = (
            getStr(ev.payload, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
            getStr(ex, 'UserName', 'userName')
          ).trim().toLowerCase();
          if (!isOwner && evUser && evUser !== meUser && evUser !== meDisplay) return false;
          const desc = getStr(ex, 'Description', 'description');
          return ev.entityType === 'TraderPayment' || desc.startsWith('دفع فاتورة لتاجر:');
        })
        .map((ev) => {
          const ex = (ev.payload.Expense ?? ev.payload.expense ?? ev.payload) as Record<string, unknown>;
          const rawDesc = getStr(ex, 'Description', 'description') || `${getStr(ex, 'TraderName', 'traderName')} ${getStr(ex, 'Notes', 'notes')}`.trim();
          return {
            id: ev.eventId,
            desc: rawDesc,
            amount: getNum(ex, 'Amount', 'amount', 'Total', 'total'),
            user:
              getStr(ev.payload, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
              session.displayName ||
              session.username,
            time: formatDateTime12(ev.createdAt, english),
          };
        });

      setRows(mapped);
    } catch {
      // ignore
    }
  }, [client, english, isOwner, selectedBranch, session.displayName, session.username]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    const branch = selectedBranch || '';
    if (!branch) {
      setMsg(tr(english, 'لا يوجد فرع مسجل بعد. اطلب من حساب الإدارة (جولد) إضافة فرع أولاً.', 'No branch is registered yet. Ask the gold admin account to add a branch first.'));
      return;
    }
    const summary = await client.mobileSummary(branch).catch(() => null);
    const activeShift = summary?.userLatestShift;
    if (!isOwner && activeShift?.status !== 'Open') {
      setMsg(tr(english, 'ابدأ شفت جديد أولاً.', 'Start a new shift first.'));
      return;
    }
    if (!traderName.trim()) {
      setMsg(tr(english, 'اسم التاجر إجباري.', 'Trader name is required.'));
      return;
    }
    const val = parseFloat(amount);
    if (!Number.isFinite(val) || val <= 0) {
      setMsg(tr(english, 'أدخل مبلغاً صحيحاً.', 'Enter a valid amount.'));
      return;
    }
    const desc = `دفع فاتورة لتاجر: ${traderName.trim()}${company.trim() ? ` | ${company.trim()}` : ''}${phone.trim() ? ` | ${phone.trim()}` : ''}`;
    await client.createMobileOperation({
      requestId: crypto.randomUUID(),
      branchCode: branch,
      entityType: 'TraderPayment',
      operation: 'Create',
      payload: {
        TraderName: traderName.trim(),
        CompanyName: company.trim(),
        Phone: phone.trim(),
        Description: desc,
        Amount: val,
        UserName: session.username,
        DisplayName: session.displayName,
        CreatedAt: new Date().toISOString(),
      },
    });
    setTraderName('');
    setCompany('');
    setPhone('');
    setAmount('');
    setMsg(tr(english, 'تم تسجيل دفعة التاجر.', 'Trader payment recorded.'));
    await load();
  };

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'دفع فاتورة لتاجر', 'Trader payment')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(
            english,
            'تسجيل بيانات التاجر والمبلغ الذي دفعه الكاشير. تظهر عمليات الشفت الحالي فقط وتنتقل لسجل المصروفات بعد تقفيل الشفت.',
            'Record trader info and cash paid. Current shift entries only; archived in Expenses Log on shift close.'
          )}
        </p>
      </div>

      <div className="rounded-2xl border p-4 space-y-2.5 glass-card" style={{ borderColor: cardBorder }}>
        <h2 className="text-base font-bold">{tr(english, 'بيانات التاجر', 'Trader details')}</h2>
        <input type="text" value={traderName} onChange={(e) => setTraderName(e.target.value)} placeholder={tr(english, 'اسم التاجر (إجباري)', 'Trader name (required)')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <input type="text" value={company} onChange={(e) => setCompany(e.target.value)} placeholder={tr(english, 'اسم الشركة (اختياري)', 'Company name (optional)')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={tr(english, 'رقم الهاتف (اختياري)', 'Phone number (optional)')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={tr(english, 'المبلغ', 'Amount')} className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input" />
        <button type="button" onClick={save} className="px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
          {tr(english, 'حفظ دفعة التاجر', 'Save trader payment')}
        </button>
        {msg && (
          <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-bold glass-inset" style={{ color: 'var(--gold)' }}>
            <span>{msg}</span>
            <button type="button" onClick={() => setMsg(null)} className="w-6 h-6 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
          </div>
        )}
      </div>

      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-5">{tr(english, 'تفاصيل العملية', 'Details')}</span>
          <span className="col-span-2 text-center">{tr(english, 'المبلغ', 'Amount')}</span>
          <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
          <span className="col-span-3 text-end">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
        </div>
        <div className="divide-y divide-slate-400/15 max-h-80 overflow-y-auto">
          {rows.map((r) => (
            <div key={r.id} className="grid grid-cols-12 px-4 py-2 text-xs">
              <span className="col-span-5 font-semibold truncate">{r.desc}</span>
              <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.amount)}</span>
              <span className="col-span-2 truncate" style={{ color: mutedColor }}>{r.user}</span>
              <span className="col-span-3 text-end" style={{ color: mutedColor }}>{r.time}</span>
            </div>
          ))}
          {rows.length === 0 && (
            <div className="py-8 text-center text-xs" style={{ color: mutedColor }}>
              {tr(english, 'لا توجد دفعات تجار في الشفت الحالي.', 'No trader payments in current shift.')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// =========================================================================
// 9. WINDOWS EXPENSES LOG PAGE (سجل المصروفات — Owner Full Historical Audit)
// =========================================================================
interface ExpenseLogRow {
  id: string;
  kind: 'shop' | 'trader' | 'general';
  desc: string;
  amount: number;
  user: string;
  branchCode: string;
  createdAt: string;
  timeLabel: string;
}

export const DesktopExpensesLogPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [items, setItems] = useState<ExpenseLogRow[]>([]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>(selectedBranch || 'ALL');
  const [typeFilter, setTypeFilter] = useState<'all' | 'shop' | 'trader' | 'general'>('all');
  const [userFilter, setUserFilter] = useState<string>('ALL');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [fromTime, setFromTime] = useState<string>('');
  const [toTime, setToTime] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const isOwner = isOwnerOrAdmin(session.role);

  useEffect(() => {
    if (selectedBranch) setBranchFilter(selectedBranch);
  }, [selectedBranch]);

  const load = useCallback(async () => {
    if (!isOwner) return;
    setLoading(true);
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      setBranches(real);
      const targetBranches = branchFilter === 'ALL' ? real.map((b) => b.code) : [branchFilter];

      const batches = await Promise.all(
        targetBranches.map((bc) =>
          fetchMobileOperationsCompat(client, real, bc, undefined, { limit: 1000 })
            .then((res) => res.events.map((ev) => ({ ev, bc })))
            .catch(() => [] as Array<{ ev: MobileEvent; bc: string }>)
        )
      );

      const seen = new Set<string>();
      const collected: ExpenseLogRow[] = [];

      for (const { ev, bc } of batches.flat()) {
        if (seen.has(ev.eventId)) continue;
        seen.add(ev.eventId);
        if (ev.entityType !== 'Expense' && ev.entityType !== 'ShopPurchase' && ev.entityType !== 'TraderPayment') continue;

        const ex = (ev.payload.Expense ?? ev.payload.expense ?? ev.payload) as Record<string, unknown>;
        const rawDesc =
          getStr(ex, 'Description', 'description', 'Notes', 'notes') ||
          getStr(ev.payload, 'Description', 'description') ||
          getStr(ex, 'TraderName', 'traderName');

        let kind: 'shop' | 'trader' | 'general' = 'general';
        if (ev.entityType === 'ShopPurchase' || rawDesc.startsWith('شراء منتج للمحل:')) kind = 'shop';
        else if (ev.entityType === 'TraderPayment' || rawDesc.startsWith('دفع فاتورة لتاجر:')) kind = 'trader';

        const cleanDesc = rawDesc
          .replace(/^شراء منتج للمحل:\s*/u, '')
          .replace(/^دفع فاتورة لتاجر:\s*/u, '')
          .trim() || rawDesc || tr(english, 'مصروف', 'Expense');

        const user =
          getStr(ev.payload, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName', 'CreatedBy', 'createdBy') ||
          getStr(ex, 'UserName', 'userName', 'EmployeeName', 'employeeName') ||
          tr(english, 'غير محدد', 'Unknown');

        collected.push({
          id: ev.eventId,
          kind,
          desc: cleanDesc,
          amount: getNum(ex, 'Amount', 'amount', 'Total', 'total'),
          user,
          branchCode: ev.branchCode || bc,
          createdAt: ev.createdAt || getStr(ex, 'CreatedAt', 'createdAt'),
          timeLabel: formatDateTime12(ev.createdAt || getStr(ex, 'CreatedAt', 'createdAt'), english),
        });
      }

      collected.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setItems(collected);
    } finally {
      setLoading(false);
    }
  }, [branchFilter, client, english, isOwner]);

  useEffect(() => {
    load();
  }, [load]);

  const userOptions = useMemo(() => {
    const s = new Set<string>();
    items.forEach((it) => {
      if (it.user) s.add(it.user);
    });
    return [...s];
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (typeFilter !== 'all' && it.kind !== typeFilter) return false;
      if (userFilter !== 'ALL' && it.user !== userFilter) return false;
      if (q && !it.desc.toLowerCase().includes(q) && !it.user.toLowerCase().includes(q)) return false;

      const ms = new Date(it.createdAt).getTime();
      if (fromDate) {
        const fromBound = new Date(`${fromDate}T${fromTime || '00:00'}:00`).getTime();
        if (Number.isFinite(fromBound) && ms < fromBound) return false;
      }
      if (toDate) {
        const toBound = new Date(`${toDate}T${toTime || '23:59'}:59`).getTime();
        if (Number.isFinite(toBound) && ms > toBound) return false;
      }
      return true;
    });
  }, [fromDate, fromTime, items, search, toDate, toTime, typeFilter, userFilter]);

  const totals = useMemo(() => {
    let all = 0;
    let shop = 0;
    let trader = 0;
    for (const r of filtered) {
      all += r.amount;
      if (r.kind === 'shop') shop += r.amount;
      else if (r.kind === 'trader') trader += r.amount;
    }
    return { all, shop, trader, count: filtered.length };
  }, [filtered]);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';
  void darkTheme;

  if (!isOwner) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border p-6 glass-card text-center space-y-2">
          <h2 className="text-lg font-bold">{tr(english, 'سجل المصروفات لصاحب الشركة فقط', 'Expenses Log is restricted to Owner')}</h2>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">{tr(english, 'سجل المصروفات', 'Expenses Log')}</h1>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(
              english,
              'سجل شامل لجميع المصاريف وشراء منتجات المحل ودفعات التجار مع اسم المستخدم والتاريخ والوقت عبر جميع الشيفتات.',
              'Full audit log of all expenses, shop purchases, and trader payments across shifts and dates.'
            )}
          </p>
        </div>
        <button type="button" onClick={load} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{tr(english, 'تحديث', 'Refresh')}</span>
        </button>
      </div>

      {/* 4 Summary Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'إجمالي المصروفات', 'Total Expenses')}</span>
            <DesktopIcon name="expenses_log" size={24} />
          </div>
          <div className="text-xl font-extrabold tabular-nums mt-2" style={{ color: 'var(--gold)' }}>{money(totals.all)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'شراء منتج للمحل', 'Shop Purchases')}</span>
            <DesktopIcon name="shop_purchases" size={24} />
          </div>
          <div className="text-xl font-extrabold tabular-nums mt-2">{money(totals.shop)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'دفع فاتورة لتاجر', 'Trader Payments')}</span>
            <DesktopIcon name="trader_payments" size={24} />
          </div>
          <div className="text-xl font-extrabold tabular-nums mt-2" style={{ color: 'var(--cyan)' }}>{money(totals.trader)} {tr(english, 'ج.م', 'EGP')}</div>
        </div>
        <div className="rounded-2xl border p-4 glass-card" style={{ borderColor: cardBorder }}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold" style={{ color: mutedColor }}>{tr(english, 'عدد الحركات', 'Entries')}</span>
            <DesktopIcon name="kpi_exp" size={24} />
          </div>
          <div className="text-xl font-extrabold tabular-nums mt-2">{totals.count}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border p-4 glass-card space-y-2.5" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr(english, 'بحث بالوصف أو اسم المستخدم...', 'Search description or user...')}
            className="h-9 rounded-xl px-3 outline-none glass-input"
          />
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as 'all' | 'shop' | 'trader' | 'general')} className="h-9 rounded-xl px-3 outline-none glass-input">
            <option value="all">{tr(english, 'كل أنواع المصاريف', 'All types')}</option>
            <option value="shop">{tr(english, 'شراء منتج للمحل', 'Shop purchases')}</option>
            <option value="trader">{tr(english, 'دفع فاتورة لتاجر', 'Trader payments')}</option>
            <option value="general">{tr(english, 'مصروفات أخرى', 'General expenses')}</option>
          </select>
          <select value={userFilter} onChange={(e) => setUserFilter(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input">
            <option value="ALL">{tr(english, 'كل المستخدمين', 'All users')}</option>
            {userOptions.map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
          <select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input">
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => (
              <option key={b.code} value={b.code}>{b.name || b.code}</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs items-center">
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'من تاريخ', 'From date')} />
          <input type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'من وقت', 'From time')} />
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'إلى تاريخ', 'To date')} />
          <input type="time" value={toTime} onChange={(e) => setToTime(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'إلى وقت', 'To time')} />
          <button
            type="button"
            onClick={() => {
              setTypeFilter('all');
              setUserFilter('ALL');
              setFromDate('');
              setToDate('');
              setFromTime('');
              setToTime('');
              setSearch('');
            }}
            className="h-9 rounded-xl px-3 font-bold cursor-pointer btn-glass"
          >
            {tr(english, 'مسح الفلاتر', 'Clear filters')}
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
        <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-2">{tr(english, 'النوع', 'Type')}</span>
          <span className="col-span-4">{tr(english, 'التفاصيل', 'Details')}</span>
          <span className="col-span-2 text-center">{tr(english, 'المبلغ', 'Amount')}</span>
          <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
          <span className="col-span-2 text-end">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
        </div>
        <div className="divide-y divide-slate-400/15 max-h-[460px] overflow-y-auto">
          {loading ? (
            <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'جارٍ التحميل...', 'Loading...')}</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد مصروفات مطابقة للبحث.', 'No matching expense records.')}</div>
          ) : (
            filtered.map((r) => (
              <div key={r.id} className="grid grid-cols-12 px-4 py-2.5 text-xs items-center gap-2">
                <span className="col-span-2">
                  <span
                    className="inline-block px-2 py-0.5 rounded-lg text-[10px] font-bold"
                    style={{
                      backgroundColor:
                        r.kind === 'shop'
                          ? 'rgba(251, 146, 60, 0.16)'
                          : r.kind === 'trader'
                          ? 'rgba(56, 189, 248, 0.16)'
                          : 'rgba(244, 114, 182, 0.16)',
                      color:
                        r.kind === 'shop'
                          ? '#FB923C'
                          : r.kind === 'trader'
                          ? 'var(--cyan)'
                          : '#F472B6',
                    }}
                  >
                    {r.kind === 'shop'
                      ? tr(english, 'شراء للمحل', 'Shop purchase')
                      : r.kind === 'trader'
                      ? tr(english, 'دفع لتاجر', 'Trader payment')
                      : tr(english, 'مصروف عام', 'General')}
                  </span>
                </span>
                <span className="col-span-4 font-semibold truncate">{r.desc}</span>
                <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.amount)}</span>
                <span className="col-span-2 truncate" style={{ color: mutedColor }}>{r.user} ({r.branchCode})</span>
                <span className="col-span-2 text-end text-[11px]" style={{ color: mutedColor }}>{r.timeLabel}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

