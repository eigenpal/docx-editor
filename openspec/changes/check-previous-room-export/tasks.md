## 1. Verify the input

- [x] 1.1 Reproduce omission, duplication, and reordering with a saved room and a different export.
- [x] 1.2 Refuse a pending insertion and a pending deletion alone. Retry after the missing update arrives.
- [x] 1.3 Compare the earlier records under the exact format pair. Keep earlier rooms closed to ordinary readers.

## 2. Verify replacement

- [x] 2.1 Test automatic refusal with a matching digest. Check the original bytes and the backup and save counts after shutdown.
- [x] 2.2 Test a complete control and verify the upgraded document.
- [x] 2.3 Verify the combined reader and migration changes against released exports and complete rooms.
- [ ] 2.4 Run the release checks again on the final staging branch before promotion.
