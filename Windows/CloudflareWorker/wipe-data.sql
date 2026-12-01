-- يمسح كل بيانات الخادم (الأحداث والفروع والأسعار والسجل) ويبقي الجداول. لا يمسح OWNER_KEY.
DELETE FROM events;
DELETE FROM branches;
DELETE FROM product_prices;
DELETE FROM price_changes;
DELETE FROM sync_log;
DELETE FROM usage_daily;
DELETE FROM sqlite_sequence;
