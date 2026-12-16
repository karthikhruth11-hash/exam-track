import { useState } from 'react';
import { PLACEMENT_COMPANIES } from '@/config/aiSubjectCatalog';
import {
  deleteSubjectMaterial,
  uploadSubjectMaterial,
} from '@/services/aiQuizService';

/**
 * Clean, distraction-free Admin Topic Input & Subject PDF Knowledge Library.
 * Focuses strictly on the entered topic/concept and uploaded Subject PDFs without clutter.
 */
export function AiTopicSetupForm({
  busy,
  materialsLibrary,
  materialsError,
  onMaterialsChanged,
  onStartGeneration,
}) {
  const [examTopic, setExamTopic] = useState('');
  const [subjectName, setSubjectName] = useState('');
  const [difficulty, setDifficulty] = useState('mixed');

  const [strictTopicFocus, setStrictTopicFocus] = useState(true);
  const [includeWebResearch, setIncludeWebResearch] = useState(true);

  const [showOptional, setShowOptional] = useState(false);
  const [chaptersSubtopics, setChaptersSubtopics] = useState('');
  const [companyPreset, setCompanyPreset] = useState('');
  const [customCompany, setCustomCompany] = useState('');
  const [additionalInstructions, setAdditionalInstructions] = useState('');

  // Saved Subject PDFs selection & new upload state
  const [selectedIds, setSelectedIds] = useState([]);
  const [uploadSubjectTag, setUploadSubjectTag] = useState('');
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [formError, setFormError] = useState('');
  const [uploadStatus, setUploadStatus] = useState('');

  function handleSubjectInputChange(value) {
    setSubjectName(value);
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || materialsLibrary.length === 0) return;

    // Automatically pre-select saved PDFs matching the entered Subject Name (e.g., "A" or "Python")
    const autoMatchedIds = materialsLibrary
      .filter(
        (m) =>
          m.subject_label.toLowerCase() === trimmed ||
          m.file_name.toLowerCase().includes(trimmed),
      )
      .map((m) => m.id);

    if (autoMatchedIds.length > 0) {
      setSelectedIds(autoMatchedIds);
    }
  }

  function toggleMaterial(id) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handlePdfUpload(event) {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;

    setFormError('');
    setUploadStatus('');
    setUploadingPdf(true);

    try {
      const labelToUse =
        uploadSubjectTag.trim() ||
        subjectName.trim() ||
        examTopic.trim() ||
        'General';
      const newlyUploadedIds = [];

      for (const file of files) {
        const res = await uploadSubjectMaterial({
          file,
          subjectLabel: labelToUse,
        });
        if (res?.material?.id) {
          newlyUploadedIds.push(res.material.id);
        }
      }

      if (onMaterialsChanged) {
        await onMaterialsChanged();
      }
      setSelectedIds((prev) => [...new Set([...prev, ...newlyUploadedIds])]);
      setUploadStatus(
        `Saved ${files.length} Subject PDF/material(s) under "${labelToUse}" and indexed concepts for AI quiz generation.`,
      );
      setUploadSubjectTag('');
    } catch (err) {
      setFormError(err.message || 'Unable to parse and store Subject PDF.');
    } finally {
      setUploadingPdf(false);
      event.target.value = '';
    }
  }

  async function handleDeleteMaterial(material) {
    setDeletingId(material.id);
    setFormError('');
    try {
      await deleteSubjectMaterial(material.id);
      setSelectedIds((prev) => prev.filter((id) => id !== material.id));
      if (onMaterialsChanged) {
        await onMaterialsChanged();
      }
    } catch (err) {
      setFormError(err.message || 'Unable to delete Subject PDF.');
    } finally {
      setDeletingId('');
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    setFormError('');

    if (!examTopic.trim()) {
      setFormError('Please enter today’s examination topic or concept.');
      return;
    }

    const companyValue =
      companyPreset === '__CUSTOM__'
        ? customCompany.trim()
        : companyPreset === 'General Academic Assessment'
          ? ''
          : companyPreset;

    const cleanSubject = subjectName.trim();

    onStartGeneration({
      examTopic: examTopic.trim(),
      subjects: cleanSubject ? [cleanSubject] : [examTopic.trim()],
      chaptersSubtopics: chaptersSubtopics.trim(),
      difficulty,
      companyCategory: companyValue,
      additionalInstructions: additionalInstructions.trim(),
      selectedMaterialIds: selectedIds,
      strictTopicFocus,
      includeWebResearch,
    });
  }

  return (
    <form onSubmit={handleSubmit} className="surface-card p-3 p-md-4 d-flex flex-column gap-4">
      <div className="border-bottom pb-3">
        <h2 className="h5 fw-bold mb-1">1. Examination Topic &amp; Subject PDFs</h2>
        <p className="small text-secondary mb-0">
          Enter the exact topic/concept and select or upload Subject PDFs. AI focuses strictly on
          your requested topic and prepares Set A (20), Set B (20), and Set C (20) = 60 questions.
        </p>
      </div>

      {formError ? (
        <div className="alert alert-danger py-2 small mb-0" role="alert">
          {formError}
        </div>
      ) : null}

      {uploadStatus ? (
        <div className="alert alert-success py-2 small mb-0" role="status">
          {uploadStatus}
        </div>
      ) : null}

      {/* Focused Core Inputs — Zero Concept Clutter */}
      <div className="row g-3">
        <div className="col-md-5">
          <label htmlFor="aiExamTopic" className="form-label small fw-semibold">
            Today&apos;s Examination Topic / Concept <span className="text-danger">*</span>
          </label>
          <input
            id="aiExamTopic"
            type="text"
            className="form-control"
            placeholder="e.g., Unit 1 Search Algorithms or A"
            value={examTopic}
            onChange={(e) => setExamTopic(e.target.value)}
            disabled={busy}
            required
          />
        </div>

        <div className="col-md-4">
          <label htmlFor="aiSubjectName" className="form-label small fw-semibold">
            Subject Name / Code (Optional)
          </label>
          <input
            id="aiSubjectName"
            type="text"
            className="form-control"
            placeholder="e.g., A or Artificial Intelligence or Python"
            value={subjectName}
            onChange={(e) => handleSubjectInputChange(e.target.value)}
            disabled={busy}
          />
        </div>

        <div className="col-md-3">
          <label htmlFor="aiDifficultySelect" className="form-label small fw-semibold">
            Difficulty Level
          </label>
          <select
            id="aiDifficultySelect"
            className="form-select"
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value)}
            disabled={busy}
          >
            <option value="mixed">Balanced / Mixed</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>
      </div>

      {/* Persistent Subject PDF Knowledge Library */}
      <section className="p-3 rounded-3 border bg-light-subtle d-flex flex-column gap-3">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div>
            <h3 className="h6 fw-bold mb-0">Subject PDF Knowledge Library</h3>
            <span className="small text-secondary">
              Upload your subject PDFs once; AI reads their concepts automatically when preparing
              matching topic quizzes.
            </span>
          </div>
          <span className="badge text-bg-primary">{selectedIds.length} PDF(s) selected</span>
        </div>

        {materialsError ? (
          <div className="alert alert-warning py-2 small mb-0">{materialsError}</div>
        ) : null}

        {/* Upload New Subject PDF */}
        <div className="row g-2 align-items-end">
          <div className="col-md-4">
            <label htmlFor="pdfSubjectTag" className="form-label small fw-semibold mb-1">
              Subject Label for Upload
            </label>
            <input
              id="pdfSubjectTag"
              type="text"
              className="form-control form-control-sm"
              placeholder={subjectName.trim() || 'e.g., A or Python or DBMS'}
              value={uploadSubjectTag}
              onChange={(e) => setUploadSubjectTag(e.target.value)}
              disabled={busy || uploadingPdf}
            />
          </div>
          <div className="col-md-8">
            <label htmlFor="aiSubjectPdfUpload" className="form-label small fw-semibold mb-1">
              Upload Subject PDF(s), Notes, or Scanned Pages (Up to 15 MB each)
            </label>
            <input
              id="aiSubjectPdfUpload"
              type="file"
              className="form-control form-control-sm"
              multiple
              accept=".pdf,.txt,.md,.csv,.png,.jpg,.jpeg,.webp"
              onChange={handlePdfUpload}
              disabled={busy || uploadingPdf}
            />
          </div>
        </div>

        {uploadingPdf ? (
          <div className="small text-primary fw-semibold">
            Reading full PDF &amp; indexing concepts into your library...
          </div>
        ) : null}

        {/* Saved PDFs Checklist */}
        {materialsLibrary.length === 0 ? (
          <div className="small text-muted">
            No Subject PDFs saved yet. Upload PDFs above, or generate using online research directly.
          </div>
        ) : (
          <div className="d-flex flex-column gap-2">
            {materialsLibrary.map((mat) => {
              const checked = selectedIds.includes(mat.id);
              const topics = Array.isArray(mat.extracted_topics) ? mat.extracted_topics : [];
              return (
                <div
                  key={mat.id}
                  className={`p-2 px-3 rounded border bg-white d-flex flex-wrap align-items-start justify-content-between gap-2 ${
                    checked ? 'border-primary' : ''
                  }`}
                >
                  <label className="d-flex align-items-start gap-2 flex-grow-1 mb-0" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      className="form-check-input mt-1"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleMaterial(mat.id)}
                    />
                    <div className="small">
                      <div className="d-flex flex-wrap align-items-center gap-2">
                        <strong className="text-dark">{mat.file_name}</strong>
                        <span className="badge text-bg-info text-dark">
                          Subject: {mat.subject_label}
                        </span>
                        <span className="text-muted">
                          {mat.chunk_count} sections &middot; {mat.char_count} chars
                        </span>
                      </div>
                      {mat.concept_summary ? (
                        <div className="text-secondary mt-1">{mat.concept_summary}</div>
                      ) : null}
                      {topics.length > 0 ? (
                        <div className="text-muted mt-1">
                          <strong>PDF Concepts:</strong> {topics.slice(0, 6).join(', ')}
                        </div>
                      ) : null}
                    </div>
                  </label>

                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger"
                    disabled={busy || deletingId === mat.id}
                    onClick={() => handleDeleteMaterial(mat)}
                  >
                    {deletingId === mat.id ? '...' : 'Delete'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Focus Controls + Optional Advanced Settings */}
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 small">
        <div className="d-flex flex-wrap gap-4">
          <label className="form-check d-flex align-items-center gap-2 mb-0">
            <input
              type="checkbox"
              className="form-check-input"
              checked={strictTopicFocus}
              onChange={(e) => setStrictTopicFocus(e.target.checked)}
              disabled={busy}
            />
            <span className="fw-semibold text-dark">
              Strict Topic Focus (No unrelated extra concepts)
            </span>
          </label>

          <label className="form-check d-flex align-items-center gap-2 mb-0">
            <input
              type="checkbox"
              className="form-check-input"
              checked={includeWebResearch}
              onChange={(e) => setIncludeWebResearch(e.target.checked)}
              disabled={busy}
            />
            <span className="text-secondary">
              Include Online Research (uncheck to use Subject PDFs only)
            </span>
          </label>
        </div>

        <button
          type="button"
          className="btn btn-sm btn-link text-decoration-none p-0"
          onClick={() => setShowOptional((prev) => !prev)}
        >
          {showOptional ? 'Hide Optional Settings' : '+ Optional Subtopics / Company Settings'}
        </button>
      </div>

      {showOptional ? (
        <div className="row g-3 p-3 rounded border bg-light-subtle">
          <div className="col-md-6">
            <label htmlFor="aiChaptersSubtopics" className="form-label small fw-semibold">
              Specific Chapters or Subtopics (Optional)
            </label>
            <input
              id="aiChaptersSubtopics"
              type="text"
              className="form-control form-control-sm"
              placeholder="e.g., Chapter 2 only, or A* Search & Heuristics"
              value={chaptersSubtopics}
              onChange={(e) => setChaptersSubtopics(e.target.value)}
              disabled={busy}
            />
          </div>

          <div className="col-md-6">
            <label htmlFor="aiCompanyCategory" className="form-label small fw-semibold">
              Company / Placement Pattern (Optional)
            </label>
            <select
              id="aiCompanyCategory"
              className="form-select form-select-sm"
              value={companyPreset}
              onChange={(e) => setCompanyPreset(e.target.value)}
              disabled={busy}
            >
              <option value="">None (Standard Exam)</option>
              {PLACEMENT_COMPANIES.map((comp) => (
                <option key={comp} value={comp}>
                  {comp}
                </option>
              ))}
              <option value="__CUSTOM__">Other Company...</option>
            </select>
            {companyPreset === '__CUSTOM__' ? (
              <input
                type="text"
                className="form-control form-control-sm mt-2"
                placeholder="Enter company name"
                value={customCompany}
                onChange={(e) => setCustomCompany(e.target.value)}
                disabled={busy}
              />
            ) : null}
          </div>

          <div className="col-12">
            <label htmlFor="aiExtraInstructions" className="form-label small fw-semibold">
              Additional Instructions (Optional)
            </label>
            <textarea
              id="aiExtraInstructions"
              rows="2"
              className="form-control form-control-sm"
              placeholder="e.g., Ask strictly conceptual & numerical questions from Chapter 1 definitions."
              value={additionalInstructions}
              onChange={(e) => setAdditionalInstructions(e.target.value)}
              disabled={busy}
            />
          </div>
        </div>
      ) : null}

      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pt-2 border-top">
        <div className="small text-secondary">
          Prepares <strong>Set A (20)</strong>, <strong>Set B (20)</strong>, and{' '}
          <strong>Set C (20)</strong> = <strong>60 non-duplicate questions</strong> on your exact
          topic.
        </div>
        <button
          type="submit"
          className="btn btn-primary fw-semibold px-4"
          disabled={busy || uploadingPdf}
        >
          <i className="bi bi-stars me-2" aria-hidden="true" />
          {busy ? 'Preparing 60 Questions...' : 'Generate Set A, B & C (60 Questions)'}
        </button>
      </div>
    </form>
  );
}
