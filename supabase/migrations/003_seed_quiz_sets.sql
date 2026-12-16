-- ============================================================================
-- Phase 2 Migration 003: Initialize Three Examination Sets (Set A, Set B, Set C)
-- Creates only the three structural question paper containers (no fake students or results).
-- ============================================================================

INSERT INTO public.quiz_sets (code, title, description, total_questions, is_active)
VALUES
  (
    'SET_A',
    'Set A',
    'Examination Question Paper Set A (20 multiple-choice questions)',
    20,
    true
  ),
  (
    'SET_B',
    'Set B',
    'Examination Question Paper Set B (20 multiple-choice questions)',
    20,
    true
  ),
  (
    'SET_C',
    'Set C',
    'Examination Question Paper Set C (20 multiple-choice questions)',
    20,
    true
  )
ON CONFLICT (code) DO NOTHING;
