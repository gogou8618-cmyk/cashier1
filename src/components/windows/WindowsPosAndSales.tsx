import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Eye,
  FileText,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { createClient } from '../../api';
import { tr, trErrMessage } from '../../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../../types';
import { extractItems, formatDateTime12, getNum, getStr, money } from '../../utils/events';
import { fetchMobileOperationsCompat, filterRealBranches } from '../../utils/mobileOps';
import { isManagerOrAbove, isOwnerOrAdmin } from '../../utils/permissions';
import { DesktopIcon } from '../DesktopIcon';
import { openCashDrawerAfterSale, triggerCleanPrint } from '../../utils/posHardware';
import { loadReceiptSettings } from './receiptConfig';

interface PosProduct {
  barcode: string;
  sku: string;
  name: string;
  salePrice: number;
  stock: number;
  isWeighed: boolean;
}

interface CartLine {
  barcode: string;
  name: string;
  unitPrice: number;
  qty: number;
  isWeighed: boolean;
}

interface OrderTabState {
  id: number;
  label: string;
  cart: CartLine[];
  paidInput: string;
}

interface SaleHistoryRow {
  id: string;
  invoiceNo: string;
  time: string;
  method: string;
  methodRaw: 'Cash' | 'Card';
  total: number;
  paidAmount?: number;
  cashier: string;
  items: Array<{ barcode: string; name: string; quantity: number; unitPrice: number; total: number }>;
}

