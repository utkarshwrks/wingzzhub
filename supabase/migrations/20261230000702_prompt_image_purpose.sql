-- Client features, phase 2: a fourth kind of upload, for writing prompt pictures.
--
-- On its own because a new enum value cannot be used in the transaction that
-- adds it. The next migration gives it rules.

alter type app.upload_purpose add value if not exists 'prompt_image';
