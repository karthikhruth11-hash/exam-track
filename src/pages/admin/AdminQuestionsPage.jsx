import { useCallback, useEffect, useState } from 'react';
import { CreateSetModal } from '@/components/admin/questions/CreateSetModal';
import { CsvImportModal } from '@/components/admin/questions/CsvImportModal';
import { PaperPreviewModal } from '@/components/admin/questions/PaperPreviewModal';
import { QuestionFormModal } from '@/components/admin/questions/QuestionFormModal';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import {
  bulkImportQuestions,
  createQuizSet,
  deleteQuestion,
  fetchQuestionsForSet,
  fetchQuizSetsWithCounts,
  saveQuestion,
  toggleQuizSetActive,
} from '@/services/questionService';

/**
 * Admin Question Paper Management console for Set A, Set B, Set C, and additional sets.
 */
export function AdminQuestionsPage() {
  const [setsState, setSetsState] = useState({
    loading: true,
    error: '',
    rows: [],
  });
  const [selectedSetId, setSelectedSetId] = useState('');
  const [questionsState, setQuestionsState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  // Modals
  const [showCreateSet, setShowCreateSet] = useState(false);
  const [questionModal, setQuestionModal] = useState({ open: false, question: null });
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState({ question: null, deleting: false, error: '' });

  const loadSets = useCallback(async (preferSetId = '') => {
    setSetsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchQuizSetsWithCounts();
      setSetsState({ loading: false, error: '', rows });
      setSelectedSetId((current) => {
        const candidate = preferSetId || current;
        if (candidate && rows.some((s) => s.id === candidate)) {
          return candidate;
        }
        return rows[0]?.id || '';
      });
    } catch (err) {
      setSetsState({
        loading: false,
        error: err.message || 'Unable to load question sets.',
        rows: [],
      });
    }
  }, []);

  const loadQuestions = useCallback(async (quizSetId) => {
    if (!quizSetId) {
      setQuestionsState({ loading: false, error: '', rows: [] });
      return;
    }
    setQuestionsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchQuestionsForSet(quizSetId);
      setQuestionsState({ loading: false, error: '', rows });
    } catch (err) {
      setQuestionsState({
        loading: false,
        error: err.message || 'Unable to load questions.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchQuizSetsWithCounts()
      .then((rows) => {
        if (cancelled) {
          return;
        }
        setSetsState({ loading: false, error: '', rows });
        if (rows[0]?.id) {
          setSelectedSetId(rows[0].id);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSetsState({
            loading: false,
            error: err.message || 'Unable to load question sets.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedSetId) {
      return undefined;
    }
    let cancelled = false;
    fetchQuestionsForSet(selectedSetId)
      .then((rows) => {
        if (!cancelled) {
          setQuestionsState({ loading: false, error: '', rows });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setQuestionsState({
            loading: false,
            error: err.message || 'Unable to load questions.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedSetId]);

  const selectedSet = setsState.rows.find((s) => s.id === selectedSetId) || null;

  async function handleCreateSet(payload) {
    const created = await createQuizSet(payload);
    setShowCreateSet(false);
    setFeedback({ type: 'success', message: `Created question set "${created.title}".` });
    await loadSets(created.id);
  }

  async function handleToggleActive(quizSet) {
    setFeedback({ type: '', message: '' });
    try {
      const updated = await toggleQuizSetActive(quizSet.id, !quizSet.is_active);
      setFeedback({
        type: 'success',
        message: `${updated.title} is now ${updated.is_active ? 'Active' : 'Inactive'}.`,
      });
      await loadSets(quizSet.id);
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Unable to change set status.' });
    }
  }

  async function handleSaveQuestion(payload) {
    await saveQuestion(payload);
    setQuestionModal({ open: false, question: null });
    setFeedback({
      type: 'success',
      message: payload.questionId ? 'Question updated successfully.' : 'Question added successfully.',
    });
    await Promise.all([loadSets(payload.quizSetId), loadQuestions(payload.quizSetId)]);
  }

  async function handleCsvImport(payload) {
    const result = await bulkImportQuestions(payload);
    setShowCsvImport(false);
    setFeedback({
      type: 'success',
      message: `Imported ${result.imported_count} question(s). Set total is now ${result.total_in_set}.`,
    });
    await Promise.all([loadSets(payload.quizSetId), loadQuestions(payload.quizSetId)]);
  }

  async function handleConfirmDelete() {
    if (!deleteTarget.question || !selectedSet) {
      return;
    }
    setDeleteTarget((prev) => ({ ...prev, deleting: true, error: '' }));
    try {
      await deleteQuestion(deleteTarget.question.id);
      setDeleteTarget({ question: null, deleting: false, error: '' });
      setFeedback({ type: 'success', message: 'Question deleted from the paper.' });
      await Promise.all([loadSets(selectedSet.id), loadQuestions(selectedSet.id)]);
    } catch (err) {
      setDeleteTarget((prev) => ({
        ...prev,
        deleting: false,
        error: err.message || 'Failed to delete question.',
      }));
    }
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Question Paper System"
          title="Question Papers (Set A, Set B, Set C)"
          description="Create sets, add or edit 20-question multiple-choice papers, import via CSV, preview papers, and control set availability."
          actions={
            <button
              type="button"
              className="btn btn-primary fw-semibold"
              onClick={() => setShowCreateSet(true)}
            >
              <i className="bi bi-plus-lg me-2" aria-hidden="true" />
              Create Question Set
            </button>
          }
        />

        {feedback.message ? (
          <div
            className={`alert ${
              feedback.type === 'success' ? 'alert-success' : 'alert-danger'
            } alert-dismissible fade show mb-0`}
            role="alert"
          >
            {feedback.message}
            <button
              type="button"
              className="btn-close"
              aria-label="Close alert"
              onClick={() => setFeedback({ type: '', message: '' })}
            />
          </div>
        ) : null}

        {setsState.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {setsState.error}
          </div>
        ) : null}

        {/* Question Sets Grid */}
        {setsState.loading ? (
          <div className="surface-card p-4 text-center text-secondary">
            Loading examination question sets...
          </div>
        ) : (
          <div className="row g-3">
            {setsState.rows.map((qs) => {
              const isSelected = qs.id === selectedSetId;
              const pct = Math.min(100, Math.round((qs.question_count / qs.total_questions) * 100));
              const isComplete = qs.question_count === qs.total_questions;

              return (
                <div className="col-12 col-md-4" key={qs.id}>
                  <div
                    className={`surface-card p-3 h-100 d-flex flex-column justify-content-between ${
                      isSelected ? 'border-primary border-2' : ''
                    }`}
                  >
                    <div>
                      <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
                        <div>
                          <h2 className="h5 fw-bold mb-0">{qs.title}</h2>
                          <span className="small text-muted">{qs.code}</span>
                        </div>
                        <StatusBadge
                          label={qs.is_active ? 'Active' : 'Inactive'}
                          variant={qs.is_active ? 'success' : 'neutral'}
                        />
                      </div>

                      <div className="mb-2">
                        <div className="d-flex justify-content-between small mb-1">
                          <span className="text-secondary">Questions</span>
                          <span
                            className={`fw-bold ${isComplete ? 'text-success' : 'text-primary'}`}
                          >
                            {qs.question_count} / {qs.total_questions}
                          </span>
                        </div>
                        <div className="progress" style={{ height: '7px' }}>
                          <div
                            className={`progress-bar ${isComplete ? 'bg-success' : 'bg-primary'}`}
                            role="progressbar"
                            style={{ width: `${pct}%` }}
                            aria-valuenow={qs.question_count}
                            aria-valuemin={0}
                            aria-valuemax={qs.total_questions}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="d-flex flex-wrap gap-1 pt-2 border-top mt-2">
                      <button
                        type="button"
                        className={`btn btn-sm flex-grow-1 fw-semibold ${
                          isSelected ? 'btn-primary' : 'btn-outline-primary'
                        }`}
                        onClick={() => setSelectedSetId(qs.id)}
                      >
                        {isSelected ? 'Managing' : 'Manage'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary"
                        onClick={() => {
                          setSelectedSetId(qs.id);
                          setPreviewOpen(true);
                        }}
                        title="Preview Paper"
                      >
                        <i className="bi bi-eye" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          qs.is_active ? 'btn-outline-warning text-dark' : 'btn-outline-success'
                        }`}
                        onClick={() => handleToggleActive(qs)}
                      >
                        {qs.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Selected Set Questions Workspace */}
        {selectedSet ? (
          <section className="surface-card overflow-hidden">
            <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-3">
              <div>
                <h2 className="h5 fw-bold mb-1">
                  {selectedSet.title} Questions ({questionsState.rows.length}/
                  {selectedSet.total_questions})
                </h2>
                <p className="text-secondary small mb-0">
                  {selectedSet.description || 'Manage multiple-choice questions for this set.'}
                </p>
              </div>
              <div className="d-flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-outline-secondary fw-semibold"
                  onClick={() => setPreviewOpen(true)}
                >
                  <i className="bi bi-file-earmark-text me-1" aria-hidden="true" />
                  Preview Paper
                </button>
                <button
                  type="button"
                  className="btn btn-outline-primary fw-semibold"
                  onClick={() => setShowCsvImport(true)}
                >
                  <i className="bi bi-file-earmark-spreadsheet me-1" aria-hidden="true" />
                  Import CSV
                </button>
                <button
                  type="button"
                  className="btn btn-primary fw-semibold"
                  onClick={() => setQuestionModal({ open: true, question: null })}
                  disabled={questionsState.rows.length >= selectedSet.total_questions}
                >
                  <i className="bi bi-plus-circle me-1" aria-hidden="true" />
                  Add Question
                </button>
              </div>
            </div>

            {questionsState.error ? (
              <div className="p-4 text-danger">{questionsState.error}</div>
            ) : questionsState.loading ? (
              <div className="p-5 text-center text-secondary">
                Loading questions for {selectedSet.title}...
              </div>
            ) : questionsState.rows.length === 0 ? (
              <div className="p-5 text-center text-secondary">
                <i className="bi bi-journal-plus fs-2 d-block mb-2" aria-hidden="true" />
                No questions in {selectedSet.title} yet. Click <strong>Add Question</strong> or{' '}
                <strong>Import CSV</strong> to add up to {selectedSet.total_questions} questions.
              </div>
            ) : (
              <div className="table-responsive">
                <table className="table table-clean mb-0">
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: '70px' }}>
                        #
                      </th>
                      <th scope="col">Question &amp; Options</th>
                      <th scope="col" style={{ width: '100px' }}>
                        Correct
                      </th>
                      <th scope="col" style={{ width: '110px' }}>
                        Status
                      </th>
                      <th scope="col" className="text-end" style={{ width: '150px' }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {questionsState.rows.map((q, idx) => (
                      <tr key={q.id}>
                        <td className="fw-bold text-primary">{q.question_number || idx + 1}</td>
                        <td>
                          <div className="fw-semibold text-dark mb-1">{q.question_text}</div>
                          <div className="small text-secondary">
                            <strong>A:</strong> {q.option_a} &middot; <strong>B:</strong> {q.option_b}{' '}
                            &middot; <strong>C:</strong> {q.option_c} &middot; <strong>D:</strong>{' '}
                            {q.option_d}
                          </div>
                          {q.explanation ? (
                            <div className="small text-muted mt-1">
                              <i className="bi bi-lightbulb me-1" aria-hidden="true" />
                              {q.explanation}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <StatusBadge label={`Option ${q.correct_option}`} variant="success" />
                        </td>
                        <td>
                          <StatusBadge
                            label={q.is_active ? 'Active' : 'Inactive'}
                            variant={q.is_active ? 'info' : 'neutral'}
                          />
                        </td>
                        <td className="text-end">
                          <div className="d-inline-flex gap-1">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-primary"
                              onClick={() => setQuestionModal({ open: true, question: q })}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-danger"
                              onClick={() =>
                                setDeleteTarget({ question: q, deleting: false, error: '' })
                              }
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : null}

        {showCreateSet ? (
          <CreateSetModal onClose={() => setShowCreateSet(false)} onCreate={handleCreateSet} />
        ) : null}

        {questionModal.open && selectedSet ? (
          <QuestionFormModal
            quizSet={selectedSet}
            initialQuestion={questionModal.question}
            onClose={() => setQuestionModal({ open: false, question: null })}
            onSave={handleSaveQuestion}
          />
        ) : null}

        {showCsvImport && selectedSet ? (
          <CsvImportModal
            quizSet={selectedSet}
            onClose={() => setShowCsvImport(false)}
            onImport={handleCsvImport}
          />
        ) : null}

        {previewOpen && selectedSet ? (
          <PaperPreviewModal
            quizSet={selectedSet}
            questions={questionsState.rows}
            loading={questionsState.loading}
            onClose={() => setPreviewOpen(false)}
          />
        ) : null}

        {deleteTarget.question ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="deleteQuestionModalTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <div className="modal-header">
                  <h2 className="modal-title h5 fw-bold" id="deleteQuestionModalTitle">
                    Delete Question
                  </h2>
                  <button
                    type="button"
                    className="btn-close"
                    aria-label="Close"
                    onClick={() =>
                      !deleteTarget.deleting &&
                      setDeleteTarget({ question: null, deleting: false, error: '' })
                    }
                  />
                </div>
                <div className="modal-body">
                  {deleteTarget.error ? (
                    <div className="alert alert-danger py-2 small">{deleteTarget.error}</div>
                  ) : null}
                  <p className="mb-0 small text-secondary">
                    Are you sure you want to delete this question?
                    <strong className="d-block text-dark mt-2">
                      {deleteTarget.question.question_text}
                    </strong>
                  </p>
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn btn-outline-secondary"
                    onClick={() =>
                      setDeleteTarget({ question: null, deleting: false, error: '' })
                    }
                    disabled={deleteTarget.deleting}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger fw-semibold"
                    onClick={handleConfirmDelete}
                    disabled={deleteTarget.deleting}
                  >
                    {deleteTarget.deleting ? 'Deleting...' : 'Confirm Delete'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </AdminLayout>
  );
}
