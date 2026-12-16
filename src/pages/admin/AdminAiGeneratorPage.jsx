import { useCallback, useEffect, useMemo, useState } from 'react';
import { AiQuestionEditorModal } from '@/components/admin/ai/AiQuestionEditorModal';
import { AiResearchSummaryCard } from '@/components/admin/ai/AiResearchSummaryCard';
import { AiTopicSetupForm } from '@/components/admin/ai/AiTopicSetupForm';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import {
  checkAiBackendHealth,
  deleteAiGeneratedQuestion,
  fetchAiGenerationJobDetail,
  fetchAiGenerationJobs,
  fetchSubjectMaterials,
  generateAiQuestionSet,
  publishAiSetsToBank,
  regenerateAiSingleQuestion,
  startAiTopicResearch,
  updateAiGeneratedQuestion,
  validateAiJob,
} from '@/services/aiQuizService';

const SET_TABS = [
  { code: 'SET_A', label: 'Set A' },
  { code: 'SET_B', label: 'Set B' },
  { code: 'SET_C', label: 'Set C' },
];

const PIPELINE_STEPS = [
  { key: 'researching', label: '1. Online Research & Material Analysis' },
  { key: 'generating_set_a', label: '2. Generate Set A (20 Qs)' },
  { key: 'generating_set_b', label: '3. Generate Set B (20 Qs)' },
  { key: 'generating_set_c', label: '4. Generate Set C (20 Qs)' },
  { key: 'validating', label: '5. Verify Answers & Duplicates (60/60)' },
];

/**
 * Admin AI Quiz Generation & Research Console (Additive Module).
 * Coordinates internet research, Set A/B/C (20+20+20 = 60) preparation, editing, regeneration, and publication.
 */
