-- Retain the AI original and a single optional current manual overlay.
ALTER TABLE board_ai_summaries
  ADD COLUMN edited_text text CHECK (char_length(edited_text) BETWEEN 1 AND 131072 AND octet_length(edited_text)<=1048576),
  ADD COLUMN edited_result_schema_version text CHECK (edited_result_schema_version IN ('text-sections-v1','limited-markdown-v1','limited-markdown-edit-v2')),
  ADD COLUMN content_revision bigint NOT NULL DEFAULT 1 CHECK (content_revision>0),
  ADD COLUMN edited_at timestamptz,
  ADD COLUMN edited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT board_ai_summary_overlay CHECK (
    (edited_text IS NULL AND edited_result_schema_version IS NULL AND edited_at IS NULL AND edited_by IS NULL)
    OR (edited_text IS NOT NULL AND edited_result_schema_version IS NOT NULL AND edited_at IS NOT NULL)
  );
