ALTER TABLE turns ADD COLUMN leading_text INTEGER;
ALTER TABLE tool_calls ADD COLUMN output TEXT;
ALTER TABLE tool_calls ADD COLUMN output_truncated INTEGER;
