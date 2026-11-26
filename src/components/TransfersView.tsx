import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Eye, Plus, RefreshCw, X } from 'lucide-react';
import { createClient } from '../api';
import { tr } from '../i18n';
import type { BranchStatus, MobileEvent, SessionData } from '../types';
import { extractItems, formatDateTime, getStr, type InvoiceItemLine } from '../utils/events';

interface Props {
  session: SessionData;
  english: boolean;
  selectedBranch: string;
  onSelectBranch: (code: string) => void;
  onSessionUpdate: (s: SessionData | null) => void;
}

interface ParsedTransfer {
  eventId: string;
  fromBranch: string;
  toBranch: string;
  status: string;
  createdAt: string;
  items: InvoiceItemLine[];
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [detailTransfer, setDetailTransfer] = useState<ParsedTransfer | null>(null);

  // Create transfer form
  const [showForm, setShowForm] = useState(false);
  const [fromBranch, setFromBranch] = useState(selectedBranch || '');
  const [toBranch, setToBranch] = useState('');
  const [barcode, setBarcode] = useState('');
  const [itemName, setItemName] = useState('');
  const [qty, setQty] = useState('1');
  const [submitting, setSubmitting] = useState(false);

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
      setBranches(st.branches);
      if (!fromBranch && st.branches[0]?.code) setFromBranch(st.branches[0].code);
      if (!toBranch && st.branches[1]?.code) setToBranch(st.branches[1].code);
      const res = await client.mobileOperations(branchFilter || 'ALL', 'Transfer', { limit: 300 });
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تحميل التحويلات', 'Failed to load transfers'));
    } finally {
      setLoading(false);
    }
  }, [client, branchFilter, fromBranch, toBranch, english]);

  useEffect(() => {
    load();
  }, [load]);

  const branchNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of branches) m.set(b.code.toUpperCase(), b.name || b.code);
    return m;
  }, [branches]);

  const transfers: ParsedTransfer[] = useMemo(() => {
    return events.map((ev) => {
      const p = ev.payload;
      return {
        eventId: ev.eventId,
        fromBranch: getStr(p, 'FromBranchCode', 'fromBranchCode') || ev.branchCode,
        toBranch: getStr(p, 'ToBranchCode', 'toBranchCode', 'DestinationBranchCode') || '—',
        status: getStr(p, 'Status', 'status') || (english ? 'Completed' : 'مكتمل'),
        createdAt: getStr(p, 'CreatedAt', 'createdAt') || ev.createdAt,
        items: extractItems(p),
      };
    });
  }, [events, english]);

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromBranch || !toBranch || fromBranch === toBranch) {
      setError(tr(english, 'اختر فرعين مختلفين للتحويل', 'Choose two different branches'));
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      await client.createMobileOperation({
        requestId: crypto.randomUUID(),
        branchCode: fromBranch,
        entityType: 'Transfer',
        operation: 'Create',
        payload: {
          FromBranchCode: fromBranch,
          ToBranchCode: toBranch,
          Status: 'مكتمل',
          CreatedAt: new Date().toISOString(),
          Items: [{ Barcode: barcode.trim(), Name: itemName.trim() || barcode.trim(), Quantity: Number(qty) || 1 }],
        },
      });
      setMessage(tr(english, `تم تنفيذ التحويل من ${fromBranch} إلى ${toBranch}.`, `Transfer completed from ${fromBranch} to ${toBranch}.`));
      setShowForm(false);
      setBarcode('');
      setItemName('');
      setQty('1');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr(english, 'تعذّر تنفيذ التحويل', 'Transfer failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {tr(english, 'التحويلات بين الفروع', 'Branch Transfers')}
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {tr(english, 'متابعة تحويلات البضائع بين فروع الشركة والكميات وحالة التحويل', 'Monitor transfers between branches with items, quantities & statuses')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={branchFilter}
            onChange={(e) => {
              setBranchFilter(e.target.value);
              if (e.target.value !== 'ALL') onSelectBranch(e.target.value);
            }}
            className="rounded-xl px-3 py-2 text-xs font-semibold border outline-none glass-card"
            style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <option value="ALL">{tr(english, 'كل الفروع', 'All branches')}</option>
            {branches.map((b) => <option key={b.code} value={b.code}>{b.name || b.code}</option>)}
          </select>

          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
            style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
          >
            <Plus className="w-4 h-4" />
            {tr(english, 'تحويل جديد', 'New transfer')}
          </button>
          <button type="button" onClick={load} disabled={loading} className="p-2 rounded-xl border cursor-pointer glass-card" style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {showForm && (
        <form onSubmit={submitTransfer} className="rounded-2xl p-4 border glass-card space-y-3" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)' }}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'تحويل أصناف بين فروع الشركة', 'Transfer Items Between Branches')}</h3>
            <button type="button" onClick={() => setShowForm(false)} className="text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>{tr(english, 'إغلاق', 'Close')}</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <select value={fromBranch} onChange={(e) => setFromBranch(e.target.value)} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              {branches.map((b) => <option key={b.code} value={b.code}>{tr(english, 'من:', 'From:')} {b.name || b.code}</option>)}
            </select>
            <select value={toBranch} onChange={(e) => setToBranch(e.target.value)} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              <option value="">{tr(english, 'إلى فرع...', 'To branch...')}</option>
              {branches.filter((b) => b.code !== fromBranch).map((b) => <option key={b.code} value={b.code}>{tr(english, 'إلى:', 'To:')} {b.name || b.code}</option>)}
            </select>
            <input required value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder={tr(english, 'الباركود', 'Barcode')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder={tr(english, 'اسم الصنف', 'Item name')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
            <input required type="number" min="1" step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={tr(english, 'الكمية', 'Quantity')} className="rounded-xl px-3 py-2 text-xs border outline-none" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-primary)' }} />
          </div>
          <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl text-xs font-bold cursor-pointer" style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}>
            {submitting ? tr(english, 'جاري التحويل...', 'Transferring...') : tr(english, 'تنفيذ التحويل', 'Submit Transfer')}
          </button>
        </form>
      )}

      {message && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-online)', color: 'var(--status-online)' }}>{message}</div>}
      {error && <div className="p-3 rounded-xl border text-xs glass-card" style={{ borderColor: 'var(--status-error)', color: 'var(--status-error)' }}>{error}</div>}

      <div className="rounded-2xl border glass-card overflow-hidden" style={{ borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع المرسل', 'From Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الفرع المستلم', 'To Branch')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'الأصناف والكميات', 'Items & Quantities')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'حالة التحويل', 'Status')}</th>
                <th className="py-3 px-3 text-start">{tr(english, 'تاريخ التحويل', 'Date')}</th>
                <th className="py-3 px-3 text-center">{tr(english, 'التفاصيل', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {transfers.length === 0 ? (
                <tr><td colSpan={6} className="py-8 text-center" style={{ color: 'var(--text-muted)' }}>{loading ? tr(english, 'جاري التحميل...', 'Loading...') : tr(english, 'لا توجد تحويلات مسجلة', 'No transfers')}</td></tr>
              ) : (
                transfers.map((t) => (
                  <tr
                    key={t.eventId}
                    onClick={() => setDetailTransfer(t)}
                    className="border-b cursor-pointer hover:bg-white/5"
                    style={{ borderColor: 'color-mix(in srgb, var(--border) 50%, transparent)' }}
                  >
                    <td className="py-3 px-3 font-semibold" style={{ color: 'var(--cyan)' }}>
                      {branchNameMap.get(t.fromBranch.toUpperCase()) || t.fromBranch}
                    </td>
                    <td className="py-3 px-3 font-semibold" style={{ color: 'var(--gold)' }}>
                      {branchNameMap.get(t.toBranch.toUpperCase()) || t.toBranch}
                    </td>
                    <td className="py-3 px-3" style={{ color: 'var(--text-primary)' }}>
                      {t.items.map((i) => `${i.name} (×${i.quantity})`).join('، ') || '—'}
                    </td>
                    <td className="py-3 px-3">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold" style={{ backgroundColor: 'color-mix(in srgb, var(--status-online) 16%, transparent)', color: 'var(--status-online)' }}>
                        {t.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono" style={{ color: 'var(--text-muted)' }}>{formatDateTime(t.createdAt)}</td>
                    <td className="py-3 px-3 text-center">
                      <button type="button" onClick={(ev) => { ev.stopPropagation(); setDetailTransfer(t); }} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--border)', color: 'var(--cyan)' }}>
                        <Eye className="w-3.5 h-3.5" />
                        {tr(english, 'عرض', 'View')}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {detailTransfer && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setDetailTransfer(null)}>
          <div className="w-full max-w-xl rounded-2xl p-5 border glass-card space-y-4" style={{ borderColor: 'color-mix(in srgb, var(--gold) 45%, transparent)', backgroundColor: 'var(--surface)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4" style={{ color: 'var(--gold)' }} />
                <h3 className="text-base font-bold" style={{ color: 'var(--gold)' }}>{tr(english, 'تفاصيل التحويل', 'Transfer Details')}</h3>
              </div>
              <button type="button" onClick={() => setDetailTransfer(null)} className="p-1.5 rounded-lg cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع المرسل', 'From Branch')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--cyan)' }}>{branchNameMap.get(detailTransfer.fromBranch.toUpperCase()) || detailTransfer.fromBranch}</div>
              </div>
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                <div style={{ color: 'var(--text-muted)' }}>{tr(english, 'الفرع المستلم', 'To Branch')}</div>
                <div className="font-bold mt-0.5" style={{ color: 'var(--gold)' }}>{branchNameMap.get(detailTransfer.toBranch.toUpperCase()) || detailTransfer.toBranch}</div>
              </div>
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    <th className="py-2 px-3 text-start">{tr(english, 'الباركود', 'Barcode')}</th>
                    <th className="py-2 px-3 text-start">{tr(english, 'الصنف', 'Item')}</th>
                    <th className="py-2 px-3 text-start">{tr(english, 'الكمية', 'Quantity')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailTransfer.items.map((item, idx) => (
                    <tr key={idx} className="border-b" style={{ borderColor: 'color-mix(in srgb, var(--border) 40%, transparent)' }}>
                      <td className="py-2 px-3 font-mono">{item.barcode}</td>
                      <td className="py-2 px-3">{item.name}</td>
                      <td className="py-2 px-3 font-bold" style={{ color: 'var(--gold)' }}>{item.quantity}</td>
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
