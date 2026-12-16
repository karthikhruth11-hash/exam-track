import { useCallback, useEffect, useMemo, useState } from 'react';
import { ResultCorrectionModal } from '@/components/admin/results/ResultCorrectionModal';
import { ResultInspectionModal } from '@/components/admin/results/ResultInspectionModal';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { fetchExamSchedules } from '@/services/assignmentService';
import {
  correctExamResult,
  fetchAdminExamResults,
  updateResultPublication,
} from '@/services/resultService';

const RESULT_STATUS_META = {
  not_submitted: { label: 'Not Submitted', variant: 'neutral', icon: 'bi-dash-circle' },
  submitted: { label: 'Submitted', variant: 'info', icon: 'bi-file-earmark-check' },
  awaiting_verification: {
    label: 'Awaiting Verification',
    variant: 'warning',
    icon: 'bi-hourglass-split',
  },
  approved: { label: 'Approved', variant: 'info', icon: 'bi-check-circle' },
  published: { label: 'Published', variant: 'success', icon: 'bi-award-fill' },
};

function escapeCsvField(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Admin Result Management console for inspection, approval, bulk publication, audited corrections, and CSV reports.
 */
export function AdminResultsPage() {
  const [schedulesState, setSchedulesState] = useState({
    loading: true,
    error: '',
    rows: [],
  });
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [resultsState, setResultsState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedResultIds, setSelectedResultIds] = useState([]);
  const [feedback, setFeedback] = useState({ type: '', message: '' });
  const [busyAction, setBusyAction] = useState(false);

  const [inspectRow, setInspectRow] = useState(null);
  const [correctRow, setCorrectRow] = useState(null);

  const loadResults = useCallback(async (scheduleId) => {
    if (!scheduleId) {
      setResultsState({ loading: false, error: '', rows: [] });
      return;
    }
    setResultsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const rows = await fetchAdminExamResults(scheduleId);
      setResultsState({ loading: false, error: '', rows });
      setSelectedResultIds([]);
    } catch (err) {
      setResultsState({
        loading: false,
        error: err.message || 'Unable to load exam results.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchExamSchedules()
      .then((schedules) => {
        if (cancelled) {
          return;
        }
        setSchedulesState({ loading: false, error: '', rows: schedules });
        if (schedules[0]?.id) {
          setSelectedScheduleId(schedules[0].id);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSchedulesState({
            loading: false,
            error: err.message || 'Unable to load examination schedules.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedScheduleId) {
      return undefined;
    }
    let cancelled = false;
    fetchAdminExamResults(selectedScheduleId)
      .then((rows) => {
        if (!cancelled) {
          setResultsState({ loading: false, error: '', rows });
          setSelectedResultIds([]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setResultsState({
            loading: false,
            error: err.message || 'Unable to load exam results.',
            rows: [],
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedScheduleId]);

  const selectedSchedule =
    schedulesState.rows.find((s) => s.id === selectedScheduleId) || null;

  const filteredRows = useMemo(() => {
    if (statusFilter === 'all') {
      return resultsState.rows;
    }
    return resultsState.rows.filter((r) => r.result_status === statusFilter);
  }, [resultsState.rows, statusFilter]);

  const summary = useMemo(() => {
    const rows = resultsState.rows;
    return {
      total: rows.length,
      notSubmitted: rows.filter((r) => r.result_status === 'not_submitted').length,
      awaiting: rows.filter(
        (r) => r.result_status === 'awaiting_verification' || r.result_status === 'submitted',
      ).length,
      approved: rows.filter((r) => r.result_status === 'approved').length,
      published: rows.filter((r) => r.result_status === 'published').length,
    };
  }, [resultsState.rows]);

  function toggleRowSelection(examResultId) {
    setSelectedResultIds((prev) =>
      prev.includes(examResultId)
        ? prev.filter((id) => id !== examResultId)
        : [...prev, examResultId],
    );
  }

  function selectAllEvaluated() {
    const ids = filteredRows.filter((r) => r.exam_result_id).map((r) => r.exam_result_id);
    setSelectedResultIds(ids);
  }

  async function handlePublicationAction(resultIds, action) {
    if (!resultIds || resultIds.length === 0) {
      return;
    }
    setBusyAction(true);
    setFeedback({ type: '', message: '' });
    try {
      const res = await updateResultPublication({ resultIds, action });
      setFeedback({
        type: 'success',
        message: `Updated ${res.updated_count} result(s) to ${
          RESULT_STATUS_META[res.new_status]?.label || res.new_status
        }.`,
      });
      await loadResults(selectedScheduleId);
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Publication action failed.' });
    } finally {
      setBusyAction(false);
    }
  }

  function handleExportCsvReport() {
    if (!selectedSchedule || resultsState.rows.length === 0) {
      return;
    }

    const headers = [
      'Roll Number',
      'Student Name',
      'Question Paper',
      'Status',
      'Correct',
      'Incorrect',
      'Unanswered',
      'Marks Obtained',
      'Total Marks',
      'Percentage',
      'Submitted At',
      'Published At',
      'Approved By',
    ];

    const lines = [headers.join(',')];
    resultsState.rows.forEach((r) => {
      lines.push(
        [
          escapeCsvField(r.roll_number),
          escapeCsvField(r.full_name),
          escapeCsvField(r.quiz_set_title),
          escapeCsvField(RESULT_STATUS_META[r.result_status]?.label || r.result_status),
          escapeCsvField(r.correct_count ?? ''),
          escapeCsvField(r.incorrect_count ?? ''),
          escapeCsvField(r.unanswered_count ?? ''),
          escapeCsvField(r.marks_obtained ?? ''),
          escapeCsvField(r.total_marks ?? ''),
          escapeCsvField(r.percentage ?? ''),
          escapeCsvField(r.submitted_at ? new Date(r.submitted_at).toISOString() : ''),
          escapeCsvField(r.published_at ? new Date(r.published_at).toISOString() : ''),
          escapeCsvField(r.verified_by_email ?? ''),
        ].join(','),
      );
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selectedSchedule.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_results.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Result Management"
          title="Evaluation, Verification &amp; Publication"
          description="Inspect automatically evaluated results, verify student answers, apply audited corrections, publish results individually or in bulk, and export reports."
          actions={
            <button
              type="button"
              className="btn btn-outline-primary fw-semibold"
              onClick={handleExportCsvReport}
              disabled={!selectedSchedule || resultsState.rows.length === 0}
            >
              <i className="bi bi-download me-2" aria-hidden="true" />
              Export CSV Report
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

        {schedulesState.error ? (
          <div className="alert alert-danger mb-0" role="alert">
            {schedulesState.error}
          </div>
        ) : null}

        {/* Schedule & Filter Controls */}
        <section className="surface-card p-3 p-md-4">
          {schedulesState.loading ? (
            <div className="text-secondary small">Loading examination schedules...</div>
          ) : schedulesState.rows.length === 0 ? (
            <div className="text-secondary small">
              No examination schedules created yet. Create an examination and assign students first.
            </div>
          ) : (
            <div className="row g-3 align-items-end">
              <div className="col-md-6">
                <label htmlFor="resultScheduleSelect" className="form-label small fw-semibold mb-1">
                  Select Examination Schedule
                </label>
                <select
                  id="resultScheduleSelect"
                  className="form-select"
                  value={selectedScheduleId}
                  onChange={(e) => setSelectedScheduleId(e.target.value)}
                >
                  {schedulesState.rows.map((sch) => (
                    <option key={sch.id} value={sch.id}>
                      {sch.title} ({sch.exam_date})
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-md-4">
                <label htmlFor="resultStatusFilter" className="form-label small fw-semibold mb-1">
                  Filter by Result Status
                </label>
                <select
                  id="resultStatusFilter"
                  className="form-select"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">All Statuses</option>
                  <option value="not_submitted">Not Submitted</option>
                  <option value="awaiting_verification">Awaiting Verification</option>
                  <option value="approved">Approved</option>
                  <option value="published">Published</option>
                </select>
              </div>
              <div className="col-md-2 d-grid">
                <button
                  type="button"
                  className="btn btn-outline-primary fw-semibold"
                  onClick={() => loadResults(selectedScheduleId)}
                  disabled={resultsState.loading}
                >
                  Refresh
                </button>
              </div>
            </div>
          )}
        </section>

        {selectedSchedule ? (
          <>
            <div className="row g-3">
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Not Submitted</div>
                  <div className="h4 fw-bold text-secondary mb-0">{summary.notSubmitted}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Awaiting Verification</div>
                  <div className="h4 fw-bold text-warning-emphasis mb-0">{summary.awaiting}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Approved (Hidden)</div>
                  <div className="h4 fw-bold text-primary mb-0">{summary.approved}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Published to Students</div>
                  <div className="h4 fw-bold text-success mb-0">{summary.published}</div>
                </div>
              </div>
            </div>

            {/* Bulk Publication Toolbar */}
            <section className="surface-card p-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
              <div className="d-flex flex-wrap align-items-center gap-2 small">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={selectAllEvaluated}
                >
                  Select All Evaluated
                </button>
                {selectedResultIds.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-decoration-none"
                    onClick={() => setSelectedResultIds([])}
                  >
                    Clear ({selectedResultIds.length})
                  </button>
                ) : null}
                <span className="text-muted">
                  Students only see results marked <strong>Published</strong>.
                </span>
              </div>

              <div className="d-flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary fw-semibold"
                  disabled={busyAction || selectedResultIds.length === 0}
                  onClick={() => handlePublicationAction(selectedResultIds, 'approve')}
                >
                  Approve Selected ({selectedResultIds.length})
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-success fw-semibold"
                  disabled={busyAction || selectedResultIds.length === 0}
                  onClick={() => handlePublicationAction(selectedResultIds, 'publish')}
                >
                  Publish Selected ({selectedResultIds.length})
                </button>
              </div>
            </section>

            {/* Results Table */}
            <section className="surface-card overflow-hidden">
              {resultsState.error ? (
                <div className="p-4 text-danger">{resultsState.error}</div>
              ) : resultsState.loading ? (
                <div className="p-5 text-center text-secondary">
                  Evaluating &amp; loading results...
                </div>
              ) : filteredRows.length === 0 ? (
                <div className="p-5 text-center text-secondary">
                  No student records match this filter.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="table table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th style={{ width: '40px' }}>Pick</th>
                        <th>Student</th>
                        <th>Paper</th>
                        <th>Breakdown</th>
                        <th>Marks &amp; %</th>
                        <th>Status</th>
                        <th>Verification &amp; Publication</th>
                        <th className="text-end">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => {
                        const badge =
                          RESULT_STATUS_META[row.result_status] ||
                          RESULT_STATUS_META.not_submitted;
                        const hasResult = Boolean(row.exam_result_id);
                        const isChecked =
                          hasResult && selectedResultIds.includes(row.exam_result_id);

                        return (
                          <tr key={row.assignment_id}>
                            <td>
                              {hasResult ? (
                                <input
                                  type="checkbox"
                                  className="form-check-input"
                                  checked={isChecked}
                                  aria-label={`Select ${row.full_name}`}
                                  onChange={() => toggleRowSelection(row.exam_result_id)}
                                />
                              ) : null}
                            </td>
                            <td>
                              <div className="fw-bold text-primary">{row.roll_number}</div>
                              <div className="fw-semibold text-dark">{row.full_name}</div>
                            </td>
                            <td>
                              <StatusBadge label={row.quiz_set_title} variant="info" />
                            </td>
                            <td>
                              {hasResult ? (
                                <div>
                                  <span className="text-success fw-semibold">
                                    {row.correct_count}C
                                  </span>{' '}
                                  &middot;{' '}
                                  <span className="text-danger fw-semibold">
                                    {row.incorrect_count}W
                                  </span>{' '}
                                  &middot;{' '}
                                  <span className="text-muted">{row.unanswered_count}U</span>
                                </div>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td>
                              {hasResult ? (
                                <div>
                                  <div className="fw-bold text-dark">
                                    {row.marks_obtained} / {row.total_marks}
                                  </div>
                                  <div className="text-secondary">{row.percentage}%</div>
                                  {row.correction_notes ? (
                                    <span className="badge text-bg-warning">Corrected</span>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-muted">Not evaluated</span>
                              )}
                            </td>
                            <td>
                              <StatusBadge
                                label={badge.label}
                                variant={badge.variant}
                                icon={badge.icon}
                              />
                            </td>
                            <td className="text-secondary">
                              {row.published_at ? (
                                <>
                                  <div>Published: {new Date(row.published_at).toLocaleString()}</div>
                                  <div>By: {row.published_by_email || 'Staff'}</div>
                                </>
                              ) : row.verified_at ? (
                                <>
                                  <div>Approved: {new Date(row.verified_at).toLocaleString()}</div>
                                  <div>By: {row.verified_by_email || 'Staff'}</div>
                                </>
                              ) : row.submitted_at ? (
                                <div>Submitted: {new Date(row.submitted_at).toLocaleString()}</div>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="text-end">
                              {hasResult ? (
                                <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    onClick={() => setInspectRow(row)}
                                  >
                                    Inspect
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline-warning text-dark"
                                    onClick={() => setCorrectRow(row)}
                                  >
                                    Correct
                                  </button>
                                  {row.result_status === 'awaiting_verification' ? (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-outline-primary"
                                      disabled={busyAction}
                                      onClick={() =>
                                        handlePublicationAction([row.exam_result_id], 'approve')
                                      }
                                    >
                                      Approve
                                    </button>
                                  ) : null}
                                  {row.result_status !== 'published' ? (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-success"
                                      disabled={busyAction}
                                      onClick={() =>
                                        handlePublicationAction([row.exam_result_id], 'publish')
                                      }
                                    >
                                      Publish
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-outline-secondary"
                                      disabled={busyAction}
                                      onClick={() =>
                                        handlePublicationAction([row.exam_result_id], 'unpublish')
                                      }
                                    >
                                      Unpublish
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="text-muted">Waiting</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : null}

        {inspectRow ? (
          <ResultInspectionModal resultRow={inspectRow} onClose={() => setInspectRow(null)} />
        ) : null}

        {correctRow ? (
          <ResultCorrectionModal
            resultRow={correctRow}
            onClose={() => setCorrectRow(null)}
            onSave={async (payload) => {
              await correctExamResult(payload);
              setCorrectRow(null);
              setFeedback({
                type: 'success',
                message: `Applied audited mark correction for ${correctRow.full_name}.`,
              });
              await loadResults(selectedScheduleId);
            }}
          />
        ) : null}
      </div>
    </AdminLayout>
  );
}
