-- ============================================================================
-- Additive Migration 014: Persistent Subject PDF Library & Concept Indexing
-- Enables uploading full subject PDFs once, understanding their concepts,
-- and generating strictly topic-focused Set A/B/C (20+20+20) quizzes.
-- ============================================================================

-- 1. Persistent Subject PDF / Study Material Library (Staff only)
CREATE TABLE IF NOT EXISTS public.ai_subject_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_label text NOT NULL DEFAULT 'General',
  file_name text NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/pdf',
  extraction_method text NOT NULL DEFAULT 'pdf_stream_parser',
  char_count integer NOT NULL DEFAULT 0 CHECK (char_count >= 0),
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  concept_summary text,
  extracted_topics jsonb NOT NULL DEFAULT '[]'::jsonb,
  material_chunks jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_subject_materials_subject
  ON public.ai_subject_materials (lower(subject_label), created_at DESC);

DROP TRIGGER IF EXISTS trg_ai_subject_materials_updated_at ON public.ai_subject_materials;
CREATE TRIGGER trg_ai_subject_materials_updated_at
  BEFORE UPDATE ON public.ai_subject_materials
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_subject_materials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_subject_materials_staff_all ON public.ai_subject_materials;
CREATE POLICY ai_subject_materials_staff_all
  ON public.ai_subject_materials FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

-- 2. Link AI jobs optionally to selected Subject Material IDs & strict focus flag
ALTER TABLE public.ai_generation_jobs
  ADD COLUMN IF NOT EXISTS selected_material_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS strict_topic_focus boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS include_web_research boolean NOT NULL DEFAULT true;

-- 3. Staff RPCs to list and delete saved Subject PDFs
CREATE OR REPLACE FUNCTION public.admin_list_subject_materials()
RETURNS TABLE (
  id uuid,
  subject_label text,
  file_name text,
  mime_type text,
  extraction_method text,
  char_count integer,
  chunk_count integer,
  concept_summary text,
  extracted_topics jsonb,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  RETURN QUERY
  SELECT
    m.id,
    m.subject_label,
    m.file_name,
    m.mime_type,
    m.extraction_method,
    m.char_count,
    m.chunk_count,
    m.concept_summary,
    m.extracted_topics,
    m.created_at
  FROM public.ai_subject_materials m
  ORDER BY m.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_subject_material(
  p_material_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted public.ai_subject_materials%ROWTYPE;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Unauthorized: staff access required.';
  END IF;

  DELETE FROM public.ai_subject_materials
  WHERE id = p_material_id
  RETURNING * INTO v_deleted;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject material record not found.';
  END IF;

  RETURN jsonb_build_object('deleted_id', v_deleted.id, 'file_name', v_deleted.file_name);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_subject_materials() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_subject_material(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_list_subject_materials() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_subject_material(uuid) TO authenticated;
