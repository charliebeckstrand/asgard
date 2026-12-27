-- An email change counts apart from the links, so asking for one never uses up
-- the reset links of its address, or shows how many of them went out.
ALTER TABLE sent_emails DROP CONSTRAINT IF EXISTS sent_emails_kind_check;

ALTER TABLE sent_emails ADD CONSTRAINT sent_emails_kind_check
    CHECK (kind IN ('link', 'notice', 'code', 'email_change'));
