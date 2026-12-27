-- Client features, phase 1: a third kind of upload, for MBA corner PDFs.
--
-- On its own because a new enum value cannot be used in the transaction that
-- adds it. The next migration gives it rules.

alter type app.upload_purpose add value if not exists 'mba_document';
