// The Node-hosted API and Cloudflare deployment must execute the same security,
// tenant-isolation, mobile-write validation, and backup implementation.
// Keep this adapter as the single Node entry point; the canonical Worker lives in
// Windows/CloudflareWorker/src/index.js and uses standard Fetch/D1 APIs supported by Node.
export { default } from "../Windows/CloudflareWorker/src/index.js";
