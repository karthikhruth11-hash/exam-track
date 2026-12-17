/**
 * Core Examination Workflow Database Handlers (Vercel Neon Postgres + SQLite):
 * Admin Overview, Quiz Sets & Questions, Exam Schedules & Student Assignments,
 * Cryptographic Question/Option Randomization, Autosave & Server Timer,
 * Automatic Evaluation, Result Publication, Leaderboards, and Analytics.
 */
import crypto from 'node:crypto';
import {
  createHttpError,
  requireAdmin,
  requireApprovedStudent,
  requireStaff,
  writeAuditLog,
} from './authRepo.mjs';
import {
  generateUuid,
  hydrateRow,
  hydrateRows,
  nowIso,
  parseJsonSafe,
  runInTransaction,
} from './sqliteDb.mjs';

function shuffleArrayCrypto(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function toIsoTimestamp(raw, fallbackError = 'Invalid timestamp.') {
  const parsed = Date.parse(String(raw || ''));
  if (!Number.isFinite(parsed)) {
    throw createHttpError(fallbackError, 400);
  }
  return new Date(parsed).toISOString();
}

function roundTo(val, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(Number(val || 0) * factor) / factor;
}

export async function evaluateAttemptInternal(db, attemptId, actorUserId = null) {
  const attempt = await db.get('SELECT * FROM quiz_attempts WHERE id = ? LIMIT 1', attemptId);
  if (!attempt) return null;

  const schedule = await db.get(
    'SELECT * FROM exam_schedules WHERE id = ? LIMIT 1',
    attempt.exam_schedule_id,
  );
  const existingResult = await db.get(
    'SELECT * FROM exam_results WHERE attempt_id = ? LIMIT 1',
    attemptId,
  );
  if (existingResult) {
    return hydrateRow(existingResult);
  }

  const orderList = parseJsonSafe(attempt.question_order, []);
  const totalQuestions = orderList.length || Number(schedule?.total_questions || 20);
  const totalMarks = Number(schedule?.total_marks || totalQuestions || 20);

  const answersMap = new Map();
  const ansRows = await db.all(
    'SELECT question_id, selected_option FROM student_answers WHERE attempt_id = ?',
    attemptId,
  );
  for (const row of ansRows) {
    answersMap.set(row.question_id, row.selected_option);
  }

  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;

  for (const item of orderList) {
    const q = await db.get(
      'SELECT id, correct_option FROM questions WHERE id = ? LIMIT 1',
      item.question_id,
    );
    const selected = answersMap.get(item.question_id) || null;
    if (!selected) {
      unansweredCount += 1;
    } else if (q && selected === q.correct_option) {
      correctCount += 1;
    } else {
      incorrectCount += 1;
    }
  }

  const marksObtained = roundTo((correctCount / Math.max(1, totalQuestions)) * totalMarks, 2);
  const percentage = roundTo((marksObtained / Math.max(1, totalMarks)) * 100, 2);
  const ts = nowIso();
  const resultId = generateUuid();

  await db.run(
    `INSERT INTO exam_results (
      id, attempt_id, assignment_id, exam_schedule_id, student_id, quiz_set_id,
      total_questions, correct_count, incorrect_count, unanswered_count,
      marks_obtained, total_marks, percentage, result_status,
      submitted_at, evaluated_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_verification', ?, ?, ?, ?)
    ON CONFLICT (attempt_id) DO NOTHING`,
    resultId,
    attempt.id,
    attempt.assignment_id,
    attempt.exam_schedule_id,
    attempt.student_id,
    attempt.quiz_set_id,
    totalQuestions,
    correctCount,
    incorrectCount,
    unansweredCount,
    marksObtained,
    totalMarks,
    percentage,
    attempt.submitted_at || ts,
    ts,
    ts,
    ts,
  );

  await db.run('UPDATE quiz_attempts SET updated_at = ? WHERE id = ?', ts, attempt.id);

  if (actorUserId) {
    await writeAuditLog(db, {
      actorUserId,
      actorRole: 'system',
      action: 'auto_evaluated_attempt',
      targetTable: 'exam_results',
      targetId: resultId,
      newValues: { marks_obtained: marksObtained, total_marks: totalMarks, correct_count: correctCount },
      reason: 'Server-side evaluation upon exam submission.',
    });
  }

  return hydrateRow(await db.get('SELECT * FROM exam_results WHERE attempt_id = ? LIMIT 1', attempt.id));
}

export async function closeExpiredAttemptsInternal(db, scheduleId = null) {
  const ts = nowIso();
  const expired = scheduleId
    ? await db.all(
        `SELECT * FROM quiz_attempts
         WHERE exam_schedule_id = ? AND status = 'in_progress' AND deadline_at < ?`,
        scheduleId,
        ts,
      )
    : await db.all(
        `SELECT * FROM quiz_attempts
         WHERE status = 'in_progress' AND deadline_at < ?`,
        ts,
      );

  let closedCount = 0;
  for (const att of expired) {
    await db.run(
      `UPDATE quiz_attempts
       SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ?
       WHERE id = ? AND status = 'in_progress'`,
      ts,
      att.id,
    );
    await db.run(
      `UPDATE exam_security_sessions
       SET security_status = CASE WHEN is_terminated = 1 THEN 'terminated' ELSE 'completed_clean' END,
           updated_at = ?
       WHERE attempt_id = ? AND is_terminated = 0 AND security_status <> 'completed_clean'`,
      ts,
      att.id,
    );
    await evaluateAttemptInternal(db, att.id, null);
    closedCount += 1;
  }
  return closedCount;
}

export async function buildSanitizedExamPayload(db, attemptId) {
  const attempt = hydrateRow(
    await db.get('SELECT * FROM quiz_attempts WHERE id = ? LIMIT 1', attemptId),
  );
  if (!attempt) {
    throw createHttpError('Examination attempt not found.', 404);
  }
  const schedule = hydrateRow(
    await db.get('SELECT * FROM exam_schedules WHERE id = ? LIMIT 1', attempt.exam_schedule_id),
  );
  const student = hydrateRow(
    await db.get('SELECT * FROM students WHERE id = ? LIMIT 1', attempt.student_id),
  );
  const quizSet = hydrateRow(
    await db.get('SELECT * FROM quiz_sets WHERE id = ? LIMIT 1', attempt.quiz_set_id),
  );

  const orderList = Array.isArray(attempt.question_order)
    ? [...attempt.question_order].sort((a, b) => Number(a.position) - Number(b.position))
    : [];

  const labels = ['A', 'B', 'C', 'D'];
  const sanitizedQuestions = [];

  for (const item of orderList) {
    const q = await db.get(
      'SELECT id, question_text, option_a, option_b, option_c, option_d FROM questions WHERE id = ? LIMIT 1',
      item.question_id,
    );
    if (!q) continue;
    const optionMap = {
      A: q.option_a,
      B: q.option_b,
      C: q.option_c,
      D: q.option_d,
    };
    const optOrder = Array.isArray(item.option_order) ? item.option_order : labels;
    const options = optOrder.slice(0, 4).map((optKey, idx) => ({
      display_label: labels[idx] || optKey,
      option_key: optKey,
      text: optionMap[optKey] || '',
    }));

    sanitizedQuestions.push({
      position: Number(item.position),
      question_id: q.id,
      question_text: q.question_text,
      options,
    });
  }

  const savedAnswers = {};
  const ansRows = await db.all(
    'SELECT question_id, selected_option, is_marked_for_review, answered_at FROM student_answers WHERE attempt_id = ?',
    attempt.id,
  );
  for (const row of ansRows) {
    savedAnswers[row.question_id] = {
      selected_option: row.selected_option,
      is_marked_for_review: Boolean(row.is_marked_for_review),
      answered_at: row.answered_at,
    };
  }

  return {
    attempt_id: attempt.id,
    assignment_id: attempt.assignment_id,
    attempt_number: attempt.attempt_number,
    status: attempt.status,
    started_at: attempt.started_at,
    deadline_at: attempt.deadline_at,
    submitted_at: attempt.submitted_at,
    server_now: nowIso(),
    exam_title: schedule?.title || '',
    exam_description: schedule?.description || null,
    duration_minutes: schedule?.duration_minutes || 30,
    total_questions: sanitizedQuestions.length,
    total_marks: Number(schedule?.total_marks || 20),
    quiz_set_title: quizSet?.title || '',
    student_name: student?.full_name || '',
    roll_number: student?.roll_number || '',
    questions: sanitizedQuestions,
    answers: savedAnswers,
  };
}

export const EXAM_WORKFLOW_RPC_HANDLERS = {
  // --------------------------------------------------------------------------
  // Overview & Snapshots
  // --------------------------------------------------------------------------
  admin_get_dashboard_overview: async (db, caller) => {
    requireStaff(caller);
    const totalStudents = Number((await db.get('SELECT COUNT(*) AS c FROM students'))?.c || 0);
    const approvedStudents = Number(
      (await db.get("SELECT COUNT(*) AS c FROM students WHERE status = 'approved'"))?.c || 0,
    );
    const pendingStudents = Number(
      (await db.get("SELECT COUNT(*) AS c FROM students WHERE status = 'pending_approval'"))?.c || 0,
    );
    const rejectedStudents = Number(
      (await db.get("SELECT COUNT(*) AS c FROM students WHERE status = 'rejected'"))?.c || 0,
    );
    const suspendedStudents = Number(
      (await db.get("SELECT COUNT(*) AS c FROM students WHERE status = 'suspended'"))?.c || 0,
    );
    const totalQuizSets = Number((await db.get('SELECT COUNT(*) AS c FROM quiz_sets'))?.c || 0);
    const totalExams = Number((await db.get('SELECT COUNT(*) AS c FROM exam_schedules'))?.c || 0);
    const ongoingExams = Number(
      (await db.get("SELECT COUNT(*) AS c FROM quiz_attempts WHERE status = 'in_progress'"))?.c || 0,
    );
    const submittedExams = Number(
      (await db.get(
        "SELECT COUNT(*) AS c FROM quiz_attempts WHERE status IN ('submitted', 'auto_submitted')",
      ))?.c || 0,
    );
    const pendingResults = Number(
      (await db.get(
        "SELECT COUNT(*) AS c FROM exam_results WHERE result_status IN ('submitted', 'awaiting_verification', 'approved')",
      ))?.c || 0,
    );
    const publishedResults = Number(
      (await db.get("SELECT COUNT(*) AS c FROM exam_results WHERE result_status = 'published'"))?.c ||
        0,
    );

    return {
      total_students: totalStudents,
      approved_students: approvedStudents,
      pending_students: pendingStudents,
      rejected_students: rejectedStudents,
      suspended_students: suspendedStudents,
      total_quiz_sets: totalQuizSets,
      total_exams: totalExams,
      ongoing_exams: ongoingExams,
      submitted_exams: submittedExams,
      pending_results: pendingResults,
      published_results: publishedResults,
    };
  },

  admin_get_dashboard_snapshot: async (db, caller) => {
    requireStaff(caller);
    await runInTransaction(db, async (tx) => {
      await closeExpiredAttemptsInternal(tx, null);
    });

    const quizSets = hydrateRows(
      await db.all(
        `SELECT qs.id, qs.code, qs.title, qs.is_active, qs.total_questions AS target_questions,
                (SELECT COUNT(*) FROM questions q WHERE q.quiz_set_id = qs.id AND q.is_active = 1) AS active_questions
         FROM quiz_sets qs
         ORDER BY qs.code ASC`,
      ),
    );

    const recentExams = hydrateRows(
      await db.all(
        `SELECT es.id, es.title, es.exam_date, es.starts_at, es.ends_at, es.duration_minutes, es.is_available,
                (SELECT COUNT(*) FROM student_assignments sa WHERE sa.exam_schedule_id = es.id) AS assigned_count,
                (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.exam_schedule_id = es.id AND qa.status = 'in_progress') AS in_progress_count,
                (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.exam_schedule_id = es.id AND qa.status IN ('submitted', 'auto_submitted')) AS submitted_count,
                (SELECT COUNT(*) FROM exam_results er WHERE er.exam_schedule_id = es.id AND er.result_status IN ('submitted', 'awaiting_verification', 'approved')) AS pending_results_count,
                (SELECT COUNT(*) FROM exam_results er WHERE er.exam_schedule_id = es.id AND er.result_status = 'published') AS published_results_count
         FROM exam_schedules es
         ORDER BY es.starts_at DESC
         LIMIT 6`,
      ),
    );

    return { quiz_sets: quizSets, recent_exams: recentExams };
  },

  admin_get_student_exam_history: async (db, caller, params = {}) => {
    requireStaff(caller);
    const studentId = String(params.p_student_id || '').trim();
    return db.all(
      `SELECT
         sa.id AS assignment_id, es.id AS exam_schedule_id, es.title AS exam_title,
         es.exam_date, es.starts_at, es.ends_at, es.duration_minutes,
         qs.title AS quiz_set_title,
         qa.id AS attempt_id, qa.attempt_number,
         COALESCE(qa.status, 'not_started') AS attempt_status,
         qa.started_at, qa.submitted_at,
         er.marks_obtained,
         COALESCE(er.total_marks, es.total_marks) AS total_marks,
         er.percentage,
         CASE
           WHEN er.id IS NOT NULL THEN er.result_status
           WHEN qa.status IN ('submitted', 'auto_submitted') THEN 'submitted'
           ELSE 'not_submitted'
         END AS result_status,
         er.published_at
       FROM student_assignments sa
       JOIN exam_schedules es ON es.id = sa.exam_schedule_id
       JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
       LEFT JOIN quiz_attempts qa ON qa.assignment_id = sa.id
       LEFT JOIN exam_results er ON er.attempt_id = qa.id
       WHERE sa.student_id = ?
       ORDER BY es.exam_date DESC, es.starts_at DESC, COALESCE(qa.attempt_number, 0) DESC`,
      studentId,
    );
  },

  // --------------------------------------------------------------------------
  // Question Paper Sets & Questions
  // --------------------------------------------------------------------------
  admin_get_quiz_sets_with_counts: async (db, caller) => {
    requireStaff(caller);
    const rows = hydrateRows(
      await db.all(
        `SELECT qs.id, qs.code, qs.title, qs.description, qs.total_questions, qs.is_active,
                (SELECT COUNT(*) FROM questions q WHERE q.quiz_set_id = qs.id) AS question_count,
                (SELECT COUNT(*) FROM questions q WHERE q.quiz_set_id = qs.id AND q.is_active = 1) AS active_question_count,
                qs.created_at, qs.updated_at
         FROM quiz_sets qs
         ORDER BY qs.code ASC`,
      ),
    );
    return rows.map((r) => ({
      ...r,
      question_count: Number(r.question_count || 0),
      active_question_count: Number(r.active_question_count || 0),
    }));
  },

  admin_create_quiz_set: async (db, caller, params = {}) => {
    requireStaff(caller);
    const code = String(params.p_code || '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '_');
    const title = String(params.p_title || '')
      .trim()
      .replace(/\s+/g, ' ');
    const description = String(params.p_description || '').trim() || null;
    const totalQuestions = Number(params.p_total_questions ?? 20);

    if (!code || !title) {
      throw createHttpError('Question set code and title are required.', 400);
    }
    if (!Number.isInteger(totalQuestions) || totalQuestions < 1 || totalQuestions > 200) {
      throw createHttpError('Total questions must be between 1 and 200.', 400);
    }

    return runInTransaction(db, async (tx) => {
      if (
        await tx.get(
          'SELECT 1 FROM quiz_sets WHERE UPPER(code) = ? OR UPPER(title) = UPPER(?) LIMIT 1',
          code,
          title,
        )
      ) {
        throw createHttpError('A question set with this code or title already exists.', 409);
      }

      const id = generateUuid();
      const ts = nowIso();
      const row = await tx.get(
        `INSERT INTO quiz_sets (id, code, title, description, total_questions, is_active, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
         RETURNING *`,
        id,
        code,
        title,
        description,
        totalQuestions,
        caller.user.id,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'create_quiz_set',
        targetTable: 'quiz_sets',
        targetId: id,
        newValues: { code, title, total_questions: totalQuestions },
        reason: 'Created question paper set',
      });
      return hydrateRow(row);
    });
  },

  admin_toggle_quiz_set_active: async (db, caller, params = {}) => {
    requireStaff(caller);
    const setId = String(params.p_quiz_set_id || '').trim();
    const isActive = Boolean(params.p_is_active);
    const existing = await db.get('SELECT * FROM quiz_sets WHERE id = ? LIMIT 1', setId);
    if (!existing) {
      throw createHttpError('Question set not found.', 404);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const updated = await tx.get(
        'UPDATE quiz_sets SET is_active = ?, updated_at = ? WHERE id = ? RETURNING *',
        isActive ? 1 : 0,
        ts,
        setId,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: isActive ? 'activate_quiz_set' : 'deactivate_quiz_set',
        targetTable: 'quiz_sets',
        targetId: setId,
        oldValues: { is_active: Boolean(existing.is_active) },
        newValues: { is_active: isActive },
        reason: `Question set marked ${isActive ? 'active' : 'inactive'}`,
      });
      return hydrateRow(updated);
    });
  },

  admin_save_question: async (db, caller, params = {}) => {
    requireStaff(caller);
    const setId = String(params.p_quiz_set_id || '').trim();
    const questionId = String(params.p_question_id || '').trim() || null;
    const questionNumber =
      params.p_question_number === null || params.p_question_number === undefined
        ? null
        : Number(params.p_question_number);
    const questionText = String(params.p_question_text || '').trim();
    const optionA = String(params.p_option_a || '').trim();
    const optionB = String(params.p_option_b || '').trim();
    const optionC = String(params.p_option_c || '').trim();
    const optionD = String(params.p_option_d || '').trim();
    const correctOption = String(params.p_correct_option || '').trim().toUpperCase();
    const explanation = String(params.p_explanation || '').trim() || null;
    const isActive = params.p_is_active === undefined ? true : Boolean(params.p_is_active);

    if (!setId || !(await db.get('SELECT 1 FROM quiz_sets WHERE id = ?', setId))) {
      throw createHttpError('Question set not found.', 404);
    }
    if (!questionText || !optionA || !optionB || !optionC || !optionD) {
      throw createHttpError('Question text and all four options (A, B, C, D) are required.', 400);
    }
    if (!['A', 'B', 'C', 'D'].includes(correctOption)) {
      throw createHttpError('Correct option must be A, B, C, or D.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      if (questionId) {
        const updated = await tx.get(
          `UPDATE questions
           SET quiz_set_id = ?, question_number = ?, question_text = ?,
               option_a = ?, option_b = ?, option_c = ?, option_d = ?,
               correct_option = ?, explanation = ?, is_active = ?, updated_at = ?
           WHERE id = ?
           RETURNING *`,
          setId,
          questionNumber,
          questionText,
          optionA,
          optionB,
          optionC,
          optionD,
          correctOption,
          explanation,
          isActive ? 1 : 0,
          ts,
          questionId,
        );
        if (!updated) {
          throw createHttpError('Question not found.', 404);
        }
        return hydrateRow(updated);
      }

      const id = generateUuid();
      const inserted = await tx.get(
        `INSERT INTO questions
         (id, quiz_set_id, question_number, question_text, option_a, option_b, option_c, option_d,
          correct_option, explanation, is_active, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
        id,
        setId,
        questionNumber,
        questionText,
        optionA,
        optionB,
        optionC,
        optionD,
        correctOption,
        explanation,
        isActive ? 1 : 0,
        caller.user.id,
        ts,
        ts,
      );
      return hydrateRow(inserted);
    });
  },

  admin_bulk_import_questions: async (db, caller, params = {}) => {
    requireStaff(caller);
    const setId = String(params.p_quiz_set_id || '').trim();
    const questions = Array.isArray(params.p_questions) ? params.p_questions : [];
    const replaceExisting = Boolean(params.p_replace_existing);

    const quizSet = await db.get('SELECT * FROM quiz_sets WHERE id = ? LIMIT 1', setId);
    if (!quizSet) {
      throw createHttpError('Target question set not found.', 404);
    }
    if (questions.length === 0) {
      throw createHttpError('No questions provided for CSV import.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      if (replaceExisting) {
        const used = await tx.get(
          `SELECT 1 FROM student_answers sa
           JOIN questions q ON q.id = sa.question_id
           WHERE q.quiz_set_id = ? LIMIT 1`,
          setId,
        );
        if (used) {
          throw createHttpError(
            'Cannot replace existing questions because students have already answered questions in this set.',
            400,
          );
        }
        await tx.run('DELETE FROM questions WHERE quiz_set_id = ?', setId);
      }

      const existingCount = Number(
        (await tx.get('SELECT COUNT(*) AS c FROM questions WHERE quiz_set_id = ?', setId))?.c || 0,
      );
      const maxNum = Number(
        (await tx.get('SELECT COALESCE(MAX(question_number), 0) AS m FROM questions WHERE quiz_set_id = ?', setId))
          ?.m || 0,
      );

      const insertSql = `INSERT INTO questions
         (id, quiz_set_id, question_number, question_text, option_a, option_b, option_c, option_d,
          correct_option, explanation, is_active, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`;

      let importedCount = 0;
      for (const item of questions) {
        const qText = String(item?.question_text || '').trim();
        const optA = String(item?.option_a || '').trim();
        const optB = String(item?.option_b || '').trim();
        const optC = String(item?.option_c || '').trim();
        const optD = String(item?.option_d || '').trim();
        const correct = String(item?.correct_option || '').trim().toUpperCase();
        if (!qText || !optA || !optB || !optC || !optD || !['A', 'B', 'C', 'D'].includes(correct)) {
          throw createHttpError(
            `Invalid question row #${importedCount + 1}: question_text, option_a..d, and valid correct_option (A-D) are required.`,
            400,
          );
        }
        importedCount += 1;
        const qNum = Number(item?.question_number) || maxNum + importedCount;
        await tx.run(
          insertSql,
          generateUuid(),
          setId,
          qNum,
          qText,
          optA,
          optB,
          optC,
          optD,
          correct,
          String(item?.explanation || '').trim() || null,
          caller.user.id,
          ts,
          ts,
        );
      }

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'questions_bulk_imported',
        targetTable: 'questions',
        targetId: setId,
        newValues: {
          quiz_set_title: quizSet.title,
          imported_count: importedCount,
          replaced_existing: replaceExisting,
        },
        reason: 'Imported questions via CSV',
      });

      return {
        imported_count: importedCount,
        total_in_set: existingCount + importedCount,
      };
    });
  },

  admin_delete_question: async (db, caller, params = {}) => {
    requireStaff(caller);
    const questionId = String(params.p_question_id || '').trim();
    const used = await db.get(
      'SELECT 1 FROM student_answers WHERE question_id = ? LIMIT 1',
      questionId,
    );
    if (used) {
      throw createHttpError(
        'This question already has student attempt responses and cannot be deleted; mark it inactive instead.',
        400,
      );
    }
    await db.run('DELETE FROM questions WHERE id = ?', questionId);
    return null;
  },

  // --------------------------------------------------------------------------
  // Examination Schedules & Individual / Bulk Paper Assignments
  // --------------------------------------------------------------------------
  admin_list_exam_schedules: async (db, caller) => {
    requireStaff(caller);
    return hydrateRows(
      await db.all(
        `SELECT es.id, es.title, es.description, es.default_quiz_set_id,
                qs.title AS default_quiz_set_title,
                es.exam_date, es.starts_at, es.ends_at, es.duration_minutes,
                es.total_questions, es.total_marks, es.is_available,
                (SELECT COUNT(*) FROM student_assignments sa WHERE sa.exam_schedule_id = es.id) AS assigned_count,
                es.created_at
         FROM exam_schedules es
         LEFT JOIN quiz_sets qs ON qs.id = es.default_quiz_set_id
         ORDER BY es.exam_date DESC, es.starts_at DESC`,
      ),
    );
  },

  admin_create_exam_schedule: async (db, caller, params = {}) => {
    requireStaff(caller);
    const title = String(params.p_title || '').trim();
    const description = String(params.p_description || '').trim() || null;
    const defaultSetId = String(params.p_default_quiz_set_id || '').trim() || null;
    const examDate = String(params.p_exam_date || '').trim();
    const startsAt = toIsoTimestamp(params.p_starts_at, 'Invalid exam start timestamp.');
    const endsAt = toIsoTimestamp(params.p_ends_at, 'Invalid exam end timestamp.');
    const duration = Number(params.p_duration_minutes || 30);
    const totalQuestions = Number(params.p_total_questions || 20);
    const totalMarks = Number(params.p_total_marks || 20);
    const isAvailable = Boolean(params.p_is_available);

    if (!title || !examDate) {
      throw createHttpError('Examination title and date are required.', 400);
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw createHttpError('Examination end time must be after start time.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const id = generateUuid();
      const ts = nowIso();
      const row = await tx.get(
        `INSERT INTO exam_schedules
         (id, title, description, default_quiz_set_id, exam_date, starts_at, ends_at,
          duration_minutes, total_questions, total_marks, is_available, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
        id,
        title,
        description,
        defaultSetId,
        examDate,
        startsAt,
        endsAt,
        duration,
        totalQuestions,
        totalMarks,
        isAvailable ? 1 : 0,
        caller.user.id,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'create_exam_schedule',
        targetTable: 'exam_schedules',
        targetId: id,
        newValues: { title, exam_date: examDate, duration_minutes: duration, is_available: isAvailable },
        reason: 'Created examination schedule',
      });
      return hydrateRow(row);
    });
  },

  admin_update_exam_schedule: async (db, caller, params = {}) => {
    requireStaff(caller);
    const id = String(params.p_exam_schedule_id || '').trim();
    const existing = await db.get('SELECT * FROM exam_schedules WHERE id = ? LIMIT 1', id);
    if (!existing) {
      throw createHttpError('Examination schedule not found.', 404);
    }

    const title = String(params.p_title || '').trim();
    const description = String(params.p_description || '').trim() || null;
    const defaultSetId = String(params.p_default_quiz_set_id || '').trim() || null;
    const examDate = String(params.p_exam_date || '').trim();
    const startsAt = toIsoTimestamp(params.p_starts_at, 'Invalid exam start timestamp.');
    const endsAt = toIsoTimestamp(params.p_ends_at, 'Invalid exam end timestamp.');
    const duration = Number(params.p_duration_minutes || existing.duration_minutes);
    const totalQuestions = Number(params.p_total_questions || existing.total_questions);
    const totalMarks = Number(params.p_total_marks || existing.total_marks);
    const isAvailable = Boolean(params.p_is_available);

    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw createHttpError('Examination end time must be after start time.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const updated = await tx.get(
        `UPDATE exam_schedules
         SET title = ?, description = ?, default_quiz_set_id = ?, exam_date = ?,
             starts_at = ?, ends_at = ?, duration_minutes = ?, total_questions = ?,
             total_marks = ?, is_available = ?, updated_at = ?
         WHERE id = ?
         RETURNING *`,
        title,
        description,
        defaultSetId,
        examDate,
        startsAt,
        endsAt,
        duration,
        totalQuestions,
        totalMarks,
        isAvailable ? 1 : 0,
        ts,
        id,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'update_exam_schedule',
        targetTable: 'exam_schedules',
        targetId: id,
        oldValues: { title: existing.title, starts_at: existing.starts_at, ends_at: existing.ends_at },
        newValues: { title, starts_at: startsAt, ends_at: endsAt, duration_minutes: duration },
        reason: 'Updated examination schedule',
      });
      return hydrateRow(updated);
    });
  },

  admin_toggle_exam_availability: async (db, caller, params = {}) => {
    requireStaff(caller);
    const id = String(params.p_exam_schedule_id || '').trim();
    const isAvailable = Boolean(params.p_is_available);
    const existing = await db.get('SELECT * FROM exam_schedules WHERE id = ? LIMIT 1', id);
    if (!existing) {
      throw createHttpError('Examination schedule not found.', 404);
    }

    return runInTransaction(db, async (tx) => {
      const updated = await tx.get(
        'UPDATE exam_schedules SET is_available = ?, updated_at = ? WHERE id = ? RETURNING *',
        isAvailable ? 1 : 0,
        nowIso(),
        id,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'toggle_exam_availability',
        targetTable: 'exam_schedules',
        targetId: id,
        oldValues: { is_available: Boolean(existing.is_available) },
        newValues: { is_available: isAvailable, title: updated.title },
        reason: isAvailable ? 'Opened exam availability' : 'Closed exam availability',
      });
      return hydrateRow(updated);
    });
  },

  admin_get_exam_assignments: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    return hydrateRows(
      await db.all(
        `SELECT
           s.id AS student_id, s.roll_number, s.full_name, s.email,
           sa.id AS assignment_id, sa.quiz_set_id, qs.title AS quiz_set_title, qs.code AS quiz_set_code,
           sa.assigned_at, COALESCE(sa.is_locked, 0) AS is_locked, sa.max_attempts,
           (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.assignment_id = sa.id) AS attempts_used
         FROM students s
         LEFT JOIN student_assignments sa ON sa.student_id = s.id AND sa.exam_schedule_id = ?
         LEFT JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
         WHERE s.status = 'approved'
         ORDER BY s.roll_number ASC`,
        scheduleId,
      ),
    );
  },

  admin_assign_student_paper: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    const studentId = String(params.p_student_id || '').trim();
    const quizSetId = String(params.p_quiz_set_id || '').trim();
    const overrideLocked = Boolean(params.p_override_locked);
    const reason = String(params.p_reason || '').trim() || null;

    const schedule = await db.get('SELECT * FROM exam_schedules WHERE id = ? LIMIT 1', scheduleId);
    const student = await db.get('SELECT * FROM students WHERE id = ? LIMIT 1', studentId);
    const quizSet = await db.get('SELECT * FROM quiz_sets WHERE id = ? LIMIT 1', quizSetId);

    if (!schedule || !student || !quizSet) {
      throw createHttpError('Invalid exam schedule, student, or question set.', 404);
    }
    if (student.status !== 'approved') {
      throw createHttpError('Only approved students can be assigned examination papers.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const existing = await tx.get(
        'SELECT * FROM student_assignments WHERE exam_schedule_id = ? AND student_id = ? LIMIT 1',
        scheduleId,
        studentId,
      );

      const examStarted = Date.parse(ts) >= Date.parse(schedule.starts_at);
      if (existing) {
        const hasAttempt = await tx.get(
          'SELECT 1 FROM quiz_attempts WHERE assignment_id = ? LIMIT 1',
          existing.id,
        );

        if ((existing.is_locked || examStarted || hasAttempt) && !overrideLocked) {
          throw createHttpError(
            'Assignment is locked because the examination has started or attempt exists. Use an audited admin override to reassign.',
            409,
          );
        }
        if (overrideLocked && !caller.isAdmin) {
          throw createHttpError('Only an authorized administrator may override a locked assignment.', 403);
        }
        if (overrideLocked && !reason) {
          throw createHttpError('A written audit reason is required to override a locked assignment.', 400);
        }

        const oldSetRow = await tx.get(
          'SELECT title FROM quiz_sets WHERE id = ?',
          existing.quiz_set_id,
        );
        const oldSetTitle = oldSetRow?.title || null;

        const updated = await tx.get(
          `UPDATE student_assignments
           SET quiz_set_id = ?, assigned_by = ?, assigned_at = ?, reassignment_reason = ?,
               is_locked = ?, updated_at = ?
           WHERE id = ?
           RETURNING *`,
          quizSetId,
          caller.user.id,
          ts,
          reason,
          examStarted ? 1 : existing.is_locked,
          ts,
          existing.id,
        );

        await writeAuditLog(tx, {
          actorUserId: caller.user.id,
          actorRole: caller.role,
          action: overrideLocked ? 'override_reassigned_paper' : 'reassigned_paper',
          targetTable: 'student_assignments',
          targetId: existing.id,
          oldValues: { quiz_set_title: oldSetTitle },
          newValues: {
            exam_schedule_id: scheduleId,
            roll_number: student.roll_number,
            student_name: student.full_name,
            quiz_set_title: quizSet.title,
          },
          reason: reason || 'Reassigned student paper',
        });

        return hydrateRow(updated);
      }

      const id = generateUuid();
      const inserted = await tx.get(
        `INSERT INTO student_assignments
         (id, exam_schedule_id, student_id, quiz_set_id, assigned_by, assigned_at, is_locked, reassignment_reason, max_attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         RETURNING *`,
        id,
        scheduleId,
        studentId,
        quizSetId,
        caller.user.id,
        ts,
        examStarted ? 1 : 0,
        reason,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'assigned_paper',
        targetTable: 'student_assignments',
        targetId: id,
        oldValues: null,
        newValues: {
          exam_schedule_id: scheduleId,
          roll_number: student.roll_number,
          student_name: student.full_name,
          quiz_set_title: quizSet.title,
        },
        reason: reason || 'Assigned student question paper',
      });

      return hydrateRow(inserted);
    });
  },

  admin_bulk_assign_papers: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    const assignments = Array.isArray(params.p_assignments) ? params.p_assignments : [];
    const overrideLocked = Boolean(params.p_override_locked);
    const reason = String(params.p_reason || '').trim() || null;

    if (assignments.length === 0) {
      throw createHttpError('Please select at least one student to assign.', 400);
    }

    return runInTransaction(db, async (tx) => {
      let count = 0;
      for (const item of assignments) {
        await EXAM_WORKFLOW_RPC_HANDLERS.admin_assign_student_paper(tx, caller, {
          p_exam_schedule_id: scheduleId,
          p_student_id: item.student_id,
          p_quiz_set_id: item.quiz_set_id,
          p_override_locked: overrideLocked,
          p_reason: reason,
        });
        count += 1;
      }
      return { assigned_count: count };
    });
  },

  admin_get_assignment_history: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const rows = hydrateRows(
      await db.all(
        `SELECT id, action, actor_role, old_values, new_values, reason, created_at
         FROM audit_logs
         WHERE target_table = 'student_assignments'
         ORDER BY created_at DESC
         LIMIT 100`,
      ),
    );

    return rows
      .filter((r) => !scheduleId || r.new_values?.exam_schedule_id === scheduleId)
      .map((r) => ({
        id: r.id,
        action: r.action,
        actor_role: r.actor_role,
        roll_number: r.new_values?.roll_number || '',
        student_name: r.new_values?.student_name || '',
        previous_set: r.old_values?.quiz_set_title || null,
        assigned_set: r.new_values?.quiz_set_title || '',
        reason: r.reason,
        created_at: r.created_at,
      }));
  },

  // --------------------------------------------------------------------------
  // Student Examinations, Server-Side Randomization, Autosave & Submission
  // --------------------------------------------------------------------------
  student_get_assigned_examinations: async (db, caller) => {
    if (!caller?.user?.id) {
      throw createHttpError('Unauthorized: authentication required.', 401);
    }
    if (!caller?.studentId || !caller?.isApprovedStudent) {
      return [];
    }
    const studentId = caller.studentId;
    return db.all(
      `SELECT
         sa.id AS assignment_id,
         es.id AS exam_schedule_id,
         es.title AS exam_title,
         es.description AS exam_description,
         qs.title AS quiz_set_title,
         es.exam_date,
         es.starts_at,
         es.ends_at,
         es.duration_minutes,
         es.total_questions,
         es.total_marks,
         sa.max_attempts,
         (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.assignment_id = sa.id) AS attempts_used,
         (SELECT qa2.id FROM quiz_attempts qa2 WHERE qa2.assignment_id = sa.id ORDER BY qa2.attempt_number DESC LIMIT 1) AS latest_attempt_id,
         (SELECT qa2.status FROM quiz_attempts qa2 WHERE qa2.assignment_id = sa.id ORDER BY qa2.attempt_number DESC LIMIT 1) AS latest_attempt_status,
         (SELECT qa2.submitted_at FROM quiz_attempts qa2 WHERE qa2.assignment_id = sa.id ORDER BY qa2.attempt_number DESC LIMIT 1) AS latest_submitted_at
       FROM student_assignments sa
       JOIN exam_schedules es ON es.id = sa.exam_schedule_id
       JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
       WHERE sa.student_id = ?
         AND es.is_available = 1
       ORDER BY es.exam_date ASC, es.starts_at ASC`,
      studentId,
    );
  },

  student_start_or_resume_exam: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const assignmentId = String(params.p_assignment_id || '').trim();

    return runInTransaction(db, async (tx) => {
      const assignment = await tx.get(
        'SELECT * FROM student_assignments WHERE id = ? AND student_id = ? LIMIT 1',
        assignmentId,
        studentId,
      );
      if (!assignment) {
        throw createHttpError('Examination assignment not found for your account.', 404);
      }

      const schedule = await tx.get(
        'SELECT * FROM exam_schedules WHERE id = ? LIMIT 1',
        assignment.exam_schedule_id,
      );
      if (!schedule || !schedule.is_available) {
        throw createHttpError('This examination is not currently available.', 400);
      }

      const quizSet = await tx.get(
        'SELECT * FROM quiz_sets WHERE id = ? LIMIT 1',
        assignment.quiz_set_id,
      );
      if (!quizSet || !quizSet.is_active) {
        throw createHttpError('Your assigned question paper is currently inactive.', 400);
      }

      const existing = await tx.get(
        `SELECT * FROM quiz_attempts
         WHERE assignment_id = ? AND status = 'in_progress'
         ORDER BY attempt_number DESC
         LIMIT 1`,
        assignment.id,
      );

      const nowMs = Date.now();
      if (existing) {
        if (nowMs <= Date.parse(existing.deadline_at)) {
          return buildSanitizedExamPayload(tx, existing.id);
        }
        const ts = nowIso();
        await tx.run(
          `UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ?
           WHERE id = ?`,
          ts,
          existing.id,
        );
        await evaluateAttemptInternal(tx, existing.id, null);
        return buildSanitizedExamPayload(tx, existing.id);
      }

      const attemptsUsedRow = await tx.get(
        'SELECT COUNT(*) AS c FROM quiz_attempts WHERE assignment_id = ?',
        assignment.id,
      );
      const attemptsUsed = Number(attemptsUsedRow?.c || 0);
      if (attemptsUsed >= assignment.max_attempts) {
        throw createHttpError(
          'You have already completed this examination. Re-attempt requires administrator authorization.',
          403,
        );
      }

      if (nowMs < Date.parse(schedule.starts_at)) {
        throw createHttpError(
          `This examination has not started yet. Start time: ${schedule.starts_at}.`,
          400,
        );
      }
      if (nowMs > Date.parse(schedule.ends_at)) {
        throw createHttpError('The examination window has closed.', 400);
      }

      const activeQuestionRows = await tx.all(
        'SELECT id FROM questions WHERE quiz_set_id = ? AND is_active = 1',
        assignment.quiz_set_id,
      );
      const activeQuestions = activeQuestionRows.map((q) => q.id);

      if (activeQuestions.length < schedule.total_questions) {
        throw createHttpError(
          `Assigned paper "${quizSet.title}" has ${activeQuestions.length} active questions, but ${schedule.total_questions} are required. Contact your administrator.`,
          400,
        );
      }

      const chosen = shuffleArrayCrypto(activeQuestions).slice(0, schedule.total_questions);
      const questionOrder = chosen.map((qId, idx) => ({
        position: idx + 1,
        question_id: qId,
        option_order: shuffleArrayCrypto(['A', 'B', 'C', 'D']),
      }));

      const startedAt = nowIso();
      const durationDeadlineMs = Date.parse(startedAt) + Number(schedule.duration_minutes) * 60000;
      const scheduleEndMs = Date.parse(schedule.ends_at);
      const deadlineAt = new Date(Math.min(durationDeadlineMs, scheduleEndMs)).toISOString();

      const attemptId = generateUuid();
      await tx.run(
        `INSERT INTO quiz_attempts
         (id, assignment_id, exam_schedule_id, student_id, quiz_set_id, attempt_number,
          status, question_order, started_at, deadline_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'in_progress', ?, ?, ?, ?, ?)`,
        attemptId,
        assignment.id,
        assignment.exam_schedule_id,
        studentId,
        assignment.quiz_set_id,
        attemptsUsed + 1,
        JSON.stringify(questionOrder),
        startedAt,
        deadlineAt,
        startedAt,
        startedAt,
      );

      await tx.run(
        'UPDATE student_assignments SET is_locked = 1, updated_at = ? WHERE id = ?',
        startedAt,
        assignment.id,
      );

      return buildSanitizedExamPayload(tx, attemptId);
    });
  },

  student_save_answer: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const questionId = String(params.p_question_id || '').trim();
    const selected = params.p_selected_option
      ? String(params.p_selected_option).trim().toUpperCase()
      : null;
    const marked = Boolean(params.p_is_marked_for_review);

    if (selected !== null && !['A', 'B', 'C', 'D'].includes(selected)) {
      throw createHttpError('Invalid answer option.', 400);
    }

    return runInTransaction(db, async (tx) => {
      const attempt = await tx.get(
        'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
        attemptId,
        studentId,
      );
      if (!attempt) {
        throw createHttpError('Examination attempt not found.', 404);
      }

      const ts = nowIso();
      if (attempt.status !== 'in_progress' || Date.now() > Date.parse(attempt.deadline_at)) {
        if (attempt.status === 'in_progress') {
          await tx.run(
            "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ? WHERE id = ?",
            ts,
            attempt.id,
          );
          await evaluateAttemptInternal(tx, attempt.id, null);
        }
        return { saved: false, locked: true, status: 'auto_submitted', server_now: ts };
      }

      const orderList = parseJsonSafe(attempt.question_order, []);
      if (!orderList.some((item) => item.question_id === questionId)) {
        throw createHttpError('Unauthorized question access outside assigned exam attempt.', 403);
      }

      await tx.run(
        `INSERT INTO student_answers
         (id, attempt_id, question_id, selected_option, is_marked_for_review, answered_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (attempt_id, question_id) DO UPDATE SET
           selected_option = excluded.selected_option,
           is_marked_for_review = excluded.is_marked_for_review,
           answered_at = excluded.answered_at,
           updated_at = excluded.updated_at`,
        generateUuid(),
        attempt.id,
        questionId,
        selected,
        marked ? 1 : 0,
        ts,
        ts,
        ts,
      );

      await tx.run(
        'UPDATE quiz_attempts SET last_saved_at = ?, updated_at = ? WHERE id = ?',
        ts,
        ts,
        attempt.id,
      );

      return { saved: true, locked: false, last_saved_at: ts, server_now: ts };
    });
  },

  student_sync_exam_answers: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const answers = Array.isArray(params.p_answers) ? params.p_answers : [];

    return runInTransaction(db, async (tx) => {
      const attempt = await tx.get(
        'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
        attemptId,
        studentId,
      );
      if (!attempt) {
        throw createHttpError('Examination attempt not found.', 404);
      }

      const ts = nowIso();
      if (attempt.status !== 'in_progress' || Date.now() > Date.parse(attempt.deadline_at)) {
        if (attempt.status === 'in_progress') {
          await tx.run(
            "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ? WHERE id = ?",
            ts,
            attempt.id,
          );
          await evaluateAttemptInternal(tx, attempt.id, null);
        }
        return {
          synced_count: 0,
          status: 'auto_submitted',
          deadline_at: attempt.deadline_at,
          server_now: ts,
          locked: true,
        };
      }

      const validQIds = new Set(parseJsonSafe(attempt.question_order, []).map((q) => q.question_id));
      const upsertSql = `INSERT INTO student_answers
         (id, attempt_id, question_id, selected_option, is_marked_for_review, answered_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (attempt_id, question_id) DO UPDATE SET
           selected_option = excluded.selected_option,
           is_marked_for_review = excluded.is_marked_for_review,
           answered_at = excluded.answered_at,
           updated_at = excluded.updated_at`;

      let synced = 0;
      for (const item of answers) {
        const qId = String(item?.question_id || '').trim();
        if (!validQIds.has(qId)) continue;
        const opt = item?.selected_option ? String(item.selected_option).trim().toUpperCase() : null;
        if (opt !== null && !['A', 'B', 'C', 'D'].includes(opt)) continue;
        await tx.run(
          upsertSql,
          generateUuid(),
          attempt.id,
          qId,
          opt,
          item?.is_marked_for_review ? 1 : 0,
          ts,
          ts,
          ts,
        );
        synced += 1;
      }

      await tx.run(
        'UPDATE quiz_attempts SET last_saved_at = ?, updated_at = ? WHERE id = ?',
        ts,
        ts,
        attempt.id,
      );

      return {
        synced_count: synced,
        status: 'in_progress',
        deadline_at: attempt.deadline_at,
        server_now: ts,
        locked: false,
      };
    });
  },

  student_check_exam_timer: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();

    return runInTransaction(db, async (tx) => {
      const attempt = await tx.get(
        'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
        attemptId,
        studentId,
      );
      if (!attempt) {
        throw createHttpError('Examination attempt not found.', 404);
      }

      const ts = nowIso();
      if (attempt.status === 'in_progress' && Date.now() > Date.parse(attempt.deadline_at)) {
        await tx.run(
          "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ? WHERE id = ?",
          ts,
          attempt.id,
        );
        await evaluateAttemptInternal(tx, attempt.id, null);
        return {
          attempt_id: attempt.id,
          status: 'auto_submitted',
          deadline_at: attempt.deadline_at,
          submitted_at: attempt.deadline_at,
          server_now: ts,
        };
      }

      return {
        attempt_id: attempt.id,
        status: attempt.status,
        deadline_at: attempt.deadline_at,
        submitted_at: attempt.submitted_at,
        server_now: ts,
      };
    });
  },

  student_submit_exam_attempt: async (db, caller, params = {}) => {
    const studentId = requireApprovedStudent(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const isAutoSubmit = Boolean(params.p_is_auto_submit);

    return runInTransaction(db, async (tx) => {
      const attempt = await tx.get(
        'SELECT * FROM quiz_attempts WHERE id = ? AND student_id = ? LIMIT 1',
        attemptId,
        studentId,
      );
      if (!attempt) {
        throw createHttpError('Examination attempt not found.', 404);
      }

      if (attempt.status !== 'in_progress') {
        return {
          attempt_id: attempt.id,
          status: attempt.status,
          submitted_at: attempt.submitted_at,
          already_submitted: true,
        };
      }

      const ts = nowIso();
      const deadlinePassed = Date.now() > Date.parse(attempt.deadline_at);
      const finalStatus = isAutoSubmit || deadlinePassed ? 'auto_submitted' : 'submitted';
      const finalSubmittedAt = deadlinePassed ? attempt.deadline_at : ts;

      await tx.run(
        'UPDATE quiz_attempts SET status = ?, submitted_at = ?, updated_at = ? WHERE id = ?',
        finalStatus,
        finalSubmittedAt,
        ts,
        attempt.id,
      );

      await tx.run(
        `UPDATE exam_security_sessions
         SET security_status = CASE WHEN is_terminated = 1 THEN 'terminated' ELSE 'completed_clean' END,
             updated_at = ?
         WHERE attempt_id = ? AND is_terminated = 0 AND security_status <> 'completed_clean'`,
        ts,
        attempt.id,
      );

      await evaluateAttemptInternal(tx, attempt.id, caller.user.id);

      return {
        attempt_id: attempt.id,
        status: finalStatus,
        submitted_at: finalSubmittedAt,
        already_submitted: false,
      };
    });
  },

  // --------------------------------------------------------------------------
  // Exam Monitoring, Attempt Overrides & Evaluation / Results
  // --------------------------------------------------------------------------
  admin_close_expired_attempts: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    return runInTransaction(db, async (tx) => closeExpiredAttemptsInternal(tx, scheduleId));
  },

  admin_get_exam_monitor: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    const schedule = await db.get('SELECT * FROM exam_schedules WHERE id = ? LIMIT 1', scheduleId);
    if (!schedule) {
      throw createHttpError('Examination schedule not found.', 404);
    }

    await runInTransaction(db, async (tx) => {
      await closeExpiredAttemptsInternal(tx, scheduleId);
    });

    const assignments = await db.all(
      `SELECT sa.id AS assignment_id, s.id AS student_id, s.roll_number, s.full_name,
              qs.title AS quiz_set_title, sa.max_attempts
       FROM student_assignments sa
       JOIN students s ON s.id = sa.student_id
       JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
       WHERE sa.exam_schedule_id = ?
       ORDER BY s.roll_number ASC`,
      scheduleId,
    );

    const out = [];
    for (const row of assignments) {
      const attemptStats = await db.get(
        'SELECT COUNT(*) AS attempts_used FROM quiz_attempts WHERE assignment_id = ?',
        row.assignment_id,
      );
      const latest =
        (await db.get(
          'SELECT * FROM quiz_attempts WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1',
          row.assignment_id,
        )) || null;
      const ansCountRow = latest
        ? await db.get(
            'SELECT COUNT(*) AS c FROM student_answers WHERE attempt_id = ? AND selected_option IS NOT NULL',
            latest.id,
          )
        : null;
      out.push({
        ...row,
        attempts_used: Number(attemptStats?.attempts_used || 0),
        latest_attempt_id: latest?.id || null,
        latest_attempt_number: latest?.attempt_number || null,
        attempt_status: latest?.status || 'not_started',
        started_at: latest?.started_at || null,
        deadline_at: latest?.deadline_at || null,
        last_saved_at: latest?.last_saved_at || null,
        submitted_at: latest?.submitted_at || null,
        answered_count: Number(ansCountRow?.c || 0),
        total_questions: schedule.total_questions,
      });
    }
    return out;
  },

  admin_authorize_extra_attempt: async (db, caller, params = {}) => {
    requireAdmin(caller);
    const assignmentId = String(params.p_assignment_id || '').trim();
    const reason = String(params.p_reason || '').trim();
    if (!reason) {
      throw createHttpError('An explicit audit reason is required to grant an extra attempt.', 400);
    }

    const existing = await db.get(
      'SELECT * FROM student_assignments WHERE id = ? LIMIT 1',
      assignmentId,
    );
    if (!existing) {
      throw createHttpError('Student assignment not found.', 404);
    }

    return runInTransaction(db, async (tx) => {
      const updated = await tx.get(
        'UPDATE student_assignments SET max_attempts = max_attempts + 1, updated_at = ? WHERE id = ? RETURNING *',
        nowIso(),
        assignmentId,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'authorize_extra_attempt',
        targetTable: 'student_assignments',
        targetId: assignmentId,
        oldValues: { max_attempts: existing.max_attempts },
        newValues: { max_attempts: updated.max_attempts },
        reason,
      });
      return hydrateRow(updated);
    });
  },

  admin_evaluate_submitted_attempts: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;

    return runInTransaction(db, async (tx) => {
      await closeExpiredAttemptsInternal(tx, scheduleId);
      const pending = scheduleId
        ? await tx.all(
            `SELECT qa.id FROM quiz_attempts qa
             LEFT JOIN exam_results er ON er.attempt_id = qa.id
             WHERE qa.exam_schedule_id = ?
               AND qa.status IN ('submitted', 'auto_submitted')
               AND er.id IS NULL`,
            scheduleId,
          )
        : await tx.all(
            `SELECT qa.id FROM quiz_attempts qa
             LEFT JOIN exam_results er ON er.attempt_id = qa.id
             WHERE qa.status IN ('submitted', 'auto_submitted')
               AND er.id IS NULL`,
          );

      for (const att of pending) {
        await evaluateAttemptInternal(tx, att.id, caller.user.id);
      }
      return { evaluated_count: pending.length };
    });
  },

  admin_get_exam_results: async (db, caller, params = {}) => {
    requireStaff(caller);
    const scheduleId = String(params.p_exam_schedule_id || '').trim();
    await EXAM_WORKFLOW_RPC_HANDLERS.admin_evaluate_submitted_attempts(db, caller, {
      p_exam_schedule_id: scheduleId,
    });

    const rows = await db.all(
      `SELECT sa.id AS assignment_id, s.id AS student_id, s.roll_number, s.full_name, s.email, qs.title AS quiz_set_title
       FROM student_assignments sa
       JOIN students s ON s.id = sa.student_id
       JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
       WHERE sa.exam_schedule_id = ?
       ORDER BY s.roll_number ASC`,
      scheduleId,
    );

    const out = [];
    for (const r of rows) {
      const att =
        (await db.get(
          'SELECT * FROM quiz_attempts WHERE assignment_id = ? ORDER BY attempt_number DESC LIMIT 1',
          r.assignment_id,
        )) || null;
      const er = att
        ? await db.get('SELECT * FROM exam_results WHERE attempt_id = ? LIMIT 1', att.id)
        : null;
      const verifiedEmail = er?.verified_by
        ? (await db.get('SELECT email FROM app_users WHERE id = ? LIMIT 1', er.verified_by))?.email || null
        : null;
      const publishedEmail = er?.published_by
        ? (await db.get('SELECT email FROM app_users WHERE id = ? LIMIT 1', er.published_by))?.email || null
        : null;

      out.push({
        assignment_id: r.assignment_id,
        student_id: r.student_id,
        roll_number: r.roll_number,
        full_name: r.full_name,
        email: r.email,
        quiz_set_title: r.quiz_set_title,
        attempt_id: att?.id || null,
        attempt_number: att?.attempt_number || null,
        attempt_status: att?.status || 'not_started',
        exam_result_id: er?.id || null,
        total_questions: er?.total_questions || null,
        correct_count: er?.correct_count ?? null,
        incorrect_count: er?.incorrect_count ?? null,
        unanswered_count: er?.unanswered_count ?? null,
        marks_obtained: er?.marks_obtained ?? null,
        total_marks: er?.total_marks ?? null,
        percentage: er?.percentage ?? null,
        result_status: er
          ? er.result_status
          : att && ['submitted', 'auto_submitted'].includes(att.status)
            ? 'submitted'
            : 'not_submitted',
        submitted_at: er?.submitted_at || att?.submitted_at || null,
        evaluated_at: er?.evaluated_at || null,
        verified_at: er?.verified_at || null,
        verified_by_email: verifiedEmail,
        published_at: er?.published_at || null,
        published_by_email: publishedEmail,
        correction_notes: er?.correction_notes || null,
      });
    }
    return out;
  },

  admin_inspect_attempt_answers: async (db, caller, params = {}) => {
    requireStaff(caller);
    const attemptId = String(params.p_attempt_id || '').trim();
    const attempt = await db.get('SELECT * FROM quiz_attempts WHERE id = ? LIMIT 1', attemptId);
    if (!attempt) {
      throw createHttpError('Attempt not found.', 404);
    }
    const orderList = parseJsonSafe(attempt.question_order, []).sort(
      (a, b) => Number(a.position) - Number(b.position),
    );

    const out = [];
    for (const item of orderList) {
      const q = await db.get('SELECT * FROM questions WHERE id = ? LIMIT 1', item.question_id);
      if (!q) continue;
      const ans = await db.get(
        'SELECT selected_option, is_marked_for_review FROM student_answers WHERE attempt_id = ? AND question_id = ? LIMIT 1',
        attemptId,
        q.id,
      );
      const sel = ans?.selected_option || null;
      out.push({
        question_position: Number(item.position),
        question_id: q.id,
        question_text: q.question_text,
        option_a: q.option_a,
        option_b: q.option_b,
        option_c: q.option_c,
        option_d: q.option_d,
        correct_option: q.correct_option,
        selected_option: sel,
        is_correct: Boolean(sel && sel === q.correct_option),
        is_marked_for_review: Boolean(ans?.is_marked_for_review),
        explanation: q.explanation,
      });
    }
    return out;
  },

  admin_update_result_publication: async (db, caller, params = {}) => {
    requireStaff(caller);
    const resultIds = Array.isArray(params.p_result_ids) ? params.p_result_ids : [];
    const action = String(params.p_action || '').trim().toLowerCase();
    const notes = String(params.p_notes || '').trim() || null;

    if (!['approve', 'publish', 'unpublish'].includes(action)) {
      throw createHttpError('Invalid publication action. Use approve, publish, or unpublish.', 400);
    }
    if (resultIds.length === 0) {
      throw createHttpError('Select at least one result.', 400);
    }

    const newStatus =
      action === 'approve' ? 'approved' : action === 'publish' ? 'published' : 'approved';
    const pubAction =
      action === 'approve' ? 'approved' : action === 'publish' ? 'published' : 'unpublished';

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      let updatedCount = 0;

      for (const resId of resultIds) {
        const existing = await tx.get('SELECT * FROM exam_results WHERE id = ? LIMIT 1', resId);
        if (!existing) continue;

        const verifiedBy =
          action === 'approve' || action === 'publish'
            ? existing.verified_by || caller.user.id
            : existing.verified_by;
        const verifiedAt =
          action === 'approve' || action === 'publish' ? existing.verified_at || ts : existing.verified_at;
        const publishedBy =
          action === 'publish' ? caller.user.id : action === 'unpublish' ? null : existing.published_by;
        const publishedAt =
          action === 'publish' ? ts : action === 'unpublish' ? null : existing.published_at;

        await tx.run(
          `UPDATE exam_results
           SET result_status = ?, verified_by = ?, verified_at = ?, published_by = ?, published_at = ?, updated_at = ?
           WHERE id = ?`,
          newStatus,
          verifiedBy,
          verifiedAt,
          publishedBy,
          publishedAt,
          ts,
          resId,
        );

        await tx.run(
          `INSERT INTO result_publications
           (id, exam_result_id, exam_schedule_id, action, previous_status, new_status, previous_marks, new_marks, notes, acted_by, acted_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          generateUuid(),
          existing.id,
          existing.exam_schedule_id,
          pubAction,
          existing.result_status,
          newStatus,
          existing.marks_obtained,
          existing.marks_obtained,
          notes || `Result ${newStatus}`,
          caller.user.id,
          ts,
          ts,
        );

        await writeAuditLog(tx, {
          actorUserId: caller.user.id,
          actorRole: caller.role,
          action: `result_${newStatus}`,
          targetTable: 'exam_results',
          targetId: existing.id,
          oldValues: { result_status: existing.result_status },
          newValues: { result_status: newStatus },
          reason: notes || `Result status changed to ${newStatus}`,
        });

        updatedCount += 1;
      }

      return { updated_count: updatedCount, new_status: newStatus };
    });
  },

  admin_correct_exam_result: async (db, caller, params = {}) => {
    requireStaff(caller);
    const resultId = String(params.p_exam_result_id || '').trim();
    const newMarks = Number(params.p_new_marks);
    const reason = String(params.p_reason || '').trim();

    if (!reason) {
      throw createHttpError('A written correction reason is required for mark modifications.', 400);
    }

    const existing = await db.get('SELECT * FROM exam_results WHERE id = ? LIMIT 1', resultId);
    if (!existing) {
      throw createHttpError('Exam result not found.', 404);
    }
    if (!Number.isFinite(newMarks) || newMarks < 0 || newMarks > Number(existing.total_marks)) {
      throw createHttpError(
        `Corrected marks must be between 0 and ${existing.total_marks}.`,
        400,
      );
    }

    return runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const newPct = roundTo((newMarks / Math.max(1, Number(existing.total_marks))) * 100, 2);

      const updated = await tx.get(
        `UPDATE exam_results
         SET marks_obtained = ?, percentage = ?, correction_notes = ?, verified_by = ?, verified_at = ?, updated_at = ?
         WHERE id = ?
         RETURNING *`,
        newMarks,
        newPct,
        reason,
        caller.user.id,
        existing.verified_at || ts,
        ts,
        resultId,
      );

      await tx.run(
        `INSERT INTO result_publications
         (id, exam_result_id, exam_schedule_id, action, previous_status, new_status, previous_marks, new_marks, notes, acted_by, acted_at, created_at)
         VALUES (?, ?, ?, 'corrected', ?, ?, ?, ?, ?, ?, ?, ?)`,
        generateUuid(),
        existing.id,
        existing.exam_schedule_id,
        existing.result_status,
        existing.result_status,
        existing.marks_obtained,
        newMarks,
        reason,
        caller.user.id,
        ts,
        ts,
      );

      await writeAuditLog(tx, {
        actorUserId: caller.user.id,
        actorRole: caller.role,
        action: 'result_corrected',
        targetTable: 'exam_results',
        targetId: existing.id,
        oldValues: { marks_obtained: existing.marks_obtained, percentage: existing.percentage },
        newValues: { marks_obtained: newMarks, percentage: newPct },
        reason,
      });

      return hydrateRow(updated);
    });
  },

  student_get_published_results: async (db, caller) => {
    if (!caller?.user?.id) {
      throw createHttpError('Unauthorized: authentication required.', 401);
    }
    if (!caller?.studentId) return [];
    return db.all(
      `SELECT
         er.id AS exam_result_id, er.attempt_id, er.exam_schedule_id,
         es.title AS exam_title, es.exam_date, qs.title AS quiz_set_title,
         er.total_questions, er.correct_count, er.incorrect_count, er.unanswered_count,
         er.marks_obtained, er.total_marks, er.percentage,
         er.submitted_at, er.published_at, er.correction_notes
       FROM exam_results er
       JOIN exam_schedules es ON es.id = er.exam_schedule_id
       JOIN quiz_sets qs ON qs.id = er.quiz_set_id
       WHERE er.student_id = ? AND er.result_status = 'published'
       ORDER BY er.published_at DESC, er.submitted_at DESC`,
      caller.studentId,
    );
  },

  student_get_published_result_detail: async (db, caller, params = {}) => {
    if (!caller?.studentId) {
      throw createHttpError('Unauthorized.', 401);
    }
    const resultId = String(params.p_exam_result_id || '').trim();
    const res = await db.get(
      "SELECT * FROM exam_results WHERE id = ? AND student_id = ? AND result_status = 'published' LIMIT 1",
      resultId,
      caller.studentId,
    );
    if (!res) {
      throw createHttpError('Result is not published yet or does not belong to your account.', 403);
    }

    const attempt = await db.get('SELECT * FROM quiz_attempts WHERE id = ? LIMIT 1', res.attempt_id);
    const orderList = parseJsonSafe(attempt?.question_order, []).sort(
      (a, b) => Number(a.position) - Number(b.position),
    );

    const out = [];
    for (const item of orderList) {
      const q = await db.get('SELECT * FROM questions WHERE id = ? LIMIT 1', item.question_id);
      if (!q) continue;
      const ans = await db.get(
        'SELECT selected_option FROM student_answers WHERE attempt_id = ? AND question_id = ? LIMIT 1',
        attempt.id,
        q.id,
      );
      const sel = ans?.selected_option || null;
      out.push({
        question_position: Number(item.position),
        question_text: q.question_text,
        option_a: q.option_a,
        option_b: q.option_b,
        option_c: q.option_c,
        option_d: q.option_d,
        correct_option: q.correct_option,
        selected_option: sel,
        is_correct: Boolean(sel && sel === q.correct_option),
        explanation: q.explanation,
      });
    }
    return out;
  },

  student_get_quiz_history: async (db, caller) => {
    if (!caller?.user?.id) {
      throw createHttpError('Unauthorized: authentication required.', 401);
    }
    if (!caller?.studentId || !caller?.isApprovedStudent) {
      return [];
    }
    const studentId = caller.studentId;
    await runInTransaction(db, async (tx) => {
      const ts = nowIso();
      const expired = await tx.all(
        "SELECT id FROM quiz_attempts WHERE student_id = ? AND status = 'in_progress' AND deadline_at < ?",
        studentId,
        ts,
      );
      for (const a of expired) {
        await tx.run(
          "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = deadline_at, updated_at = ? WHERE id = ?",
          ts,
          a.id,
        );
        await evaluateAttemptInternal(tx, a.id, null);
      }
    });

    const rows = hydrateRows(
      await db.all(
        `SELECT
           sa.id AS assignment_id, es.id AS exam_schedule_id, es.title AS exam_title,
           es.exam_date, es.starts_at, es.ends_at, es.duration_minutes, es.is_available,
           es.total_marks AS sched_total_marks,
           qs.title AS quiz_set_title,
           qa.id AS attempt_id, qa.attempt_number, qa.status AS qa_status,
           qa.started_at, qa.submitted_at,
           er.result_status, er.marks_obtained, er.total_marks, er.percentage, er.published_at
         FROM student_assignments sa
         JOIN exam_schedules es ON es.id = sa.exam_schedule_id
         JOIN quiz_sets qs ON qs.id = sa.quiz_set_id
         LEFT JOIN quiz_attempts qa ON qa.assignment_id = sa.id
         LEFT JOIN exam_results er ON er.attempt_id = qa.id
         WHERE sa.student_id = ?
         ORDER BY es.exam_date DESC, es.starts_at DESC, COALESCE(qa.attempt_number, 0) DESC`,
        studentId,
      ),
    );

    return rows.map((r) => {
      const isPublished = r.result_status === 'published';
      const studentState = isPublished
        ? 'published'
        : r.qa_status && ['submitted', 'auto_submitted'].includes(r.qa_status)
          ? 'pending_result'
          : r.qa_status === 'in_progress'
            ? 'in_progress'
            : 'not_started';
      return {
        history_key: `${r.assignment_id}:${r.attempt_id || 'none'}`,
        assignment_id: r.assignment_id,
        exam_schedule_id: r.exam_schedule_id,
        exam_title: r.exam_title,
        exam_date: r.exam_date,
        starts_at: r.starts_at,
        ends_at: r.ends_at,
        duration_minutes: r.duration_minutes,
        is_available: Boolean(r.is_available),
        quiz_set_title: r.quiz_set_title,
        attempt_id: r.attempt_id,
        attempt_number: r.attempt_number,
        attempt_status: r.qa_status || 'not_started',
        started_at: r.started_at,
        submitted_at: r.submitted_at,
        student_result_state: studentState,
        marks_obtained: isPublished ? r.marks_obtained : null,
        total_marks: isPublished ? r.total_marks : r.sched_total_marks,
        percentage: isPublished ? r.percentage : null,
        published_at: isPublished ? r.published_at : null,
      };
    });
  },

  // --------------------------------------------------------------------------
  // Leaderboard & Performance Analytics
  // --------------------------------------------------------------------------
  get_analytics_exam_schedules: async (db, caller) => {
    if (!caller?.isStaff && !caller?.isApprovedStudent) {
      throw createHttpError('Unauthorized: approved student or staff access required.', 403);
    }

    const schedules = await db.all(
      'SELECT id, title, exam_date, created_at FROM exam_schedules ORDER BY exam_date DESC, created_at DESC',
    );

    const out = [];
    for (const es of schedules) {
      const pubRow = await db.get(
        "SELECT COUNT(*) AS c FROM exam_results WHERE exam_schedule_id = ? AND result_status = 'published'",
        es.id,
      );
      const pubCount = Number(pubRow?.c || 0);
      const evalCount = caller.isStaff
        ? Number((await db.get('SELECT COUNT(*) AS c FROM exam_results WHERE exam_schedule_id = ?', es.id))?.c || 0)
        : pubCount;
      const hasAssigned = caller.studentId
        ? Boolean(
            await db.get(
              'SELECT 1 FROM student_assignments WHERE exam_schedule_id = ? AND student_id = ? LIMIT 1',
              es.id,
              caller.studentId,
            ),
          )
        : false;

      if (!caller.isStaff && pubCount === 0 && !hasAssigned) {
        continue;
      }
      out.push({
        id: es.id,
        title: es.title,
        exam_date: es.exam_date,
        published_count: pubCount,
        evaluated_count: evalCount,
      });
    }
    return out;
  },

  get_exam_leaderboard: async (db, caller, params = {}) => {
    if (!caller?.isStaff && !caller?.isApprovedStudent) {
      throw createHttpError('Unauthorized: approved student or staff access required.', 403);
    }
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const setFilter = String(params.p_quiz_set_code || 'ALL').trim().toUpperCase();

    const clauses = ["er.result_status = 'published'"];
    const qParams = [];
    if (scheduleId) {
      clauses.push('er.exam_schedule_id = ?');
      qParams.push(scheduleId);
    }
    if (setFilter && setFilter !== 'ALL') {
      clauses.push('UPPER(qs.code) = ?');
      qParams.push(setFilter);
    }

    const rows = await db.all(
      `SELECT er.id AS exam_result_id, er.student_id, s.roll_number, s.full_name AS student_name,
              er.exam_schedule_id, es.title AS exam_title, qs.code AS quiz_set_code, qs.title AS quiz_set_title,
              er.marks_obtained, er.total_marks, er.percentage, er.submitted_at
       FROM exam_results er
       JOIN students s ON s.id = er.student_id
       JOIN exam_schedules es ON es.id = er.exam_schedule_id
       JOIN quiz_sets qs ON qs.id = er.quiz_set_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY er.marks_obtained DESC, er.percentage DESC, er.submitted_at ASC`,
      ...qParams,
    );

    let currentRank = 0;
    let prevScoreKey = null;
    return rows.map((row) => {
      const scoreKey = `${row.marks_obtained}:${row.percentage}`;
      if (scoreKey !== prevScoreKey) {
        currentRank += 1;
        prevScoreKey = scoreKey;
      }
      return {
        ...row,
        rank_position: currentRank,
        is_current_student: Boolean(caller.studentId && row.student_id === caller.studentId),
      };
    });
  },

  get_performance_analytics: async (db, caller, params = {}) => {
    if (!caller?.isStaff && !caller?.isApprovedStudent) {
      throw createHttpError('Unauthorized: approved student or staff access required.', 403);
    }
    const scheduleId = String(params.p_exam_schedule_id || '').trim() || null;
    const allowUnpublished = Boolean(caller.isStaff && params.p_include_unpublished);

    const clauses = [];
    const qParams = [];
    if (scheduleId) {
      clauses.push('er.exam_schedule_id = ?');
      qParams.push(scheduleId);
    }
    if (!allowUnpublished) {
      clauses.push("er.result_status = 'published'");
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const scoped = await db.all(
      `SELECT er.*, qs.code AS set_code, qs.title AS set_title,
              es.title AS exam_title, es.exam_date, s.roll_number, s.full_name
       FROM exam_results er
       JOIN quiz_sets qs ON qs.id = er.quiz_set_id
       JOIN exam_schedules es ON es.id = er.exam_schedule_id
       JOIN students s ON s.id = er.student_id
       ${whereSql}
       ORDER BY es.exam_date ASC, er.submitted_at ASC`,
      ...qParams,
    );

    const totalResults = scoped.length;
    const sum = (fn) => scoped.reduce((acc, r) => acc + Number(fn(r) || 0), 0);
    const totalQuestionsAll = sum((r) => r.total_questions);
    const sumCorrect = sum((r) => r.correct_count);
    const sumIncorrect = sum((r) => r.incorrect_count);
    const sumUnanswered = sum((r) => r.unanswered_count);

    const summary = {
      total_results: totalResults,
      average_marks: totalResults ? roundTo(sum((r) => r.marks_obtained) / totalResults, 2) : 0,
      average_percentage: totalResults ? roundTo(sum((r) => r.percentage) / totalResults, 2) : 0,
      highest_marks: totalResults ? Math.max(...scoped.map((r) => Number(r.marks_obtained))) : 0,
      highest_percentage: totalResults ? Math.max(...scoped.map((r) => Number(r.percentage))) : 0,
      lowest_marks: totalResults ? Math.min(...scoped.map((r) => Number(r.marks_obtained))) : 0,
      lowest_percentage: totalResults ? Math.min(...scoped.map((r) => Number(r.percentage))) : 0,
      correct_count: sumCorrect,
      incorrect_count: sumIncorrect,
      unanswered_count: sumUnanswered,
      correct_percentage: totalQuestionsAll ? roundTo((sumCorrect / totalQuestionsAll) * 100, 1) : 0,
      incorrect_percentage: totalQuestionsAll ? roundTo((sumIncorrect / totalQuestionsAll) * 100, 1) : 0,
      unanswered_percentage: totalQuestionsAll ? roundTo((sumUnanswered / totalQuestionsAll) * 100, 1) : 0,
    };

    const setGroups = new Map();
    for (const r of scoped) {
      if (!setGroups.has(r.set_code)) {
        setGroups.set(r.set_code, { code: r.set_code, title: r.set_title, rows: [] });
      }
      setGroups.get(r.set_code).rows.push(r);
    }
    const setWise = [...setGroups.values()]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((g) => {
        const n = g.rows.length;
        const totQ = g.rows.reduce((a, r) => a + Number(r.total_questions || 0), 0);
        const cor = g.rows.reduce((a, r) => a + Number(r.correct_count || 0), 0);
        const inc = g.rows.reduce((a, r) => a + Number(r.incorrect_count || 0), 0);
        return {
          code: g.code,
          title: g.title,
          submissions: n,
          average_marks: roundTo(g.rows.reduce((a, r) => a + Number(r.marks_obtained), 0) / n, 2),
          highest_marks: Math.max(...g.rows.map((r) => Number(r.marks_obtained))),
          lowest_marks: Math.min(...g.rows.map((r) => Number(r.marks_obtained))),
          average_percentage: roundTo(g.rows.reduce((a, r) => a + Number(r.percentage), 0) / n, 2),
          correct_percentage: totQ ? roundTo((cor / totQ) * 100, 1) : 0,
          incorrect_percentage: totQ ? roundTo((inc / totQ) * 100, 1) : 0,
        };
      });

    const brackets = [
      { bracket: '<40%', count: (r) => r.percentage < 40 },
      { bracket: '40-59%', count: (r) => r.percentage >= 40 && r.percentage < 60 },
      { bracket: '60-79%', count: (r) => r.percentage >= 60 && r.percentage < 80 },
      { bracket: '80-100%', count: (r) => r.percentage >= 80 },
    ].map((b) => ({
      bracket: b.bracket,
      students: scoped.filter(b.count).length,
    }));

    const examGroups = new Map();
    for (const r of scoped) {
      if (!examGroups.has(r.exam_schedule_id)) {
        examGroups.set(r.exam_schedule_id, {
          exam_schedule_id: r.exam_schedule_id,
          exam_title: r.exam_title,
          exam_date: r.exam_date,
          pcts: [],
        });
      }
      examGroups.get(r.exam_schedule_id).pcts.push(Number(r.percentage));
    }
    const examTrend = [...examGroups.values()]
      .sort((a, b) => a.exam_date.localeCompare(b.exam_date))
      .map((g) => ({
        exam_schedule_id: g.exam_schedule_id,
        exam_title: g.exam_title,
        exam_date: g.exam_date,
        average_percentage: roundTo(g.pcts.reduce((a, b) => a + b, 0) / g.pcts.length, 2),
      }));

    let individualSummary = null;
    let individualHistory = [];
    if (caller.studentId) {
      const myPub = scoped.filter(
        (r) => r.student_id === caller.studentId && r.result_status === 'published',
      );
      const myTotQ = myPub.reduce((a, r) => a + Number(r.total_questions || 0), 0);
      const myCor = myPub.reduce((a, r) => a + Number(r.correct_count || 0), 0);
      const myInc = myPub.reduce((a, r) => a + Number(r.incorrect_count || 0), 0);
      const myUna = myPub.reduce((a, r) => a + Number(r.unanswered_count || 0), 0);
      individualSummary = {
        total_exams: myPub.length,
        total_questions: myTotQ,
        average_marks: myPub.length
          ? roundTo(myPub.reduce((a, r) => a + Number(r.marks_obtained), 0) / myPub.length, 2)
          : 0,
        average_percentage: myPub.length
          ? roundTo(myPub.reduce((a, r) => a + Number(r.percentage), 0) / myPub.length, 2)
          : 0,
        highest_marks: myPub.length ? Math.max(...myPub.map((r) => Number(r.marks_obtained))) : 0,
        lowest_marks: myPub.length ? Math.min(...myPub.map((r) => Number(r.marks_obtained))) : 0,
        correct_count: myCor,
        incorrect_count: myInc,
        unanswered_count: myUna,
        correct_percentage: myTotQ ? roundTo((myCor / myTotQ) * 100, 1) : 0,
        incorrect_percentage: myTotQ ? roundTo((myInc / myTotQ) * 100, 1) : 0,
      };
      individualHistory = myPub.map((r) => {
        const classRows = scoped.filter(
          (x) => x.exam_schedule_id === r.exam_schedule_id && x.result_status === 'published',
        );
        const classAvg = classRows.length
          ? roundTo(classRows.reduce((a, x) => a + Number(x.percentage), 0) / classRows.length, 2)
          : r.percentage;
        return {
          exam_result_id: r.id,
          exam_title: r.exam_title,
          exam_date: r.exam_date,
          quiz_set_title: r.set_title,
          marks_obtained: r.marks_obtained,
          total_marks: r.total_marks,
          percentage: r.percentage,
          class_average_percentage: classAvg,
          correct_count: r.correct_count,
          incorrect_count: r.incorrect_count,
          unanswered_count: r.unanswered_count,
          submitted_at: r.submitted_at,
        };
      });
    }

    let studentPerformances = [];
    if (caller.isStaff) {
      const stuMap = new Map();
      for (const r of scoped) {
        if (!stuMap.has(r.student_id)) {
          stuMap.set(r.student_id, {
            student_id: r.student_id,
            roll_number: r.roll_number,
            full_name: r.full_name,
            rows: [],
          });
        }
        stuMap.get(r.student_id).rows.push(r);
      }
      studentPerformances = [...stuMap.values()]
        .map((st) => {
          const n = st.rows.length;
          const totQ = st.rows.reduce((a, r) => a + Number(r.total_questions || 0), 0);
          const cor = st.rows.reduce((a, r) => a + Number(r.correct_count || 0), 0);
          return {
            student_id: st.student_id,
            roll_number: st.roll_number,
            full_name: st.full_name,
            exams_count: n,
            average_marks: roundTo(st.rows.reduce((a, r) => a + Number(r.marks_obtained), 0) / n, 2),
            highest_marks: Math.max(...st.rows.map((r) => Number(r.marks_obtained))),
            lowest_marks: Math.min(...st.rows.map((r) => Number(r.marks_obtained))),
            average_percentage: roundTo(st.rows.reduce((a, r) => a + Number(r.percentage), 0) / n, 2),
            correct_percentage: totQ ? roundTo((cor / totQ) * 100, 1) : 0,
          };
        })
        .sort(
          (a, b) =>
            b.average_percentage - a.average_percentage ||
            a.roll_number.localeCompare(b.roll_number),
        );
    }

    return {
      summary,
      set_wise: setWise,
      score_distribution: brackets,
      exam_trend: examTrend,
      individual_summary: individualSummary,
      individual_history: individualHistory,
      student_performances: studentPerformances,
    };
  },
};
