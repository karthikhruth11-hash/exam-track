/**
 * Validates that a loaded examination payload is structurally sound,
 * has unique questions, valid shuffled options, and NEVER leaks answer keys.
 */
export function validateSanitizedExamPayload(payload) {
  const questions = Array.isArray(payload?.questions) ? payload.questions : [];
  if (questions.length === 0) {
    return { valid: true, questionIds: new Set(), leaksDetected: false };
  }

  const seenIds = new Set();
  let leaksDetected = false;

  for (const q of questions) {
    if (!q?.question_id || seenIds.has(q.question_id)) {
      return {
        valid: false,
        reason: 'Duplicate or missing question identifier detected.',
        questionIds: seenIds,
        leaksDetected,
      };
    }
    seenIds.add(q.question_id);

    if (
      q.correct_option !== undefined ||
      q.answer_key !== undefined ||
      q.explanation !== undefined
    ) {
      leaksDetected = true;
    }

    if (!Array.isArray(q.options) || q.options.length !== 4) {
      return {
        valid: false,
        reason: 'Malformed question options detected.',
        questionIds: seenIds,
        leaksDetected,
      };
    }
  }

  return {
    valid: !leaksDetected,
    reason: leaksDetected ? 'Answer key leak protection triggered.' : '',
    questionIds: seenIds,
    leaksDetected,
  };
}

/**
 * Verifies locally and (when supplied) via backend RPC callback that a question mutation targets
 * an authorized question within the candidate's active server-randomized attempt.
 */
export async function verifyAuthorizedQuestionAccess({
  attemptId,
  questionId,
  authorizedQuestionIds,
  verifyOnServer,
}) {
  if (!questionId) {
    return { valid: false, reason: 'Missing question identifier.' };
  }

  if (authorizedQuestionIds instanceof Set && authorizedQuestionIds.size > 0) {
    if (authorizedQuestionIds.has(questionId)) {
      return { valid: true };
    }

    if (typeof verifyOnServer === 'function' && attemptId) {
      try {
        const res = await verifyOnServer({ attemptId, questionId });
        if (res && res.valid === false) {
          return res;
        }
      } catch (err) {
        return { valid: false, reason: err.message || 'Unauthorized question access detected.' };
      }
    }

    return { valid: false, reason: 'Question does not belong to your assigned attempt.' };
  }

  return { valid: true };
}

export const QuestionIntegrityService = {
  validatePayload: validateSanitizedExamPayload,
  verifyQuestionAccess: verifyAuthorizedQuestionAccess,
};
