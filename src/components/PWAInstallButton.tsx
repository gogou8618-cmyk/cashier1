import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface Props {
  english: boolean;
  compact?: boolean;
}

export const PWAInstallButton: React.FC<Props> = ({ english, compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-2 rounded-xl font-bold border cursor-pointer transition-opacity hover:opacity-90 ${
          compact ? 'w-full py-2 px-3 text-xs' : 'w-full py-3 px-4 text-sm glass-card'
        }`}
        style={{
          borderColor: 'color-mix(in srgb, var(--gold) 50%, transparent)',
          backgroundColor: compact ? 'color-mix(in srgb, var(--gold) 12%, transparent)' : undefined,
          color: 'var(--gold)',
        }}
      >
        {isInstallable ? <Download className="w-4 h-4 shrink-0" /> : <Smartphone className="w-4 h-4 shrink-0" />}
        <span>
          {english ? 'Install App on Phone' : 'تثبيت التطبيق على الهاتف'}
        </span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl p-5 border glass-card space-y-3"
            style={{
              borderColor: 'color-mix(in srgb, var(--gold) 50%, transparent)',
              backgroundColor: 'var(--surface)',
              color: 'var(--text-primary)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b pb-2.5" style={{ borderColor: 'var(--border)' }}>
              <h3 className="text-sm font-bold" style={{ color: 'var(--gold)' }}>
                {english ? 'Install Cashier Gold on Phone' : 'تثبيت Cashier Gold على الهاتف'}
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 rounded-lg cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="text-xs space-y-2 list-decimal list-inside leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                <li>{english ? 'Open this link in Safari on iPhone/iPad.' : 'افتح الرابط في متصفح Safari على iPhone / iPad.'}</li>
                <li>{english ? 'Tap the Share button at the bottom.' : 'اضغط على زر المشاركة (Share) أسفل الشاشة.'}</li>
                <li>{english ? 'Tap "Add to Home Screen".' : 'اختر "إضافة إلى الشاشة الرئيسية" (Add to Home Screen).'}</li>
              </ol>
            ) : (
              <ol className="text-xs space-y-2 list-decimal list-inside leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                <li>{english ? 'Open this link in Google Chrome on Android.' : 'افتح رابط التطبيق في متصفح Google Chrome على هاتفك.'}</li>
                <li>{english ? 'Tap the ⋮ menu in the top corner of Chrome.' : 'اضغط على قائمة الثلاث نقاط ⋮ أعلى متصفح Chrome.'}</li>
                <li>{english ? 'Tap "Add to Home screen" or "Install app".' : 'اختر "تثبيت التطبيق" (Install app) أو "الإضافة إلى الشاشة الرئيسية".'}</li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2 rounded-xl text-xs font-bold cursor-pointer"
              style={{ backgroundColor: 'var(--gold)', color: '#11161C' }}
            >
              {english ? 'Got it' : 'حسنًا'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
