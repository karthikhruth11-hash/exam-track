import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExamScheduleModal } from '@/components/admin/assignments/ExamScheduleModal';
import { OverrideAssignmentModal } from '@/components/admin/assignments/OverrideAssignmentModal';
import { PageHeader } from '@/components/common/PageHeader';
import { StatusBadge } from '@/components/common/StatusBadge';
import { AdminLayout } from '@/components/layout/AdminLayout';
import {
  assignStudentPaper,
  bulkAssignPapers,
  createExamSchedule,
  fetchAssignmentHistory,
  fetchExamAssignments,
  fetchExamSchedules,
  toggleExamAvailability,
  updateExamSchedule,
} from '@/services/assignmentService';
import { fetchQuizSetsWithCounts } from '@/services/questionService';

/**
 * Admin Paper Assignment Management console:
 * Individual assignment, bulk assignment, lock enforcement, audited overrides, and assignment history.
 */
export function AdminAssignmentsPage() {
  const [schedulesState, setSchedulesState] = useState({
    loading: true,
    error: '',
    rows: [],
  });
  const [quizSets, setQuizSets] = useState([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [assignmentsState, setAssignmentsState] = useState({
    loading: false,
    error: '',
    rows: [],
  });
  const [historyRows, setHistoryRows] = useState([]);

  // Individual draft dropdown selections & bulk checkboxes
  const [draftSets, setDraftSets] = useState({});
  const [selectedStudents, setSelectedStudents] = useState([]);
  const [bulkMode, setBulkMode] = useState('single'); // 'single' | 'rotate'
  const [bulkSetId, setBulkSetId] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [feedback, setFeedback] = useState({ type: '', message: '' });
  const [busyStudentId, setBusyStudentId] = useState('');
  const [bulkSubmitting, setBulkSubmitting] = useState(false);

  // Modals
  const [scheduleModal, setScheduleModal] = useState({ open: false, schedule: null });
  const [overrideModal, setOverrideModal] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  const activeQuizSets = useMemo(() => quizSets.filter((qs) => qs.is_active), [quizSets]);

  const loadAssignmentsAndHistory = useCallback(async (scheduleId) => {
    if (!scheduleId) {
      setAssignmentsState({ loading: false, error: '', rows: [] });
      setHistoryRows([]);
      return;
    }

    setAssignmentsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [rows, history] = await Promise.all([
        fetchExamAssignments(scheduleId),
        fetchAssignmentHistory(scheduleId),
      ]);
      setAssignmentsState({ loading: false, error: '', rows });
      setHistoryRows(history);

      const initialDrafts = {};
      rows.forEach((row) => {
        if (row.quiz_set_id) {
          initialDrafts[row.student_id] = row.quiz_set_id;
        }
      });
      setDraftSets(initialDrafts);
      setSelectedStudents([]);
    } catch (err) {
      setAssignmentsState({
        loading: false,
        error: err.message || 'Unable to load student assignments.',
        rows: [],
      });
    }
  }, []);

  const loadSchedulesAndSets = useCallback(async (preferScheduleId = '') => {
    setSchedulesState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [schedules, sets] = await Promise.all([
        fetchExamSchedules(),
        fetchQuizSetsWithCounts(),
      ]);
      setSchedulesState({ loading: false, error: '', rows: schedules });
      setQuizSets(sets);

      const firstActiveSet = sets.find((s) => s.is_active);
      if (firstActiveSet) {
        setBulkSetId((prev) => prev || firstActiveSet.id);
      }

      setSelectedScheduleId((current) => {
        const candidate = preferScheduleId || current;
        if (candidate && schedules.some((s) => s.id === candidate)) {
          return candidate;
        }
        return schedules[0]?.id || '';
      });
    } catch (err) {
      setSchedulesState({
        loading: false,
        error: err.message || 'Unable to load examination schedules.',
        rows: [],
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchExamSchedules(), fetchQuizSetsWithCounts()])
      .then(([schedules, sets]) => {
        if (cancelled) {
          return;
        }
        setSchedulesState({ loading: false, error: '', rows: schedules });
        setQuizSets(sets);
        const firstActiveSet = sets.find((s) => s.is_active);
        if (firstActiveSet) {
          setBulkSetId(firstActiveSet.id);
        }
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
    Promise.all([
      fetchExamAssignments(selectedScheduleId),
      fetchAssignmentHistory(selectedScheduleId),
    ])
      .then(([rows, history]) => {
        if (cancelled) {
          return;
        }
        setAssignmentsState({ loading: false, error: '', rows });
        setHistoryRows(history);
        const initialDrafts = {};
        rows.forEach((row) => {
          if (row.quiz_set_id) {
            initialDrafts[row.student_id] = row.quiz_set_id;
          }
        });
        setDraftSets(initialDrafts);
        setSelectedStudents([]);
      })
      .catch((err) => {
        if (!cancelled) {
          setAssignmentsState({
            loading: false,
            error: err.message || 'Unable to load student assignments.',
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
    const q = searchFilter.trim().toLowerCase();
    if (!q) {
      return assignmentsState.rows;
    }
    return assignmentsState.rows.filter(
      (r) =>
        r.roll_number.toLowerCase().includes(q) ||
        r.full_name.toLowerCase().includes(q),
    );
  }, [assignmentsState.rows, searchFilter]);

  const summaryStats = useMemo(() => {
    const rows = assignmentsState.rows;
    const assigned = rows.filter((r) => Boolean(r.quiz_set_id));
    const setBreakdown = {};
    assigned.forEach((r) => {
      const label = r.quiz_set_title || 'Assigned';
      setBreakdown[label] = (setBreakdown[label] || 0) + 1;
    });

    return {
      totalApproved: rows.length,
      assignedCount: assigned.length,
      unassignedCount: rows.length - assigned.length,
      setBreakdown,
    };
  }, [assignmentsState.rows]);

  async function handleSaveSchedule(payload) {
    if (payload.examScheduleId) {
      const updated = await updateExamSchedule(payload);
      setScheduleModal({ open: false, schedule: null });
      setFeedback({ type: 'success', message: `Updated examination "${updated.title}".` });
      await Promise.all([
        loadSchedulesAndSets(updated.id),
        loadAssignmentsAndHistory(updated.id),
      ]);
    } else {
      const created = await createExamSchedule(payload);
      setScheduleModal({ open: false, schedule: null });
      setFeedback({ type: 'success', message: `Created examination "${created.title}".` });
      await loadSchedulesAndSets(created.id);
    }
  }

  async function handleToggleAvailability() {
    if (!selectedSchedule) {
      return;
    }
    setFeedback({ type: '', message: '' });
    try {
      const updated = await toggleExamAvailability(
        selectedSchedule.id,
        !selectedSchedule.is_available,
      );
      setFeedback({
        type: 'success',
        message: `"${updated.title}" is now ${
          updated.is_available ? 'Visible to Assigned Students' : 'Hidden (Draft)'
        }.`,
      });
      await loadSchedulesAndSets(updated.id);
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Unable to update availability.' });
    }
  }

  async function executeSingleAssignment(studentRow, targetQuizSetId, overrideLocked = false, reason = '') {
    setBusyStudentId(studentRow.student_id);
    setFeedback({ type: '', message: '' });
    try {
      await assignStudentPaper({
        examScheduleId: selectedSchedule.id,
        studentId: studentRow.student_id,
        quizSetId: targetQuizSetId,
        overrideLocked,
        reason,
      });
      setFeedback({
        type: 'success',
        message: `Assigned paper for ${studentRow.full_name} (${studentRow.roll_number}).`,
      });
      await Promise.all([
        loadSchedulesAndSets(selectedSchedule.id),
        loadAssignmentsAndHistory(selectedSchedule.id),
      ]);
    } finally {
      setBusyStudentId('');
    }
  }

  async function handleIndividualAssignClick(studentRow) {
    const targetQuizSetId = draftSets[studentRow.student_id];
    if (!targetQuizSetId) {
      setFeedback({
        type: 'danger',
        message: `Please select Set A, B, or C for ${studentRow.full_name} first.`,
      });
      return;
    }

    if (studentRow.effective_locked) {
      setOverrideModal({
        title: `Override Locked Assignment — ${studentRow.roll_number}`,
        description:
          'This examination has started or this assignment is locked. Changing the assigned paper requires an administrator audit reason.',
        onConfirm: async (reason) => {
          await executeSingleAssignment(studentRow, targetQuizSetId, true, reason);
          setOverrideModal(null);
        },
      });
      return;
    }

    try {
      await executeSingleAssignment(studentRow, targetQuizSetId, false, '');
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Assignment failed.' });
    }
  }

  function buildBulkAssignmentPayload() {
    if (bulkMode === 'rotate') {
      if (activeQuizSets.length === 0) {
        return [];
      }
      return selectedStudents.map((studentId, index) => ({
        student_id: studentId,
        quiz_set_id: activeQuizSets[index % activeQuizSets.length].id,
      }));
    }

    return selectedStudents.map((studentId) => ({
      student_id: studentId,
      quiz_set_id: bulkSetId,
    }));
  }

  async function executeBulkAssign(payload, overrideLocked = false, reason = '') {
    setBulkSubmitting(true);
    setFeedback({ type: '', message: '' });
    try {
      const res = await bulkAssignPapers({
        examScheduleId: selectedSchedule.id,
        assignments: payload,
        overrideLocked,
        reason,
      });
      setFeedback({
        type: 'success',
        message: `Bulk assigned papers to ${res.assigned_count} student(s).`,
      });
      await Promise.all([
        loadSchedulesAndSets(selectedSchedule.id),
        loadAssignmentsAndHistory(selectedSchedule.id),
      ]);
    } finally {
      setBulkSubmitting(false);
    }
  }

  async function handleBulkAssignSubmit() {
    if (!selectedSchedule || selectedStudents.length === 0) {
      return;
    }

    if (bulkMode === 'single' && !bulkSetId) {
      setFeedback({ type: 'danger', message: 'Select an active question set for bulk assignment.' });
      return;
    }

    const payload = buildBulkAssignmentPayload();
    if (payload.length === 0) {
      setFeedback({ type: 'danger', message: 'No active question sets are available to assign.' });
      return;
    }

    const anyLocked = assignmentsState.rows.some(
      (r) => selectedStudents.includes(r.student_id) && r.effective_locked,
    );

    if (anyLocked) {
      setOverrideModal({
        title: `Audited Bulk Assignment (${selectedStudents.length} Students)`,
        description:
          'One or more selected assignments are locked because the examination has started. Confirming will record an audited override for this batch.',
        onConfirm: async (reason) => {
          await executeBulkAssign(payload, true, reason);
          setOverrideModal(null);
        },
      });
      return;
    }

    try {
      await executeBulkAssign(payload, false, '');
    } catch (err) {
      setFeedback({ type: 'danger', message: err.message || 'Bulk assignment failed.' });
    }
  }

  function toggleStudentCheckbox(studentId) {
    setSelectedStudents((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  }

  function selectUnassignedStudents() {
    const ids = filteredRows
      .filter((r) => !r.quiz_set_id && Number(r.attempt_count) === 0)
      .map((r) => r.student_id);
    setSelectedStudents(ids);
  }

  function selectAllVisibleStudents() {
    const ids = filteredRows
      .filter((r) => Number(r.attempt_count) === 0)
      .map((r) => r.student_id);
    setSelectedStudents(ids);
  }

  return (
    <AdminLayout>
      <div className="d-flex flex-column gap-4">
        <PageHeader
          eyebrow="Paper Assignment"
          title="Individual &amp; Bulk Question Paper Assignment"
          description="Assign Set A, Set B, or Set C to approved students for each examination schedule. Assignments lock automatically once an examination begins."
          actions={
            <button
              type="button"
              className="btn btn-primary fw-semibold"
              onClick={() => setScheduleModal({ open: true, schedule: null })}
            >
              <i className="bi bi-calendar-plus me-2" aria-hidden="true" />
              New Examination Schedule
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

        {/* Schedule Selector */}
        <section className="surface-card p-3 p-md-4">
          {schedulesState.loading ? (
            <div className="text-secondary small">Loading examination schedules...</div>
          ) : schedulesState.rows.length === 0 ? (
            <div className="d-flex flex-column flex-sm-row align-items-sm-center justify-content-between gap-3">
              <div>
                <h2 className="h6 fw-bold mb-1">No Examination Schedules Created Yet</h2>
                <p className="text-secondary small mb-0">
                  Create your first examination schedule (e.g., Internal Assessment 1) to assign
                  Set A, Set B, or Set C to approved students.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary fw-semibold flex-shrink-0"
                onClick={() => setScheduleModal({ open: true, schedule: null })}
              >
                Create Schedule
              </button>
            </div>
          ) : (
            <div className="d-flex flex-column gap-3">
              <div className="row g-3 align-items-end">
                <div className="col-md-5">
                  <label htmlFor="scheduleSelect" className="form-label small fw-semibold mb-1">
                    Select Examination Schedule
                  </label>
                  <select
                    id="scheduleSelect"
                    className="form-select"
                    value={selectedScheduleId}
                    onChange={(e) => setSelectedScheduleId(e.target.value)}
                  >
                    {schedulesState.rows.map((sch) => (
                      <option key={sch.id} value={sch.id}>
                        {sch.title} ({sch.exam_date} &middot; {sch.duration_minutes} mins)
                      </option>
                    ))}
                  </select>
                </div>

                {selectedSchedule ? (
                  <>
                    <div className="col-md-3 small">
                      <div className="text-secondary mb-1">Window &amp; Visibility</div>
                      <StatusBadge
                        label={selectedSchedule.is_available ? 'Visible to Students' : 'Draft / Hidden'}
                        variant={selectedSchedule.is_available ? 'success' : 'neutral'}
                      />
                    </div>
                    <div className="col-md-4 text-md-end d-flex flex-wrap justify-content-md-end gap-2">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary fw-semibold"
                        onClick={() => setScheduleModal({ open: true, schedule: selectedSchedule })}
                      >
                        <i className="bi bi-pencil-square me-1" aria-hidden="true" />
                        Edit Window
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm fw-semibold ${
                          selectedSchedule.is_available
                            ? 'btn-outline-secondary'
                            : 'btn-outline-success'
                        }`}
                        onClick={handleToggleAvailability}
                      >
                        {selectedSchedule.is_available
                          ? 'Hide from Students'
                          : 'Publish to Assigned Students'}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>

              {selectedSchedule ? (
                <div className="p-2 px-3 rounded bg-light-subtle border small d-flex flex-wrap align-items-center justify-content-between gap-2">
                  <span className="text-secondary">
                    <strong>Start:</strong> {new Date(selectedSchedule.starts_at).toLocaleString()}{' '}
                    &middot; <strong>End:</strong>{' '}
                    {new Date(selectedSchedule.ends_at).toLocaleString()} &middot;{' '}
                    <strong>Questions:</strong> {selectedSchedule.total_questions}
                  </span>
                  {nowMs > new Date(selectedSchedule.ends_at).getTime() ? (
                    <span className="text-danger fw-semibold">
                      <i className="bi bi-exclamation-triangle-fill me-1" aria-hidden="true" />
                      Schedule Window Expired — click Edit Window to extend End Time
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </section>

        {selectedSchedule ? (
          <>
            {/* Summary Strip */}
            <div className="row g-3">
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Approved Students</div>
                  <div className="h4 fw-bold mb-0">{summaryStats.totalApproved}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Assigned</div>
                  <div className="h4 fw-bold text-success mb-0">{summaryStats.assignedCount}</div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Unassigned</div>
                  <div className="h4 fw-bold text-warning-emphasis mb-0">
                    {summaryStats.unassignedCount}
                  </div>
                </div>
              </div>
              <div className="col-6 col-md-3">
                <div className="surface-card p-3">
                  <div className="small text-secondary">Set Distribution</div>
                  <div className="small fw-semibold text-dark mt-1">
                    {Object.keys(summaryStats.setBreakdown).length === 0
                      ? 'None assigned'
                      : Object.entries(summaryStats.setBreakdown)
                          .map(([k, v]) => `${k}: ${v}`)
                          .join(' · ')}
                  </div>
                </div>
              </div>
            </div>

            {/* Bulk Assignment & Filter Bar */}
            <section className="surface-card p-3 p-md-4">
              <div className="row g-3 align-items-end">
                <div className="col-md-4">
                  <label htmlFor="assignSearchInput" className="form-label small fw-semibold mb-1">
                    Filter Approved Students
                  </label>
                  <input
                    id="assignSearchInput"
                    type="text"
                    className="form-control"
                    placeholder="Search roll number or name..."
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                  />
                </div>

                <div className="col-md-3">
                  <label htmlFor="bulkModeSelect" className="form-label small fw-semibold mb-1">
                    Bulk Assignment Mode
                  </label>
                  <select
                    id="bulkModeSelect"
                    className="form-select"
                    value={bulkMode}
                    onChange={(e) => setBulkMode(e.target.value)}
                  >
                    <option value="single">Assign One Paper to Selected</option>
                    <option value="rotate">Rotate Set A / B / C Evenly</option>
                  </select>
                </div>

                {bulkMode === 'single' ? (
                  <div className="col-md-3">
                    <label htmlFor="bulkSetSelect" className="form-label small fw-semibold mb-1">
                      Question Paper
                    </label>
                    <select
                      id="bulkSetSelect"
                      className="form-select"
                      value={bulkSetId}
                      onChange={(e) => setBulkSetId(e.target.value)}
                    >
                      {activeQuizSets.map((qs) => (
                        <option key={qs.id} value={qs.id}>
                          {qs.title} ({qs.question_count}/{qs.total_questions} Qs)
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="col-md-3 small text-secondary pb-2">
                    Distributes across {activeQuizSets.map((s) => s.title).join(', ')} in order.
                  </div>
                )}

                <div className="col-md-2 d-grid">
                  <button
                    type="button"
                    className="btn btn-primary fw-semibold"
                    disabled={bulkSubmitting || selectedStudents.length === 0}
                    onClick={handleBulkAssignSubmit}
                  >
                    {bulkSubmitting
                      ? 'Assigning...'
                      : `Assign (${selectedStudents.length})`}
                  </button>
                </div>
              </div>

              <div className="d-flex flex-wrap gap-2 mt-3 pt-2 border-top small">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={selectUnassignedStudents}
                >
                  Select All Unassigned
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={selectAllVisibleStudents}
                >
                  Select All Eligible
                </button>
                {selectedStudents.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-decoration-none"
                    onClick={() => setSelectedStudents([])}
                  >
                    Clear Selection ({selectedStudents.length})
                  </button>
                ) : null}
              </div>
            </section>

            {/* Individual Assignment Table */}
            <section className="surface-card overflow-hidden">
              <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
                <h2 className="h6 fw-bold mb-0">Approved Students &amp; Assigned Papers</h2>
                <span className="small text-muted">
                  Only approved students appear here
                </span>
              </div>

              {assignmentsState.error ? (
                <div className="p-4 text-danger">{assignmentsState.error}</div>
              ) : assignmentsState.loading ? (
                <div className="p-5 text-center text-secondary">Loading assignments...</div>
              ) : filteredRows.length === 0 ? (
                <div className="p-5 text-center text-secondary">
                  No approved students match the current filter. Approve students under{' '}
                  <strong>Student Management</strong> first.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="table table-clean mb-0">
                    <thead>
                      <tr>
                        <th scope="col" style={{ width: '44px' }}>
                          Pick
                        </th>
                        <th scope="col">Roll No.</th>
                        <th scope="col">Student</th>
                        <th scope="col">Current Paper</th>
                        <th scope="col">Lock State</th>
                        <th scope="col" style={{ width: '210px' }}>
                          Assign / Reassign Set
                        </th>
                        <th scope="col" className="text-end">
                          Save
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => {
                        const hasAttempt = Number(row.attempt_count) > 0;
                        const isChecked = selectedStudents.includes(row.student_id);
                        const draftValue = draftSets[row.student_id] || '';
                        const unchanged = draftValue === (row.quiz_set_id || '');

                        return (
                          <tr key={row.student_id}>
                            <td>
                              <input
                                type="checkbox"
                                className="form-check-input"
                                checked={isChecked}
                                disabled={hasAttempt}
                                aria-label={`Select ${row.full_name}`}
                                onChange={() => toggleStudentCheckbox(row.student_id)}
                              />
                            </td>
                            <td className="fw-bold text-primary">{row.roll_number}</td>
                            <td>
                              <div className="fw-semibold text-dark">{row.full_name}</div>
                              <div className="small text-muted">{row.email}</div>
                            </td>
                            <td>
                              {row.quiz_set_title ? (
                                <StatusBadge label={row.quiz_set_title} variant="info" />
                              ) : (
                                <StatusBadge label="Unassigned" variant="neutral" />
                              )}
                            </td>
                            <td>
                              {hasAttempt ? (
                                <StatusBadge
                                  label="Attempt Started"
                                  variant="warning"
                                  icon="bi-lock-fill"
                                />
                              ) : row.effective_locked ? (
                                <StatusBadge
                                  label="Locked (Audited)"
                                  variant="warning"
                                  icon="bi-lock"
                                />
                              ) : (
                                <StatusBadge label="Unlocked" variant="success" icon="bi-unlock" />
                              )}
                            </td>
                            <td>
                              <select
                                className="form-select form-select-sm"
                                value={draftValue}
                                disabled={hasAttempt || busyStudentId === row.student_id}
                                aria-label={`Assign paper for ${row.full_name}`}
                                onChange={(e) =>
                                  setDraftSets((prev) => ({
                                    ...prev,
                                    [row.student_id]: e.target.value,
                                  }))
                                }
                              >
                                <option value="">-- Select Set --</option>
                                {activeQuizSets.map((qs) => (
                                  <option key={qs.id} value={qs.id}>
                                    {qs.title} ({qs.question_count}/{qs.total_questions} Qs)
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="text-end">
                              <button
                                type="button"
                                className={`btn btn-sm fw-semibold ${
                                  row.effective_locked && !hasAttempt
                                    ? 'btn-outline-warning text-dark'
                                    : 'btn-outline-primary'
                                }`}
                                disabled={
                                  hasAttempt ||
                                  !draftValue ||
                                  unchanged ||
                                  busyStudentId === row.student_id
                                }
                                onClick={() => handleIndividualAssignClick(row)}
                              >
                                {busyStudentId === row.student_id
                                  ? 'Saving...'
                                  : row.effective_locked && !hasAttempt
                                    ? 'Override'
                                    : row.quiz_set_id
                                      ? 'Update'
                                      : 'Assign'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Assignment History */}
            <section className="surface-card overflow-hidden">
              <div className="p-3 border-bottom bg-light-subtle d-flex align-items-center justify-content-between">
                <h2 className="h6 fw-bold mb-0">Assignment &amp; Reassignment Audit History</h2>
                <StatusBadge label="Audited Trail" variant="info" icon="bi-clock-history" />
              </div>
              {historyRows.length === 0 ? (
                <div className="p-4 text-secondary small">
                  No assignment history recorded yet for {selectedSchedule.title}.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="table table-clean mb-0 small">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Change</th>
                        <th>Actor</th>
                        <th>Reason</th>
                        <th className="text-end">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyRows.map((h) => (
                        <tr key={h.id}>
                          <td className="fw-semibold">
                            {h.roll_number} &middot; {h.student_name}
                          </td>
                          <td>
                            {h.previous_set ? (
                              <>
                                <span className="text-muted">{h.previous_set}</span> &rarr;{' '}
                                <strong>{h.assigned_set}</strong>
                              </>
                            ) : (
                              <strong>{h.assigned_set}</strong>
                            )}
                          </td>
                          <td className="text-capitalize">{h.actor_role || 'staff'}</td>
                          <td className="text-secondary">{h.reason || '—'}</td>
                          <td className="text-end text-muted">
                            {new Date(h.created_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : null}

        {scheduleModal.open ? (
          <ExamScheduleModal
            quizSets={quizSets}
            initialSchedule={scheduleModal.schedule}
            onClose={() => setScheduleModal({ open: false, schedule: null })}
            onSave={handleSaveSchedule}
          />
        ) : null}

        {overrideModal ? (
          <OverrideAssignmentModal
            title={overrideModal.title}
            description={overrideModal.description}
            onClose={() => setOverrideModal(null)}
            onConfirm={overrideModal.onConfirm}
          />
        ) : null}
      </div>
    </AdminLayout>
  );
}
