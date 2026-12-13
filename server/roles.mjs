import { HttpError } from './http.mjs';

export const roleOf = (role) => ['admin', 'moderator'].includes(role) ? role : 'user';
export const isStaff = (user) => ['admin', 'moderator'].includes(user?.role);
export const isSenior = (user) => user?.role === 'admin';
// Lv2+ is a moderator who may also decide waiting questions. The level number stays 2, so
// everything else that reads levels treats it as an ordinary moderator.
export const isQuestionReviewer = (user) => user?.role === 'moderator' && user.question_review === 1;
export const canReviewQuestions = (user) => isSenior(user) || isQuestionReviewer(user);
export const levelLabel = (user) => `Lv${levelOf(user)}${isQuestionReviewer(user) ? '+' : ''}`;
// The separately provisioned dots administrator may work without a mailbox.
export const canSkipEmail = (user) => isSenior(user) && user.name_key === 'dots';
export const levelOf = (user) => !user ? null : isSenior(user) ? 3 : isStaff(user) ? 2 : user.member_level === 1 ? 1 : 0;
export const capabilitiesOf = (user) => ({ canSubmitQuestion: levelOf(user) >= 1, canSubmitWork: levelOf(user) >= 1,
  canTakeQualificationExam: levelOf(user) === 0, canReviewQuestions: canReviewQuestions(user) });
export function requireContributor(user) {
  if (levelOf(user) < 1) {
    const error = new HttpError(403, '通过资格考试成为认证成员后即可投稿', 'level_required');
    error.details = { requiredLevel: 1, currentLevel: levelOf(user) };
    throw error;
  }
  return user;
}

export function authorOf({ role, name = null, avatar = null, id = null }) {
  return { ...(id ? { id } : {}), role: roleOf(role), name, avatar };
}
