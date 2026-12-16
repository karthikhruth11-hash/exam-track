import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/common/StatusBadge';
import {
  fetchPublishedIncorrectQuestions,
  generatePostExamLearningGuides,
} from '@/services/aiQuizService';

function PracticeQuizWidget({ practiceQuestions }) {
  const [selectedChoices, setSelectedChoices] = useState({});

  if (!Array.isArray(practiceQuestions) || practiceQuestions.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 p-3 rounded border bg-light-subtle d-flex flex-column gap-3">
      <div className="small fw-bold text-primary">
        <i className="bi bi-lightning-charge me-1" aria-hidden="true" />
        Related Practice Questions
      </div>
      {practiceQuestions.map((pq, pIdx) => {
        const picked = selectedChoices[pIdx] || '';
        const isDone = Boolean(picked);
        const isCorrect = picked === pq.correct_option;

        return (
          <div key={pq.question_text || pIdx} className="p-2 px-3 rounded border bg-white small">
            <div className="fw-semibold text-dark mb-2">
              Practice {pIdx + 1}: {pq.question_text}
            </div>
            <div className="row g-2 mb-2">
              {['A', 'B', 'C', 'D'].map((optKey) => {
                const text = pq.options?.[optKey];
                if (!text) return null;
                let btnClass = 'btn-outline-secondary';
                if (isDone) {
                  if (optKey === pq.correct_option) btnClass = 'btn-success';
                  else if (optKey === picked) btnClass = 'btn-danger';
                }

                return (
                  <div className="col-md-6" key={optKey}>
                    <button
                      type="button"
                      className={`btn btn-sm w-100 text-start ${btnClass}`}
                      onClick={() =>
                        setSelectedChoices((prev) => ({ ...prev, [pIdx]: optKey }))
                      }
                    >
                      <strong className="me-1">{optKey}.</strong> {text}
                    </button>
                  </div>
                );
              })}
            </div>
            {isDone ? (
              <div className={`p-2 rounded ${isCorrect ? 'bg-success-subtle' : 'bg-warning-subtle'}`}>
                <strong>{isCorrect ? 'Correct!' : `Answer: ${pq.correct_option}`}</strong>{' '}
                {pq.explanation}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Post-Exam AI Incorrect-Answer Learning Coach strictly unlocked after teacher publication.
 * Displays why the chosen answer is incorrect, step-by-step explanation, study material,
 * interactive related practice questions, and verified external learning source links.
 */
export function AiMistakeReviewModal({ resultRow, onClose }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    items: [],
  });
  const [generatingId, setGeneratingId] = useState('');
  const [generatingAll, setGeneratingAll] = useState(false);

  useEffect(() => {
    if (!resultRow?.exam_result_id) return undefined;

    let cancelled = false;
    fetchPublishedIncorrectQuestions(resultRow.exam_result_id)
      .then((items) => {
        if (!cancelled) {
          setState({ loading: false, error: '', items });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            loading: false,
            error: err.message || 'Unable to load incorrect questions.',
            items: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resultRow?.exam_result_id]);

  async function handleGenerateAll() {
    setGeneratingAll(true);
    setState((prev) => ({ ...prev, error: '' }));
    try {
      const res = await generatePostExamLearningGuides({
        examResultId: resultRow.exam_result_id,
      });
      setState({ loading: false, error: '', items: res.guides || [] });
    } catch (err) {
      setState((prev) => ({
        ...prev,
        error: err.message || 'Unable to generate AI learning guides.',
      }));
    } finally {
      setGeneratingAll(false);
    }
  }

  async function handleGenerateOne(questionId) {
    setGeneratingId(questionId);
    setState((prev) => ({ ...prev, error: '' }));
    try {
      const res = await generatePostExamLearningGuides({
        examResultId: resultRow.exam_result_id,
        questionId,
      });
      setState({ loading: false, error: '', items: res.guides || [] });
    } catch (err) {
      setState((prev) => ({
        ...prev,
        error: err.message || 'Unable to generate explanation for this question.',
      }));
    } finally {
      setGeneratingId('');
    }
  }

  const missingGuideCount = state.items.filter((i) => !i.guide_id).length;

  return (
    <div
      className="modal d-block bg-dark bg-opacity-75"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="aiMistakeCoachTitle"
    >
      <div className="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 className="modal-title h5 fw-bold mb-0" id="aiMistakeCoachTitle">
                Post-Exam AI Mistake Review &amp; Learning Guide — {resultRow.exam_title}
              </h2>
              <span className="small text-secondary">
                Focused explanations, study guides, practice MCQs, and verified references for your
                incorrectly answered questions.
              </span>
            </div>
            <button type="button" className="btn-close" aria-label="Close" onClick={onClose} />
          </div>

          <div className="modal-body d-flex flex-column gap-3">
            {state.error ? (
              <div className="alert alert-danger py-2 small mb-0" role="alert">
                {state.error}
              </div>
            ) : null}

            {!state.loading && state.items.length > 0 && missingGuideCount > 0 ? (
              <div className="p-3 rounded border bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-2">
                <div className="small text-secondary">
                  <strong>{state.items.length}</strong> question(s) missed or skipped &middot;{' '}
                  <strong>{missingGuideCount}</strong> need personalized AI study guides.
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary fw-semibold"
                  disabled={generatingAll || Boolean(generatingId)}
                  onClick={handleGenerateAll}
                >
                  <i className="bi bi-stars me-1" aria-hidden="true" />
                  {generatingAll
                    ? 'Analyzing Mistakes & Fetching References...'
                    : `Generate AI Review for All (${missingGuideCount})`}
                </button>
              </div>
            ) : null}

            {state.loading ? (
              <div className="p-5 text-center text-secondary">
                Identifying incorrect answers from your published exam...
              </div>
            ) : state.items.length === 0 ? (
              <div className="alert alert-success mb-0">
                Congratulations! You answered every question correctly on this examination.
              </div>
            ) : (
              state.items.map((item) => {
                const optionText = {
                  A: item.option_a,
                  B: item.option_b,
                  C: item.option_c,
                  D: item.option_d,
                };
                const sources =
                  Array.isArray(item.source_links) && item.source_links.length > 0
                    ? item.source_links
                    : Array.isArray(item.learning_references) && item.learning_references.length > 0
                      ? item.learning_references
                      : Array.isArray(item.source_references)
                        ? item.source_references
                        : [];

                return (
                  <article key={item.question_id} className="p-3 border rounded-3 bg-white">
                    <div className="d-flex flex-wrap align-items-start justify-content-between gap-2 mb-2">
                      <div>
                        <div className="d-flex flex-wrap gap-1 mb-1">
                          <span className="badge text-bg-primary">Q{item.question_position}</span>
                          {item.subject_name ? (
                            <span className="badge text-bg-light border text-dark">
                              {item.subject_name}
                            </span>
                          ) : null}
                          {item.subtopic ? (
                            <span className="badge text-bg-light border text-secondary">
                              {item.subtopic}
                            </span>
                          ) : null}
                          <StatusBadge
                            label={item.selected_option ? 'Incorrect' : 'Unanswered'}
                            variant={item.selected_option ? 'danger' : 'warning'}
                          />
                        </div>
                        <div className="fw-bold text-dark">{item.question_text}</div>
                      </div>

                      {!item.guide_id ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-primary fw-semibold"
                          disabled={generatingAll || Boolean(generatingId)}
                          onClick={() => handleGenerateOne(item.question_id)}
                        >
                          {generatingId === item.question_id
                            ? 'Generating...'
                            : 'Explain My Mistake (AI)'}
                        </button>
                      ) : (
                        <StatusBadge label="AI Guide Ready" variant="success" icon="bi-stars" />
                      )}
                    </div>

                    <div className="row g-2 small mb-2">
                      <div className="col-md-6">
                        <div className="p-2 rounded border bg-danger-subtle text-danger-emphasis">
                          <strong>Your Answer:</strong>{' '}
                          {item.selected_option
                            ? `${item.selected_option}. ${optionText[item.selected_option] || ''}`
                            : 'No answer selected (Skipped)'}
                        </div>
                      </div>
                      <div className="col-md-6">
                        <div className="p-2 rounded border bg-success-subtle text-success-emphasis">
                          <strong>Correct Answer:</strong> {item.correct_option}.{' '}
                          {optionText[item.correct_option] || ''}
                        </div>
                      </div>
                    </div>

                    {item.guide_id ? (
                      <div className="d-flex flex-column gap-2 small">
                        <div className="p-2 px-3 rounded border bg-warning-subtle text-dark">
                          <strong>Why Your Choice Was Incorrect:</strong> {item.why_incorrect}
                        </div>
                        <div className="p-2 px-3 rounded border bg-light-subtle text-dark">
                          <strong>Detailed Explanation:</strong> {item.detailed_explanation}
                        </div>
                        <div className="p-2 px-3 rounded border bg-info-subtle text-dark">
                          <strong>Concept &amp; Study Material:</strong> {item.learning_material}
                        </div>

                        <PracticeQuizWidget practiceQuestions={item.practice_questions} />

                        {sources.length > 0 ? (
                          <div className="pt-1 text-secondary">
                            <strong>Reliable Learning Sources:</strong>{' '}
                            {sources.map((src, sIdx) =>
                              src?.url ? (
                                <a
                                  key={src.url || sIdx}
                                  href={src.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="me-3"
                                >
                                  {src.title || src.url}
                                </a>
                              ) : null,
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : item.base_explanation ? (
                      <div className="small text-secondary bg-light p-2 rounded">
                        <strong>Answer Explanation:</strong> {item.base_explanation}
                      </div>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Back to Published Key
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
