# Deploys a SEPARATE test Worker (cashier-gold-sync-test) with its own D1 database.
# Run from the CloudflareWorker folder (use DEPLOY-TEST-WORKER.bat).
$ErrorActionPreference = "Continue"

Write-Host "1) Creating the test database..."
$out = (npx wrangler d1 create cashier-gold-sync-test 2>&1 | Out-String)
Write-Host $out

$m = [regex]::Match($out, 'database_id\s*=\s*"([^"]+)"')
if (-not $m.Success) {
    Write-Host "Could not find database_id in the output."
    Write-Host "If the database already exists run: npx wrangler d1 list"
    Write-Host "then put its id in wrangler.test.toml by hand (see wrangler.toml for the format)."
    exit 1
}
$id = $m.Groups[1].Value
Write-Host "database_id = $id"

$toml = @(
    'name = "cashier-gold-sync-test"',
    'main = "src/index.js"',
    'compatibility_date = "2024-11-01"',
    '',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "cashier-gold-sync-test"',
    "database_id = `"$id`""
)
Set-Content -Path "wrangler.test.toml" -Value $toml -Encoding ASCII

Write-Host "2) Creating the tables..."
npx wrangler d1 execute cashier-gold-sync-test --remote --file=schema.sql -c wrangler.test.toml -y

Write-Host "3) Enter the OWNER KEY for the TEST server (different from the production key). Type it once, then Enter:"
npx wrangler secret put OWNER_KEY -c wrangler.test.toml

Write-Host "4) Deploying..."
npx wrangler deploy -c wrangler.test.toml

Write-Host ""
Write-Host "Done. The URL printed above is the TEST server URL."
