import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { StatusBadge } from '@/components/common/StatusBadge';
import {
  DuplicateExamTabCard,
  ExamSecurityAlertBar,
  ExamTerminatedReceiptCard,
  FullscreenRecoveryModal,
} from '@/components/student/ExamSecurityOverlay';
import { ExamNavigationPanel } from '@/components/student/ExamNavigationPanel';
import { ExamReviewPanel } from '@/components/student/ExamReviewPanel';
import { ExamSubmitConfirmModal } from '@/components/student/ExamSubmitConfirmModal';
import { useExamSecurityMonitor } from '@/hooks/useExamSecurityMonitor';
import { QuestionIntegrityService } from '@/security';
import {
  fetchAssignmentSecurityLock,
  verifyQuestionAccessOnServer,
} from '@/services/examSecurityService';
import {
  checkExamServerTimer,
  saveExamAnswer,
  startOrResumeExam,
  submitExamAttempt,
  syncExamAnswersBatch,
} from '@/services/examService';

function getQueueStorageKey(attemptId) {
  return `examtrack_pending_${attemptId}`;
}

function readLocalQueue(attemptId) {
  if (!attemptId) {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(getQueueStorageKey(attemptId));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalQueue(attemptId, queueMap) {
  if (!attemptId) {
    return;
  }
  try {
    const keys = Object.keys(queueMap);
    if (keys.length === 0) {
      window.localStorage.removeItem(getQueueStorageKey(attemptId));
    } else {
      window.localStorage.setItem(getQueueStorageKey(attemptId), JSON.stringify(queueMap));
    }
  } catch {
    // Ignore storage quota errors in restricted browser environments
  }
}

function computeClockOffset(serverNowIso) {
  return new Date(serverNowIso).getTime() - Date.now();
}

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

/**
 * Distraction-free online examination interface with server-authoritative timer
 * and offline-resilient autosave recovery queue.
 */
export function StudentExamPage() {
  const { assignmentId } = useParams();

  const [sessionState, setSessionState] = useState({
    loading: true,
    error: '',
    payload: null,
  });
  const [answersMap, setAnswersMap] = useState({});
  const [pendingQueue, setPendingQueue] = useState({});
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [currentIndex, setCurrentIndex] = useState(0);
  const [reviewMode, setReviewMode] = useState(false);
  const [saveIndicator, setSaveIndicator] = useState('All answers saved');
  const [saveError, setSaveError] = useState('');

  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(null);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submissionReceipt, setSubmissionReceipt] = useState(null);

  const autoSubmitRef = useRef(false);
  const syncingQueueRef = useRef(false);

  const payload = sessionState.payload;
  const attemptId = payload?.attempt_id ?? null;
  const isAttemptActive = Boolean(
    payload && payload.status === 'in_progress' && !submissionReceipt,
  );

  const handleSecurityTerminated = useCallback(
    (termReceipt) => {
      if (!termReceipt?.offlinePending && attemptId) {
        writeLocalQueue(attemptId, {});
        setPendingQueue({});
      }
      setShowSubmitModal(false);
      setSubmissionReceipt(termReceipt);
    },
    [attemptId],
  );

  const security = useExamSecurityMonitor({
    attemptId,
    isAttemptActive,
    pendingQueue,
    onSecurityTerminated: handleSecurityTerminated,
  });
  const { markAttemptFinishedCleanly, reportServerClockSync } = security;

  // Flush any locally queued answers to Supabase PostgreSQL
  const flushPendingQueue = useCallback(
    async (targetAttemptId, queueSnapshot) => {
      const items = Object.entries(queueSnapshot || {}).map(([questionId, entry]) => ({
        question_id: questionId,
        selected_option: entry.selected_option,
        is_marked_for_review: Boolean(entry.is_marked_for_review),
      }));

      if (!targetAttemptId || items.length === 0 || syncingQueueRef.current) {
        return true;
      }

      syncingQueueRef.current = true;
      try {
        const res = await syncExamAnswersBatch({
          attemptId: targetAttemptId,
          answers: items,
        });

        if (res.server_now) {
          setClockOffsetMs(new Date(res.server_now).getTime() - Date.now());
        }

        if (res.locked) {
          writeLocalQueue(targetAttemptId, {});
          setPendingQueue({});
          setSubmissionReceipt({
            status: res.status || 'auto_submitted',
            submitted_at: res.submitted_at,
          });
          return false;
        }

        setPendingQueue((prev) => {
          const next = { ...prev };
          items.forEach((item) => {
            const currentEntry = next[item.question_id];
            if (
              currentEntry &&
              currentEntry.selected_option === item.selected_option &&
              Boolean(currentEntry.is_marked_for_review) === item.is_marked_for_review
            ) {
              delete next[item.question_id];
            }
          });
          writeLocalQueue(targetAttemptId, next);
          return next;
        });

        setSaveError('');
        setSaveIndicator(`All answers synced at ${new Date().toLocaleTimeString()}`);
        return true;
      } catch {
        setSaveIndicator('Offline / retrying autosave...');
        return false;
      } finally {
        syncingQueueRef.current = false;
      }
    },
    [],
  );

  // Load or resume attempt on mount and recover any local offline backup
  useEffect(() => {
    let cancelled = false;
    startOrResumeExam(assignmentId)
      .then((data) => {
        if (cancelled) {
          return;
        }
        const integrityCheck = QuestionIntegrityService.validatePayload(data);
        if (!integrityCheck.valid) {
          setSessionState({
            loading: false,
            error: integrityCheck.reason || 'Question integrity validation failed.',
            payload: null,
          });
          return;
        }
        const offset = new Date(data.server_now).getTime() - Date.now();
        const deadlineMs = new Date(data.deadline_at).getTime();
        const initialRemaining = Math.max(
          0,
          Math.floor((deadlineMs - (Date.now() + offset)) / 1000),
        );

        const localBackup = data.status === 'in_progress' ? readLocalQueue(data.attempt_id) : {};
        const mergedAnswers = { ...(data.answers || {}), ...localBackup };

        setClockOffsetMs(offset);
        setRemainingSeconds(initialRemaining);
        setAnswersMap(mergedAnswers);
        setPendingQueue(localBackup);
        setSessionState({ loading: false, error: '', payload: data });

        if (data.status !== 'in_progress') {
          writeLocalQueue(data.attempt_id, {});
          setSubmissionReceipt({
            status: data.status,
            submitted_at: data.submitted_at,
          });
        } else if (Object.keys(localBackup).length > 0) {
          flushPendingQueue(data.attempt_id, localBackup);
        }
      })
      .catch(async (err) => {
        if (cancelled) {
          return;
        }
        try {
          const lockInfo = await fetchAssignmentSecurityLock(assignmentId);
          if (!cancelled && lockInfo?.is_terminated) {
            setSubmissionReceipt({
              ...lockInfo,
              status: 'auto_submitted',
              submitted_at: lockInfo.terminated_at,
            });
            setSessionState({
              loading: false,
              error: '',
              payload: { exam_title: 'Examination Attempt Locked' },
            });
            return;
          }
        } catch {
          // Ignore secondary lock lookup failure and display original start error
        }

        if (!cancelled) {
          setSessionState({
            loading: false,
            error: err.message || 'Unable to load examination.',
            payload: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [assignmentId, flushPendingQueue]);

  // Monitor browser network status and auto-flush offline queue on reconnect
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (attemptId && isAttemptActive) {
        flushPendingQueue(attemptId, pendingQueue);
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
      setSaveIndicator('Offline — answers saved locally');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [attemptId, isAttemptActive, pendingQueue, flushPendingQueue]);

  // Periodic retry every 5s when unsynced answers remain queued
  useEffect(() => {
    if (!isAttemptActive || !attemptId || Object.keys(pendingQueue).length === 0) {
      return undefined;
    }

    const retryId = window.setInterval(() => {
      if (navigator.onLine) {
        flushPendingQueue(attemptId, pendingQueue);
      }
    }, 5000);

    return () => window.clearInterval(retryId);
  }, [isAttemptActive, attemptId, pendingQueue, flushPendingQueue]);

  // Periodic server clock re-sync every 30s and on window focus (prevents clock tampering)
  useEffect(() => {
    if (!isAttemptActive || !attemptId) {
      return undefined;
    }

    const syncServerClock = () => {
      checkExamServerTimer(attemptId)
        .then((res) => {
          if (res?.server_now) {
            setClockOffsetMs(new Date(res.server_now).getTime() - Date.now());
            reportServerClockSync(res.server_now);
          }
          if (res?.status && res.status !== 'in_progress') {
            writeLocalQueue(attemptId, {});
            setPendingQueue({});
            setSubmissionReceipt({
              status: res.status,
              submitted_at: res.submitted_at,
            });
          }
        })
        .catch(() => {
          // Ignore transient network failures during heartbeat
        });
    };

    const heartbeatId = window.setInterval(syncServerClock, 30000);
    window.addEventListener('focus', syncServerClock);

    return () => {
      window.clearInterval(heartbeatId);
      window.removeEventListener('focus', syncServerClock);
    };
  }, [isAttemptActive, attemptId, reportServerClockSync]);

  // Server-authoritative 1-second countdown ticker + automatic submission at expiry
  useEffect(() => {
    if (!isAttemptActive || !payload?.deadline_at) {
      return undefined;
    }

    const deadlineMs = new Date(payload.deadline_at).getTime();

    const intervalId = window.setInterval(() => {
      const serverAlignedNow = Date.now() + clockOffsetMs;
      const secsLeft = Math.max(0, Math.floor((deadlineMs - serverAlignedNow) / 1000));
      setRemainingSeconds(secsLeft);

      if (secsLeft <= 0 && !autoSubmitRef.current) {
        autoSubmitRef.current = true;
        flushPendingQueue(payload.attempt_id, pendingQueue).finally(() => {
          submitExamAttempt({ attemptId: payload.attempt_id, isAutoSubmit: true })
            .then((res) => {
              writeLocalQueue(payload.attempt_id, {});
              setPendingQueue({});
              markAttemptFinishedCleanly(payload.attempt_id);
              setSubmissionReceipt(res);
              setShowSubmitModal(false);
            })
            .catch((err) => {
              setSaveError(err.message || 'Automatic submission triggered at deadline.');
            });
        });
      }
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isAttemptActive, payload, clockOffsetMs, pendingQueue, flushPendingQueue, markAttemptFinishedCleanly]);

  // Warn user before closing tab while unsynced answers exist
  useEffect(() => {
    if (!isAttemptActive || Object.keys(pendingQueue).length === 0) {
      return undefined;
    }

    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isAttemptActive, pendingQueue]);

  const questions = useMemo(() => payload?.questions || [], [payload]);
  const authorizedQuestionIds = useMemo(
    () => new Set(questions.map((q) => q.question_id)),
    [questions],
  );
  const currentQuestion = questions[currentIndex] || null;

  const counts = useMemo(() => {
    let answered = 0;
    let marked = 0;
    questions.forEach((q) => {
      const ans = answersMap[q.question_id];
      if (ans?.selected_option) {
        answered += 1;
      }
      if (ans?.is_marked_for_review) {
        marked += 1;
      }
    });
    return {
      total: questions.length,
      answered,
      unanswered: Math.max(0, questions.length - answered),
      marked,
    };
  }, [questions, answersMap]);

  async function persistQuestionState(questionId, nextSelectedOption, nextMarked) {
    if (!payload) {
      return;
    }

    const qAccess = await QuestionIntegrityService.verifyQuestionAccess({
      attemptId: payload.attempt_id,
      questionId,
      authorizedQuestionIds,
      verifyOnServer: verifyQuestionAccessOnServer,
    });
    if (!qAccess.valid) {
      setSaveError(qAccess.reason || 'Unauthorized question identifier rejected.');
      return;
    }

    const entry = {
      selected_option: nextSelectedOption,
      is_marked_for_review: nextMarked,
      answered_at: new Date().toISOString(),
    };

    setSaveError('');
    setSaveIndicator('Saving...');
    setAnswersMap((prev) => ({ ...prev, [questionId]: entry }));

    // Stage into local backup queue immediately in case connection drops mid-request
    setPendingQueue((prev) => {
      const next = { ...prev, [questionId]: entry };
      writeLocalQueue(payload.attempt_id, next);
      return next;
    });

    if (!navigator.onLine) {
      setSaveIndicator('Offline — saved locally, waiting to sync');
      return;
    }

    try {
      const res = await saveExamAnswer({
        attemptId: payload.attempt_id,
        questionId,
        selectedOption: nextSelectedOption,
        isMarkedForReview: nextMarked,
      });

      if (res?.server_now) {
        setClockOffsetMs(computeClockOffset(res.server_now));
        reportServerClockSync(res.server_now);
      }

      setPendingQueue((prev) => {
        const next = { ...prev };
        const queued = next[questionId];
        if (
          queued &&
          queued.selected_option === nextSelectedOption &&
          Boolean(queued.is_marked_for_review) === Boolean(nextMarked)
        ) {
          delete next[questionId];
          writeLocalQueue(payload.attempt_id, next);
        }
        return next;
      });

      setSaveIndicator(`Saved at ${new Date().toLocaleTimeString()}`);
    } catch (err) {
      if (/expired|locked|already been submitted/i.test(err.message || '')) {
        setSaveError(err.message);
        setSaveIndicator('Attempt locked');
        checkExamServerTimer(payload.attempt_id).then((timerRes) => {
          if (timerRes?.status && timerRes.status !== 'in_progress') {
            writeLocalQueue(payload.attempt_id, {});
            setPendingQueue({});
            setSubmissionReceipt({
              status: timerRes.status,
              submitted_at: timerRes.submitted_at,
            });
          }
        });
      } else {
        setSaveIndicator('Connection issue — saved locally, retrying');
      }
    }
  }

  function handleSelectOption(optionKey) {
    if (!currentQuestion || !isAttemptActive) {
      return;
    }
    const existing = answersMap[currentQuestion.question_id];
    persistQuestionState(
      currentQuestion.question_id,
      optionKey,
      Boolean(existing?.is_marked_for_review),
    );
  }

  function handleClearOption() {
    if (!currentQuestion || !isAttemptActive) {
      return;
    }
    const existing = answersMap[currentQuestion.question_id];
    persistQuestionState(
      currentQuestion.question_id,
      null,
      Boolean(existing?.is_marked_for_review),
    );
  }

  function handleToggleMarkReview() {
    if (!currentQuestion || !isAttemptActive) {
      return;
    }
    const existing = answersMap[currentQuestion.question_id];
    persistQuestionState(
      currentQuestion.question_id,
      existing?.selected_option || null,
      !existing?.is_marked_for_review,
    );
  }

  async function handleConfirmFinalSubmit() {
    if (!payload || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      if (Object.keys(pendingQueue).length > 0) {
        const synced = await flushPendingQueue(payload.attempt_id, pendingQueue);
        if (!synced && !navigator.onLine) {
          throw new Error(
            'You are currently offline. Reconnect to sync your queued answers before submitting.',
          );
        }
      }

      const receipt = await submitExamAttempt({
        attemptId: payload.attempt_id,
        isAutoSubmit: false,
      });
      writeLocalQueue(payload.attempt_id, {});
      setPendingQueue({});
      await security.markAttemptFinishedCleanly(payload.attempt_id);
      setSubmissionReceipt(receipt);
      setShowSubmitModal(false);
    } catch (err) {
      setSubmitError(err.message || 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  if (sessionState.loading) {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center p-4">
        <div className="surface-card p-5 text-center" style={{ maxWidth: '28rem' }}>
          <div className="spinner-border text-primary mb-3" role="status" aria-hidden="true" />
          <h1 className="h5 fw-bold mb-1">Preparing Your Examination</h1>
          <p className="text-secondary small mb-0">
            Generating your server-randomized question paper and verifying deadline...
          </p>
        </div>
      </div>
    );
  }

  if (sessionState.error || !payload) {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center p-4">
        <section className="surface-card p-4 p-md-5 text-center" style={{ maxWidth: '34rem' }}>
          <div className="icon-tile icon-tile-slate mx-auto mb-3">
            <i className="bi bi-lock-fill" aria-hidden="true" />
          </div>
          <h1 className="h4 fw-bold mb-2">Cannot Start Examination</h1>
          <p className="text-secondary mb-4">{sessionState.error || 'Examination unavailable.'}</p>
          <Link to="/student" className="btn btn-primary fw-semibold px-4">
            Return to Student Portal
          </Link>
        </section>
      </div>
    );
  }

  if (security.duplicateTabBlocked) {
    return (
      <DuplicateExamTabCard
        examTitle={payload?.exam_title}
        reason={security.sessionRejectedReason}
      />
    );
  }

  if (submissionReceipt?.is_terminated) {
    return (
      <ExamTerminatedReceiptCard
        payload={payload?.student_name ? payload : null}
        terminationReceipt={submissionReceipt}
      />
    );
  }

  if (submissionReceipt) {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center p-4">
        <section className="surface-card p-4 p-md-5" style={{ maxWidth: '38rem', width: '100%' }}>
          <div className="d-flex align-items-center gap-3 mb-4">
            <div className="icon-tile icon-tile-emerald">
              <i className="bi bi-check2-circle" aria-hidden="true" />
            </div>
            <div>
              <h1 className="h4 fw-bold mb-1">
                {submissionReceipt.status === 'auto_submitted'
                  ? 'Examination Auto-Submitted'
                  : 'Examination Submitted'}
              </h1>
              <p className="text-secondary small mb-0">{payload.exam_title}</p>
            </div>
          </div>

          <div className="bg-light-subtle border rounded-3 p-3 mb-4 small">
            <dl className="row mb-0 g-2">
              <dt className="col-sm-5 text-secondary">Student</dt>
              <dd className="col-sm-7 fw-semibold mb-0">
                {payload.student_name} ({payload.roll_number})
              </dd>

              <dt className="col-sm-5 text-secondary">Assigned Paper</dt>
              <dd className="col-sm-7 fw-semibold mb-0">{payload.quiz_set_title}</dd>

              <dt className="col-sm-5 text-secondary">Submission Status</dt>
              <dd className="col-sm-7 mb-0">
                <StatusBadge
                  label={
                    submissionReceipt.status === 'auto_submitted'
                      ? 'Auto-Submitted (Time Expired)'
                      : 'Submitted'
                  }
                  variant="success"
                />
              </dd>

              <dt className="col-sm-5 text-secondary">Submitted At</dt>
              <dd className="col-sm-7 fw-semibold mb-0">
                {submissionReceipt.submitted_at
                  ? new Date(submissionReceipt.submitted_at).toLocaleString()
                  : '—'}
              </dd>
            </dl>
          </div>

          <div className="alert alert-info small mb-4">
            <i className="bi bi-shield-check me-2" aria-hidden="true" />
            Your answers are securely locked in PostgreSQL. Marks and detailed results remain hidden
            until evaluated and explicitly published by your teacher or administrator.
          </div>

          <Link to="/student" className="btn btn-primary fw-semibold px-4">
            <i className="bi bi-arrow-left me-2" aria-hidden="true" />
            Return to Student Dashboard
          </Link>
        </section>
      </div>
    );
  }

  const currentAnswer = currentQuestion ? answersMap[currentQuestion.question_id] : null;
  const progressPct = counts.total > 0 ? Math.round((counts.answered / counts.total) * 100) : 0;
  const pendingCount = Object.keys(pendingQueue).length;
  const timerBadgeClass =
    remainingSeconds !== null && remainingSeconds <= 60
      ? 'bg-danger text-white'
      : remainingSeconds !== null && remainingSeconds <= 300
        ? 'bg-warning text-dark'
        : 'bg-light text-dark';

  return (
    <div className="min-vh-100 d-flex flex-column bg-light">
      {/* Distraction-Free Top Exam Bar */}
      <header className="exam-header-bar py-3 sticky-top shadow-sm">
        <div className="container">
          <div className="d-flex flex-column flex-md-row align-items-md-center justify-content-between gap-2">
            <div>
              <div className="d-flex flex-wrap align-items-center gap-2">
                <h1 className="h5 fw-bold mb-0 text-white">{payload.exam_title}</h1>
                <span className="badge text-bg-primary">{payload.quiz_set_title}</span>
              </div>
              <div className="small text-white-50 mt-1">
                {payload.student_name} &middot; Roll No: {payload.roll_number} &middot; Attempt #
                {payload.attempt_number}
              </div>
            </div>

            <div className="d-flex flex-wrap align-items-center gap-2">
              <span
                className={`small me-2 ${
                  !isOnline || pendingCount > 0 ? 'text-warning' : 'text-white-50'
                }`}
              >
                <i
                  className={`bi ${
                    !isOnline || pendingCount > 0 ? 'bi-cloud-slash' : 'bi-cloud-check'
                  } me-1`}
                  aria-hidden="true"
                />
                {pendingCount > 0 ? `${pendingCount} unsynced (${saveIndicator})` : saveIndicator}
              </span>
              <div
                className={`px-3 py-2 rounded-3 fw-bold font-monospace ${timerBadgeClass}`}
                aria-live="polite"
              >
                <i className="bi bi-stopwatch me-2" aria-hidden="true" />
                {remainingSeconds === null ? '--:--' : formatCountdown(remainingSeconds)}
              </div>
              <button
                type="button"
                className="btn btn-success fw-semibold"
                onClick={() => setShowSubmitModal(true)}
              >
                <i className="bi bi-send-check me-1" aria-hidden="true" />
                Submit Exam
              </button>
            </div>
          </div>

          <div className="mt-3">
            <div className="d-flex justify-content-between small text-white-50 mb-1">
              <span>
                Progress: {counts.answered} of {counts.total} answered
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="progress bg-white bg-opacity-25" style={{ height: '6px' }}>
              <div
                className="progress-bar bg-success"
                role="progressbar"
                style={{ width: `${progressPct}%` }}
                aria-valuenow={counts.answered}
                aria-valuemin={0}
                aria-valuemax={counts.total}
              />
            </div>
          </div>
        </div>
      </header>

      <main className={`flex-grow-1 py-4 ${isAttemptActive ? 'exam-secure-surface' : ''}`}>
        <div className="container">
          <ExamSecurityAlertBar
            securityState={security.securityState}
            actionAlert={security.actionAlert}
            browserAdvisory={security.browserAdvisory}
            backendAvailable={security.backendAvailable}
            onClearActionAlert={security.clearActionAlert}
            onClearBrowserAdvisory={security.clearBrowserAdvisory}
            onDismissWarning={security.dismissWarningBanner}
          />

          {!isOnline ? (
            <div className="alert alert-warning d-flex align-items-center gap-2 mb-3" role="alert">
              <i className="bi bi-wifi-off" aria-hidden="true" />
              <span>
                Network connection interrupted. Your selections are saved locally and will sync
                automatically when your connection returns.
              </span>
            </div>
          ) : null}

          {saveError ? (
            <div className="alert alert-danger mb-3" role="alert">
              {saveError}
            </div>
          ) : null}

          {reviewMode ? (
            <ExamReviewPanel
              questions={questions}
              answersMap={answersMap}
              onJumpToQuestion={(idx) => {
                setCurrentIndex(idx);
                setReviewMode(false);
              }}
              onCloseReview={() => setReviewMode(false)}
              onRequestSubmit={() => setShowSubmitModal(true)}
            />
          ) : (
            <div className="row g-4 align-items-start">
              <div className="col-12 col-lg-8">
                {currentQuestion ? (
                  <section className="surface-card p-4 p-md-5">
                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pb-3 mb-3 border-bottom">
                      <span className="badge rounded-pill bg-primary-subtle text-primary-emphasis px-3 py-2 fw-bold">
                        Question {currentIndex + 1} of {counts.total}
                      </span>
                      <div className="d-flex gap-2">
                        <button
                          type="button"
                          className={`btn btn-sm fw-semibold ${
                            currentAnswer?.is_marked_for_review
                              ? 'btn-warning'
                              : 'btn-outline-secondary'
                          }`}
                          onClick={handleToggleMarkReview}
                        >
                          <i className="bi bi-flag me-1" aria-hidden="true" />
                          {currentAnswer?.is_marked_for_review
                            ? 'Marked for Review'
                            : 'Mark for Review'}
                        </button>
                        {currentAnswer?.selected_option ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-danger"
                            onClick={handleClearOption}
                          >
                            Clear Answer
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <h2 className="h5 fw-bold text-dark mb-4 lh-base">
                      {currentQuestion.question_text}
                    </h2>

                    <div className="d-flex flex-column gap-3 mb-4">
                      {currentQuestion.options.map((opt) => {
                        const isSelected = currentAnswer?.selected_option === opt.option_key;
                        return (
                          <button
                            key={opt.option_key}
                            type="button"
                            className={`exam-option-card d-flex align-items-center gap-3 ${
                              isSelected ? 'selected' : ''
                            }`}
                            onClick={() => handleSelectOption(opt.option_key)}
                            aria-pressed={isSelected}
                          >
                            <span className="exam-option-letter">{opt.display_label}</span>
                            <span className="text-dark fw-medium">{opt.text}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 pt-3 border-top">
                      <button
                        type="button"
                        className="btn btn-outline-secondary fw-semibold"
                        disabled={currentIndex === 0}
                        onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                      >
                        <i className="bi bi-arrow-left me-1" aria-hidden="true" />
                        Previous
                      </button>

                      <div className="d-flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn btn-outline-primary fw-semibold"
                          onClick={() => setReviewMode(true)}
                        >
                          <i className="bi bi-list-check me-1" aria-hidden="true" />
                          Review Answers
                        </button>

                        {currentIndex < counts.total - 1 ? (
                          <button
                            type="button"
                            className="btn btn-primary fw-semibold"
                            onClick={() =>
                              setCurrentIndex((i) => Math.min(counts.total - 1, i + 1))
                            }
                          >
                            Next
                            <i className="bi bi-arrow-right ms-1" aria-hidden="true" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-success fw-semibold"
                            onClick={() => setShowSubmitModal(true)}
                          >
                            Final Submit
                            <i className="bi bi-check2-circle ms-1" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </section>
                ) : null}
              </div>

              <div className="col-12 col-lg-4">
                <ExamNavigationPanel
                  questions={questions}
                  answersMap={answersMap}
                  currentIndex={currentIndex}
                  onSelectQuestion={(idx) => setCurrentIndex(idx)}
                />
              </div>
            </div>
          )}
        </div>
      </main>

      {security.needsFullscreenGate ? (
        <FullscreenRecoveryModal
          securityState={security.securityState}
          fullscreenError={security.fullscreenError}
          onEnterFullscreen={security.requestEnterFullscreen}
        />
      ) : null}

      {showSubmitModal ? (
        <ExamSubmitConfirmModal
          totalQuestions={counts.total}
          answeredCount={counts.answered}
          unansweredCount={counts.unanswered}
          markedCount={counts.marked}
          submitting={submitting}
          error={submitError}
          onCancel={() => {
            if (!submitting) {
              setShowSubmitModal(false);
              setSubmitError('');
            }
          }}
          onConfirm={handleConfirmFinalSubmit}
        />
      ) : null}
    </div>
  );
}
