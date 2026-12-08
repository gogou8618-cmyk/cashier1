export interface StoredLocalBackupSnapshot {
  id: string;
  payload: string;
  savedAt: number;
  companyCode: string;
  sizeBytes: number;
}

const DATABASE_NAME = 'cashier-gold-local-backups';
const DATABASE_VERSION = 1;
const STORE_NAME = 'snapshots';
const KEEP_LOCAL_SNAPSHOTS = 2;

function openBackupDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('المتصفح لا يدعم التخزين المحلي الآمن للنسخ الاحتياطية'));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('تعذر فتح مخزن النسخ المحلية'));
    request.onblocked = () => reject(new Error('مخزن النسخ المحلية مشغول في نافذة أخرى'));
  });
}

export async function saveLocalBackupSnapshot(payload: string, savedAt = Date.now()): Promise<void> {
  if (!payload || payload.length < 20) throw new Error('محتوى النسخة المحلية غير صالح');
  let companyCode = '';
  try { companyCode = String((JSON.parse(payload) as { companyCode?: string }).companyCode || '').trim().toUpperCase(); } catch { }
  if (!companyCode) throw new Error('النسخة المحلية لا تحتوي على معرف الشركة');
  const db = await openBackupDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const entry: StoredLocalBackupSnapshot = {
        id: `${companyCode}:${savedAt}`,
        payload,
        savedAt,
        companyCode,
        sizeBytes: new TextEncoder().encode(payload).length,
      };
      store.put(entry);
      const all = store.getAll();
      all.onsuccess = () => {
        const previous = (all.result as StoredLocalBackupSnapshot[])
          .filter((x) => x.companyCode === companyCode && x.id !== entry.id)
          .sort((a, b) => b.savedAt - a.savedAt);
        for (const old of previous.slice(KEEP_LOCAL_SNAPSHOTS - 1)) store.delete(old.id);
      };
      all.onerror = () => {
        try { tx.abort(); } catch { /* transaction may already be inactive */ }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('فشل حفظ النسخة المحلية'));
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء حفظ النسخة المحلية'));
    });
  } finally {
    db.close();
  }
}

export async function loadLatestLocalBackupSnapshot(companyCode: string): Promise<StoredLocalBackupSnapshot | null> {
  const targetCompany = String(companyCode || '').trim().toUpperCase();
  if (!targetCompany) return null;
  const db = await openBackupDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const entries = (request.result as StoredLocalBackupSnapshot[])
          .filter((x) => x.companyCode === targetCompany)
          .sort((a, b) => b.savedAt - a.savedAt);
        resolve(entries[0] || null);
      };
      request.onerror = () => reject(request.error || new Error('تعذر قراءة النسخة المحلية'));
      tx.onerror = () => reject(tx.error || new Error('تعذر قراءة النسخة المحلية'));
    });
  } finally {
    db.close();
  }
}
