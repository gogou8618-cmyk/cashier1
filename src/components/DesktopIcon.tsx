import React, { useId } from 'react';

interface IconPart {
  d: string;
  fill1?: string;
  fill2?: string;
  stroke?: string;
  strokeWidth?: number;
}

const f = (d: string, fill1: string, fill2?: string): IconPart => ({ d, fill1, fill2 });
const s = (d: string, stroke: string, strokeWidth = 2): IconPart => ({ d, stroke, strokeWidth });

const ICON_DEFS: Record<string, IconPart[]> = {
  home: [
    f('M12,2.5 L1.8,11.8 H5 V21 H19 V11.8 H22.2 Z', '#FFC93C', '#F08A00'),
    f('M9.5,21 V14.5 H14.5 V21 Z', '#7A4300'),
    f('M17,4 H19.5 V8 L17,5.8 Z', '#E5484D'),
  ],
  pos: [
    f('M2,4 H5 L7.5,14.5 H19.5 L21.5,7 H6', '#34D399', '#059669'),
    f('M9,18.5 A1.8,1.8 0 1 0 9,22.1 A1.8,1.8 0 1 0 9,18.5 Z M18,18.5 A1.8,1.8 0 1 0 18,22.1 A1.8,1.8 0 1 0 18,18.5 Z', '#FDE047'),
  ],
  returns: [
    f('M12,4 A8,8 0 1 1 4.4,9.5 L7.2,10.4 A5,5 0 1 0 12,7 V10 L6.5,5.2 L12,0.5 Z', '#FF8A3D', '#E5484D'),
  ],
  stock: [
    f('M12,2.5 L21,7 L12,11.5 L3,7 Z', '#FFD27A', '#F5A524'),
    f('M3,7 L12,11.5 V21.5 L3,17 Z', '#D98A1F', '#B86A0A'),
    f('M21,7 L12,11.5 V21.5 L21,17 Z', '#F5A524', '#D98A1F'),
  ],
  purchases: [
    f(
      'M5,2.5 H19 A1.5,1.5 0 0 1 20.5,4 V21 L17.5,19 L14.5,21 L12,19 L9.5,21 L6.5,19 L3.5,21 V4 A1.5,1.5 0 0 1 5,2.5 Z',
      '#5CC8FF',
      '#1D7FE0'
    ),
    s('M7.5,8 H16.5 M7.5,12 H16.5 M7.5,16 H13', '#FFFFFF', 1.7),
  ],
  transfers: [
    f('M3,7 H15 V3.5 L21.5,9 L15,14.5 V11 H3 Z', '#4DA3FF', '#2563EB'),
    f('M21,17 H9 V13.5 L2.5,19 L9,24.5 V21 H21 Z', '#FFB020', '#F08A00'),
  ],
  chart: [
    f('M3,13 H7 V21 H3 Z', '#4DA3FF', '#2563EB'),
    f('M9.5,7 H13.5 V21 H9.5 Z', '#34D399', '#059669'),
    f('M16,3 H20 V21 H16 Z', '#FFB020', '#F08A00'),
  ],
  report: [
    f(
      'M5,2.5 H14.5 L19.5,7.5 V21 A1.5,1.5 0 0 1 18,22.5 H5 A1.5,1.5 0 0 1 3.5,21 V4 A1.5,1.5 0 0 1 5,2.5 Z',
      '#C084FC',
      '#7C3AED'
    ),
    f('M14.5,2.5 V7.5 H19.5 Z', '#E9D5FF'),
    s('M7,12 H16 M7,15.5 H16 M7,19 H12', '#FFFFFF', 1.6),
  ],
  store: [
    f('M2.5,9 L4.5,3 H19.5 L21.5,9 Z', '#FF8A3D', '#E5484D'),
    f('M4,9 H20 V21 H4 Z', '#FFE3C2', '#FFC27A'),
    f('M9.5,21 V14 H14.5 V21 Z', '#7A4300'),
    f('M2.5,9 A2.9,2.9 0 0 0 8.3,9 A2.9,2.9 0 0 0 14.1,9 A2.9,2.9 0 0 0 20,9 H21.5 Z', '#FFFFFF'),
  ],
  users: [
    f('M9,3.5 A3.6,3.6 0 1 0 9,10.7 A3.6,3.6 0 1 0 9,3.5 Z', '#4DA3FF', '#2563EB'),
    f('M2,21 A7,7 0 0 1 16,21 Z', '#4DA3FF', '#2563EB'),
    f('M17,5.5 A3,3 0 1 0 17,11.5 A3,3 0 1 0 17,5.5 Z', '#FFB020'),
    f('M15.5,14.2 A6,6 0 0 1 22.5,21 H17.5 A8,8 0 0 0 15.5,14.2 Z', '#FFB020', '#F08A00'),
  ],
  gear: [
    f(
      'M12,1.8 L14.2,4.6 L17.7,3.8 L18.3,7.4 L21.7,8.8 L20.2,12 L21.7,15.2 L18.3,16.6 L17.7,20.2 L14.2,19.4 L12,22.2 L9.8,19.4 L6.3,20.2 L5.7,16.6 L2.3,15.2 L3.8,12 L2.3,8.8 L5.7,7.4 L6.3,3.8 L9.8,4.6 Z',
      '#B8C4D6',
      '#6B7C93'
    ),
    f('M12,8.2 A3.8,3.8 0 1 0 12,15.8 A3.8,3.8 0 1 0 12,8.2 Z', '#1E3247'),
  ],
  clock: [
    f('M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z', '#A78BFA', '#6D28D9'),
    f('M12,4.5 A7.5,7.5 0 1 0 12,19.5 A7.5,7.5 0 1 0 12,4.5 Z', '#F5F3FF'),
    s('M12,7.5 V12 L15.5,14', '#6D28D9', 2),
  ],
  cash: [
    f('M2.5,6 H21.5 V18 H2.5 Z', '#34D399', '#059669'),
    f('M12,8 A4,4 0 1 0 12,16 A4,4 0 1 0 12,8 Z', '#FFE08A', '#F5A524'),
    f('M5,9 A1,1 0 1 0 5,11 A1,1 0 1 0 5,9 Z M19,13 A1,1 0 1 0 19,15 A1,1 0 1 0 19,13 Z', '#D1FAE5'),
  ],
  tag: [
    f('M2.5,12 L12,2.5 H21 V11.5 L11.5,21 Z', '#FF8A3D', '#E5484D'),
    f('M16.5,6 A1.7,1.7 0 1 0 16.5,9.4 A1.7,1.7 0 1 0 16.5,6 Z', '#FFFFFF'),
  ],
  menu: [
    f('M3,5 H21 V8 H3 Z', '#FFC93C', '#F08A00'),
    f('M3,10.5 H21 V13.5 H3 Z', '#4DA3FF', '#2563EB'),
    f('M3,16 H21 V19 H3 Z', '#34D399', '#059669'),
  ],
  logout: [
    f('M3,3 H12 V6 H6 V18 H12 V21 H3 Z', '#8895A8', '#5C6B80'),
    f('M10,10 H17 V6.5 L23,12 L17,17.5 V14 H10 Z', '#FF6B6B', '#E5484D'),
  ],
  cloud: [f('M6.5,19 A4.5,4.5 0 0 1 6,10.1 A6.5,6.5 0 0 1 18.4,8.9 A5,5 0 0 1 18,19 Z', '#7DD3FC', '#2B8CF0')],
  dot: [f('M12,4 A8,8 0 1 0 12,20 A8,8 0 1 0 12,4 Z', '#34D399', '#059669')],
};

interface Props {
  name: string;
  size?: number;
  className?: string;
}

export const DesktopIcon: React.FC<Props> = ({ name, size = 22, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const parts = ICON_DEFS[name] ?? ICON_DEFS.dot;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <defs>
        {parts.map((part, idx) =>
          part.fill1 && part.fill2 ? (
            <linearGradient key={idx} id={`${uid}-g-${idx}`} x1="0" y1="0" x2="0" y2="24" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={part.fill1} />
              <stop offset="100%" stopColor={part.fill2} />
            </linearGradient>
          ) : null
        )}
      </defs>
      {parts.map((part, idx) => (
        <path
          key={idx}
          d={part.d}
          fill={part.fill1 ? (part.fill2 ? `url(#${uid}-g-${idx})` : part.fill1) : 'none'}
          stroke={part.stroke || 'none'}
          strokeWidth={part.strokeWidth || 0}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
};
