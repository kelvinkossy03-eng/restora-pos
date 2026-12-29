# Production deployment and operational safety

## Important
A green build is not proof that a POS is safe for live payments. Do not process real customer transactions until the owner completes the release gates below against the actual production database and devices.

## Security changes in this branch
- Initial owner setup is serialized with a PostgreSQL advisory transaction lock and is rejected once a restaurant exists. This prevents public creation of a second owner/workspace through the setup endpoint.
- NFC authentication now has a database-backed failed-attempt window and temporary lockout, separate from password/PIN login attempts.
- Mutating API requests reject a supplied cross-origin Origin header that does not match the request origin.
- Unhandled server/database errors are logged server-side and return a generic client response rather than leaking SQL or infrastructure details.
- Offline queue writes are verified; the app now reports storage failures instead of optimistically claiming an operation was saved. Rejected operations are kept in a recovery list with a retry action, and the queue stops at a failed operation to preserve dependent-operation order.
- Offline queue replay is scoped to the authenticated restaurant and the staff account that created each change, preventing a different restaurant or staff account from silently taking ownership of pending work.
- Payment retries use a required client UUID, lock the order row, re-check the payment reference inside the transaction, and return the previously committed payment for a retry. Payment allocations, stock deductions, and the payment audit event commit together.
- Repeated kitchen status updates and repeated order cancellations now return an already-applied result instead of being treated as a new failed operation.

## Mandatory release gates
1. Configure production-only `DATABASE_URL` and a randomly generated `AUTH_SECRET` of at least 32 characters in Vercel. Never reuse the CI placeholder.
2. Use a dedicated production Neon database. Confirm TLS, connection limits, backups/PITR, restore procedure, and least-privilege credentials.
3. Run the GitHub Actions typecheck and production build successfully on the exact commit intended for deployment.
4. Test owner setup on an empty staging database, then confirm a second setup request is rejected. Do not test this against the live business database.
5. Test password, PIN, NFC success, disabled staff, invalid cards, lockout, logout, session expiry, and cross-origin requests.
6. Test concurrent payments against the same order items and verify no duplicate payment, no double stock deduction, and accurate receipts.
7. Reconcile every payment method against real till/bank/POS settlement records. Verify refunds, voids, partial refunds, and chargebacks. The current app does not yet provide a complete refund/reversal workflow; do not treat this as solved by this hardening branch.
8. Test offline order creation, payment queueing, browser/app restart, device restart, expired sessions, failed sync recovery, and storage pressure. The current queue is browser localStorage, not a server-backed or IndexedDB journal; local storage can be cleared by the OS/browser and is not a guarantee of durable offline financial records.
9. Test Android NFC behavior and the exact NFC cards/readers used. Current NFC tags hold bearer tokens and can be copied; rate limiting reduces abuse but does not make a tag clone-resistant.
10. Test every supported Bluetooth/USB thermal printer, kitchen ticket, customer receipt, paper width, and Android print service.
11. Verify role restrictions, owner protection, audit history, inventory concurrency, shift close, and report totals using real scenarios.
12. Run a supervised pilot with non-production amounts and compare all POS totals to independent records before switching to live trading.

## Deployment procedure
- Merge only after the CI checks pass and the manual release gates are signed off.
- Deploy the exact reviewed commit to Vercel Preview first, then test with staging credentials/database.
- Promote to Production only after the staging test passes. Confirm the deployed commit SHA and run a smoke test for setup/login/snapshot/order/payment/receipt.
- Keep the previous known-good deployment available for rollback. Take a database backup before schema or production data changes.