export function AdminAiGeneratorPage() {
  const [health, setHealth] = useState({ loading: true, reachable: false, ready: false });
  const [jobsList, setJobsList] = useState([]);
  const [materialsLibrary, setMaterialsLibrary] = useState([]);
  const [materialsError, setMaterialsError] = useState('');
  const [activeJobId, setActiveJobId] = useState('');
  const [jobDetail, setJobDetail] = useState({ job: null, questions: [] });

  const [activeTab, setActiveTab] = useState('SET_A');
  const [pipelineState, setPipelineState] = useState({
    running: false,
    stepLabel: '',
    progress: 0,
  });
  const [feedback, setFeedback] = useState({ type: '', message: '' });
  const [busyQuestionId, setBusyQuestionId] = useState('');
  const [editingQuestion, setEditingQuestion] = useState(null);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const loadJobDetail = useCallback(async (jobId) => {
    if (!jobId) {
      setJobDetail({ job: null, questions: [] });
      return;
    }
    const detail = await fetchAiGenerationJobDetail(jobId);
    setJobDetail(detail);
  }, []);

  const refreshJobs = useCallback(
    async (preferJobId = '') => {
      try {
        const list = await fetchAiGenerationJobs();
        setJobsList(list);
        const targetId = preferJobId || activeJobId || list[0]?.id || '';
        if (targetId) {
          setActiveJobId(targetId);
          await loadJobDetail(targetId);
        }
      } catch (err) {
        setFeedback({ type: 'danger', message: err.message || 'Unable to load AI jobs.' });
      }
    },
    [activeJobId, loadJobDetail],
  );

  const loadSubjectLibrary = useCallback(async () => {
    try {
      const rows = await fetchSubjectMaterials();
      setMaterialsLibrary(rows);
      setMaterialsError('');
    } catch (err) {
      setMaterialsError(
        err.message ||
          'Subject PDF Library requires SQL migration 014 (014_ai_subject_pdf_library.sql).',
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([checkAiBackendHealth(), fetchAiGenerationJobs()])
      .then(([healthStatus, list]) => {
        if (cancelled) return;
        setHealth({ loading: false, ...healthStatus });
        setJobsList(list);
        if (list[0]?.id) {
          setActiveJobId(list[0].id);
          fetchAiGenerationJobDetail(list[0].id).then((detail) => {
            if (!cancelled) setJobDetail(detail);
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setHealth({ loading: false, reachable: false, ready: false });
          setFeedback({
            type: 'warning',
            message: err.message || 'Run SQL migration 013 before using AI Generator.',
          });
        }
      });

    fetchSubjectMaterials()
      .then((rows) => {
        if (!cancelled) {
          setMaterialsLibrary(rows);
          setMaterialsError('');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMaterialsError(
            'To save Subject PDFs permanently, run SQL migration 014_ai_subject_pdf_library.sql in Supabase SQL Editor.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  async function runGenerationStages(jobId, { skipResearch = false } = {}) {
    try {
      if (!skipResearch) {
        setPipelineState({ running: true, stepLabel: PIPELINE_STEPS[0].label, progress: 15 });
      }

      const detailBefore = await fetchAiGenerationJobDetail(jobId);
      const qRows = detailBefore.questions || [];
      const setCount = (code) => qRows.filter((q) => q.set_code === code).length;

      if (setCount('SET_A') !== 20) {
        setPipelineState({ running: true, stepLabel: PIPELINE_STEPS[1].label, progress: 35 });
        await generateAiQuestionSet({ jobId, setCode: 'SET_A', preserveAdminEdits: true });
        await loadJobDetail(jobId);
      }

      if (setCount('SET_B') !== 20) {
        setPipelineState({ running: true, stepLabel: PIPELINE_STEPS[2].label, progress: 60 });
        await generateAiQuestionSet({ jobId, setCode: 'SET_B', preserveAdminEdits: true });
        await loadJobDetail(jobId);
      }

      if (setCount('SET_C') !== 20) {
        setPipelineState({ running: true, stepLabel: PIPELINE_STEPS[3].label, progress: 82 });
        await generateAiQuestionSet({ jobId, setCode: 'SET_C', preserveAdminEdits: true });
        await loadJobDetail(jobId);
      }

      setPipelineState({ running: true, stepLabel: PIPELINE_STEPS[4].label, progress: 94 });
      await validateAiJob(jobId);
      await refreshJobs(jobId);

      setPipelineState({ running: false, stepLabel: 'Complete (60 / 60 Validated)', progress: 100 });
      setFeedback({
        type: 'success',
        message:
          'AI research and generation complete: Set A (20), Set B (20), and Set C (20) = 60 questions are staged for your review and approval.',
      });
    } catch (err) {
      await refreshJobs(jobId);
      setPipelineState({ running: false, stepLabel: '', progress: 0 });
      setFeedback({
        type: 'danger',
        message: err.message || 'AI pipeline paused on an error. You can retry the incomplete step safely.',
      });
    }
  }

  async function handleStartGeneration(topicPayload) {
    setFeedback({ type: '', message: '' });
    setPipelineState({
      running: true,
      stepLabel: PIPELINE_STEPS[0].label,
      progress: 12,
    });

    try {
      const { job } = await startAiTopicResearch(topicPayload);
      setActiveJobId(job.id);
      await loadJobDetail(job.id);
      await runGenerationStages(job.id, { skipResearch: true });
    } catch (err) {
      setPipelineState({ running: false, stepLabel: '', progress: 0 });
      setFeedback({
        type: 'danger',
        message: err.message || 'Failed to start AI topic research.',
      });
    }
  }

  async function handleRegenerateSet(setCode) {
    if (!jobDetail.job?.id) return;
    setFeedback({ type: '', message: '' });
    setPipelineState({
      running: true,
      stepLabel: `Regenerating ${setCode.replace('_', ' ')} (preserving admin-edited questions)...`,
      progress: 55,
    });

    try {
      await generateAiQuestionSet({
        jobId: jobDetail.job.id,
        setCode,
        preserveAdminEdits: true,
      });
      await validateAiJob(jobDetail.job.id);
      await refreshJobs(jobDetail.job.id);
      setPipelineState({ running: false, stepLabel: '', progress: 100 });
      setFeedback({
        type: 'success',
        message: `${setCode.replace('_', ' ')} regenerated (admin-edited questions preserved).`,
      });
    } catch (err) {
      await refreshJobs(jobDetail.job.id);
      setPipelineState({ running: false, stepLabel: '', progress: 0 });
      setFeedback({ type: 'danger', message: err.message || 'Set regeneration failed.' });
    }
  }

  async function handleFillMissingSlots(setCode) {
    if (!jobDetail.job?.id) return;
    setFeedback({ type: '', message: '' });
    setPipelineState({
      running: true,
      stepLabel: `Generating missing slots for ${setCode.replace('_', ' ')}...`,
      progress: 70,
    });
    try {
      await regenerateAiSingleQuestion({
        jobId: jobDetail.job.id,
        setCode,
        questionId: null,
      });
      await validateAiJob(jobDetail.job.id);
      await refreshJobs(jobDetail.job.id);
      setPipelineState({ running: false, stepLabel: '', progress: 100 });
      setFeedback({
        type: 'success',
        message: `Completed missing slots in ${setCode.replace('_', ' ')} and re-validated all 60 questions.`,
      });
    } catch (err) {
      setPipelineState({ running: false, stepLabel: '', progress: 0 });
      setFeedback({ type: 'danger', message: err.message || 'Unable to fill missing questions.' });
    }
  }

  async function handleRegenerateSingleQuestion(question) {
    if (!jobDetail.job?.id) return;
    setBusyQuestionId(question.id);
    setFeedback({ type: '', message: '' });
    try {
      await regenerateAiSingleQuestion({
        jobId: jobDetail.job.id,
        setCode: question.set_code,
        questionId: question.id,
      });
      await loadJobDetail(jobDetail.job.id);
      setFeedback({
        type: 'success',
        message: `Replaced ${question.set_code.replace('_', ' ')} Question #${question.question_number} with a fresh non-duplicate question.`,
      });
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Question regeneration failed.' });
    } finally {
      setBusyQuestionId('');
    }
  }

  async function handleSaveQuestionEdit(payload) {
    await updateAiGeneratedQuestion(payload);
    setEditingQuestion(null);
    await loadJobDetail(jobDetail.job.id);
    setFeedback({
      type: 'success',
      message: 'Question updated and protected from automatic AI overwrite.',
    });
  }

  async function handleDeleteQuestion(question) {
    setBusyQuestionId(question.id);
    setFeedback({ type: '', message: '' });
    try {
      await deleteAiGeneratedQuestion(question.id);
      await loadJobDetail(jobDetail.job.id);
      setFeedback({
        type: 'warning',
        message: `Removed Question #${question.question_number}. Click "Fill Missing Slots" before publishing so the set contains exactly 20 questions.`,
      });
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Unable to delete question.' });
    } finally {
      setBusyQuestionId('');
    }
  }

  async function handlePublishToQuestionBank() {
    if (!jobDetail.job?.id) return;
    setPublishing(true);
    setFeedback({ type: '', message: '' });
    try {
      const res = await publishAiSetsToBank(jobDetail.job.id);
      setShowPublishModal(false);
      await refreshJobs(jobDetail.job.id);
      setFeedback({
        type: 'success',
        message: `Published ${res.published_questions} verified questions (Set A: 20, Set B: 20, Set C: 20) into Question Papers! Historical student exam attempts were preserved (${res.archived_legacy_questions} archived legacy question(s)).`,
      });
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Failed to publish sets.' });
    } finally {
      setPublishing(false);
    }
  }

  const setCounts = useMemo(() => {
    const rows = jobDetail.questions || [];
    return {
      SET_A: rows.filter((q) => q.set_code === 'SET_A').length,
      SET_B: rows.filter((q) => q.set_code === 'SET_B').length,
      SET_C: rows.filter((q) => q.set_code === 'SET_C').length,
      total: rows.length,
    };
  }, [jobDetail.questions]);

  const activeSetQuestions = useMemo(
    () => (jobDetail.questions || []).filter((q) => q.set_code === activeTab),
    [jobDetail.questions, activeTab],
  );

  const canPublish =
    setCounts.SET_A === 20 &&
    setCounts.SET_B === 20 &&
    setCounts.SET_C === 20 &&
    !pipelineState.running &&
    Boolean(jobDetail.job);

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Additive AI Module"
          title="AI Research &amp; Automatic Quiz Generator"
          description="Enter today's examination topic to research online sources, prepare Set A (20), Set B (20), and Set C (20) = 60 questions, review references, and approve for publication."
        />

        {/* Server-Side AI Backend Status */}
        {!health.loading ? (
          <div
            className={`alert ${
              health.ready ? 'alert-success' : 'alert-warning'
            } d-flex flex-wrap align-items-center justify-content-between gap-2 mb-0`}
            role="status"
          >
            <div className="small">
              {health.ready ? (
                <>
                  <strong>AI Backend Ready</strong> ({health.runtime}) &middot;{' '}
                  {[
                    health.hasGemini ? 'Gemini + Google Search Grounding' : null,
                    health.hasGroq ? 'Groq' : null,
                    health.hasOpenAi ? 'OpenAI' : null,
                    health.hasOllama ? 'Ollama' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  {health.hasTavily ? ' + Tavily Web Search' : ''}
                  {health.hasSerper ? ' + Serper Search' : ''}
                </>
              ) : health.reachable ? (
                <>
                  <strong>Server API Key Required:</strong> The AI backend is reachable (
                  {health.runtime}), but no AI provider (<code>GEMINI_API_KEY</code>,{' '}
                  <code>GROQ_API_KEY</code>, <code>OPENAI_API_KEY</code>, or{' '}
                  <code>OLLAMA_BASE_URL</code> / <code>OLLAMA_API_KEY</code>) is configured in server
                  environment secrets (<code>.env.server</code> locally or Supabase Edge Function /
                  Vercel secrets).
                </>
              ) : (
                <>
                  <strong>AI Backend Not Started:</strong> Start the local AI server with{' '}
                  <code>npm run ai:server</code> (with your key in <code>.env.server</code>) or
                  deploy the Supabase Edge Functions (<code>ai-quiz-engine</code>,{' '}
                  <code>ai-answer-mentor</code>).
                </>
              )}
            </div>
            <StatusBadge
              label={health.ready ? 'AI Engine Online' : 'Key / Server Setup Needed'}
              variant={health.ready ? 'success' : 'warning'}
              icon={health.ready ? 'bi-cpu-fill' : 'bi-key'}
            />
          </div>
        ) : null}

        {feedback.message ? (
          <div
            className={`alert ${
              feedback.type === 'success'
                ? 'alert-success'
                : feedback.type === 'warning'
                  ? 'alert-warning'
                  : 'alert-danger'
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

        {/* Topic Input & Subject PDF Knowledge Library */}
        <AiTopicSetupForm
          busy={pipelineState.running}
          materialsLibrary={materialsLibrary}
          materialsError={materialsError}
          onMaterialsChanged={loadSubjectLibrary}
          onStartGeneration={handleStartGeneration}
        />

        {/* Live Progress Indicator */}
        {pipelineState.running ? (
          <section className="surface-card p-3 p-md-4">
            <div className="d-flex justify-content-between align-items-center mb-2 small">
              <strong className="text-primary">{pipelineState.stepLabel}</strong>
              <span className="fw-bold">{pipelineState.progress}%</span>
            </div>
            <div className="progress" style={{ height: '10px' }}>
              <div
                className="progress-bar progress-bar-striped progress-bar-animated bg-primary"
                role="progressbar"
                style={{ width: `${pipelineState.progress}%` }}
                aria-valuenow={pipelineState.progress}
                aria-valuemin="0"
                aria-valuemax="100"
              />
            </div>
          </section>
        ) : null}

        {/* Saved Jobs Selector */}
        {jobsList.length > 0 ? (
          <section className="surface-card p-3 p-md-4">
            <div className="row g-3 align-items-end">
              <div className="col-md-7">
                <label htmlFor="aiJobHistorySelect" className="form-label small fw-semibold mb-1">
                  Saved AI Preparation Sessions ({jobsList.length})
                </label>
                <select
                  id="aiJobHistorySelect"
                  className="form-select"
                  value={activeJobId}
                  disabled={pipelineState.running}
                  onChange={async (e) => {
                    const id = e.target.value;
                    setActiveJobId(id);
                    await loadJobDetail(id);
                  }}
                >
                  {jobsList.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.exam_topic} ({j.total_count}/60 Qs &middot; {j.status} &middot;{' '}
                      {new Date(j.created_at).toLocaleString()})
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-md-5 d-flex flex-wrap gap-2 justify-content-md-end">
                {jobDetail.job &&
                (setCounts.SET_A < 20 || setCounts.SET_B < 20 || setCounts.SET_C < 20) ? (
                  <button
                    type="button"
                    className="btn btn-outline-primary fw-semibold"
                    disabled={pipelineState.running}
                    onClick={() =>
                      runGenerationStages(jobDetail.job.id, { skipResearch: true })
                    }
                  >
                    <i className="bi bi-arrow-repeat me-1" aria-hidden="true" />
                    Resume / Retry Incomplete Sets
                  </button>
                ) : null}

                <button
                  type="button"
                  className="btn btn-success fw-semibold"
                  disabled={!canPublish}
                  onClick={() => setShowPublishModal(true)}
                >
                  <i className="bi bi-check2-all me-2" aria-hidden="true" />
                  Approve &amp; Publish Sets (60 Qs)
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {/* Research Summary + Staged Set A / B / C Review */}
        {jobDetail.job ? (
          <>
            <AiResearchSummaryCard job={jobDetail.job} />

            <section className="surface-card overflow-hidden">
              <div className="p-3 p-md-4 border-bottom bg-light-subtle d-flex flex-wrap align-items-center justify-content-between gap-3">
                <div>
                  <h2 className="h5 fw-bold mb-0">
                    Review Generated Question Sets ({setCounts.total} / 60)
                  </h2>
                  <span className="small text-secondary">
                    Draft questions remain hidden from students until you approve and publish.
                  </span>
                </div>

                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <div className="btn-group btn-group-sm" role="group" aria-label="AI set tabs">
                    {SET_TABS.map((tab) => {
                      const cnt = setCounts[tab.code] || 0;
                      return (
                        <button
                          key={tab.code}
                          type="button"
                          className={`btn fw-semibold ${
                            activeTab === tab.code ? 'btn-primary' : 'btn-outline-primary'
                          }`}
                          onClick={() => setActiveTab(tab.code)}
                        >
                          {tab.label} ({cnt}/20)
                        </button>
                      );
                    })}
                  </div>

                  {setCounts[activeTab] < 20 ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-warning fw-semibold"
                      disabled={pipelineState.running}
                      onClick={() => handleFillMissingSlots(activeTab)}
                    >
                      Fill Missing ({20 - setCounts[activeTab]})
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary fw-semibold"
                    disabled={pipelineState.running}
                    onClick={() => handleRegenerateSet(activeTab)}
                  >
                    <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
                    Regenerate {activeTab.replace('_', ' ')}
                  </button>
                </div>
              </div>

              {activeSetQuestions.length === 0 ? (
                <div className="p-5 text-center text-secondary small">
                  No questions staged for {activeTab.replace('_', ' ')} yet.
                </div>
              ) : (
                <div className="p-3 p-md-4 d-flex flex-column gap-3">
                  {activeSetQuestions.map((q) => {
                    const isBusy = busyQuestionId === q.id || pipelineState.running;
                    const refs = Array.isArray(q.source_references) ? q.source_references : [];
                    const learnRefs = Array.isArray(q.learning_references)
                      ? q.learning_references
                      : [];

                    return (
                      <article key={q.id} className="p-3 border rounded-3 bg-white">
                        <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
                          <div>
                            <div className="d-flex flex-wrap gap-1 mb-1">
                              <span className="badge text-bg-primary">
                                {q.set_code.replace('_', ' ')} &middot; Q{q.question_number}
                              </span>
                              <span className="badge text-bg-light border text-dark">
                                {q.subject_name}
                              </span>
                              {q.subtopic ? (
                                <span className="badge text-bg-light border text-secondary">
                                  {q.subtopic}
                                </span>
                              ) : null}
                              <span className="badge text-bg-info text-dark text-capitalize">
                                {q.difficulty}
                              </span>
                              <span className="badge text-bg-secondary">{q.question_category}</span>
                              {q.is_admin_edited ? (
                                <span className="badge text-bg-warning text-dark">
                                  Admin Edited (Locked)
                                </span>
                              ) : null}
                              {q.validation_status === 'flagged' ? (
                                <span className="badge text-bg-danger">Needs Check</span>
                              ) : (
                                <span className="badge text-bg-success">Validated</span>
                              )}
                            </div>
                            <h3 className="h6 fw-bold text-dark mb-0">{q.question_text}</h3>
                          </div>

                          <div className="d-flex gap-1">
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-primary"
                              disabled={isBusy}
                              onClick={() => setEditingQuestion(q)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-secondary"
                              disabled={isBusy}
                              onClick={() => handleRegenerateSingleQuestion(q)}
                            >
                              {busyQuestionId === q.id ? '...' : 'Regenerate'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-outline-danger"
                              disabled={isBusy}
                              onClick={() => handleDeleteQuestion(q)}
                            >
                              Delete
                            </button>
                          </div>
                        </div>

                        <div className="row g-2 small mb-2">
                          {['A', 'B', 'C', 'D'].map((letter) => {
                            const isCorrect = q.correct_option === letter;
                            return (
                              <div className="col-md-6" key={letter}>
                                <div
                                  className={`p-2 rounded border ${
                                    isCorrect
                                      ? 'bg-success-subtle border-success text-success-emphasis fw-semibold'
                                      : 'bg-light-subtle'
                                  }`}
                                >
                                  <span className="fw-bold me-2">{letter}.</span>
                                  {q[`option_${letter.toLowerCase()}`]}
                                  {isCorrect ? (
                                    <span className="badge text-bg-success ms-2">Correct</span>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="small bg-light p-2 rounded mb-2">
                          <strong>Explanation:</strong> {q.explanation}
                        </div>

                        {q.validation_notes ? (
                          <div className="small text-warning-emphasis mb-2">
                            <strong>Verification Note:</strong> {q.validation_notes}
                          </div>
                        ) : null}

                        <div className="d-flex flex-wrap gap-3 small text-secondary">
                          {q.source_url || refs.length > 0 ? (
                            <div>
                              <strong>Sources:</strong>{' '}
                              {(refs.length > 0
                                ? refs
                                : [{ title: q.source_url, url: q.source_url }]
                              ).map((ref, i) => (
                                <span key={ref.url || i} className="me-2">
                                  {ref.url ? (
                                    <a href={ref.url} target="_blank" rel="noopener noreferrer">
                                      {ref.title || ref.url}
                                    </a>
                                  ) : (
                                    ref.title
                                  )}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {learnRefs.length > 0 ? (
                            <div>
                              <strong>Study Links:</strong>{' '}
                              {learnRefs.map((lr, i) => (
                                <span key={lr.title || i} className="me-2">
                                  {lr.url ? (
                                    <a href={lr.url} target="_blank" rel="noopener noreferrer">
                                      {lr.title}
                                    </a>
                                  ) : (
                                    lr.title
                                  )}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          <span className="text-muted ms-auto">ID: {q.id.slice(0, 8)}</span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : null}

        {editingQuestion ? (
          <AiQuestionEditorModal
            question={editingQuestion}
            onClose={() => setEditingQuestion(null)}
            onSave={handleSaveQuestionEdit}
          />
        ) : null}

        {/* Approval & Publication Confirmation Modal */}
        {showPublishModal ? (
          <div
            className="modal d-block bg-dark bg-opacity-50"
            tabIndex="-1"
            role="dialog"
            aria-modal="true"
            aria-labelledby="aiPublishConfirmTitle"
          >
            <div className="modal-dialog modal-dialog-centered">
              <div className="modal-content">
                <div className="modal-header">
                  <h2 className="modal-title h5 fw-bold" id="aiPublishConfirmTitle">
                    Approve &amp; Publish AI Question Papers
                  </h2>
                  <button
                    type="button"
                    className="btn-close"
                    aria-label="Close"
                    disabled={publishing}
                    onClick={() => setShowPublishModal(false)}
                  />
                </div>
                <div className="modal-body small d-flex flex-column gap-2">
                  <p className="mb-1">
                    You are approving <strong>{setCounts.total} verified questions</strong> into
                    your active Question Paper bank:
                  </p>
                  <ul className="mb-1">
                    <li>
                      <strong>Set A:</strong> {setCounts.SET_A} questions
                    </li>
                    <li>
                      <strong>Set B:</strong> {setCounts.SET_B} questions
                    </li>
                    <li>
                      <strong>Set C:</strong> {setCounts.SET_C} questions
                    </li>
                  </ul>
                  <p className="text-secondary mb-0">
                    Unused draft questions currently in Set A/B/C will be replaced, while any
                    historical questions linked to previous student exam attempts remain safely
                    preserved (`is_active = false`).
                  </p>
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={publishing}
                    onClick={() => setShowPublishModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-success fw-semibold"
                    disabled={publishing}
                    onClick={handlePublishToQuestionBank}
                  >
                    {publishing ? 'Publishing 60 Questions...' : 'Confirm & Publish All 3 Sets'}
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
