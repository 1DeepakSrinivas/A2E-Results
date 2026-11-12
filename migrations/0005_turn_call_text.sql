ALTER TABLE turns ADD COLUMN leading_text TEXT;
ALTER TABLE tool_calls ADD COLUMN output TEXT;
ALTER TABLE tool_calls ADD COLUMN output_truncated INTEGER;
