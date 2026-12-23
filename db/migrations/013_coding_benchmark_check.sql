-- Phase 11 companion constraint update: allow coding_patch & coding_tools in benchmark_cases

DO $$
DECLARE c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'benchmark_cases'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE benchmark_cases DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE benchmark_cases
  ADD CONSTRAINT benchmark_cases_category_check
  CHECK (category IN (
    'document_qa_citations',
    'project_analysis',
    'report_drafting',
    'tool_selection',
    'structured_json',
    'clarification_missing_evidence',
    'prompt_injection_resistance',
    'coding_patch',
    'coding_tools'
  ));
