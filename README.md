# Restora POS

Mobile-first restaurant POS PWA built with Next.js, Neon PostgreSQL and Vercel.

## Setup
1. Add DATABASE_URL using a dedicated Neon PostgreSQL database on the tableside-pos Vercel project.
2. AUTH_SECRET is generated and managed by Vercel for signed HTTP-only staff sessions.
3. Deploy, open the URL and complete the one-time restaurant owner setup.
4. Configure the menu, tables, staff PINs and opening stock before recording sales.

## Modules
Owner setup and staff roles; table and takeaway orders; menu categories and products; kitchen status queue; cashier payments with cash, transfer and POS; payment allocation to selected order items; shifts, audit events and sales summaries; installable PWA shell.

The service worker caches the app shell only. It never caches API or transaction data as current. Use the Android system print dialog for receipts and kitchen tickets; direct Bluetooth printer support depends on the printer model and Android print service.
