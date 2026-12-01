# BUILD20 - Computer Clock Fix

- The clock shown in the main window now reads the Windows/local computer time via `DateTime.Now`.
- It refreshes every second.
- Display remains in 12-hour format with seconds (`hh:mm:ss tt`).
- It is independent of server synchronization time.
- The clock timer stops when logging out.
