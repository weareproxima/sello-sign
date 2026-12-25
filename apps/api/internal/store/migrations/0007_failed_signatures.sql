-- The attempts that weren't signed, in the same log as the signatures:
-- error_type is the type of the problem the API answered (NULL is a
-- signature) and error_detail, its text. They count in no usage.
ALTER TABLE signing_log
	ADD COLUMN error_type text,
	ADD COLUMN error_detail text NOT NULL DEFAULT '';

-- To list only them, few among the signatures.
CREATE INDEX signing_log_failures ON signing_log (id DESC) WHERE error_type IS NOT NULL;
