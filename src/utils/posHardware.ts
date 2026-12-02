import type { WindowsReceiptSettings } from '../components/windows/receiptConfig';

// Standard ESC/POS cash drawer kick pulse (Pin 2 + Pin 5)
const ESC_POS_DRAWER_KICK = new Uint8Array([
  0x1b, 0x70, 0x00, 0x19, 0xfa,
  0x1b, 0x70, 0x01, 0x19, 0xfa,
]);

interface SerialPortLike {
  readable: unknown;
  writable: WritableStream<Uint8Array> | null;
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
}

interface NavigatorSerial {
  getPorts: () => Promise<SerialPortLike[]>;
  requestPort: () => Promise<SerialPortLike>;
}

function getSerialApi(): NavigatorSerial | null {
  const nav = navigator as unknown as { serial?: NavigatorSerial };
  return nav && nav.serial ? nav.serial : null;
}

export function isWebSerialSupported(): boolean {
  return Boolean(getSerialApi());
}

export async function connectSerialCashDrawer(): Promise<{ ok: boolean; message: string }> {
  const serial = getSerialApi();
  if (!serial) {
    return { ok: false, message: 'Web Serial API is not supported in this browser.' };
  }
  try {
    await serial.requestPort();
    return { ok: true, message: 'تم ربط منفذ درج الكاشير بنجاح.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'تم إلغاء اختيار المنفذ.' };
  }
}

async function sendBytesOverSerial(): Promise<boolean> {
  const serial = getSerialApi();
  if (!serial) return false;
  try {
    const ports = await serial.getPorts();
    if (!ports || ports.length === 0) return false;
    const port = ports[0];
    let openedHere = false;
    if (!port.writable) {
      await port.open({ baudRate: 9600 });
      openedHere = true;
    }
    const writer = port.writable?.getWriter();
    if (!writer) return false;
    try {
      await writer.write(ESC_POS_DRAWER_KICK);
    } finally {
      writer.releaseLock();
      if (openedHere) {
        await port.close().catch(() => null);
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function sendToBridge(bridgeUrl: string, printerName: string): Promise<boolean> {
  const url = bridgeUrl.trim();
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'open-drawer', printerName }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function openCashDrawerAfterSale(
  cfg: WindowsReceiptSettings
): Promise<{ triggered: boolean; via: 'serial' | 'bridge' | 'none' | 'disabled' }> {
  if (cfg.autoOpenCashDrawer === false) {
    return { triggered: false, via: 'disabled' };
  }

  const sentBridge = await sendToBridge(cfg.drawerBridgeUrl || '', cfg.printerName || '');
  if (sentBridge) {
    return { triggered: true, via: 'bridge' };
  }

  const sentSerial = await sendBytesOverSerial();
  if (sentSerial) {
    return { triggered: true, via: 'serial' };
  }

  return { triggered: false, via: 'none' };
}

export function triggerCleanPrint(paperWidthMm?: number): void {
  const root = document.documentElement;
  if (paperWidthMm && paperWidthMm > 0) {
    root.style.setProperty('--receipt-print-width', `${paperWidthMm}mm`);
  } else {
    root.style.setProperty('--receipt-print-width', 'auto');
  }

  document.body.classList.add('cg-printing-receipt');

  const cleanup = () => {
    document.body.classList.remove('cg-printing-receipt');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);

  requestAnimationFrame(() => {
    setTimeout(() => {
      try {
        window.print();
      } finally {
        setTimeout(cleanup, 1200);
      }
    }, 60);
  });
}
