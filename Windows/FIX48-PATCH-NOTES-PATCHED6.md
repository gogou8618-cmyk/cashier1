FIX48 PATCHED6 — 2026-10-23

Fixes restore failure caused by a locked/reused pre-restore.tmp.db path:
- unique GUID-based temp paths per restore attempt
- no delete/recreate of a shared fixed safety DB filename
- cleanup limited to temporary files created by the current attempt
- pre-restore safety ZIP retained
- settings restore staged through a unique temporary file

This is a source patch and requires building on Windows with the .NET 8 SDK. Build and runtime restore have not been verified in this environment.
