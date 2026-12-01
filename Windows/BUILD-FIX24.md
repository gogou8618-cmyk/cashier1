# FIX24 Build Repair

The previous Windows build reached CashierGold.Infrastructure and failed at MSB3030 because the publish pipeline used a custom `-o` output path while project references were being built.

FIX24 changes only the build pipeline:
- removes stale `bin`/`obj` artifacts before build;
- publishes CashierGold.App using the SDK's normal publish directory (no `-o` on the app publish);
- copies the completed publish output to `publish\\win-x64` afterward;
- stops immediately on any build/publish failure.

The WPF footer/maximize changes from FIX23 are preserved unchanged.
