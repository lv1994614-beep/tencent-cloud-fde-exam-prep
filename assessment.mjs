import { assemble, domains, familyOf, nearDuplicate, normalize, seededChooser } from './exam.mjs';
import { chapterAliases } from './tools/chapter-aliases.mjs';

export const answerModes = ['reference', 'strict'];
export const assessmentSources = ['external', 'mixed'];
export const isAssessment = session => session.mode === 'exam' && assessmentSources.includes(session.sourcePool);
export const sameAssessment = (a, b) => (a.sourcePool ?? 'native') === (b.sourcePool ?? 'native') &&
  (a.answerMode ?? 'strict') === (b.answerMode ?? 'strict');

const aliases = new Map(chapterAliases.flatMap(group => group.map(point => [point, group[0]])));
// Distinct judgments confirmed in the archived version, with their own decisions and distractors.
const distinctions = new Map([
  [21, ['7:K06', '7:K06:选择 Land 场景']],
  [34, ['7:K04', '7:K11']],
  [50, ['7:K04', '7:K04:是否必须达到 L4']]
]);

function pointGroup(question) {
  const source = question.provenance;
  const split = source?.commit === '36046946231c1859112dd4593ffc2c73af41ef3c' && source.file === 'data/m6.json' ?
    distinctions.get(source.itemIndex) : null;
  if (split && split[0] === question.pointId) return split[1];
  return aliases.get(question.pointId) ?? question.pointId;
}

export function groupAssessment(questions) {
  const parents = new Map(questions.map(question => [question.id, question.id]));
  const first = new Map();
  function root(id) {
    const parent = parents.get(id);
    if (parent === id) return id;
    const result = root(parent);
    parents.set(id, result);
    return result;
  }
  function connect(a, b) {
    if (!parents.has(b)) return;
    const left = root(a), right = root(b);
    if (left !== right) parents.set(left < right ? right : left, left < right ? left : right);
  }
  for (const question of questions) {
    const keys = ['family:' + familyOf(question), 'stem:' + normalize(question.stem)];
    if (question.pointId) keys.push('point:' + pointGroup(question));
    if (question.examFamily) keys.push('audit:' + question.examFamily);
    for (const key of keys) {
      if (first.has(key)) connect(question.id, first.get(key));
      else first.set(key, question.id);
    }
    for (const near of question.assessmentConflicts ?? []) connect(question.id, near);
  }
  for (const [index, left] of questions.entries()) {
    for (const right of questions.slice(index + 1)) {
      if (root(left.id) !== root(right.id) && (left.sourceType || right.sourceType) && nearDuplicate(left.stem, right.stem)) {
        connect(left.id, right.id);
      }
    }
  }
  return questions.map(question => {
    const { assessmentConflicts, ...rest } = question;
    const group = root(question.id);
    return { ...rest, family: group, examFamily: group };
  });
}

export function assembleAssessment(pool, seed, { mixed = false, recent = [] } = {}) {
  const draws = new Map();
  const exposure = new Map();
  for (const { id, examFamily } of pool) draws.set(id, examFamily);
  for (const paper of recent) for (const question of paper.questions) {
    const key = draws.get(question.id);
    if (key) exposure.set(key, (exposure.get(key) ?? 0) + 1);
  }
  const fresh = pool.filter(question => !exposure.has(question.examFamily));
  if (exposure.size && fresh.length >= 60) {
    const paper = assemble(fresh, seededChooser(seed), { requireBoth: mixed });
    if (paper.total === 60) return paper;
  }
  return assemble(pool, seededChooser(seed), {
    requireBoth: mixed,
    priority: question => exposure.get(question.examFamily) ?? 0
  });
}

export function assessmentAvailability(pool, mixed = false) {
  const paper = assembleAssessment(pool, 'quota-diagnostic-v2', { mixed });
  const witness = mixed && paper.total === 0 && pool.length ? assemble(pool, seededChooser('quota-diagnostic-v2')) : paper;
  const count = (rows, type) => rows.filter(question => question.type === type).length;
  const distinct = rows => new Set(rows.map(question => question.examFamily)).size;
  const types = Object.fromEntries([['single', 40], ['multiple', 20]].map(([type, required]) => [
    type, { required, available: count(pool, type), filled: count(witness.questions, type),
      missing: required - count(witness.questions, type) }
  ]));
  return {
    total: paper.total, available: pool.length, types,
    sources: { native: pool.filter(question => !question.sourceType).length, external: pool.filter(question => question.sourceType).length },
    sourceRequirementUnmet: mixed && paper.total === 0 && witness.total > 0,
    domains: domains.map(domain => {
      const rows = pool.filter(question => question.domain === domain.id);
      const filled = witness.questions.filter(question => question.domain === domain.id).length;
      return { id: domain.id, required: domain.count, single: count(rows, 'single'), multiple: count(rows, 'multiple'),
        groups: distinct(rows), filled, missing: domain.count - filled };
    })
  };
}
