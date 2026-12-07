import crypto from 'node:crypto';
import type { D1Database } from './d1.ts';

function hashPbkdf2(password: string): string {
  const iterations = 120000;
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return `PBKDF2$${iterations}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

async function sha256Hex(text: string): Promise<string> {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function daysAgoIso(days: number, hour = 13, minute = 20): string {
  const d = new Date(Date.now() - days * 86400000);
  d.setUTCHours(hour, minute, 0, 0);
  return d.toISOString();
}

export async function seedIfEmpty(db: D1Database): Promise<void> {
  const existingUser = await db.prepare('SELECT username FROM owner_users LIMIT 1').first();
  if (existingUser) {
    const repairTime = new Date().toISOString();
    await db
      .prepare(
        "UPDATE owner_users SET role='Manager', updated_at=? WHERE username='manager' AND company_code='MAIN' AND role='Owner' AND display_name='سارة المدير'"
      )
      .bind(repairTime)
      .run();
    await db
      .prepare(
        "UPDATE owner_users SET role='Admin', updated_at=? WHERE lower(username)='gold' AND company_code='SYSTEM' AND role<>'Admin'"
      )
      .bind(repairTime)
      .run();
    return;
  }

  const now = new Date().toISOString();
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEMO_SEED !== 'true') {
    await db
      .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
      .bind('MAIN', 'الشركة الرئيسية', now)
      .run();
    await db
      .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
      .bind('SYSTEM', 'إدارة النظام المركزية', now)
      .run();
    const bootstrapPass = (process.env.ADMIN_BOOTSTRAP_PASSWORD || '').trim();
    if (bootstrapPass.length >= 8) {
      await db
        .prepare(
          'INSERT OR IGNORE INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)'
        )
        .bind('gold', 'SYSTEM', hashPbkdf2(bootstrapPass), 'Admin', 'مدير النظام الأساسي', null, now)
        .run();
    }
    return;
  }

  const oneHourAgo = new Date(Date.now() - 3600000).toISOString();
  const threeHoursAgo = new Date(Date.now() - 3 * 3600000).toISOString();

  // 1. Multi-tenant Companies + Protected System Scope
  await db
    .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
    .bind('MAIN', 'الشركة الرئيسية للمجوهرات', now)
    .run();
  await db
    .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
    .bind('COMP_A', 'شركة الأمل للذهب والمجوهرات', now)
    .run();
  await db
    .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
    .bind('COMP_B', 'شركة النور للمشغولات الذهبية', now)
    .run();
  await db
    .prepare('INSERT OR IGNORE INTO companies(code,name,active,created_at) VALUES(?,?,1,?)')
    .bind('SYSTEM', 'إدارة النظام المركزية', now)
    .run();

  // 2. Protected system administrator "gold" (never converted to company owner)
  await db
    .prepare(
      'INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)'
    )
    .bind('gold', 'SYSTEM', hashPbkdf2('goldadmin1234'), 'Admin', 'مدير النظام الأساسي', null, now)
    .run();

  // 3. Company Owners & Staff (strictly isolated per company_code)
  const usersSeed = [
    { username: 'owner', company: 'MAIN', pass: 'owner1234', role: 'Owner', name: 'أحمد المالك', branch: null },
    { username: 'manager', company: 'MAIN', pass: 'manager1234', role: 'Manager', name: 'سارة المدير', branch: 'BR2' },
    { username: 'cashier1', company: 'MAIN', pass: 'cashier1234', role: 'Cashier', name: 'محمود الكاشير', branch: 'MAIN' },
    { username: 'owner_a', company: 'COMP_A', pass: 'compa1234', role: 'Owner', name: 'خالد — شركة الأمل', branch: null },
    { username: 'owner_b', company: 'COMP_B', pass: 'compb1234', role: 'Owner', name: 'طارق — شركة النور', branch: null },
  ];

  for (const u of usersSeed) {
    await db
      .prepare(
        'INSERT INTO owner_users(username,company_code,password_hash,role,display_name,branch_code,active,updated_at) VALUES(?,?,?,?,?,?,1,?)'
      )
      .bind(u.username, u.company, hashPbkdf2(u.pass), u.role, u.name, u.branch, now)
      .run();
  }

  // 4. Branches per company
  const branches = [
    { code: 'MAIN', company: 'MAIN', name: 'الفرع الرئيسي — وسط البلد', key: 'seed-key-main-001', active: 1, lastSeen: now, lastSyncOk: now },
    { code: 'BR2', company: 'MAIN', name: 'فرع المعادي', key: 'seed-key-br2-002', active: 1, lastSeen: now, lastSyncOk: oneHourAgo },
    { code: 'BR3', company: 'MAIN', name: 'فرع التجمع الخامس', key: 'seed-key-br3-003', active: 1, lastSeen: threeHoursAgo, lastSyncOk: threeHoursAgo },
    { code: 'A_MAIN', company: 'COMP_A', name: 'فرع الأمل — مدينة نصر', key: 'seed-key-amain-001', active: 1, lastSeen: now, lastSyncOk: now },
    { code: 'A_NORTH', company: 'COMP_A', name: 'فرع الأمل — الإسكندرية', key: 'seed-key-anorth-002', active: 1, lastSeen: oneHourAgo, lastSyncOk: oneHourAgo },
    { code: 'B_MAIN', company: 'COMP_B', name: 'فرع النور — المهندسين', key: 'seed-key-bmain-001', active: 1, lastSeen: now, lastSyncOk: now },
    { code: 'B_WEST', company: 'COMP_B', name: 'فرع النور — الشيخ زايد', key: 'seed-key-bwest-002', active: 1, lastSeen: threeHoursAgo, lastSyncOk: threeHoursAgo },
  ];

  for (const b of branches) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO branches(code,company_code,name,key_hash,active,created_at,last_seen,last_sync_ok) VALUES(?,?,?,?,?,?,?,?)'
      )
      .bind(b.code, b.company, b.name, await sha256Hex(b.key), b.active, now, b.lastSeen, b.lastSyncOk)
      .run();
  }

  // 5. MAIN Company Products (shared catalog across MAIN branches)
  const mainProducts = [
    { barcode: '1001', name: 'خاتم ذهب عيار 21', purchasePrice: 12500, salePrice: 14200, minStock: 5 },
    { barcode: '1002', name: 'سلسلة ذهب عيار 18', purchasePrice: 18000, salePrice: 20500, minStock: 4 },
    { barcode: '1003', name: 'سوار ذهب عيار 21', purchasePrice: 24000, salePrice: 27400, minStock: 3 },
    { barcode: '1004', name: 'حلق ذهب لؤلؤ', purchasePrice: 8200, salePrice: 9600, minStock: 6 },
    { barcode: '1005', name: 'جنيه ذهب 8 جم', purchasePrice: 27500, salePrice: 29800, minStock: 4 },
  ];

  for (const p of mainProducts) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO product_prices_by_company(company_code,barcode,price,updated_at,decided_by) VALUES(?,?,?,?,?)'
      )
      .bind('MAIN', p.barcode, p.salePrice, now, 'owner')
      .run();

    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        `MAIN:SEED:PROD:${p.barcode}`,
        'MAIN',
        'MAIN',
        'desktop-main',
        'Product',
        'Upsert',
        JSON.stringify({
          Barcode: p.barcode,
          Name: p.name,
          PurchasePrice: p.purchasePrice,
          SalePrice: p.salePrice,
          MinStock: p.minStock,
          IsActive: true,
        }),
        daysAgoIso(7, 9, 0),
        now
      )
      .run();
  }

  // 6. MAIN Company Purchases
  const purchases = [
    {
      id: 'MAIN:SEED:PUR:1',
      branch: 'MAIN',
      invoiceNo: 'PUR-1001',
      supplier: 'مصنع النور للمشغولات',
      createdAt: daysAgoIso(6, 10, 0),
      items: [
        { Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 12, UnitPrice: 12500, Total: 150000 },
        { Barcode: '1002', Name: 'سلسلة ذهب عيار 18', Quantity: 8, UnitPrice: 18000, Total: 144000 },
        { Barcode: '1003', Name: 'سوار ذهب عيار 21', Quantity: 6, UnitPrice: 24000, Total: 144000 },
        { Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 15, UnitPrice: 8200, Total: 123000 },
        { Barcode: '1005', Name: 'جنيه ذهب 8 جم', Quantity: 10, UnitPrice: 27500, Total: 275000 },
      ],
    },
    {
      id: 'MAIN:SEED:PUR:2',
      branch: 'MAIN',
      invoiceNo: 'PUR-1042',
      supplier: 'ورشة الذهب المصري',
      createdAt: daysAgoIso(0, 10, 30),
      items: [
        { Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 5, UnitPrice: 12500, Total: 62500 },
        { Barcode: '1005', Name: 'جنيه ذهب 8 جم', Quantity: 4, UnitPrice: 27500, Total: 110000 },
      ],
    },
    {
      id: 'MAIN:SEED:PUR:3',
      branch: 'BR2',
      invoiceNo: 'PUR-2001',
      supplier: 'مصنع النور للمشغولات',
      createdAt: daysAgoIso(0, 11, 15),
      items: [
        { Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 7, UnitPrice: 12500, Total: 87500 },
        { Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 9, UnitPrice: 8200, Total: 73800 },
      ],
    },
  ];

  for (const pur of purchases) {
    const total = pur.items.reduce((acc, i) => acc + i.Total, 0);
    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        pur.id,
        'MAIN',
        pur.branch,
        `desktop-${pur.branch.toLowerCase()}`,
        'Purchase',
        'Create',
        JSON.stringify({
          Purchase: {
            InvoiceNo: pur.invoiceNo,
            SupplierName: pur.supplier,
            Total: total,
            CreatedAt: pur.createdAt,
          },
          Items: pur.items,
          BranchCode: pur.branch,
        }),
        pur.createdAt,
        now
      )
      .run();
  }

  // 7. MAIN Company Sales (with CashierName, Discount, Subtotal, PaymentMethod, Items)
  const salesSeed = [
    { branch: 'MAIN', daysAgo: 6, hour: 14, min: 15, invoiceNo: 'INV-1001', cashier: 'محمود الكاشير', method: 'Cash', discount: 0, items: [{ Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 1, UnitPrice: 14200 }] },
    { branch: 'MAIN', daysAgo: 5, hour: 16, min: 40, invoiceNo: 'INV-1002', cashier: 'أحمد المالك', method: 'Card', discount: 500, items: [{ Barcode: '1002', Name: 'سلسلة ذهب عيار 18', Quantity: 1, UnitPrice: 20500 }] },
    { branch: 'MAIN', daysAgo: 4, hour: 18, min: 10, invoiceNo: 'INV-1003', cashier: 'محمود الكاشير', method: 'Card', discount: 400, items: [{ Barcode: '1003', Name: 'سوار ذهب عيار 21', Quantity: 1, UnitPrice: 27400 }] },
    { branch: 'MAIN', daysAgo: 3, hour: 13, min: 25, invoiceNo: 'INV-1004', cashier: 'محمود الكاشير', method: 'Cash', discount: 0, items: [{ Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 2, UnitPrice: 9600 }] },
    { branch: 'MAIN', daysAgo: 2, hour: 19, min: 5, invoiceNo: 'INV-1005', cashier: 'أحمد المالك', method: 'Cash', discount: 0, items: [{ Barcode: '1005', Name: 'جنيه ذهب 8 جم', Quantity: 1, UnitPrice: 29800 }] },
    { branch: 'MAIN', daysAgo: 1, hour: 17, min: 30, invoiceNo: 'INV-1006', cashier: 'محمود الكاشير', method: 'Card', discount: 600, items: [{ Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 2, UnitPrice: 14200 }, { Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 1, UnitPrice: 9600 }] },
    { branch: 'MAIN', daysAgo: 0, hour: 11, min: 45, invoiceNo: 'INV-1007', cashier: 'محمود الكاشير', method: 'Cash', discount: 200, items: [{ Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 2, UnitPrice: 14200 }] },
    { branch: 'MAIN', daysAgo: 0, hour: 13, min: 20, invoiceNo: 'INV-1008', cashier: 'أحمد المالك', method: 'Card', discount: 300, items: [{ Barcode: '1002', Name: 'سلسلة ذهب عيار 18', Quantity: 1, UnitPrice: 20500 }, { Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 1, UnitPrice: 9600 }] },
    { branch: 'MAIN', daysAgo: 0, hour: 15, min: 10, invoiceNo: 'INV-1009', cashier: 'محمود الكاشير', method: 'Cash', discount: 0, items: [{ Barcode: '1005', Name: 'جنيه ذهب 8 جم', Quantity: 1, UnitPrice: 29800 }] },
    { branch: 'BR2', daysAgo: 2, hour: 15, min: 0, invoiceNo: 'INV-2001', cashier: 'سارة المدير', method: 'Card', discount: 0, items: [{ Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 1, UnitPrice: 14200 }] },
    { branch: 'BR2', daysAgo: 0, hour: 12, min: 30, invoiceNo: 'INV-2002', cashier: 'سارة المدير', method: 'Cash', discount: 200, items: [{ Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 2, UnitPrice: 9600 }] },
    { branch: 'BR3', daysAgo: 0, hour: 14, min: 5, invoiceNo: 'INV-3001', cashier: 'كريم كاشير', method: 'Card', discount: 400, items: [{ Barcode: '1003', Name: 'سوار ذهب عيار 21', Quantity: 1, UnitPrice: 27400 }] },
  ];

  for (const s of salesSeed) {
    const createdAt = daysAgoIso(s.daysAgo, s.hour, s.min);
    const subtotal = s.items.reduce((acc, i) => acc + i.Quantity * i.UnitPrice, 0);
    const total = subtotal - s.discount;
    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        `MAIN:SEED:SALE:${s.invoiceNo}`,
        'MAIN',
        s.branch,
        `desktop-${s.branch.toLowerCase()}`,
        'Sale',
        'Create',
        JSON.stringify({
          Sale: {
            InvoiceNo: s.invoiceNo,
            Subtotal: subtotal,
            Discount: s.discount,
            Tax: 0,
            Total: total,
            CreatedAt: createdAt,
            PaymentMethod: s.method,
            CashierName: s.cashier,
          },
          CashierName: s.cashier,
          Items: s.items.map((i) => ({ ...i, Total: i.Quantity * i.UnitPrice })),
          BranchCode: s.branch,
        }),
        createdAt,
        now
      )
      .run();
  }

  // 8. MAIN Sample Return linked to INV-1006
  const retDate = daysAgoIso(1, 18, 45);
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'MAIN:SEED:RET:1',
      'MAIN',
      'MAIN',
      'desktop-main',
      'Return',
      'Create',
      JSON.stringify({
        Sale: {
          InvoiceNo: 'R-1001',
          CreatedAt: retDate,
          Total: 9600,
          Subtotal: 9600,
          Discount: 0,
          PaymentMethod: 'Cash',
          CashierName: 'محمود الكاشير',
          IsReturn: true,
        },
        OriginalInvoiceNo: 'INV-1006',
        EmployeeName: 'محمود الكاشير',
        BranchCode: 'MAIN',
        Items: [{ Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 1, UnitPrice: 9600, Total: 9600 }],
      }),
      retDate,
      now
    )
    .run();

  // 9. MAIN Branch Transfers
  const transfers = [
    {
      id: 'MAIN:SEED:TR:1',
      from: 'MAIN',
      to: 'BR2',
      status: 'مكتمل',
      createdAt: daysAgoIso(2, 11, 0),
      items: [{ Barcode: '1001', Name: 'خاتم ذهب عيار 21', Quantity: 2 }],
    },
    {
      id: 'MAIN:SEED:TR:2',
      from: 'BR2',
      to: 'BR3',
      status: 'مكتمل',
      createdAt: daysAgoIso(1, 14, 30),
      items: [{ Barcode: '1004', Name: 'حلق ذهب لؤلؤ', Quantity: 3 }],
    },
  ];
  for (const t of transfers) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        t.id,
        'MAIN',
        t.from,
        'desktop-main',
        'Transfer',
        'Create',
        JSON.stringify({
          FromBranchCode: t.from,
          ToBranchCode: t.to,
          Status: t.status,
          CreatedAt: t.createdAt,
          Items: t.items,
        }),
        t.createdAt,
        now
      )
      .run();
  }

  // 10. MAIN Shop Purchases & Trader Payments + Expenses
  const shopPurchases = [
    { id: 'MAIN:SEED:SP:1', branch: 'MAIN', product: 'علب مجوهرات مخمل فاخرة', price: 75, qty: 20, employee: 'محمود الكاشير', createdAt: daysAgoIso(0, 10, 40) },
    { id: 'MAIN:SEED:SP:2', branch: 'BR2', product: 'أكياس هدايا ذهبية', price: 18, qty: 50, employee: 'سارة المدير', createdAt: daysAgoIso(0, 12, 15) },
  ];
  for (const sp of shopPurchases) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        sp.id,
        'MAIN',
        sp.branch,
        'desktop-main',
        'ShopPurchase',
        'Create',
        JSON.stringify({
          ProductName: sp.product,
          Price: sp.price,
          Quantity: sp.qty,
          Total: sp.price * sp.qty,
          EmployeeName: sp.employee,
          CreatedAt: sp.createdAt,
        }),
        sp.createdAt,
        now
      )
      .run();
  }

  const traderPayments = [
    { id: 'MAIN:SEED:TP:1', branch: 'MAIN', trader: 'مصنع النور للمشغولات', invoiceNo: 'PUR-1001', amount: 150000, status: 'مدفوعة بالكامل', employee: 'أحمد المالك', createdAt: daysAgoIso(0, 13, 0) },
    { id: 'MAIN:SEED:TP:2', branch: 'MAIN', trader: 'ورشة الذهب المصري', invoiceNo: 'PUR-1042', amount: 85000, status: 'سداد جزئي', employee: 'أحمد المالك', createdAt: daysAgoIso(0, 14, 15) },
  ];
  for (const tp of traderPayments) {
    await db
      .prepare(
        'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
      )
      .bind(
        tp.id,
        'MAIN',
        tp.branch,
        'desktop-main',
        'TraderPayment',
        'Create',
        JSON.stringify({
          TraderName: tp.trader,
          InvoiceNo: tp.invoiceNo,
          Amount: tp.amount,
          PaymentStatus: tp.status,
          EmployeeName: tp.employee,
          CreatedAt: tp.createdAt,
        }),
        tp.createdAt,
        now
      )
      .run();
  }

  // Regular expenses
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'MAIN:SEED:EXP:1',
      'MAIN',
      'MAIN',
      'desktop-main',
      'Expense',
      'Create',
      JSON.stringify({ Expense: { Description: 'ضيافة عملاء وكهرباء', Amount: 850, CreatedAt: daysAgoIso(0, 11, 0) }, BranchCode: 'MAIN' }),
      daysAgoIso(0, 11, 0),
      now
    )
    .run();

  // 11. Shifts (Yesterday closed + Today open)
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'MAIN:SEED:SHIFT:PREV',
      'MAIN',
      'MAIN',
      'desktop-main',
      'Shift',
      'Close',
      JSON.stringify({
        Shift: {
          Status: 'Closed',
          StartedAt: daysAgoIso(1, 9, 0),
          ClosedAt: daysAgoIso(1, 22, 0),
          CashSales: 28000,
          CardSales: 10000,
        },
        UserName: 'محمود الكاشير',
        BranchCode: 'MAIN',
      }),
      daysAgoIso(1, 22, 0),
      now
    )
    .run();

  const shiftStart = daysAgoIso(0, 9, 15);
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'MAIN:SEED:SHIFT:MAIN1',
      'MAIN',
      'MAIN',
      'desktop-main',
      'Shift',
      'Start',
      JSON.stringify({
        Shift: {
          Status: 'Open',
          StartedAt: shiftStart,
          CashSales: 58000,
          CardSales: 29800,
        },
        UserName: 'أحمد المالك',
        BranchCode: 'MAIN',
      }),
      shiftStart,
      now
    )
    .run();

  // 12. COMP_A & COMP_B Completely Isolated Tenant Data
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'COMP_A:SEED:PROD:1',
      'COMP_A',
      'A_MAIN',
      'desktop-a',
      'Product',
      'Upsert',
      JSON.stringify({ Barcode: 'A-101', Name: 'عقد ألماس الأمل', PurchasePrice: 45000, SalePrice: 52000, MinStock: 2, IsActive: true }),
      daysAgoIso(2, 10, 0),
      now
    )
    .run();
  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'COMP_A:SEED:SALE:1',
      'COMP_A',
      'A_MAIN',
      'desktop-a',
      'Sale',
      'Create',
      JSON.stringify({
        Sale: { InvoiceNo: 'AMAL-501', Subtotal: 52000, Discount: 0, Total: 52000, CreatedAt: daysAgoIso(0, 12, 0), PaymentMethod: 'Card', CashierName: 'خالد' },
        Items: [{ Barcode: 'A-101', Name: 'عقد ألماس الأمل', Quantity: 1, UnitPrice: 52000, Total: 52000 }],
      }),
      daysAgoIso(0, 12, 0),
      now
    )
    .run();

  await db
    .prepare(
      'INSERT OR IGNORE INTO events(event_id,company,branch_code,device_id,entity_type,operation,payload,created_at,received_at,held) VALUES(?,?,?,?,?,?,?,?,?,0)'
    )
    .bind(
      'COMP_B:SEED:PROD:1',
      'COMP_B',
      'B_MAIN',
      'desktop-b',
      'Product',
      'Upsert',
      JSON.stringify({ Barcode: 'B-201', Name: 'سبيكة ذهب النور 50 جم', PurchasePrice: 175000, SalePrice: 184000, MinStock: 3, IsActive: true }),
      daysAgoIso(2, 10, 0),
      now
    )
    .run();

  // Sync logs for MAIN
  await db
    .prepare(
      'INSERT INTO sync_log(ts,company_code,branch_code,direction,entity_type,count,result,detail) VALUES(?,?,?,?,?,?,?,?)'
    )
    .bind(now, 'MAIN', 'MAIN', 'push', 'Sale', 3, 'ok', 'مزامنة تلقائية للفرع الرئيسي')
    .run();
  await db
    .prepare(
      'INSERT INTO sync_log(ts,company_code,branch_code,direction,entity_type,count,result,detail) VALUES(?,?,?,?,?,?,?,?)'
    )
    .bind(oneHourAgo, 'MAIN', 'BR2', 'pull', 'Product', 5, 'ok', 'تحديث كتالوج المنتجات الموحد')
    .run();
}
