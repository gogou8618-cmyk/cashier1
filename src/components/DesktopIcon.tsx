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
  shop_purchases: [
    f('M6,8 H18 L19.5,20.5 H4.5 Z', '#FB923C', '#EA580C'),
    s('M9,8 V5.5 A3,3 0 0 1 15,5.5 V8', '#FED7AA', 2),
    s('M9,14 H15', '#FFF7ED', 1.8),
  ],
  trader_payments: [
    f('M4,3 H20 V20.5 L17,18.5 L14,20.5 L11,18.5 L8,20.5 L4,20.5 Z', '#38BDF8', '#0284C7'),
    f('M9,9 A3,3 0 1 0 15,9 A3,3 0 1 0 9,9 Z', '#FDE047', '#EAB308'),
    s('M7,15 H17', '#E0F2FE', 1.7),
  ],
  expense_log: [
    f('M3.5,4.5 H17.5 A2,2 0 0 1 19.5,6.5 V19.5 A2,2 0 0 1 17.5,21.5 H5.5 A2,2 0 0 1 3.5,19.5 Z', '#F472B6', '#BE185D'),
    f('M15,11 H21.5 V16 H15 A2,2 0 0 1 13,13.5 A2,2 0 0 1 15,11 Z', '#FBCFE8', '#DB2777'),
    s('M7,9 H12 M7,14 H10', '#FDF2F8', 1.7),
  ],
  expenses_log: [
    f('M3.5,4.5 H17.5 A2,2 0 0 1 19.5,6.5 V19.5 A2,2 0 0 1 17.5,21.5 H5.5 A2,2 0 0 1 3.5,19.5 Z', '#F472B6', '#BE185D'),
    f('M15,11 H21.5 V16 H15 A2,2 0 0 1 13,13.5 A2,2 0 0 1 15,11 Z', '#FBCFE8', '#DB2777'),
    s('M7,9 H12 M7,14 H10', '#FDF2F8', 1.7),
  ],
  kpi_sales: [
    f('M3,17 L8.5,11.5 L12.5,15 L20,6.5 L20,19 H3 Z', '#34D399', '#047857'),
    s('M3,17 L8.5,11.5 L12.5,15 L20,6.5 M16,6.5 H20 V10.5', '#A7F3D0', 2),
  ],
  kpi_pur: [
    f('M4,6 H20 L18.5,19.5 H5.5 Z', '#60A5FA', '#1D4ED8'),
    s('M8,6 V4 A4,4 0 0 1 16,4 V6', '#BFDBFE', 1.8),
    s('M12,10.5 V16 M9.5,13.2 H14.5', '#EFF6FF', 1.8),
  ],
  kpi_exp: [
    f('M4,4 H18 A2,2 0 0 1 20,6 V18 A2,2 0 0 1 18,20 H4 Z', '#FB7185', '#BE123C'),
    s('M8,9.5 H16 M8,14 H13', '#FFE4E6', 1.8),
  ],
  kpi_net: [
    f('M12,2 L20,7 L12,22 L4,7 Z', '#FACC15', '#CA8A04'),
    s('M4,7 H20 M12,2 L8,7 L12,22 L16,7 Z', '#FEF9C3', 1.3),
  ],
  kpi_prod: [
    f('M4,4 H11 V11 H4 Z', '#A78BFA', '#6D28D9'),
    f('M13,4 H20 V11 H13 Z', '#38BDF8', '#0284C7'),
    f('M4,13 H11 V20 H4 Z', '#34D399', '#059669'),
    f('M13,13 H20 V20 H13 Z', '#FBBF24', '#D97706'),
  ],
  kpi_branches: [
    f('M3,20 V8 L9,5 V20 Z', '#38BDF8', '#0284C7'),
    f('M9,20 V3 L16,6 V20 Z', '#FBBF24', '#D97706'),
    f('M16,20 V10 L21,12 V20 Z', '#34D399', '#059669'),
  ],
  shift_timer: [
    f('M12,4 A8.5,8.5 0 1 0 12,21 A8.5,8.5 0 1 0 12,4 Z', '#22D3EE', '#0E7490'),
    s('M9.5,2 H14.5 M12,8 V12.5 L15,14.5', '#ECFEFF', 1.8),
  ],
  branch_hub: [
    f('M12,2 C8.7,2 6,4.6 6,7.8 C6,12.5 12,21 12,21 C12,21 18,12.5 18,7.8 C18,4.6 15.3,2 12,2 Z', '#FB923C', '#C2410C'),
    f('M12,5.5 A2.5,2.5 0 1 0 12,10.5 A2.5,2.5 0 1 0 12,5.5 Z', '#FFEDD5'),
  ],
  bell_warn: [
    f('M12,3 A5.5,5.5 0 0 1 17.5,8.5 V14 L19.5,17 H4.5 L6.5,14 V8.5 A5.5,5.5 0 0 1 12,3 Z', '#FBBF24', '#B45309'),
    f('M10,18.5 A2,2 0 0 0 14,18.5 Z', '#FDE68A'),
  ],
  analytics_wave: [
    f('M3,19 H21 V21 H3 Z', '#94A3B8'),
    s('M4,15 L8.5,9.5 L13,13 L19.5,5.5', '#38BDF8', 2.2),
    f('M19.5,4 A1.8,1.8 0 1 0 19.5,7.6 A1.8,1.8 0 1 0 19.5,4 Z', '#FACC15'),
  ],
  trophy: [
    f('M7,4 H17 V10 A5,5 0 0 1 7,10 Z', '#FDE047', '#CA8A04'),
    s('M7,6 H4.5 A2,2 0 0 0 4.5,10 H7 M17,6 H19.5 A2,2 0 0 1 19.5,10 H17 M12,15 V19 M8.5,19 H15.5', '#FEF08A', 1.8),
  ],
  receipt_list: [
    f('M5,3 H19 V21 L16.5,19.2 L14,21 L11.5,19.2 L9,21 L5,21 Z', '#38BDF8', '#0369A1'),
    s('M8,8 H16 M8,12 H16 M8,16 H13', '#E0F2FE', 1.7),
  ],
  btn_sale: [
    f('M3,5 H21 V19 H3 Z', '#10B981', '#047857'),
    s('M7,10 H17 M12,7.5 V16.5', '#ECFDF5', 1.8),
  ],
  btn_pur: [
    f('M4,7 H20 L18.5,19 H5.5 Z', '#F59E0B', '#B45309'),
    s('M9,13 H15 M12,10 V16', '#FEF3C7', 1.8),
  ],
  btn_exp: [
    f('M3,6 H21 V18 H3 Z', '#F43F5E', '#BE123C'),
    s('M7.5,12 H16.5', '#FFE4E6', 2),
  ],
  btn_rep: [
    f('M4,3 H16 L20,7 V21 H4 Z', '#8B5CF6', '#5B21B6'),
    s('M8,15 V12 M12,15 V9 M16,15 V11', '#EDE9FE', 1.9),
  ],
  qa_sale: [
    f('M3,6 H6 L8.5,15 H18.5 L20.5,8.5 H7', '#22C55E', '#15803D'),
    f('M9.5,18 A1.6,1.6 0 1 0 9.5,21.2 A1.6,1.6 0 1 0 9.5,18 Z M17.5,18 A1.6,1.6 0 1 0 17.5,21.2 A1.6,1.6 0 1 0 17.5,18 Z', '#FACC15'),
  ],
  qa_pur: [
    f('M5,4 H19 V20 H5 Z', '#0EA5E9', '#0369A1'),
    s('M8.5,9 H15.5 M8.5,13 H15.5 M8.5,16.5 H12.5', '#E0F2FE', 1.7),
  ],
  qa_exp: [
    f('M4,5 H20 V19 H4 Z', '#EC4899', '#9D174D'),
    s('M8,12 H16', '#FCE7F3', 2),
  ],
  qa_prod: [
    f('M12,3 L20,7.5 V16.5 L12,21 L4,16.5 V7.5 Z', '#A855F7', '#6B21A8'),
    s('M12,10 V15 M9.5,12.5 H14.5', '#F3E8FF', 1.8),
  ],
  qa_low: [
    f('M12,3 L21.5,19.5 H2.5 Z', '#F59E0B', '#B45309'),
    s('M12,9.5 V14 M12,16.8 V17.2', '#FEF3C7', 2),
  ],
  qa_rep: [
    f('M4,4 H20 V20 H4 Z', '#06B6D4', '#0E7490'),
    s('M7.5,15 L10.5,11 L13.5,13.5 L17,8.5', '#CFFAFE', 1.8),
  ],
  act_feed: [
    s('M3,12 H7.5 L10,6 L14,18 L16.5,12 H21', '#38BDF8', 2.2),
  ],
  inv_donut: [
    f('M12,3 A9,9 0 1 1 3,12 H8 A4,4 0 1 0 12,8 Z', '#A855F7', '#6D28D9'),
    f('M11,2 A9,9 0 0 0 2,11 H7 A4,4 0 0 1 11,7 Z', '#FACC15', '#CA8A04'),
  ],
  pay_cash: [
    f('M2.5,6.5 H21.5 V17.5 H2.5 Z', '#22C55E', '#15803D'),
    f('M12,9 A3,3 0 1 0 12,15 A3,3 0 1 0 12,9 Z', '#DCFCE7'),
  ],
  pay_card: [
    f('M2.5,5.5 H21.5 V18.5 H2.5 Z', '#38BDF8', '#0369A1'),
    f('M2.5,8.5 H21.5 V11 H2.5 Z', '#0F172A'),
    s('M5.5,15 H10.5', '#E0F2FE', 1.8),
  ],
  trader_bill: [
    f('M4,3.5 H20 V20.5 L16,18.5 L12,20.5 L8,18.5 L4,20.5 Z', '#F59E0B', '#B45309'),
    s('M7.5,9 H16.5 M7.5,13 H14', '#FEF3C7', 1.8),
  ],
  shop_cost: [
    f('M3,9 L5,4 H19 L21,9 V20 H3 Z', '#FB7185', '#BE123C'),
    s('M8,14 H16', '#FFE4E6', 1.8),
  ],
  shift_net: [
    f('M12,2.5 A9.5,9.5 0 1 0 12,21.5 A9.5,9.5 0 1 0 12,2.5 Z', '#FACC15', '#B45309'),
    s('M8,12.5 L11,15.5 L16.5,9.5', '#FEF9C3', 2),
  ],
  rep_total: [
    f('M12,3 L20.5,8 V16 L12,21 L3.5,16 V8 Z', '#10B981', '#047857'),
    s('M9,12 H15 M12,9 V15', '#D1FAE5', 1.8),
  ],
  rep_count: [
    f('M4,5 H20 V19 H4 Z', '#6366F1', '#4338CA'),
    s('M8,9.5 H16 M8,13.5 H13.5', '#E0E7FF', 1.8),
  ],
  rep_avg: [
    f('M3.5,17.5 H20.5 V19.5 H3.5 Z', '#F59E0B', '#B45309'),
    s('M5,14.5 L9.5,10 L13.5,12.5 L19,6.5', '#FDE047', 2.2),
  ],
  dot: [f('M12,4 A8,8 0 1 0 12,20 A8,8 0 1 0 12,4 Z', '#34D399', '#059669')],
};

export type DesktopIconName = string;

interface Props {
  name: DesktopIconName;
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