// =========================================================================
// 1. WINDOWS POS PAGE (PosPage.xaml & PosPage.xaml.cs exact parity)
// =========================================================================
export const DesktopPosPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
  pendingShiftCmd?: { action: 'Start' | 'Close'; seq: number } | null;
  onConsumeShiftCmd?: () => void;
}> = ({ session, english, selectedBranch, onSelectBranch, onSessionUpdate, pendingShiftCmd, onConsumeShiftCmd }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [branches, setBranches] = useState<BranchStatus[]>([]);
  const [branchCode, setBranchCode] = useState(selectedBranch || '');
  const prevBranchRef = useRef<string>(selectedBranch || '');
  const pendingSaleAttemptRef = useRef<{ cartSignature: string; requestId: string; invoiceNo: string } | null>(null);
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [recentHistory, setRecentHistory] = useState<SaleHistoryRow[]>([]);
  const [shiftActive, setShiftActive] = useState(false);
  const [shiftStatusText, setShiftStatusText] = useState<string>(tr(english, 'الشفت غير نشط', 'Shift inactive'));

  const [orders, setOrders] = useState<OrderTabState[]>([{ id: 1, label: tr(english, 'طلب 1', 'Order 1'), cart: [], paidInput: '' }]);
  const [activeOrderId, setActiveOrderId] = useState<number>(1);
  const nextOrderSeq = useRef(2);

  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const [barcodeQuery, setBarcodeQuery] = useState('');
  const [qtyInput, setQtyInput] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Windows dialogs (matching LanguageManager.Box & UiKit dialogs)
  const [boxModal, setBoxModal] = useState<{
    title: string;
    message: string;
    yesNo?: boolean;
    dismissDisabled?: boolean;
    onYes?: () => void | Promise<void>;
    onNo?: () => void | Promise<void>;
  } | null>(null);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);
  const [editQtyModal, setEditQtyModal] = useState<{ line: CartLine; available: number; value: string; error?: string } | null>(null);
  const [viewSaleModal, setViewSaleModal] = useState<SaleHistoryRow | null>(null);
  const [printSaleModal, setPrintSaleModal] = useState<SaleHistoryRow | null>(null);

  const activeOrder = orders.find((o) => o.id === activeOrderId) ?? orders[0];
  const cart = activeOrder.cart;

  const updateActiveOrder = useCallback(
    (updater: (prev: OrderTabState) => OrderTabState) => {
      setOrders((prev) => prev.map((o) => (o.id === activeOrder.id ? updater(o) : o)));
    },
    [activeOrder.id]
  );

  useEffect(() => {
    if (selectedBranch) setBranchCode(selectedBranch);
  }, [selectedBranch]);

  const loadPosData = useCallback(async () => {
    setLoading(true);
    try {
      const st = await client.status();
      const realBranches = filterRealBranches(st.branches);
      setBranches(realBranches);
      const targetBranch = branchCode || realBranches[0]?.code || '';
      if (!targetBranch) {
        setOrders([]);
        setBranches(realBranches);
        return;
      }
      if (!branchCode) {
        setBranchCode(targetBranch);
        prevBranchRef.current = targetBranch;
        onSelectBranch(targetBranch);
      }

      const [summary, prodOps, allOps] = await Promise.all([
        isManagerOrAbove(session.role) ? client.mobileSummary(targetBranch).catch(() => null) : Promise.resolve(null),
        fetchMobileOperationsCompat(client, realBranches, targetBranch, 'Product', { limit: 1000 }),
        fetchMobileOperationsCompat(client, realBranches, targetBranch, undefined, { limit: 1000 }),
      ]);

      const userTargets = new Set([session.username, session.displayName].map((v) => (v || '').trim().toLowerCase()).filter(Boolean));
      const fallbackShiftEv = allOps.events.find((ev) =>
        ev.entityType === 'Shift' &&
        userTargets.has((ev.userName || getStr(ev.payload, 'UserName', 'userName')).trim().toLowerCase())
      );
      const fallbackShiftObj = fallbackShiftEv
        ? ((fallbackShiftEv.payload?.Shift ?? fallbackShiftEv.payload?.shift ?? fallbackShiftEv.payload) as Record<string, unknown>)
        : null;
      const shiftSummary = summary?.userLatestShift;
      const latestShift =
        shiftSummary ??
        (fallbackShiftEv && fallbackShiftObj
          ? {
              userName: getStr(fallbackShiftEv.payload, 'UserName', 'userName') || session.username,
              status:
                getStr(fallbackShiftObj, 'Status', 'status') ||
                (fallbackShiftEv.operation === 'Close' ? 'Closed' : 'Open'),
              startedAt: getStr(fallbackShiftObj, 'StartedAt', 'startedAt') || fallbackShiftEv.createdAt,
              closedAt: getStr(fallbackShiftObj, 'ClosedAt', 'closedAt') || fallbackShiftEv.createdAt,
              cashSales: getNum(fallbackShiftObj, 'CashSales', 'cashSales'),
              cardSales: getNum(fallbackShiftObj, 'CardSales', 'cardSales'),
              traderPayments: getNum(fallbackShiftObj, 'TraderPayments', 'traderPayments'),
              shopPurchases: getNum(fallbackShiftObj, 'ShopPurchases', 'shopPurchases'),
              generalExpenses: getNum(fallbackShiftObj, 'GeneralExpenses', 'generalExpenses'),
            }
          : null);
      const isOpen = latestShift?.status === 'Open';
      setShiftActive(isOpen);
      if (isOpen && latestShift) {
        setShiftStatusText(
          tr(english, `مفتوح منذ ${formatDateTime12(latestShift.startedAt, false)}`, `Open since ${formatDateTime12(latestShift.startedAt, true)}`)
        );
      } else if (latestShift) {
        const sTime = formatDateTime12(latestShift.startedAt, english);
        const cTime = formatDateTime12(latestShift.closedAt || latestShift.startedAt, english);
        setShiftStatusText(
          tr(english, `مغلق · بدأ ${sTime} · أُغلق ${cTime}`, `Closed · Started ${sTime} · Closed ${cTime}`)
        );
      } else {
        setShiftStatusText(tr(english, 'الشفت غير نشط', 'Shift inactive'));
      }

      const map = new Map<string, PosProduct>();
      for (const ev of prodOps.events) {
        const p = ev.payload;
        const bc = getStr(p, 'Barcode', 'barcode');
        if (!bc) continue;
        map.set(bc, {
          barcode: bc,
          sku: getStr(p, 'Sku', 'sku'),
          name: getStr(p, 'Name', 'name') || bc,
          salePrice: getNum(p, 'SalePrice', 'salePrice'),
          stock: 0,
          isWeighed: Boolean(p.IsWeighed ?? p.isWeighed),
        });
      }

      const applyStock = (bc: string, delta: number) => {
        if (!bc) return;
        const item = map.get(bc);
        if (item) item.stock += delta;
      };

      const historyRows: SaleHistoryRow[] = [];
      for (const ev of allOps.events) {
        const p = ev.payload;
        const items = extractItems(p);
        if (ev.entityType === 'Purchase') {
          for (const it of items) applyStock(it.barcode, it.quantity);
        } else if (ev.entityType === 'Sale') {
          for (const it of items) applyStock(it.barcode, -it.quantity);
          const s = (p.Sale ?? p.sale ?? p) as Record<string, unknown>;
          const mRaw = getStr(s, 'PaymentMethod', 'paymentMethod') || 'Cash';
          const isRet = Boolean(s.IsReturn ?? s.isReturn);
          if (!isRet) {
            const isCard = mRaw.toLowerCase() === 'card';
            historyRows.push({
              id: ev.eventId || String(ev.id),
              invoiceNo: getStr(s, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8),
              time: formatDateTime12(ev.createdAt || getStr(s, 'CreatedAt', 'createdAt'), english),
              method: isCard ? tr(english, 'بطاقة', 'Card') : tr(english, 'نقدي', 'Cash'),
              methodRaw: isCard ? 'Card' : 'Cash',
              total: getNum(s, 'Total', 'total'),
              cashier: getStr(s, 'CashierName', 'cashierName') || getStr(p, 'CashierName', 'cashierName') || session.displayName,
              items,
            });
          }
        } else if (ev.entityType === 'Return') {
          for (const it of items) applyStock(it.barcode, it.quantity);
        } else if (ev.entityType === 'Transfer') {
          const from = getStr(p, 'FromBranchCode', 'fromBranchCode').toUpperCase();
          const to = getStr(p, 'ToBranchCode', 'toBranchCode').toUpperCase();
          for (const it of items) {
            const q = it.quantity;
            const bc = it.barcode;
            if (from === targetBranch.toUpperCase()) applyStock(bc, -q);
            if (to === targetBranch.toUpperCase()) applyStock(bc, q);
          }
        } else if (ev.entityType === 'StockAdjustment') {
          applyStock(getStr(p, 'Barcode', 'barcode'), getNum(p, 'Delta', 'delta', 'Quantity', 'quantity'));
        }
      }

      setProducts(Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar')));
      setRecentHistory(historyRows.slice(0, 100));
    } catch {
      // keep preview resilient
    } finally {
      setLoading(false);
    }
  }, [client, branchCode, english, onSelectBranch, session.displayName, session.role, session.username]);

  useEffect(() => {
    loadPosData();
  }, [loadPosData]);

  // Execute exact Windows StartShift_Click / CloseShift_Click triggered ONLY by Cashier Flyout
  const runShiftAction = useCallback(
    async (action: 'Start' | 'Close') => {
      if (!branchCode) return;
      if (action === 'Start') {
        if (shiftActive) {
          setBoxModal({
            title: 'Cashier Gold',
            message: tr(english, 'الشفت مفتوح بالفعل.', 'A shift is already open.'),
          });
          return;
        }
        setBoxModal({
          title: 'Cashier Gold',
          message: tr(english, 'هل أنت متأكد من بدء شفت جديد؟', 'Are you sure you want to start a new shift?'),
          yesNo: true,
          onYes: async () => {
            setBoxModal(null);
            setSubmitting(true);
            try {
              const nowIso = new Date().toISOString();
              await client.createMobileOperation({
                requestId: crypto.randomUUID(),
                branchCode,
                entityType: 'Shift',
                operation: 'Start',
                payload: {
                  Shift: { Status: 'Open', StartedAt: nowIso, CashSales: 0, CardSales: 0 },
                  UserName: session.username,
                  DisplayName: session.displayName,
                  BranchCode: branchCode,
                },
              });
              await loadPosData();
              setBoxModal({
                title: 'Cashier Gold',
                message: tr(english, 'تم بدء الشفت الجديد.', 'New shift started.'),
              });
            } catch (err) {
              setBoxModal({
                title: 'Cashier Gold',
                message: trErrMessage(english, err, 'تعذر بدء الشفت', 'Failed to start shift'),
              });
            } finally {
              setSubmitting(false);
            }
          },
        });
        return;
      }

      // Close shift exact parity
      if (!shiftActive) {
        setBoxModal({
          title: 'Cashier Gold',
          message: tr(english, 'لا يوجد شفت مفتوح لتقفيله.', 'There is no open shift to close.'),
        });
        return;
      }
      if (orders.some((o) => o.cart.length > 0)) {
        setBoxModal({
          title: 'Cashier Gold',
          message: tr(
            english,
            'لا يمكن تقفيل الشفت وهناك طلبات نشطة لم تُغلق. أكمل الدفع أو ألغِ الطلبات المفتوحة أولاً.',
            'Cannot close the shift while there are active orders. Complete payment or cancel open orders first.'
          ),
        });
        return;
      }
      setBoxModal({
        title: 'Cashier Gold',
        message: tr(english, 'هل أنت متأكد من تقفيل الشفت؟', 'Are you sure you want to close the shift?'),
        yesNo: true,
        onYes: async () => {
          setBoxModal(null);
          setSubmitting(true);
          try {
            const nowIso = new Date().toISOString();
            await client.createMobileOperation({
              requestId: crypto.randomUUID(),
              branchCode,
              entityType: 'Shift',
              operation: 'Close',
              payload: {
                Shift: { Status: 'Closed', StartedAt: nowIso, ClosedAt: nowIso, CashSales: 0, CardSales: 0 },
                UserName: session.username,
                  DisplayName: session.displayName,
                BranchCode: branchCode,
              },
            });
            // Cloud backup uploads are MEGA-only and handled by the Windows desktop backup service.
            setOrders([{ id: 1, label: tr(english, 'طلب 1', 'Order 1'), cart: [], paidInput: '' }]);
            setActiveOrderId(1);
            nextOrderSeq.current = 2;
            await loadPosData();
            setBoxModal({
              title: 'Cashier Gold',
              message: tr(english, 'تم تقفيل الشفت بنجاح.', 'Shift closed successfully.'),
            });
          } catch (err) {
            setBoxModal({
              title: 'Cashier Gold',
              message: trErrMessage(english, err, 'تعذر تقفيل الشفت', 'Failed to close shift'),
            });
          } finally {
            setSubmitting(false);
          }
        },
      });
    },
    [branchCode, client, english, loadPosData, orders, session.displayName, session.username, shiftActive]
  );

  useEffect(() => {
    if (pendingShiftCmd && branchCode && !loading) {
      runShiftAction(pendingShiftCmd.action);
      onConsumeShiftCmd?.();
    }
  }, [pendingShiftCmd, branchCode, loading, runShiftAction, onConsumeShiftCmd]);

  const handleWarehouseChange = (nextCode: string) => {
    if (cart.length > 0 && prevBranchRef.current && prevBranchRef.current !== nextCode) {
      updateActiveOrder((ord) => ({ ...ord, cart: [], paidInput: '' }));
      setBoxModal({
        title: 'Cashier Gold',
        message: tr(
          english,
          'تم تغيير المخزن، وتم تفريغ الفاتورة الحالية لمنع البيع من مخزن مختلف.',
          'Warehouse changed; current invoice was cleared to prevent selling from a different warehouse.'
        ),
      });
    }
    prevBranchRef.current = nextCode;
    setBranchCode(nextCode);
    onSelectBranch(nextCode);
  };

  const addProductWithQty = (prod: PosProduct, qtyToAdd: number, forceWeighed = false) => {
    const weighed = prod.isWeighed || forceWeighed;
    if (qtyToAdd <= 0) {
      setBoxModal({ title: 'Cashier Gold', message: tr(english, 'أدخل كمية صحيحة.', 'Enter a valid quantity.') });
      return false;
    }
    if (!weighed && Math.floor(qtyToAdd) !== qtyToAdd) {
      setBoxModal({
        title: 'Cashier Gold',
        message: tr(
          english,
          `المنتج «${prod.name}» غير محدد كمنتج بالوزن، فالكمية لازم تكون رقم صحيح.\nلو بيتباع بالوزن، فعّل خانة (وزن) في بيانات المنتج.`,
          `"${prod.name}" is not marked as weighed, so quantity must be a whole number.`
        ),
      });
      return false;
    }

    const existingQty = cart.find((c) => c.barcode === prod.barcode)?.qty ?? 0;
    const nextQty = Number((existingQty + qtyToAdd).toFixed(3));
    if (nextQty > prod.stock) {
      setBoxModal({
        title: tr(english, 'المخزون', 'Inventory'),
        message: tr(
          english,
          `الكمية المطلوبة أكبر من المتاح في المخزن.\nالمتاح: ${prod.stock}`,
          `Requested quantity exceeds available stock.\nAvailable: ${prod.stock}`
        ),
      });
      return false;
    }

    updateActiveOrder((order) => {
      const idx = order.cart.findIndex((c) => c.barcode === prod.barcode);
      if (idx >= 0) {
        return {
          ...order,
          cart: order.cart.map((c, i) => (i === idx ? { ...c, qty: nextQty, isWeighed: c.isWeighed || weighed } : c)),
        };
      }
      return {
        ...order,
        cart: [...order.cart, { barcode: prod.barcode, name: prod.name, unitPrice: prod.salePrice, qty: qtyToAdd, isWeighed: weighed }],
      };
    });
    return true;
  };

  const normalizeDigits = (val: string) =>
    val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[٫،,]/g, '.');

  const handleAddInput = () => {
    const rawText = normalizeDigits(barcodeQuery.trim());
    if (!rawText) {
      setBoxModal({ title: 'Cashier Gold', message: tr(english, 'اكتب اسم الصنف أو الباركود أولاً.', 'Enter item name or barcode first.') });
      return;
    }
    const query = rawText.toLowerCase();
    let match = products.find((p) => p.barcode.toLowerCase() === query || p.name.toLowerCase() === query || p.sku.toLowerCase() === query);
    let barcodeWeightKg = 0;

    if (!match && /^\d+$/.test(rawText) && rawText.length > 3) {
      // 1) Last 5 digits = grams (00001..99999 -> up to 99.999 kg, e.g. 5000000010000 = 10.000 kg)
      if (rawText.length > 5) {
        const grams5 = parseInt(rawText.slice(-5), 10);
        if (grams5 > 0 && grams5 <= 99999) {
          const base5 = rawText.slice(0, -5).toLowerCase();
          match = products.find((p) => {
            const bc = p.barcode.toLowerCase();
            const sk = p.sku.toLowerCase();
            return (
              bc === base5 ||
              sk === base5 ||
              (bc.length === rawText.length && bc.startsWith(base5) && bc.endsWith('00000')) ||
              (sk.length === rawText.length && sk.startsWith(base5) && sk.endsWith('00000'))
            );
          });
          if (match) barcodeWeightKg = grams5 / 1000;
        }
      }

      // 2) Standard 13-digit scale EAN-13: [7-digit prefix+PLU][5-digit grams][1 check digit]
      if (!match && rawText.length === 13) {
        const gramsEan = parseInt(rawText.slice(7, 12), 10);
        if (gramsEan > 0 && gramsEan <= 99999) {
          const base7 = rawText.slice(0, 7).toLowerCase();
          const base7Zeros = `${base7}00000`;
          match = products.find((p) => {
            const bc = p.barcode.toLowerCase();
            const sk = p.sku.toLowerCase();
            return (
              bc === base7 ||
              sk === base7 ||
              (bc.length === 13 && bc.startsWith(base7Zeros)) ||
              (sk.length === 13 && sk.startsWith(base7Zeros))
            );
          });
          if (match) barcodeWeightKg = gramsEan / 1000;
        }
      }

      // 3) Legacy 3-digit grams fallback (001..999 grams)
      if (!match) {
        const grams3 = parseInt(rawText.slice(-3), 10);
        if (grams3 > 0 && grams3 <= 999) {
          const baseCode = rawText.slice(0, -3).toLowerCase();
          match = products.find((p) => {
            const bc = p.barcode.toLowerCase();
            const sk = p.sku.toLowerCase();
            return (
              bc === baseCode ||
              sk === baseCode ||
              (bc.startsWith(baseCode) && bc.endsWith('000')) ||
              (sk.startsWith(baseCode) && sk.endsWith('000'))
            );
          });
          if (match) barcodeWeightKg = grams3 / 1000;
        }
      }
    }

    if (!match) {
      match = products.find((p) => p.barcode.toLowerCase().includes(query) || p.name.toLowerCase().includes(query));
    }
    if (!match) {
      setBoxModal({
        title: 'Cashier Gold',
        message: tr(english, 'المنتج غير موجود. اكتب الاسم أو الباركود كما هو مسجل في المنتجات.', 'Product not found. Enter exact name or barcode.'),
      });
      return;
    }

    const normalizedQty = normalizeDigits(qtyInput.trim());
    const q = barcodeWeightKg > 0 ? barcodeWeightKg : normalizedQty === '' ? 1 : parseFloat(normalizedQty) || 0;
    if (addProductWithQty(match, q, barcodeWeightKg > 0)) {
      setBarcodeQuery('');
      setQtyInput('');
      updateActiveOrder((ord) => ({ ...ord, paidInput: '' }));
      setShowSuggestions(false);
    }
    requestAnimationFrame(() => barcodeInputRef.current?.focus());
  };

  const totalAmount = cart.reduce((acc, c) => acc + c.qty * c.unitPrice, 0);
  const hasPaidText = activeOrder.paidInput.trim().length > 0;
  const paidNum = parseFloat(normalizeDigits(activeOrder.paidInput || '0')) || 0;
  const diffAmount = paidNum - totalAmount;

  const pay = useCallback(
    async (method: 'Cash' | 'Card') => {
      if (cart.length === 0) {
        setBoxModal({ title: 'Cashier Gold', message: tr(english, 'الفاتورة فارغة.', 'Invoice is empty.') });
        return;
      }
      if (!shiftActive) {
        setBoxModal({ title: 'Cashier Gold', message: tr(english, 'ابدأ شفت جديد قبل تسجيل المبيعات.', 'Start a new shift before recording sales.') });
        return;
      }
      if (!branchCode) {
        setBoxModal({ title: 'Cashier Gold', message: tr(english, 'اختر المخزن.', 'Select a warehouse.') });
        return;
      }

      setSubmitting(true);
      try {
        // If the exact same cart was already attempted and failed/timed out (eg. the
        // request actually reached the server and recorded the sale, but the response
        // never made it back — a dropped connection, not a rejection), reuse the SAME
        // requestId and invoice number instead of minting new ones. The server already
        // deduplicates by requestId, so retrying with the same id safely returns the
        // original result instead of creating a second invoice and deducting stock
        // twice. A genuinely different cart (or a different order tab) naturally gets a
        // fresh id, since the signature below won't match.
        const cartSignature = JSON.stringify([activeOrder.id, cart.map((c) => [c.barcode, c.qty, c.unitPrice])]);
        if (!pendingSaleAttemptRef.current || pendingSaleAttemptRef.current.cartSignature !== cartSignature) {
          // Use the full millisecond timestamp plus a short random suffix, not just the last 5
          // digits of Date.now(). The last-5-digits form repeats every 100 seconds and can
          // collide between two different devices/cashiers at the same branch selling within
          // that window. A collision here is worse than it looks: the Windows "Sale" apply-case
          // dedupes a remote sale by InvoiceNo (per branch), so a second sale that happens to
          // land on the same invoice number would be silently treated as "already applied" and
          // dropped on every other device at that branch - its stock deduction would never
          // reach them, exactly the kind of cross-device drift the owner said must never happen.
          pendingSaleAttemptRef.current = { cartSignature, requestId: crypto.randomUUID(), invoiceNo: `INV-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}` };
        }
        const { requestId, invoiceNo } = pendingSaleAttemptRef.current;
        const nowIso = new Date().toISOString();
        const itemsSnapshot = cart.map((c) => ({
          barcode: c.barcode,
          name: c.name,
          quantity: c.qty,
          unitPrice: c.unitPrice,
          total: c.qty * c.unitPrice,
        }));
        const paidSnap = hasPaidText ? paidNum : undefined;

        await client.createMobileOperation({
          requestId,
          branchCode,
          entityType: 'Sale',
          operation: 'Create',
          payload: {
            Sale: {
              InvoiceNo: invoiceNo,
              Subtotal: totalAmount,
              Discount: 0,
              Tax: 0,
              Total: totalAmount,
              CreatedAt: nowIso,
              PaymentMethod: method,
              CashierName: session.displayName || session.username,
            },
            CashierName: session.displayName || session.username,
            Items: itemsSnapshot.map((it) => ({
              Barcode: it.barcode,
              Name: it.name,
              Quantity: it.quantity,
              UnitPrice: it.unitPrice,
              Total: it.total,
            })),
            BranchCode: branchCode,
          },
        });

        const saleForPrint: SaleHistoryRow = {
          id: invoiceNo,
          invoiceNo,
          time: formatDateTime12(nowIso, english),
          method: method === 'Card' ? tr(english, 'بطاقة', 'Card') : tr(english, 'نقدي', 'Cash'),
          methodRaw: method,
          total: totalAmount,
          paidAmount: paidSnap,
          cashier: session.displayName || session.username,
          items: itemsSnapshot,
        };

        // The sale was confirmed saved; clear the pending-attempt marker so the next sale
        // (a genuinely new one) gets its own fresh requestId/invoice number.
        pendingSaleAttemptRef.current = null;

        if (orders.length > 1) {
          const remaining = orders.filter((o) => o.id !== activeOrder.id);
          setOrders(remaining);
          setActiveOrderId(remaining[0].id);
        } else {
          updateActiveOrder((order) => ({ ...order, cart: [], paidInput: '' }));
        }

        await loadPosData();

        const cfg = loadReceiptSettings();
        const triggerDrawerAfterSale = () => {
          void openCashDrawerAfterSale(cfg).then((res) => {
            if (res.via === 'disabled') return;
            setDrawerNotice(
              res.triggered
                ? tr(english, 'تم إرسال أمر فتح درج الكاشير.', 'Cash drawer open command sent.')
                : tr(english, 'تم تفعيل أمر فتح الدرج بعد الدفع.', 'Cash drawer trigger executed after payment.')
            );
            setTimeout(() => setDrawerNotice(null), 3500);
          });
        };

        setBoxModal({
          title: tr(english, 'طباعة الفاتورة', 'Print invoice'),
          message: tr(
            english,
            'تم حفظ الفاتورة وخصم الكميات من المخزون بنجاح.\n\nهل أنت متأكد من طباعة هذه الفاتورة؟',
            'Invoice saved and stock deducted successfully.\n\nPrint this invoice now?'
          ),
          yesNo: true,
          dismissDisabled: true,
          onYes: () => {
            setBoxModal(null);
            setPrintSaleModal(saleForPrint);
            triggerDrawerAfterSale();
            triggerCleanPrint(cfg.paperWidthMm);
          },
          onNo: () => {
            setBoxModal(null);
            triggerDrawerAfterSale();
          },
        });
      } catch (err) {
        setBoxModal({
          title: tr(english, 'تعذر إتمام البيع', 'Checkout failed'),
          message: trErrMessage(english, err, 'تعذر حفظ الفاتورة', 'Failed to save invoice'),
        });
      } finally {
        setSubmitting(false);
      }
    },
    [
      activeOrder.id,
      branchCode,
      cart,
      client,
      english,
      hasPaidText,
      loadPosData,
      orders,
      paidNum,
      session.displayName,
      session.username,
      shiftActive,
      totalAmount,
      updateActiveOrder,
    ]
  );

  // Keep barcode input ready for handheld USB/Bluetooth barcode scanners whenever no modal is open
  useEffect(() => {
    if (!boxModal && !editQtyModal && !viewSaleModal && !printSaleModal) {
      const id = window.setTimeout(() => barcodeInputRef.current?.focus(), 40);
      return () => window.clearTimeout(id);
    }
  }, [activeOrder.id, boxModal, editQtyModal, viewSaleModal, printSaleModal]);

  // Global F5 / F8 shortcuts + automatic scanner wedge focus capture
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        pay('Cash');
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        pay('Card');
        return;
      }
      if (boxModal || editQtyModal || viewSaleModal || printSaleModal) return;
      const activeEl = document.activeElement;
      const tag = activeEl?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        barcodeInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pay, boxModal, editQtyModal, viewSaleModal, printSaleModal]);

  const suggestions = useMemo(() => {
    const q = normalizeDigits(barcodeQuery.trim()).toLowerCase();
    if (!q) return products.slice(0, 8);
    return products.filter((p) => p.name.toLowerCase().includes(q) || p.barcode.toLowerCase().includes(q)).slice(0, 8);
  }, [barcodeQuery, products]);

  const matchedProductForUnit = useMemo(() => {
    const q = normalizeDigits(barcodeQuery.trim()).toLowerCase();
    if (!q) return null;
    return products.find((p) => p.barcode.toLowerCase() === q || p.name.toLowerCase() === q) ?? null;
  }, [barcodeQuery, products]);

  // printSaleModal is a deliberate re-fetch trigger (re-read receipt settings fresh every time a
  // new print-sale modal opens, in case they changed since the last print), not a value the
  // memoized function itself reads - removing it would make receiptCfg stale after the first read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const receiptCfg = useMemo(() => loadReceiptSettings(), [printSaleModal]);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';

  return (
    <div className="p-3.5 space-y-2.5">
      {/* Row 0: Header Card with Warehouse Selector + Shift Status Indicator ONLY (NO inline open/close shift button!) */}
      <div className="rounded-2xl border px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 glass-card">
        <div>
          <h1 className="text-xl font-bold">{tr(english, 'الكاشير', 'Cashier')}</h1>
          <p className="text-xs" style={{ color: mutedColor }}>
            {tr(english, 'أضف الأصناف إلى الفاتورة ثم نفّذ عملية البيع من المخزون', 'Add items to the invoice, then complete the sale from inventory')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-[11px] font-semibold mb-0.5" style={{ color: mutedColor }}>
              {tr(english, 'المخزن الذي سيتم البيع منه', 'Warehouse for this sale')}
            </div>
            <select
              value={branchCode}
              onChange={(e) => handleWarehouseChange(e.target.value)}
              className="rounded-xl px-3 py-1.5 text-xs font-semibold min-w-[200px] glass-input outline-none"
            >
              {branches.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.name || b.code}
                </option>
              ))}
            </select>
          </div>

          {/* Exact ShiftLamp + ShiftStatus pill matching PosPage.xaml lines 16-21 */}
          <div
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 glass-inset"
            title={tr(english, 'لبدء أو تقفيل الشفت مرر الماوس على زر الكاشير في القائمة الجانبية', 'Open/Close shift from the Cashier sidebar flyout')}
          >
            <span className={`w-3 h-3 rounded-full ${shiftActive ? 'bg-emerald-500' : 'bg-rose-500'}`} />
            <span className="text-xs font-bold" style={{ color: shiftActive ? 'var(--status-online)' : mutedColor }}>
              {shiftStatusText}
            </span>
          </div>
        </div>
      </div>
      {drawerNotice && (
        <div className="rounded-xl border px-3.5 py-2 text-xs font-bold glass-inset" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>
          {drawerNotice}
        </div>
      )}

      {/* Row 1: Order Tabs Bar matching PosPage.xaml lines 26-28 */}
      <div className="rounded-xl border px-2.5 py-1.5 flex items-center gap-1.5 overflow-x-auto glass-card">
        {orders.map((ord) => {
          const active = ord.id === activeOrder.id;
          return (
            <div
              key={ord.id}
              onClick={() => setActiveOrderId(ord.id)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold cursor-pointer shrink-0 ${active ? 'btn-gold-gloss' : 'btn-glass'}`}
              style={active ? undefined : { color: mutedColor }}
            >
              <DesktopIcon name="pos" size={16} />
              <span>
                {ord.label} {ord.cart.length > 0 ? `(${ord.cart.length})` : ''}
              </span>
              {orders.length > 1 && (
                <button
                  type="button"
                  title={tr(english, 'إغلاق الطلب', 'Close order')}
                  onClick={(e) => {
                    e.stopPropagation();
                    const closeNow = () => {
                      const remaining = orders.filter((o) => o.id !== ord.id);
                      setOrders(remaining);
                      if (active) setActiveOrderId(remaining[0].id);
                    };
                    if (ord.cart.length > 0) {
                      setBoxModal({
                        title: 'Cashier Gold',
                        message: tr(english, 'هذا الطلب يحتوي على أصناف. هل تريد إلغاءه؟', 'This order has items. Cancel it?'),
                        yesNo: true,
                        onYes: () => {
                          setBoxModal(null);
                          closeNow();
                        },
                      });
                    } else {
                      closeNow();
                    }
                  }}
                  className="hover:text-rose-500 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => {
            const id = nextOrderSeq.current++;
            const newOrder: OrderTabState = {
              id,
              label: tr(english, `طلب ${id}`, `Order ${id}`),
              cart: [],
              paidInput: '',
            };
            setOrders((prev) => [...prev, newOrder]);
            setActiveOrderId(id);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold cursor-pointer shrink-0 btn-gold-gloss"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{tr(english, 'طلب جديد', 'New order')}</span>
        </button>
      </div>

      {/* Row 2: Main Split (Right: Input Bar + AddedItemsGrid | Left: Current Invoice + Paid/Remaining + Pay buttons) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        <div className="lg:col-span-7 rounded-2xl border p-4 flex flex-col gap-3 glass-card relative z-20">
          <div className="grid grid-cols-12 gap-2 relative">
            <div className="col-span-7 relative">
              <input
                ref={barcodeInputRef}
                type="text"
                value={barcodeQuery}
                onFocus={() => setShowSuggestions(true)}
                onChange={(e) => {
                  setBarcodeQuery(e.target.value);
                  setShowSuggestions(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddInput();
                  }
                }}
                placeholder={tr(english, 'اكتب الباركود أو اسم المنتج...', 'Enter barcode or product name...')}
                className="w-full h-10 rounded-xl px-3 text-sm outline-none glass-input"
              />
              {showSuggestions && suggestions.length > 0 && (
                <div
                  className="absolute start-0 end-0 top-11 rounded-xl border max-h-56 overflow-y-auto z-30 divide-y glass-modal"
                  style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }}
                >
                  {suggestions.map((s) => (
                    <button
                      key={s.barcode}
                      type="button"
                      onClick={() => {
                        const normalizedQty = normalizeDigits(qtyInput.trim());
                        const q = normalizedQty === '' ? 1 : parseFloat(normalizedQty) || 0;
                        if (addProductWithQty(s, q)) {
                          setBarcodeQuery('');
                          setQtyInput('');
                          setShowSuggestions(false);
                        }
                        barcodeInputRef.current?.focus();
                      }}
                      className="w-full px-3 py-2 text-xs flex items-center justify-between cursor-pointer hover:bg-[var(--row-hover)]"
                    >
                      <span className="font-bold truncate">
                        {s.name}
                        {s.isWeighed && <span className="ms-1.5 text-[10px]" style={{ color: 'var(--gold)' }}>({tr(english, 'كجم', 'kg')})</span>}
                      </span>
                      <span className="flex items-center gap-3 shrink-0 tabular-nums">
                        <span className="font-mono" style={{ color: mutedColor }}>#{s.barcode}</span>
                        <span style={{ color: 'var(--gold)' }}>{money(s.salePrice)}</span>
                        <span style={{ color: s.stock <= 3 ? 'var(--status-error)' : 'var(--status-online)' }}>({s.stock})</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="col-span-2 relative">
              <input
                type="number"
                min="0.001"
                step="any"
                value={qtyInput}
                onChange={(e) => setQtyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddInput();
                  }
                }}
                placeholder={tr(english, 'الكمية', 'Quantity')}
                className="w-full h-10 rounded-xl px-2 text-center text-sm font-bold tabular-nums outline-none glass-input"
              />
              {matchedProductForUnit?.isWeighed && (
                <span className="absolute end-1.5 top-1/2 -translate-y-1/2 text-[10px] font-bold pointer-events-none" style={{ color: 'var(--gold)' }}>
                  {tr(english, 'كجم', 'kg')}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleAddInput}
              className="col-span-3 h-10 rounded-xl font-bold text-xs cursor-pointer win-btn-slate"
            >
              {tr(english, 'إضافة', 'Add')}
            </button>
          </div>

          <div
            className="flex-1 min-h-[290px] rounded-xl relative overflow-hidden flex flex-col glass-inset"
            onClick={() => setShowSuggestions(false)}
          >
            <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b" style={{ backgroundColor: 'var(--table-head-bg)', borderColor: cardBorder }}>
              <span className="col-span-5">{tr(english, 'الصنف', 'Item')}</span>
              <span className="col-span-2 text-center">{tr(english, 'الكمية', 'Qty')}</span>
              <span className="col-span-2 text-center">{tr(english, 'السعر', 'Price')}</span>
              <span className="col-span-3 text-end">{tr(english, 'الإجمالي', 'Total')}</span>
            </div>

            {cart.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center relative">
                                <p className="text-sm font-semibold mt-2 whitespace-pre-line" style={{ color: mutedColor }}>
                  {loading
                    ? tr(english, 'جارٍ تحميل الأصناف...', 'Loading items...')
                    : tr(english, 'لم تتم إضافة أي أصناف بعد\nاكتب اسم الصنف أو الباركود ثم اضغط «إضافة»', 'No items added yet\nEnter a product name or barcode, then press Add')}
                </p>
              </div>
            ) : (
              <div className="divide-y overflow-y-auto flex-1" style={{ borderColor: cardBorder }}>
                {cart.map((line) => (
                  <div
                    key={line.barcode}
                    onDoubleClick={() => {
                      const prod = products.find((p) => p.barcode === line.barcode);
                      setEditQtyModal({ line, available: prod?.stock ?? 0, value: String(line.qty) });
                    }}
                    title={tr(english, 'انقر مرتين لتعديل الكمية', 'Double-click to edit quantity')}
                    className="grid grid-cols-12 items-center px-3 py-2 text-xs hover:bg-[var(--row-hover)] cursor-pointer"
                  >
                    <span className="col-span-5 font-bold truncate">{line.name}</span>
                    <div className="col-span-2 flex items-center justify-center gap-1">
                      <span className="font-bold tabular-nums">
                        {line.qty}{line.isWeighed ? ` ${tr(english, 'كجم', 'kg')}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const prod = products.find((p) => p.barcode === line.barcode);
                          setEditQtyModal({ line, available: prod?.stock ?? 0, value: String(line.qty) });
                        }}
                        className="opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" style={{ color: 'var(--cyan)' }} />
                      </button>
                    </div>
                    <span className="col-span-2 text-center tabular-nums">{money(line.unitPrice)}</span>
                    <div className="col-span-3 flex items-center justify-end gap-2">
                      <span className="font-bold tabular-nums" style={{ color: 'var(--gold)' }}>
                        {money(line.qty * line.unitPrice)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setBoxModal({
                            title: tr(english, 'حذف الصنف', 'Remove item'),
                            message: tr(english, `هل تريد حذف الصنف «${line.name}»?`, `Remove item "${line.name}"?`),
                            yesNo: true,
                            onYes: () => {
                              setBoxModal(null);
                              updateActiveOrder((ord) => ({
                                ...ord,
                                cart: ord.cart.filter((c) => c.barcode !== line.barcode),
                              }));
                            },
                          });
                        }}
                        className="cursor-pointer hover:opacity-80"
                        style={{ color: 'var(--status-error)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-2xl border p-4 flex flex-col justify-between gap-3 glass-card-gold">
          <div>
            <h2 className="text-xl font-bold">{tr(english, 'الفاتورة الحالية', 'Current invoice')}</h2>
            <p className="text-xs mt-0.5" style={{ color: mutedColor }}>
              {tr(
                english,
                `المخزن الحالي: ${branches.find((b) => b.code === branchCode)?.name || branchCode}`,
                `Current warehouse: ${branches.find((b) => b.code === branchCode)?.name || branchCode}`
              )}
            </p>
          </div>

          <div className="rounded-xl overflow-hidden min-h-[140px] max-h-[200px] overflow-y-auto glass-inset">
            <div className="grid grid-cols-12 px-2.5 py-1.5 text-[11px] font-bold border-b" style={{ backgroundColor: 'var(--table-head-bg)', borderColor: cardBorder }}>
              <span className="col-span-5">{tr(english, 'المنتج', 'Product')}</span>
              <span className="col-span-2 text-center">{tr(english, 'الكمية', 'Qty')}</span>
              <span className="col-span-2 text-center">{tr(english, 'السعر', 'Price')}</span>
              <span className="col-span-3 text-end">{tr(english, 'الإجمالي', 'Total')}</span>
            </div>
            {cart.map((c) => (
              <div key={c.barcode} className="grid grid-cols-12 px-2.5 py-1.5 text-xs border-b last:border-b-0" style={{ borderColor: cardBorder }}>
                <span className="col-span-5 truncate font-semibold">{c.name}</span>
                <span className="col-span-2 text-center tabular-nums">
                  {c.qty}{c.isWeighed ? ` ${tr(english, 'كجم', 'kg')}` : ''}
                </span>
                <span className="col-span-2 text-center tabular-nums">{money(c.unitPrice)}</span>
                <span className="col-span-3 text-end font-bold tabular-nums">{money(c.qty * c.unitPrice)}</span>
              </div>
            ))}
          </div>

          {cart.length > 0 && (
            <div className="text-xs font-semibold" style={{ color: 'var(--status-warning)' }}>
              {tr(english, 'الكميات تُخصم من المخزون عند إتمام الدفع.', 'Quantities are deducted from inventory when payment is completed.')}
            </div>
          )}

          <div>
            <div className="text-2xl font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>
              {tr(english, `الإجمالي: ${money(totalAmount)} ج.م`, `Total: ${money(totalAmount)} EGP`)}
            </div>

            <div className="mt-2 rounded-xl p-2.5 grid grid-cols-2 gap-3 glass-inset">
              <div>
                <div className="text-[11px] mb-1" style={{ color: mutedColor }}>
                  {tr(english, 'المبلغ المدفوع (اختياري)', 'Paid amount (optional)')}
                </div>
                <input
                  type="number"
                  value={activeOrder.paidInput}
                  onChange={(e) => updateActiveOrder((o) => ({ ...o, paidInput: e.target.value }))}
                  placeholder={tr(english, 'اكتب المبلغ المدفوع...', 'Enter paid amount...')}
                  className="w-full h-9 rounded-lg px-2.5 text-xs font-bold tabular-nums outline-none glass-input"
                />
              </div>
              <div>
                <div className="text-[11px] mb-1" style={{ color: mutedColor }}>
                  {!hasPaidText || diffAmount >= 0 ? tr(english, 'الباقي', 'Change') : tr(english, 'المتبقي', 'Remaining')}
                </div>
                <div className="text-lg font-extrabold tabular-nums mt-1" style={{ color: !hasPaidText ? mutedColor : diffAmount < 0 ? 'var(--status-error)' : 'var(--status-online)' }}>
                  {!hasPaidText ? '—' : `${money(Math.abs(diffAmount))} ${tr(english, 'ج.م', 'EGP')}`}
                </div>
              </div>
            </div>
          </div>

          {/* Single-row buttons: تفريغ | دفع بطاقة F8 | دفع نقدي F5 */}
          <div dir="ltr" className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => updateActiveOrder((ord) => ({ ...ord, cart: [], paidInput: '' }))}
              className="h-14 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer win-btn-slate"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{tr(english, 'تفريغ', 'Clear')}</span>
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => pay('Card')}
              className="h-14 rounded-xl border font-bold text-xs text-white flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
              style={{ background: 'linear-gradient(180deg, #F43F5E 0%, #B91C1C 100%)', borderColor: '#FB7185' }}
            >
              <CreditCard className="w-4 h-4" />
              <div className="leading-tight text-center">
                <div>{tr(english, 'دفع بطاقة', 'Card')}</div>
                <div className="text-[10px] opacity-90">F8</div>
              </div>
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => pay('Cash')}
              className="h-14 rounded-xl border font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer btn-gold-gloss"
            >
              <Banknote className="w-4 h-4" />
              <div className="leading-tight text-center">
                <div>{tr(english, 'دفع نقدي', 'Cash')}</div>
                <div className="text-[10px] opacity-85">F5</div>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Row 3: Collapsible سجل الطلبات السابقة matching PosPage.xaml lines 130-147 */}
      <div className="rounded-2xl border overflow-hidden glass-card">
        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          className="w-full h-11 px-4 flex items-center justify-between cursor-pointer hover:bg-[var(--row-hover)]"
        >
          <div className="flex items-center gap-2 font-bold text-sm">
            <FileText className="w-4 h-4" style={{ color: 'var(--gold)' }} />
            <span>{tr(english, `سجل الطلبات السابقة (${recentHistory.length})`, `Previous orders (${recentHistory.length})`)}</span>
          </div>
          {historyOpen ? <ChevronDown className="w-4 h-4" style={{ color: 'var(--gold)' }} /> : <ChevronUp className="w-4 h-4" style={{ color: 'var(--gold)' }} />}
        </button>

        {historyOpen && (
          <div className="px-4 pb-3 border-t max-h-56 overflow-y-auto" style={{ borderColor: cardBorder }}>
            <div className="grid grid-cols-12 py-2 text-xs font-bold items-center" style={{ color: mutedColor }}>
              <span className="col-span-3">{tr(english, 'رقم الفاتورة', 'Invoice no.')}</span>
              <span className="col-span-3">{tr(english, 'الوقت', 'Time')}</span>
              <span className="col-span-1">{tr(english, 'الدفع', 'Payment')}</span>
              <span className="col-span-2 text-end">{tr(english, 'الإجمالي', 'Total')}</span>
              <span className="col-span-3 text-end" />
            </div>
            <div className="divide-y" style={{ borderColor: cardBorder }}>
              {recentHistory.map((h) => (
                <div key={h.id} className="grid grid-cols-12 py-1.5 text-xs items-center gap-1">
                  <span className="col-span-3 font-mono font-semibold truncate">{h.invoiceNo}</span>
                  <span className="col-span-3 truncate" style={{ color: mutedColor }}>{h.time}</span>
                  <span className="col-span-1 truncate">{h.method}</span>
                  <span className="col-span-2 text-end font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(h.total)}</span>
                  <div className="col-span-3 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setViewSaleModal(h)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer btn-glass"
                    >
                      <Eye className="w-3.5 h-3.5" style={{ color: 'var(--cyan)' }} />
                      <span>{tr(english, 'عرض', 'View')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintSaleModal(h)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer btn-gold-gloss"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>{tr(english, 'طبع الفاتورة', 'Print invoice')}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Windows MessageBox Modal */}
      {boxModal && (
        <div
          className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => {
            if (!boxModal.dismissDisabled) setBoxModal(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border p-5 space-y-4 glass-modal"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-base font-bold" style={{ color: 'var(--gold)' }}>{boxModal.title}</span>
              {!boxModal.dismissDisabled && (
                <button type="button" onClick={() => setBoxModal(null)} className="cursor-pointer opacity-75 hover:opacity-100">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="text-sm whitespace-pre-line leading-relaxed">{boxModal.message}</div>
            <div className="flex items-center justify-end gap-2">
              {boxModal.yesNo ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (boxModal.onNo) {
                        void boxModal.onNo();
                      } else {
                        setBoxModal(null);
                      }
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
                  >
                    {tr(english, 'لا', 'No')}
                  </button>
                  <button
                    type="button"
                    onClick={() => boxModal.onYes?.()}
                    className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                  >
                    {tr(english, 'نعم', 'Yes')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setBoxModal(null)}
                  className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  {tr(english, 'حسناً', 'OK')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Quantity Modal (AddedItemsGrid_MouseDoubleClick parity) */}
      {editQtyModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setEditQtyModal(null)}>
          <div
            className="w-full max-w-sm rounded-2xl border p-5 space-y-3 glass-modal"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold">{tr(english, 'تعديل الكمية', 'Edit quantity')}</h3>
            <div className="text-xs font-semibold">{tr(english, 'الصنف: ', 'Product: ')}{editQtyModal.line.name}</div>
            <div className="text-xs" style={{ color: mutedColor }}>
              {tr(english, 'المتاح في المخزن: ', 'Available stock: ')}{editQtyModal.available}
            </div>
            <input
              type="number"
              step="any"
              value={editQtyModal.value}
              onChange={(e) => setEditQtyModal({ ...editQtyModal, value: e.target.value, error: undefined })}
              className="w-full h-10 rounded-xl px-3 text-sm font-bold outline-none glass-input"
            />
            {editQtyModal.error && <div className="text-xs font-bold" style={{ color: 'var(--status-error)' }}>{editQtyModal.error}</div>}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditQtyModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
              >
                {tr(english, 'إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const q = parseFloat(normalizeDigits(editQtyModal.value));
                  if (!Number.isFinite(q) || q <= 0) {
                    setEditQtyModal({ ...editQtyModal, error: tr(english, 'أدخل كمية صحيحة.', 'Enter a valid quantity.') });
                    return;
                  }
                  if (!editQtyModal.line.isWeighed && Math.floor(q) !== q) {
                    setEditQtyModal({
                      ...editQtyModal,
                      error: tr(english, 'الكمية لازم تكون رقم صحيح (المنتج مش محدد كمنتج بالوزن).', 'Quantity must be a whole number.'),
                    });
                    return;
                  }
                  if (q > editQtyModal.available) {
                    setEditQtyModal({
                      ...editQtyModal,
                      error: tr(english, `الكمية أكبر من المتاح (${editQtyModal.available}).`, `Exceeds available (${editQtyModal.available}).`),
                    });
                    return;
                  }
                  updateActiveOrder((ord) => ({
                    ...ord,
                    cart: ord.cart.map((c) => (c.barcode === editQtyModal.line.barcode ? { ...c, qty: q } : c)),
                  }));
                  setEditQtyModal(null);
                }}
                className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                {tr(english, 'حفظ', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View Invoice Details Modal (ViewSale_Click parity) */}
      {viewSaleModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setViewSaleModal(null)}>
          <div
            className="w-full max-w-xl rounded-2xl border p-5 space-y-4 glass-modal"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5" style={{ color: 'var(--gold)' }} />
                <h3 className="text-lg font-bold">{tr(english, 'تفاصيل الفاتورة', 'Invoice details')}</h3>
              </div>
              <button type="button" onClick={() => setViewSaleModal(null)} className="cursor-pointer opacity-75 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl p-3 text-xs space-y-1 glass-inset">
              <div className="font-bold text-sm">{tr(english, 'فاتورة رقم: ', 'Invoice: ')}{viewSaleModal.invoiceNo}</div>
              <div style={{ color: mutedColor }}>
                {viewSaleModal.time} • {viewSaleModal.method} • {viewSaleModal.cashier}
              </div>
            </div>

            <div className="rounded-xl border overflow-hidden" style={{ borderColor: cardBorder }}>
              <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold glass-inset">
                <span className="col-span-5">{tr(english, 'الصنف', 'Item')}</span>
                <span className="col-span-2 text-center">{tr(english, 'الكمية', 'Qty')}</span>
                <span className="col-span-2 text-center">{tr(english, 'السعر', 'Price')}</span>
                <span className="col-span-3 text-end">{tr(english, 'الإجمالي', 'Total')}</span>
              </div>
              <div className="divide-y max-h-60 overflow-y-auto" style={{ borderColor: cardBorder }}>
                {viewSaleModal.items.map((it, idx) => (
                  <div key={idx} className="grid grid-cols-12 px-3 py-2 text-xs">
                    <span className="col-span-5 font-semibold truncate">{it.name}</span>
                    <span className="col-span-2 text-center tabular-nums">{it.quantity}</span>
                    <span className="col-span-2 text-center tabular-nums">{money(it.unitPrice)}</span>
                    <span className="col-span-3 text-end font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(it.total)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl px-4 py-3 glass-inset">
              <span className="text-sm font-bold">{tr(english, 'إجمالي الفاتورة', 'Invoice total')}</span>
              <span className="text-lg font-extrabold tabular-nums" style={{ color: 'var(--gold)' }}>
                {money(viewSaleModal.total)} {receiptCfg.currency}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setViewSaleModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
              >
                {tr(english, 'إغلاق', 'Close')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = viewSaleModal;
                  setViewSaleModal(null);
                  setPrintSaleModal(target);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                <Printer className="w-4 h-4" />
                <span>{tr(english, 'طبع الفاتورة', 'Print invoice')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Print Receipt Preview Modal (dark smoked glass frame + thermal paper preview inside) */}
      {printSaleModal && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setPrintSaleModal(null)}>
          <div
            className="w-full max-w-md rounded-2xl border p-4 space-y-3 glass-modal"
            style={{ borderColor: 'color-mix(in srgb, var(--gold) 58%, var(--border))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between cg-no-print">
              <div className="flex items-center gap-2">
                <Printer className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                <span className="text-sm font-bold">{tr(english, 'معاينة طباعة الإيصال', 'Receipt Print Preview')}</span>
              </div>
              <button type="button" onClick={() => setPrintSaleModal(null)} className="cursor-pointer opacity-80 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[68vh] overflow-y-auto flex justify-center rounded-xl p-2 glass-inset">
              <div
                className="w-full rounded-xl border p-4 space-y-3 bg-white text-slate-900 shadow-lg cg-print-target"
                style={{
                  maxWidth: `${Math.max(240, Math.round((receiptCfg.paperWidthMm || 80) * 4))}px`,
                  borderColor: '#EAB949',
                  fontSize: `${receiptCfg.fontSize}px`,
                }}
              >
                <div className="text-center border-b border-dashed border-slate-300 pb-3 space-y-1">
                  {receiptCfg.showLogo && (
                    <img src={receiptCfg.logoDataUrl || '/cashier-gold-logo.png'} alt="Logo" className="w-14 h-14 mx-auto object-contain" />
                  )}
                  <div className="font-extrabold" style={{ fontSize: `${receiptCfg.headerFontSize}px` }}>
                    {receiptCfg.storeName || 'Cashier Gold'}
                  </div>
                  {receiptCfg.receiptTitle && <div className="font-bold text-slate-700">{receiptCfg.receiptTitle}</div>}
                  {receiptCfg.receiptSubtitle && <div className="text-xs text-slate-500">{receiptCfg.receiptSubtitle}</div>}
                  {receiptCfg.showStoreInfo && (receiptCfg.storeAddress || receiptCfg.storePhone) && (
                    <div className="text-[11px] text-slate-500">
                      {receiptCfg.storeAddress} {receiptCfg.storePhone}
                    </div>
                  )}
                  {receiptCfg.headerNote && <div className="text-xs text-slate-600">{receiptCfg.headerNote}</div>}
                </div>

                <div className="text-xs space-y-1 border-b border-dashed border-slate-300 pb-2">
                  {receiptCfg.showInvoiceNumber && (
                    <div className="flex justify-between">
                      <span>{receiptCfg.invoiceNumberLabel}</span>
                      <span className="font-mono font-bold">{printSaleModal.invoiceNo}</span>
                    </div>
                  )}
                  {receiptCfg.showDateTime && (
                    <div className="flex justify-between">
                      <span>{receiptCfg.dateTimeLabel}</span>
                      <span>{printSaleModal.time}</span>
                    </div>
                  )}
                  {receiptCfg.showUser && (
                    <div className="flex justify-between">
                      <span>{receiptCfg.userLabel}</span>
                      <span>{printSaleModal.cashier}</span>
                    </div>
                  )}
                  {receiptCfg.showPaymentMethod && (
                    <div className="flex justify-between">
                      <span>{receiptCfg.paymentLabel}</span>
                      <span className="font-bold">{printSaleModal.method}</span>
                    </div>
                  )}
                </div>

                <div className="text-xs space-y-1.5 border-b border-dashed border-slate-300 pb-3">
                  <div className="flex justify-between font-bold text-slate-700">
                    <span>{receiptCfg.itemLabel}</span>
                    <span>{receiptCfg.lineTotalLabel}</span>
                  </div>
                  {printSaleModal.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between gap-2">
                      <span className="truncate">
                        {receiptCfg.showItemNumber ? `${idx + 1}. ` : ''}{it.name}
                        {receiptCfg.showQuantity ? ` × ${it.quantity}` : ''}
                        {receiptCfg.showUnitPrice ? ` (${money(it.unitPrice)})` : ''}
                      </span>
                      {receiptCfg.showLineTotal && <span className="font-bold tabular-nums shrink-0">{money(it.total)}</span>}
                    </div>
                  ))}
                </div>

                {receiptCfg.showTotal && (
                  <div className="flex justify-between text-base font-extrabold border border-slate-900 rounded px-3 py-1.5">
                    <span>{receiptCfg.totalLabel}</span>
                    <span className="tabular-nums">{money(printSaleModal.total)} {receiptCfg.currency}</span>
                  </div>
                )}

                {receiptCfg.showPaidAmount && printSaleModal.paidAmount !== undefined && (
                  <div className="text-xs space-y-1">
                    <div className="flex justify-between">
                      <span>{receiptCfg.paidLabel}</span>
                      <span className="font-bold">{money(printSaleModal.paidAmount)} {receiptCfg.currency}</span>
                    </div>
                    {receiptCfg.showChange && (
                      <div className="flex justify-between">
                        <span>{receiptCfg.changeLabel}</span>
                        <span className="font-bold">{money(Math.abs(printSaleModal.paidAmount - printSaleModal.total))} {receiptCfg.currency}</span>
                      </div>
                    )}
                  </div>
                )}

                {receiptCfg.footerNote && <div className="text-center text-xs text-slate-600">{receiptCfg.footerNote}</div>}
                <div className="text-center text-[11px] font-bold text-amber-700">Designed by Abdulrahman</div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 cg-no-print">
              <button
                type="button"
                onClick={() => setPrintSaleModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer win-btn-slate"
              >
                {tr(english, 'إغلاق', 'Close')}
              </button>
              <button
                type="button"
                onClick={() => triggerCleanPrint(receiptCfg.paperWidthMm)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                <Printer className="w-4 h-4" />
                <span>{tr(english, 'طباعة', 'Print')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// =========================================================================
// 2. WINDOWS SALES PAGE = تقارير الشفتات (SalesPage.xaml & .cs exact parity)
// =========================================================================
interface ShiftRow {
  id: string;
  userName: string;
  dateOnly: string;
  startedAt: string;
  closedAt: string;
  startedText: string;
  closedText: string;
  status: string;
  cashSales: number;
  cardSales: number;
  traderPayments: number;
  shopPurchases: number;
  generalExpenses: number;
}

export const DesktopSalesShiftsPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeReport, setActiveReport] = useState<{ row: ShiftRow; prevActualCash: number } | null>(null);

  const loadShifts = useCallback(async () => {
    setLoading(true);
    try {
      const st = await client.status();
      const real = filterRealBranches(st.branches);
      const branch = selectedBranch || real[0]?.code || '';
      if (!branch) { setShifts([]); return; }
      const allOps = await fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 1000 });
      const events = allOps.events;

      // Collect shift events & correlate transactions chronologically
      const shiftEvents = events.filter((e) => e.entityType === 'Shift');
      const sortedShifts = [...shiftEvents].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      const built: ShiftRow[] = [];
      // Build window pairs or standalone shift records
      for (const ev of sortedShifts) {
        const p = ev.payload;
        const sh = (p.Shift ?? p.shift ?? p) as Record<string, unknown>;
        const startedIso = getStr(sh, 'StartedAt', 'startedAt') || ev.createdAt;
        const closedIso = getStr(sh, 'ClosedAt', 'closedAt');
        const statusRaw = getStr(sh, 'Status', 'status') || (ev.operation === 'Start' ? 'Open' : 'Closed');
        const userName = getStr(p, 'UserName', 'userName') || getStr(p, 'DisplayName', 'displayName');

        const startMs = new Date(startedIso).getTime();
        const endMs = closedIso ? new Date(closedIso).getTime() : Date.now();

        let cashSales = getNum(sh, 'CashSales', 'cashSales');
        let cardSales = getNum(sh, 'CardSales', 'cardSales');
        let traderPayments = getNum(sh, 'TraderPayments', 'traderPayments');
        let shopPurchases = getNum(sh, 'ShopPurchases', 'shopPurchases');
        let generalExpenses = getNum(sh, 'GeneralExpenses', 'generalExpenses');
        const displayName = getStr(p, 'DisplayName', 'displayName');
        const userTargets = new Set([userName, displayName].map((v) => (v || '').trim().toLowerCase()).filter(Boolean));
        const reconcileCash = cashSales === 0;
        const reconcileCard = cardSales === 0;
        const reconcileTrader = traderPayments === 0;
        const reconcileShop = shopPurchases === 0;
        const reconcileGeneral = generalExpenses === 0;

        // Reconcile legacy shift records without mixing another employee's transactions.
        if (reconcileCash || reconcileCard || reconcileTrader || reconcileShop || reconcileGeneral) {
          for (const tx of events) {
            const txMs = new Date(tx.createdAt).getTime();
            if (txMs < startMs || txMs > endMs) continue;
            const txPayload = tx.payload as Record<string, unknown>;
            const txSale = (txPayload.Sale ?? txPayload.sale ?? txPayload) as Record<string, unknown>;
            const txExpense = (txPayload.Expense ?? txPayload.expense ?? txPayload) as Record<string, unknown>;
            const txActor = (tx.userName || getStr(txPayload, 'UserName', 'userName') ||
              getStr(txSale, 'CashierName', 'cashierName') ||
              getStr(txExpense, 'UserName', 'userName') ||
              getStr(txPayload, 'EmployeeName', 'employeeName')).trim().toLowerCase();
            if (!txActor || !userTargets.has(txActor)) continue;

            if ((tx.entityType === 'Sale' || tx.entityType === 'Return') && (reconcileCash || reconcileCard)) {
              const tot = getNum(txSale, 'Total', 'total');
              const m = (getStr(txSale, 'PaymentMethod', 'paymentMethod') || 'Cash').toLowerCase();
              const isRet = tx.entityType === 'Return' || Boolean(txSale.IsReturn ?? txSale.isReturn);
              if (m === 'card' && reconcileCard) cardSales += isRet ? -tot : tot;
              else if (m !== 'card' && reconcileCash) cashSales += isRet ? -tot : tot;
            } else if (tx.entityType === 'ShopPurchase' && reconcileShop) {
              shopPurchases += getNum(txPayload, 'Total', 'total', 'Amount', 'amount', 'Price', 'price');
            } else if (tx.entityType === 'TraderPayment' && reconcileTrader) {
              traderPayments += getNum(txPayload, 'Amount', 'amount', 'Total', 'total');
            } else if (tx.entityType === 'Expense') {
              const desc = getStr(txExpense, 'Description', 'description');
              const amt = getNum(txExpense, 'Amount', 'amount', 'Total', 'total');
              if (desc.startsWith('دفع فاتورة لتاجر:') && reconcileTrader) traderPayments += amt;
              else if (desc.startsWith('شراء منتج للمحل:') && reconcileShop) shopPurchases += amt;
              else if (!desc.startsWith('دفع فاتورة لتاجر:') && !desc.startsWith('شراء منتج للمحل:') && reconcileGeneral) generalExpenses += amt;
            }
          }
          if (reconcileCash) cashSales = Math.max(0, cashSales);
          if (reconcileCard) cardSales = Math.max(0, cardSales);
        }

        built.push({
          id: ev.eventId,
          userName,
          dateOnly: startedIso.slice(0, 10),
          startedAt: startedIso,
          closedAt: closedIso,
          startedText: formatDateTime12(startedIso, english),
          closedText: closedIso ? formatDateTime12(closedIso, english) : '—',
          status: statusRaw,
          cashSales,
          cardSales,
          traderPayments,
          shopPurchases,
          generalExpenses,
        });
      }

      setShifts(built);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [client, english, selectedBranch]);

  useEffect(() => {
    loadShifts();
  }, [loadShifts]);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';

  const openShiftReport = (r: ShiftRow, idx: number) => {
    const prev = shifts.slice(idx + 1).find((x) => x.userName === r.userName);
    const prevActualCash = prev ? prev.cashSales + prev.cardSales - prev.traderPayments - prev.shopPurchases - prev.generalExpenses : 0;
    setActiveReport({ row: r, prevActualCash });
  };

  return (
    <div className="p-4 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">{tr(english, 'تقارير الشفتات', 'Shift reports')}</h1>
        <p className="text-xs mt-1" style={{ color: mutedColor }}>
          {tr(english, 'شفتات الكاشير وأوقات البداية والنهاية وتقرير المصروفات والمبيعات.', 'Cashier shifts, start/end times, expenses, and sales reports.')}
        </p>
      </div>

      <div className="rounded-2xl border overflow-hidden glass-card">
        <div className="grid grid-cols-12 px-4 py-3 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
          <span className="col-span-2">{tr(english, 'اسم المستخدم', 'Username')}</span>
          <span className="col-span-2">{tr(english, 'التاريخ', 'Date')}</span>
          <span className="col-span-3">{tr(english, 'بدأ', 'Started')}</span>
          <span className="col-span-3">{tr(english, 'انتهى', 'Ended')}</span>
          <span className="col-span-1">{tr(english, 'الحالة', 'Status')}</span>
          <span className="col-span-1 text-end">{tr(english, 'التقرير', 'Report')}</span>
        </div>
        <div className="divide-y max-h-[520px] overflow-y-auto" style={{ borderColor: cardBorder }}>
          {loading ? (
            <div className="py-12 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'جارٍ التحميل...', 'Loading...')}</div>
          ) : shifts.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: mutedColor }}>{tr(english, 'لا توجد شفتات مسجلة بعد', 'No shifts recorded yet')}</div>
          ) : (
            shifts.map((r, idx) => {
              const isOpen = r.status.toLowerCase() === 'open';
              return (
                <div key={r.id} className="grid grid-cols-12 px-4 py-2.5 text-xs items-center gap-2">
                  <span className="col-span-2 font-bold truncate">{r.userName}</span>
                  <span className="col-span-2 font-mono truncate" style={{ color: mutedColor }}>{r.dateOnly}</span>
                  <span className="col-span-3 truncate">{r.startedText}</span>
                  <span className="col-span-3 truncate" style={{ color: mutedColor }}>{r.closedText}</span>
                  <span className="col-span-1 font-bold" style={{ color: isOpen ? 'var(--status-online)' : 'var(--status-error)' }}>
                    {isOpen ? tr(english, 'مفتوح', 'Open') : tr(english, 'مغلق', 'Closed')}
                  </span>
                  <div className="col-span-1 text-end">
                    <button
                      type="button"
                      onClick={() => openShiftReport(r, idx)}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold cursor-pointer btn-gold-gloss"
                    >
                      {tr(english, 'فتح التقرير', 'Open report')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Exact تقرير الشفت modal matching SalesPage.xaml.cs lines 35-72 */}
      {activeReport && (() => {
        const r = activeReport.row;
        const totalSalesBeforeExpenses = r.cashSales + r.cardSales;
        // Matches the server's authoritative NetAfterExpenses: trader payments + shop
        // purchases + general/ordinary expenses.
        const totalExpenses = r.traderPayments + r.shopPurchases + r.generalExpenses;
        const actualCash = totalSalesBeforeExpenses - totalExpenses;
        const prevCash = activeReport.prevActualCash;
        const change = prevCash === 0 ? (actualCash > 0 ? 100 : 0) : ((actualCash - prevCash) / prevCash) * 100;
        const up = change >= 0;
        const maxBar = Math.max(1, prevCash, actualCash);

        return (
          <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setActiveReport(null)}>
            <div
              className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border p-5 space-y-3 glass-modal cg-print-target"
              style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xl font-bold">{tr(english, `تقرير شفت ${r.userName}`, `Shift report — ${r.userName}`)}</h3>
                  <div className="text-xs mt-1" style={{ color: mutedColor }}>
                    {r.startedText} — {r.closedText}
                  </div>
                </div>
                <button type="button" onClick={() => setActiveReport(null)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer cg-no-print" aria-label={tr(english, 'إغلاق', 'Close')}>
                  ✕
                </button>
              </div>

              <div className="space-y-2 text-xs">
                {[
                  { icon: 'pay_cash', label: tr(english, 'إجمالي البيع النقدي', 'Total cash sales'), val: r.cashSales, strong: false },
                  { icon: 'pay_card', label: tr(english, 'إجمالي البيع بالبطاقة', 'Total card sales'), val: r.cardSales, strong: false },
                  { icon: 'pay_cash', label: tr(english, 'إجمالي المبيعات قبل خصم المصروفات', 'Total sales before expenses'), val: totalSalesBeforeExpenses, strong: false },
                  { icon: 'trader_bill', label: tr(english, 'دفع فاتورة لتاجر', 'Trader payment'), val: r.traderPayments, strong: false },
                  { icon: 'shop_cost', label: tr(english, 'شراء منتج للمحل', 'Shop purchase'), val: r.shopPurchases, strong: false },
                  { icon: 'expense_log', label: tr(english, 'مصروفات عامة', 'General expenses'), val: r.generalExpenses, strong: false },
                  { icon: 'expense_log', label: tr(english, 'إجمالي المصروفات', 'Total expenses'), val: totalExpenses, strong: false },
                  { icon: 'shift_net', label: tr(english, 'صافي الشفت بعد خصم المصروفات', 'Net shift after expenses'), val: actualCash, strong: true },
                ].map((m) => (
                  <div key={m.label} className="rounded-xl px-4 py-3 flex items-center justify-between glass-inset">
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <DesktopIcon name={m.icon} size={18} />
                      <span>{m.label}</span>
                    </span>
                    <span className="text-base font-extrabold tabular-nums" style={{ color: m.strong ? 'var(--gold)' : undefined }}>
                      {money(m.val)} {tr(english, 'ج.م', 'EGP')}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl p-4 space-y-2 glass-inset">
                <div className="text-sm font-bold">{tr(english, 'مقارنة المبيعات مع آخر يوم بيع لنفس المستخدم', 'Comparison with previous shift for user')}</div>
                <div className="text-xs" style={{ color: mutedColor }}>
                  {tr(
                    english,
                    `النقدية الفعلية اليوم: ${money(actualCash)} ج.م   |   في الشفت السابق: ${money(prevCash)} ج.م`,
                    `Actual cash: ${money(actualCash)} EGP   |   Previous shift: ${money(prevCash)} EGP`
                  )}
                </div>
                <div className="flex items-center justify-center gap-2 py-1" style={{ color: up ? 'var(--status-online)' : 'var(--status-error)' }}>
                  {up ? <TrendingUp className="w-6 h-6" /> : <TrendingDown className="w-6 h-6" />}
                  <span className="text-2xl font-extrabold">{Math.abs(change).toFixed(1)}%</span>
                </div>
                <div className="w-full h-3 rounded-full overflow-hidden glass-input">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, Math.round((actualCash / maxBar) * 100)))}%`, backgroundColor: 'var(--gold)' }} />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1 cg-no-print">
                <button
                  type="button"
                  onClick={() => setActiveReport(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass"
                >
                  {tr(english, 'إغلاق', 'Close')}
                </button>
                <button
                  type="button"
                  onClick={() => triggerCleanPrint()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  <Printer className="w-4 h-4" />
                  <span>{tr(english, 'طباعة التقرير', 'Print report')}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

// =========================================================================
// 3. WINDOWS RETURNS PAGE (ReturnsPage.xaml + سجل المرتجعات scoped by role/shift)
// =========================================================================
interface ReturnSaleRow {
  eventId: string;
  invoiceNo: string;
  dateText: string;
  total: number;
  paymentLabel: string;
  items: Array<{ barcode: string; name: string; soldQty: number; returnedQty: number; unitPrice: number }>;
}

interface ReturnLogRow {
  id: string;
  returnNo: string;
  originalInvoiceNo: string;
  userName: string;
  branchCode: string;
  total: number;
  createdAt: string;
  dateText: string;
  items: Array<{ barcode: string; name: string; qty: number; unitPrice: number }>;
}

function getActiveShiftStartForReturn(
  events: MobileEvent[],
  latestShiftStatus?: string,
  latestStartedAt?: string,
  targetUser?: string | string[]
): number | null {
  const userTargets = new Set(
    (Array.isArray(targetUser) ? targetUser : [targetUser])
      .map((v) => (v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const shifts = events
    .filter((e) => e.entityType === 'Shift')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  for (const ev of shifts) {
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

  if (latestShiftStatus === 'Open' && latestStartedAt) {
    const t = new Date(latestStartedAt).getTime();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export const DesktopReturnsPanel: React.FC<{
  session: SessionData;
  english: boolean;
  darkTheme: boolean;
  selectedBranch: string;
  onSessionUpdate: (s: SessionData | null) => void;
}> = ({ session, english, darkTheme, selectedBranch, onSessionUpdate }) => {
  const client = useMemo(() => createClient(session, onSessionUpdate), [session, onSessionUpdate]);
  const [sales, setSales] = useState<ReturnSaleRow[]>([]);
  const [returnLogs, setReturnLogs] = useState<ReturnLogRow[]>([]);
  const [activeTab, setActiveTab] = useState<'create' | 'log'>('create');
  const [search, setSearch] = useState('');
  const [selectedSale, setSelectedSale] = useState<ReturnSaleRow | null>(null);
  const [returnQtys, setReturnQtys] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Log filters (Owner gets user selector + date/time filters across all history)
  const [logSearch, setLogSearch] = useState('');
  const [logUserFilter, setLogUserFilter] = useState('ALL');
  const [logFromDate, setLogFromDate] = useState('');
  const [logFromTime, setLogFromTime] = useState('');
  const [logToDate, setLogToDate] = useState('');
  const [logToTime, setLogToTime] = useState('');
  const [selectedLog, setSelectedLog] = useState<ReturnLogRow | null>(null);

  const isOwner = isOwnerOrAdmin(session.role);
  void darkTheme;

  const loadSales = useCallback(
    async (filterText = '') => {
      try {
        const st = await client.status();
        const real = filterRealBranches(st.branches);
        const branch = selectedBranch;
        if (!branch) { setSales([]); return; }
        const [ops, summary] = await Promise.all([
          fetchMobileOperationsCompat(client, real, branch, undefined, { limit: 1200 }),
          client.mobileSummary(branch).catch(() => null),
        ]);

        const returnedByInvoice = new Map<string, Map<string, number>>();
        const meUser = (session.username || '').trim().toLowerCase();
        const meDisplay = (session.displayName || '').trim().toLowerCase();
        const currentShift = isOwner ? summary?.latestShift : summary?.userLatestShift;
        const openStart = getActiveShiftStartForReturn(
          ops.events,
          currentShift?.status,
          currentShift?.startedAt,
          isOwner ? undefined : [session.username, session.displayName]
        );

        const logs: ReturnLogRow[] = [];

        for (const ev of ops.events) {
          if (ev.entityType !== 'Return') continue;
          const p = ev.payload as Record<string, unknown>;
          const rObj = (p.Return ?? p.return ?? p) as Record<string, unknown>;
          const invRef = getStr(rObj, 'OriginalInvoiceNo', 'originalInvoiceNo', 'InvoiceNo', 'invoiceNo').trim();
          const retItems = extractItems(ev.payload);

          if (invRef) {
            if (!returnedByInvoice.has(invRef)) returnedByInvoice.set(invRef, new Map());
            const inner = returnedByInvoice.get(invRef)!;
            for (const it of retItems) {
              const bc = it.barcode.trim();
              if (!bc) continue;
              inner.set(bc, Math.round(((inner.get(bc) ?? 0) + Math.abs(it.quantity) + Number.EPSILON) * 1000) / 1000);
            }
          }

          const evUser =
            getStr(p, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName', 'CreatedBy', 'createdBy') ||
            getStr(rObj, 'UserName', 'userName', 'EmployeeName', 'employeeName', 'CashierName', 'cashierName') ||
            tr(english, 'غير محدد', 'Unknown');

          const evUserLow = evUser.trim().toLowerCase();
          const created = ev.createdAt || getStr(rObj, 'CreatedAt', 'createdAt');
          const evMs = new Date(created).getTime();

          // Role + shift scoping for Returns Log:
          // Owner sees all chronological returns; Cashier/Manager sees only their own open-shift returns
          if (!isOwner) {
            if (openStart === null) continue;
            if (Number.isFinite(evMs) && evMs < openStart) continue;
            if (evUserLow && evUserLow !== meUser && evUserLow !== meDisplay) continue;
          }

          const totalVal =
            Math.abs(getNum(rObj, 'Total', 'total', 'RefundTotal', 'refundTotal')) ||
            retItems.reduce((acc, it) => acc + Math.abs(it.quantity) * it.unitPrice, 0);

          logs.push({
            id: ev.eventId,
            returnNo: getStr(rObj, 'ReturnNo', 'returnNo') || `RET-${ev.eventId.slice(0, 6)}`,
            originalInvoiceNo: invRef || '—',
            userName: evUser,
            branchCode: ev.branchCode || branch,
            total: totalVal,
            createdAt: created,
            dateText: formatDateTime12(created, english),
            items: retItems.map((it) => ({
              barcode: it.barcode,
              name: it.name,
              qty: Math.abs(it.quantity),
              unitPrice: it.unitPrice,
            })),
          });
        }

        logs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setReturnLogs(logs);

        const q = filterText.trim().toLowerCase();
        const rows: ReturnSaleRow[] = [];
        for (const ev of ops.events) {
          if (ev.entityType !== 'Sale') continue;
          const s = (ev.payload.Sale ?? ev.payload.sale ?? ev.payload) as Record<string, unknown>;
          if (s.IsReturn ?? s.isReturn) continue;
          const invNo = (getStr(s, 'InvoiceNo', 'invoiceNo') || ev.eventId.slice(0, 8)).trim();
          if (q && !invNo.toLowerCase().includes(q)) continue;
          const retMap = returnedByInvoice.get(invNo);
          const merged = new Map<string, { barcode: string; name: string; soldQty: number; returnedQty: number; unitPrice: number }>();
          for (const it of extractItems(ev.payload)) {
            const bc = it.barcode.trim();
            if (!bc || !(it.quantity > 0)) continue;
            const prev = merged.get(bc);
            if (prev) {
              prev.soldQty = Math.round((prev.soldQty + it.quantity + Number.EPSILON) * 1000) / 1000;
            } else {
              merged.set(bc, {
                barcode: bc,
                name: it.name,
                soldQty: Math.round((it.quantity + Number.EPSILON) * 1000) / 1000,
                returnedQty: retMap?.get(bc) ?? 0,
                unitPrice: it.unitPrice,
              });
            }
          }
          const mRaw = getStr(s, 'PaymentMethod', 'paymentMethod') || 'Cash';
          rows.push({
            eventId: ev.eventId,
            invoiceNo: invNo,
            dateText: formatDateTime12(ev.createdAt || getStr(s, 'CreatedAt', 'createdAt'), english),
            total: getNum(s, 'Total', 'total'),
            paymentLabel: mRaw.toLowerCase() === 'card' ? tr(english, 'بطاقة', 'Card') : tr(english, 'نقدي', 'Cash'),
            items: [...merged.values()],
          });
        }
        setSales(rows.slice(0, 200));
      } catch {
        // ignore
      }
    },
    [client, english, isOwner, selectedBranch, session.displayName, session.username]
  );

  useEffect(() => {
    loadSales();
  }, [loadSales]);

  const selectSale = (r: ReturnSaleRow) => {
    setSelectedSale(r);
    const init: Record<string, string> = {};
    for (const it of r.items) init[it.barcode] = '0';
    setReturnQtys(init);
    const anyLeft = r.items.some((it) => it.soldQty - it.returnedQty > 1e-6);
    setStatusMsg(anyLeft ? '' : tr(english, 'كل أصناف هذه الفاتورة مرتجعة بالكامل.', 'All items on this invoice are already returned.'));
  };

  const executeReturn = async () => {
    if (!selectedSale) return;
    const picked: Array<{ barcode: string; name: string; qty: number; unitPrice: number }> = [];
    for (const it of selectedSale.items) {
      const rem = Math.round((Math.max(0, it.soldQty - it.returnedQty) + Number.EPSILON) * 1000) / 1000;
      if (rem <= 0) continue;
      const rawQty = (returnQtys[it.barcode] || '0')
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/[٫،,]/g, '.');
      const val = Math.round(((parseFloat(rawQty) || 0) + Number.EPSILON) * 1000) / 1000;
      if (val <= 0) continue;
      if (val > rem + 1e-6) {
        setStatusMsg(tr(english, `الكمية أكبر من المتاح للصنف: ${it.name}`, `Quantity exceeds available for: ${it.name}`));
        setConfirmOpen(false);
        return;
      }
      const clampedQty = Math.round((Math.min(val, rem) + Number.EPSILON) * 1000) / 1000;
      picked.push({ barcode: it.barcode, name: it.name, qty: clampedQty, unitPrice: it.unitPrice });
    }
    if (picked.length === 0) {
      setStatusMsg(tr(english, 'حدد كمية مرتجع على الأقل.', 'Specify at least one return quantity.'));
      setConfirmOpen(false);
      return;
    }

    try {
      const res = await client.createMobileReturn({
        requestId: crypto.randomUUID(),
        branchCode: selectedBranch,
        originalInvoiceNo: selectedSale.invoiceNo,
        items: picked.map((p) => ({ barcode: p.barcode, quantity: p.qty })),
      });
      const retNo = res.invoiceNo || `RET-${Date.now().toString().slice(-5)}`;
      setStatusMsg(tr(english, `تم تنفيذ المرتجع بنجاح. رقم مستند المرتجع: ${retNo}`, `Return completed. Reference: ${retNo}`));
      setSelectedSale(null);
      setConfirmOpen(false);
      await loadSales(search);
    } catch (err) {
      setStatusMsg(trErrMessage(english, err, 'تعذر تنفيذ المرتجع.', 'Return failed.'));
      setConfirmOpen(false);
    }
  };

  const logUserOptions = useMemo(() => {
    const s = new Set<string>();
    returnLogs.forEach((r) => {
      if (r.userName) s.add(r.userName);
    });
    return [...s];
  }, [returnLogs]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return returnLogs.filter((r) => {
      if (isOwner && logUserFilter !== 'ALL' && r.userName !== logUserFilter) return false;
      if (q && !r.returnNo.toLowerCase().includes(q) && !r.originalInvoiceNo.toLowerCase().includes(q) && !r.userName.toLowerCase().includes(q)) return false;
      if (isOwner) {
        const ms = new Date(r.createdAt).getTime();
        if (logFromDate) {
          const bound = new Date(`${logFromDate}T${logFromTime || '00:00'}:00`).getTime();
          if (Number.isFinite(bound) && ms < bound) return false;
        }
        if (logToDate) {
          const bound = new Date(`${logToDate}T${logToTime || '23:59'}:59`).getTime();
          if (Number.isFinite(bound) && ms > bound) return false;
        }
      }
      return true;
    });
  }, [isOwner, logFromDate, logFromTime, logSearch, logToDate, logToTime, logUserFilter, returnLogs]);

  const cardBorder = 'var(--border)';
  const mutedColor = 'var(--text-muted)';

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">{tr(english, 'المرتجعات', 'Returns')}</h1>
          <p className="text-xs mt-1" style={{ color: mutedColor }}>
            {tr(english, 'إرجاع جزئي أو كلي لأصناف فاتورة بيع مع سجل المرتجعات.', 'Partial or full return of sale items with returns log.')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('create')}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer ${activeTab === 'create' ? 'btn-gold-gloss' : 'btn-glass'}`}
          >
            {tr(english, 'تنفيذ مرتجع', 'Process return')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('log')}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer ${activeTab === 'log' ? 'btn-gold-gloss' : 'btn-glass'}`}
          >
            {tr(english, `سجل المرتجعات (${returnLogs.length})`, `Returns log (${returnLogs.length})`)}
          </button>
        </div>
      </div>

      {activeTab === 'create' ? (
        <>
          <div className="rounded-2xl border p-4 space-y-3 glass-card">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tr(english, 'ابحث برقم الفاتورة...', 'Search by invoice number...')}
                className="w-72 h-10 rounded-xl px-3 text-xs outline-none glass-input"
              />
              <button
                type="button"
                onClick={() => loadSales(search)}
                className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{tr(english, 'بحث', 'Search')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  loadSales('');
                }}
                className="px-4 h-10 rounded-xl text-xs font-bold cursor-pointer btn-glass"
              >
                {tr(english, 'عرض الكل', 'Show all')}
              </button>
            </div>

            <div className="rounded-xl border overflow-hidden" style={{ borderColor: cardBorder }}>
              <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
                <span className="col-span-4">{tr(english, 'رقم الفاتورة', 'Invoice no.')}</span>
                <span className="col-span-4">{tr(english, 'التاريخ', 'Date')}</span>
                <span className="col-span-2">{tr(english, 'الإجمالي', 'Total')}</span>
                <span className="col-span-2 text-end">{tr(english, 'طريقة الدفع', 'Payment')}</span>
              </div>
              <div className="divide-y max-h-52 overflow-y-auto" style={{ borderColor: cardBorder }}>
                {sales.map((r) => (
                  <button
                    key={r.eventId}
                    type="button"
                    onClick={() => selectSale(r)}
                    className="w-full grid grid-cols-12 px-3 py-2 text-xs text-start cursor-pointer hover:bg-[var(--row-hover)]"
                    style={selectedSale?.eventId === r.eventId ? { backgroundColor: 'color-mix(in srgb, var(--gold) 15%, transparent)' } : undefined}
                  >
                    <span className="col-span-4 font-mono font-semibold">{r.invoiceNo}</span>
                    <span className="col-span-4" style={{ color: mutedColor }}>{r.dateText}</span>
                    <span className="col-span-2 font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.total)}</span>
                    <span className="col-span-2 text-end">{r.paymentLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {selectedSale && selectedSale.items.some((it) => it.soldQty - it.returnedQty > 0) && (
            <div className="rounded-2xl border p-4 space-y-3 glass-card-gold">
              <div className="flex items-center justify-between">
                <div className="text-base font-bold">{tr(english, `فاتورة ${selectedSale.invoiceNo}`, `Invoice ${selectedSale.invoiceNo}`)}</div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSale(null);
                    setStatusMsg('');
                  }}
                  className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer"
                  aria-label={tr(english, 'إغلاق', 'Close')}
                >
                  ✕
                </button>
              </div>
              <div className="text-xs" style={{ color: mutedColor }}>
                {tr(english, 'حدد كمية المرتجع لكل صنف (صفر يعني لا يوجد مرتجع لهذا الصنف)', 'Set return quantity per item (0 = no return)')}
              </div>

              <div className="rounded-xl border overflow-hidden" style={{ borderColor: cardBorder }}>
                <div className="grid grid-cols-12 px-3 py-2 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
                  <span className="col-span-4">{tr(english, 'الصنف', 'Item')}</span>
                  <span className="col-span-2 text-center">{tr(english, 'الكمية المباعة', 'Sold qty')}</span>
                  <span className="col-span-2 text-center">{tr(english, 'مرتجع سابقًا', 'Prev returned')}</span>
                  <span className="col-span-2 text-center">{tr(english, 'المتاح للإرجاع', 'Remaining')}</span>
                  <span className="col-span-2 text-end">{tr(english, 'كمية المرتجع الآن', 'Return now')}</span>
                </div>
                <div className="divide-y max-h-56 overflow-y-auto" style={{ borderColor: cardBorder }}>
                  {selectedSale.items
                    .filter((it) => it.soldQty - it.returnedQty > 0)
                    .map((it) => {
                      const rem = it.soldQty - it.returnedQty;
                      return (
                        <div key={it.barcode} className="grid grid-cols-12 px-3 py-2 text-xs items-center">
                          <span className="col-span-4 font-bold truncate">{it.name}</span>
                          <span className="col-span-2 text-center tabular-nums">{it.soldQty}</span>
                          <span className="col-span-2 text-center tabular-nums" style={{ color: mutedColor }}>{it.returnedQty}</span>
                          <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: 'var(--status-online)' }}>{rem}</span>
                          <div className="col-span-2 text-end">
                            <input
                              type="number"
                              min="0"
                              max={rem}
                              step="any"
                              value={returnQtys[it.barcode] ?? '0'}
                              onChange={(e) => setReturnQtys((prev) => ({ ...prev, [it.barcode]: e.target.value }))}
                              className="w-24 h-8 rounded-lg px-2 text-center text-xs font-bold outline-none glass-input"
                            />
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  className="px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss"
                >
                  {tr(english, 'تنفيذ المرتجع', 'Execute return')}
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-3">
          <div className="rounded-2xl border p-4 glass-card space-y-2.5" style={{ borderColor: cardBorder }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold" style={{ color: mutedColor }}>
                {isOwner
                  ? tr(english, 'سجل المرتجعات الكامل — يعرض جميع المرتجعات بالترتيب مع التصفية حسب المستخدم أو التاريخ والوقت.', 'Full chronological returns log with single-user & date/time filters.')
                  : tr(english, 'سجل مرتجعاتك في الشفت المفتوح حالياً — يختفي بمجرد تقفيل الشفت.', 'Your returns during current open shift — cleared automatically on shift close.')}
              </div>
            </div>

            <div className={`grid grid-cols-1 ${isOwner ? 'md:grid-cols-6' : 'md:grid-cols-2'} gap-2 text-xs`}>
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={tr(english, 'بحث برقم المرتجع أو الفاتورة...', 'Search return or invoice no...')}
                className="h-9 rounded-xl px-3 outline-none glass-input"
              />
              {isOwner && (
                <>
                  <select value={logUserFilter} onChange={(e) => setLogUserFilter(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input">
                    <option value="ALL">{tr(english, 'كل المستخدمين (بالترتيب)', 'All users (chronological)')}</option>
                    {logUserOptions.map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </select>
                  <input type="date" value={logFromDate} onChange={(e) => setLogFromDate(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'من تاريخ', 'From date')} />
                  <input type="time" value={logFromTime} onChange={(e) => setLogFromTime(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'من وقت', 'From time')} />
                  <input type="date" value={logToDate} onChange={(e) => setLogToDate(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'إلى تاريخ', 'To date')} />
                  <input type="time" value={logToTime} onChange={(e) => setLogToTime(e.target.value)} className="h-9 rounded-xl px-3 outline-none glass-input" title={tr(english, 'إلى وقت', 'To time')} />
                </>
              )}
            </div>
          </div>

          <div className="rounded-2xl border overflow-hidden glass-card" style={{ borderColor: cardBorder }}>
            <div className="grid grid-cols-12 px-4 py-2.5 text-xs font-bold border-b glass-inset" style={{ borderColor: cardBorder }}>
              <span className="col-span-2">{tr(english, 'رقم المرتجع', 'Return no.')}</span>
              <span className="col-span-2">{tr(english, 'الفاتورة الأصلية', 'Original invoice')}</span>
              <span className="col-span-2">{tr(english, 'المستخدم', 'User')}</span>
              <span className="col-span-2 text-center">{tr(english, 'الإجمالي', 'Refund')}</span>
              <span className="col-span-3">{tr(english, 'التاريخ والوقت', 'Date & Time')}</span>
              <span className="col-span-1 text-end">{tr(english, 'التفاصيل', 'View')}</span>
            </div>
            <div className="divide-y divide-slate-400/15 max-h-[440px] overflow-y-auto">
              {filteredLogs.length === 0 ? (
                <div className="py-10 text-center text-xs" style={{ color: mutedColor }}>
                  {isOwner
                    ? tr(english, 'لا توجد مرتجعات مطابقة.', 'No matching return records.')
                    : tr(english, 'لا توجد مرتجعات لك في الشفت الحالي.', 'No returns for your account in current open shift.')}
                </div>
              ) : (
                filteredLogs.map((r) => (
                  <div key={r.id} className="grid grid-cols-12 px-4 py-2.5 text-xs items-center gap-1">
                    <span className="col-span-2 font-mono font-semibold truncate">{r.returnNo}</span>
                    <span className="col-span-2 font-mono truncate">{r.originalInvoiceNo}</span>
                    <span className="col-span-2 font-semibold truncate">{r.userName}</span>
                    <span className="col-span-2 text-center font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(r.total)}</span>
                    <span className="col-span-3 text-[11px]" style={{ color: mutedColor }}>{r.dateText}</span>
                    <div className="col-span-1 text-end">
                      <button type="button" onClick={() => setSelectedLog(r)} className="px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer btn-glass">
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-bold glass-inset" style={{ color: 'var(--cyan)' }}>
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="w-6 h-6 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>✕</button>
        </div>
      )}

      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setSelectedLog(null)}>
          <div className="w-full max-w-lg rounded-2xl border p-5 space-y-3 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold" style={{ color: 'var(--gold)' }}>
                {tr(english, `تفاصيل المرتجع ${selectedLog.returnNo}`, `Return details ${selectedLog.returnNo}`)}
              </h3>
              <button type="button" onClick={() => setSelectedLog(null)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>
                ✕
              </button>
            </div>
            <div className="text-xs space-y-1" style={{ color: mutedColor }}>
              <div>{tr(english, `الفاتورة الأصلية: ${selectedLog.originalInvoiceNo}`, `Original Invoice: ${selectedLog.originalInvoiceNo}`)}</div>
              <div>{tr(english, `بواسطة: ${selectedLog.userName} · ${selectedLog.dateText}`, `By: ${selectedLog.userName} · ${selectedLog.dateText}`)}</div>
            </div>
            <div className="divide-y divide-slate-400/15 max-h-60 overflow-y-auto rounded-xl border p-2 glass-inset" style={{ borderColor: cardBorder }}>
              {selectedLog.items.map((it, idx) => (
                <div key={`${it.barcode}-${idx}`} className="py-2 flex items-center justify-between text-xs">
                  <span className="font-semibold truncate">{it.name} × {it.qty}</span>
                  <span className="font-bold tabular-nums" style={{ color: 'var(--gold)' }}>{money(it.qty * it.unitPrice)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/38 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={() => setConfirmOpen(false)}>
          <div className="w-full max-w-md rounded-2xl border p-5 space-y-4 glass-modal" style={{ borderColor: 'color-mix(in srgb, var(--gold) 65%, var(--border))' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold" style={{ color: 'var(--gold)' }}>Cashier Gold</h3>
              <button type="button" onClick={() => setConfirmOpen(false)} className="w-7 h-7 rounded-lg bg-rose-500/20 text-rose-400 flex items-center justify-center font-bold cursor-pointer" aria-label={tr(english, 'إغلاق', 'Close')}>
                ✕
              </button>
            </div>
            <p className="text-sm">
              {tr(english, 'هل تريد تنفيذ هذا المرتجع؟ سيتم إعادة الكمية للمخزون وخصم المبلغ من شيفت اليوم.', 'Confirm return? Stock will be restored and deducted from shift.')}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmOpen(false)} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer btn-glass">
                {tr(english, 'لا', 'No')}
              </button>
              <button type="button" onClick={executeReturn} className="px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer btn-gold-gloss">
                {tr(english, 'نعم', 'Yes')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
