import { useState } from 'react';

function toLocalDateTimeInput(dateInput) {
  const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dateObj.getTime())) {
    return '';
  }
  const pad = (n) => String(n).padStart(2, '0');
  const y = dateObj.getFullYear();
  const m = pad(dateObj.getMonth() + 1);
  const d = pad(dateObj.getDate());
  const hh = pad(dateObj.getHours());
  const mm = pad(dateObj.getMinutes());
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

/**
 * Modal dialog for creating or updating an examination schedule.
 */
export function ExamScheduleModal({ quizSets = [], initialSchedule = null, onClose, onSave, onCreate }) {
  const isEditing = Boolean(initialSchedule);
  const now = new Date();
  const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);

  const [formValues, setFormValues] = useState({
    title: initialSchedule?.title ?? '',
    description: initialSchedule?.description ?? '',
    defaultQuizSetId: initialSchedule?.default_quiz_set_id ?? '',
    examDate: initialSchedule?.exam_date ?? now.toISOString().slice(0, 10),
    startsAt: initialSchedule?.starts_at
      ? toLocalDateTimeInput(initialSchedule.starts_at)
      : toLocalDateTimeInput(now),
    endsAt: initialSchedule?.ends_at
      ? toLocalDateTimeInput(initialSchedule.ends_at)
      : toLocalDateTimeInput(oneHourLater),
    durationMinutes: initialSchedule?.duration_minutes ?? 30,
    totalQuestions: initialSchedule?.total_questions ?? 20,
    totalMarks: initialSchedule?.total_marks ?? 20,
    isAvailable: initialSchedule?.is_available ?? false,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function handleChange(event) {
    const { name, value, type, checked } = event.target;
    setFormValues((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
    if (error) {
      setError('');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (!formValues.title.trim()) {
      setError('Examination name is required.');
      return;
    }

    const startIso = new Date(formValues.startsAt);
    const endIso = new Date(formValues.endsAt);

    if (Number.isNaN(startIso.getTime()) || Number.isNaN(endIso.getTime())) {
      setError('Please enter valid start and end date/times.');
      return;
    }

    if (endIso <= startIso) {
      setError('Examination end time must be after start time.');
      return;
    }

    const submitHandler = onSave || onCreate;
    setSaving(true);
    try {
      await submitHandler({
        examScheduleId: initialSchedule?.id ?? null,
        title: formValues.title.trim(),
        description: formValues.description.trim(),
        defaultQuizSetId: formValues.defaultQuizSetId || null,
        examDate: formValues.examDate,
        startsAt: startIso.toISOString(),
        endsAt: endIso.toISOString(),
        durationMinutes: Number(formValues.durationMinutes),
        totalQuestions: Number(formValues.totalQuestions),
        totalMarks: Number(formValues.totalMarks),
        isAvailable: formValues.isAvailable,
      });
    } catch (err) {
      setError(err.message || 'Unable to save examination schedule.');
      setSaving(false);
    }
  }

  return (
    <div
      className="modal d-block bg-dark bg-opacity-50"
      tabIndex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="examScheduleModalTitle"
    >
      <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div className="modal-header">
              <h2 className="modal-title h5 fw-bold" id="examScheduleModalTitle">
                {isEditing ? 'Edit Examination Schedule' : 'Create Examination Schedule'}
              </h2>
              <button
                type="button"
                className="btn-close"
                aria-label="Close"
                onClick={onClose}
                disabled={saving}
              />
            </div>

            <div className="modal-body d-flex flex-column gap-3">
              {error ? (
                <div className="alert alert-danger py-2 small mb-0" role="alert">
                  {error}
                </div>
              ) : null}

              <div className="row g-3">
                <div className="col-md-8">
                  <label htmlFor="examTitleInput" className="form-label small fw-semibold">
                    Examination Name <span className="text-danger">*</span>
                  </label>
                  <input
                    id="examTitleInput"
                    name="title"
                    type="text"
                    className="form-control"
                    placeholder="e.g., Internal Assessment 1"
                    value={formValues.title}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
                <div className="col-md-4">
                  <label htmlFor="examDateInput" className="form-label small fw-semibold">
                    Exam Date <span className="text-danger">*</span>
                  </label>
                  <input
                    id="examDateInput"
                    name="examDate"
                    type="date"
                    className="form-control"
                    value={formValues.examDate}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
              </div>

              <div className="row g-3">
                <div className="col-md-6">
                  <label htmlFor="examStartInput" className="form-label small fw-semibold">
                    Window Start Time <span className="text-danger">*</span>
                  </label>
                  <input
                    id="examStartInput"
                    name="startsAt"
                    type="datetime-local"
                    className="form-control"
                    value={formValues.startsAt}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="examEndInput" className="form-label small fw-semibold">
                    Window End Time <span className="text-danger">*</span>
                  </label>
                  <input
                    id="examEndInput"
                    name="endsAt"
                    type="datetime-local"
                    className="form-control"
                    value={formValues.endsAt}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
              </div>

              <div className="row g-3">
                <div className="col-sm-4">
                  <label htmlFor="examDurationInput" className="form-label small fw-semibold">
                    Duration (Minutes)
                  </label>
                  <input
                    id="examDurationInput"
                    name="durationMinutes"
                    type="number"
                    min={1}
                    max={300}
                    className="form-control"
                    value={formValues.durationMinutes}
                    onChange={handleChange}
                    disabled={saving}
                  />
                </div>
                <div className="col-sm-4">
                  <label htmlFor="examQuestionsInput" className="form-label small fw-semibold">
                    Total Questions
                  </label>
                  <input
                    id="examQuestionsInput"
                    name="totalQuestions"
                    type="number"
                    min={1}
                    max={200}
                    className="form-control"
                    value={formValues.totalQuestions}
                    onChange={handleChange}
                    disabled={saving}
                  />
                </div>
                <div className="col-sm-4">
                  <label htmlFor="examMarksInput" className="form-label small fw-semibold">
                    Total Marks
                  </label>
                  <input
                    id="examMarksInput"
                    name="totalMarks"
                    type="number"
                    min={1}
                    max={1000}
                    className="form-control"
                    value={formValues.totalMarks}
                    onChange={handleChange}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="row g-3 align-items-center">
                <div className="col-md-7">
                  <label htmlFor="defaultSetSelect" className="form-label small fw-semibold">
                    Default Question Set (Optional)
                  </label>
                  <select
                    id="defaultSetSelect"
                    name="defaultQuizSetId"
                    className="form-select"
                    value={formValues.defaultQuizSetId}
                    onChange={handleChange}
                    disabled={saving}
                  >
                    <option value="">Assign individually per student</option>
                    {quizSets.map((qs) => (
                      <option key={qs.id} value={qs.id}>
                        {qs.title} ({qs.question_count}/{qs.total_questions} questions)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-md-5 d-flex align-items-end">
                  <div className="form-check form-switch mt-3">
                    <input
                      id="examAvailableCheck"
                      name="isAvailable"
                      type="checkbox"
                      className="form-check-input"
                      checked={formValues.isAvailable}
                      onChange={handleChange}
                      disabled={saving}
                    />
                    <label htmlFor="examAvailableCheck" className="form-check-label small fw-semibold">
                      Make Visible to Assigned Students
                    </label>
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="examDescInput" className="form-label small fw-semibold">
                  Description / Instructions (Optional)
                </label>
                <textarea
                  id="examDescInput"
                  name="description"
                  rows={2}
                  className="form-control"
                  placeholder="Optional examination instructions"
                  value={formValues.description}
                  onChange={handleChange}
                  disabled={saving}
                />
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary fw-semibold" disabled={saving}>
                {saving
                  ? 'Saving...'
                  : isEditing
                    ? 'Save Schedule Changes'
                    : 'Create Examination'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
