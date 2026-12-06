import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assemble, categories, dimensions, domains, examSeconds, familyOf, id, nearDuplicate, normalize, seededChooser,
  passingScore, sameAnswers, shuffle, targetScore, values } from './exam.mjs';
import { assessmentEligible, assessmentStructure, externalQuestion, previewEligible } from './external.mjs';
import { answerModes, assembleAssessment, assessmentAvailability, assessmentSources, groupAssessment, isAssessment, sameAssessment } from './assessment.mjs';

export class InputError extends Error {}
const requireThat = (condition, message) => { if (!condition) throw new InputError(message); };
const field = (value, label, limit = 10000) => {
  requireThat(typeof value === 'string' && value.trim() && value.length <= limit, `${label}不能为空且最多 ${limit} 字符`);
  return value.trim();
};
const integer = (value, min, max, label) => {
  requireThat(Number.isInteger(value) && value >= min && value <= max, `${label}须为 ${min}–${max} 的整数`);
  return value;
};
const list = (value, label, max = 1000) => {
  requireThat(Array.isArray(value) && value.length <= max, `${label}须为数组且最多 ${max} 项`);
  return value;
};
const parse = row => row && JSON.parse(row.value);
const stamp = () => Date.now();
const digest = value => createHash('sha256').update(value).digest('hex');
const practiceRange = available => ({ available, min: Math.min(10, available), max: Math.min(20, available) });
const distinctQuestions = questions => {
  const seen = new Set();
  return questions.filter(question => {
    const family = familyOf(question);
    if (seen.has(family)) return false;
    seen.add(family);
    return true;
  });
};
const statsOf = (rows, question) => {
  const answers = rows.filter(row => row.questionId === question.id);
  const correct = answers.filter(row => row.correct).length;
  return { attempts: answers.length, everWrong: correct < answers.length, accuracy: answers.length ? correct / answers.length : null };
};

export function createStore(filename, external = null, { assessmentsEnabled = true } = {}) {
  if (filename !== ':memory:' && !existsSync(dirname(filename))) mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS points (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS questions (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS references_archive (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS answers (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const tables = ['courses', 'points', 'questions', 'references_archive', 'sessions', 'answers', 'projects'];
  const queries = Object.fromEntries(tables.map(table => [table, {
    all: db.prepare(`SELECT value FROM ${table} ORDER BY rowid`),
    get: db.prepare(`SELECT value FROM ${table} WHERE id=?`),
    set: db.prepare(`INSERT INTO ${table}(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value`)
  }]));
  const all = table => queries[table].all.all().map(parse);
  const get = (table, key) => parse(queries[table].get.get(key));
  const save = (table, item) => { queries[table].set.run(item.id, JSON.stringify(item)); return item; };
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function source(value, course, label) {
    requireThat(value && typeof value === 'object', `${label}缺少原文依据`);
    const quote = field(value.quote, `${label}原文引文`);
    requireThat(course.text.includes(quote), `${label}引文未在第 ${course.chapter} 章原文中逐字找到`);
    return { courseId: course.id, quote, locator: typeof value.locator === 'string' ? value.locator.trim() : '' };
  }

  function importCourse(input) {
    return transaction(() => {
      const chapter = integer(input.chapter, 1, 12, '章编号');
      const title = field(input.title, '章节标题', 160);
      const raw = input.text;
      field(raw, '完整课程原文', 800000);
      const courseId = digest(JSON.stringify([chapter, raw]));
      let course = get('courses', courseId) ?? save('courses', { id: courseId, chapter, title, text: raw, created: stamp() });
      if (input.pdf === true && !course.pdf) course = save('courses', { ...course, pdf: true });
      const points = list(input.points ?? [], '知识点');
      const questions = list(input.questions ?? [], '题目');
      let newPoints = 0;
      let newQuestions = 0;
      for (const item of points) {
        const key = field(item.key, '知识点编号', 100);
        const pointId = `${chapter}:${key}`;
        const domain = integer(item.domain, 1, 10, '考纲领域');
        const name = field(item.name, '知识点名称', 200);
        const fact = field(item.fact, '知识点内容');
        const importance = integer(item.importance, 1, 5, '重要程度');
        requireThat(categories.includes(item.category), `未知的知识点类型 ${item.category}`);
        const references = [item.source, ...list(item.sources ?? [], '知识点依据', 30)].map(item => source(item, course, key))
          .filter((reference, index, items) => items.findIndex(item => item.quote === reference.quote &&
            item.locator === reference.locator) === index);
        const previous = get('points', pointId);
        if (previous) {
          requireThat(previous.domain === domain && previous.name === name && previous.fact === fact &&
            previous.category === item.category, `知识点 ${key} 已存在，新增事实请使用新编号`);
          const additions = references.filter(reference => !previous.sources.some(value =>
            value.courseId === courseId && value.quote === reference.quote && value.locator === reference.locator));
          if (additions.length) save('points', { ...previous, sources: [...previous.sources, ...additions] });
        } else {
          save('points', { id: pointId, key, chapter, domain, name, fact, importance, category: item.category, sources: references });
          newPoints++;
        }
      }
      for (const item of questions) {
        const pointId = `${chapter}:${field(item.point, '题目知识点编号', 100)}`;
        const point = get('points', pointId);
        requireThat(point && point.sources.some(value => value.courseId === courseId), `题目必须关联本版课程的知识点 ${pointId}`);
        const family = field(item.family, '同义题组', 160);
        requireThat(normalize(family), '同义题组须含有文字或数字');
        const type = item.type;
        requireThat(type === 'single' || type === 'multiple', '题型须为 single 或 multiple');
        requireThat(dimensions.includes(item.dimension), '未知的考查维度');
        const stem = field(item.stem, '题干');
        const difficulty = integer(item.difficulty, 1, 5, '难度');
        const questionId = digest(JSON.stringify([pointId, courseId, normalize(stem)]));
        const previous = get('questions', questionId);
        if (previous?.status === 'approved' || previous?.status === 'draft') continue;
        requireThat(item.status === undefined || ['draft', 'pending'].includes(item.status), '导入题目只接受待审核或待核实状态');
        const pending = item.status === 'pending';
        const rawOptions = list(item.options, '选项', 4);
        requireThat(rawOptions.length === 4, '每题必须有四个选项');
        const options = rawOptions.map((option, index) => ({
          text: field(option.text, '选项'),
          correct: typeof option.correct === 'boolean' ? option.correct : null,
          reason: pending && !option.reason ? '' : field(option.reason, '选项解析'),
          source: option.source ? source(option.source, course, `选项 ${index + 1}`) : null
        }));
        requireThat(new Set(options.map(option => normalize(option.text))).size === 4 &&
          options.every(option => normalize(option.text)), '选项必须互不重复且包含文字或数字');
        if (!pending) {
          requireThat(options.every(option => typeof option.correct === 'boolean' && option.source), '每个选项需要明确判定和原文依据');
          const count = options.filter(option => option.correct).length;
          requireThat(type === 'single' ? count === 1 : count >= 2, '单选题须有一个正确项，多选题须至少有两个正确项');
        }
        const citation = source(item.source, course, '题目');
        if (previous?.auditFingerprint === digest(JSON.stringify([options, citation]))) continue;
        save('questions', { ...previous, id: questionId, pointId, chapter, domain: point.domain, family, type, difficulty,
          dimension: item.dimension, stem, options, source: citation,
          status: pending ? 'pending' : 'draft', concern: pending ? field(item.concern, '待核实原因') : '', created: stamp() });
        if (!previous) newQuestions++;
      }
      return { courseId, newPoints, newQuestions };
    });
  }

  function context(ref) {
    const { chapter, title, pdf } = get('courses', ref.courseId);
    return { ...ref, chapter, title, pdf };
  }

  function details(question) {
    return { ...question, source: context(question.source), options: question.options.map(option => ({
      ...option, source: option.source && context(option.source)
    })) };
  }

  function review(key, input) {
    return transaction(() => {
      const question = get('questions', key);
      requireThat(question?.status === 'draft', '只有待审核题目可进入审核');
      requireThat(['approve', 'pending', 'reject'].includes(input.decision), '未知审核决定');
      if (input.decision === 'approve') {
        requireThat(input.confirmed === true, '请完成原文、答案、适用条件及重复题审核');
        if (input.family !== undefined) {
          question.family = field(input.family, '同义题组', 160);
          requireThat(normalize(question.family), '同义题组须含有文字或数字');
        }
        const duplicate = all('questions').find(other => other.status === 'approved' && nearDuplicate(other.stem, question.stem));
        requireThat(!duplicate || familyOf(duplicate) === familyOf(question) && normalize(duplicate.stem) !== normalize(question.stem),
          `与已审核题 ${duplicate?.id.slice(0, 12)} 相近，请归入同一考纲领域的同义题组或退回重写`);
        const matchingReference = all('references_archive').some(item => item.stem && nearDuplicate(item.stem, question.stem));
        requireThat(!matchingReference, '题干与存档参考题相近，请改用独立业务场景');
        question.status = 'approved';
      } else {
        question.status = input.decision === 'pending' ? 'pending' : 'rejected';
        question.concern = field(input.concern, '审核意见');
      }
      question.reviewed = stamp();
      save('questions', question);
      return { status: question.status };
    });
  }

  function reference(input) {
    const origin = field(input.origin, '参考题来源', 500);
    const stem = field(input.stem, '参考题原始题干');
    const options = list(input.options, '参考题选项', 20).map(option => field(option, '参考题选项'));
    const answer = field(input.answer, '参考题答案或核实状态');
    const notes = typeof input.notes === 'string' ? input.notes : '';
    const image = input.image ?? '';
    requireThat(typeof image === 'string' && (!image || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)),
      '截图须为 PNG、JPEG 或 WebP');
    requireThat(image.length <= 7000000, '截图请控制在 5 MB 以内');
    return save('references_archive', { id: id(), origin, stem, options, answer, notes, image, created: stamp() });
  }

  function approvedQuestions() {
    const references = all('references_archive');
    return all('questions').filter(question => question.status === 'approved' &&
      !references.some(item => nearDuplicate(item.stem, question.stem)));
  }

  function progress() {
    const points = all('points');
    const records = all('answers').filter(row => !row.assessment);
    return points.map(point => {
      const related = records.filter(row => row.pointId === point.id);
      const incorrect = related.filter(row => !row.correct);
      const lastError = related.findLastIndex(row => !row.correct);
      const streak = new Set(related.slice(lastError + 1).map(row => row.questionId)).size;
      return { ...point, attempts: related.length, wrong: incorrect.length, streak,
        priority: incorrect.length ? Math.max(0, 2 - streak) : 0,
        wrongIds: [...new Set(incorrect.map(row => row.questionId))] };
    });
  }

  function snapshot(question, chooseIndex) {
    const result = question.sourceType ? { ...question } : details(question);
    result.options = shuffle(result.options, chooseIndex);
    return result;
  }

  function status() {
    expire();
    const courses = all('courses');
    const points = progress();
    const questions = all('questions');
    const approved = approvedQuestions();
    const sessions = all('sessions');
    const allAnswered = new Map();
    for (const answer of all('answers')) {
      if (answer.assessment) continue;
      if (!allAnswered.has(answer.pointId)) allAnswered.set(answer.pointId, new Set());
      allAnswered.get(answer.pointId).add(answer.questionId);
    }
    return {
      courses: courses.map(({ text, ...course }) => course),
      chapterPractice: Object.fromEntries([...new Set(courses.map(course => course.chapter))].map(chapter =>
        [chapter, practiceRange(distinctQuestions(approved.filter(question => question.chapter === chapter)).length)])),
      external: external && {
        total: external.questions.length, candidates: external.references.length, preview: extPreview.length,
        ready: assessmentContext(approved).availability.external.strict.total,
        assessment: assessmentsEnabled ? assessmentContext(approved).availability : null,
        structural: external.questions.filter(assessmentStructure).length, assessmentEligible: assessmentRows.length,
        verified: strictRows.length, verifiedAnswers: external.questions.filter(question => question.validation_status === 'verified').length,
        pendingAnswers: external.questions.filter(question => question.validation_status === 'pending_review').length,
        assessmentCoverage: new Set(assessmentRows.map(question => question.pointId)).size,
        chapterPractice: Object.fromEntries([...new Set([...courses, ...extPreview].map(item => item.chapter))].map(chapter =>
          [chapter, practiceRange(distinctQuestions(extPreview.filter(question => question.chapter === chapter)).length)])),
        allChapterPractice: Object.fromEntries([...new Set(courses.map(course => course.chapter))].map(chapter =>
          [chapter, practiceRange(distinctQuestions([...approved, ...extVerified].filter(question => question.chapter === chapter)).length)]))
      },
      coverage: domains.map(domain => ({
        ...domain,
        single: approved.filter(question => question.domain === domain.id && question.type === 'single').length,
        multiple: approved.filter(question => question.domain === domain.id && question.type === 'multiple').length,
        unique: new Set(approved.filter(question => question.domain === domain.id).map(familyOf)).size,
        points: points.filter(point => point.domain === domain.id).length
      })),
      points: points.map(point => {
        const linked = questions.filter(question => question.pointId === point.id);
        const admitted = approved.filter(question => question.pointId === point.id);
        const answered = allAnswered.get(point.id) ?? new Set();
        return { ...point, available: admitted.length, unused: admitted.filter(question => !answered.has(question.id)).length,
          draftCount: linked.filter(question => question.status === 'draft').length };
      }),
      approved: approved.length, ready: assemble(approved).total,
      queue: questions.reduce((counts, question) => ({ ...counts, [question.status]: (counts[question.status] ?? 0) + 1 }), {}),
      history: sessions.filter(session => session.mode === 'exam' && session.report && !isAssessment(session)).map(historyEntry),
      externalHistory: sessions.filter(session => session.report && isAssessment(session)).map(historyEntry),
      active: sessions.filter(session => !session.report).map(({ id, mode, deadline, started }) => ({ id, mode, deadline, started })),
      references: all('references_archive').length
    };
  }

  const historyEntry = session => ({
    id: session.id, score: session.report.score, passed: session.report.passed, date: session.report.date,
    ...(isAssessment(session) && { sourcePool: session.sourcePool, answerMode: session.answerMode ?? 'strict', wrong: session.report.wrong.length })
  });

  const extPreview = (external?.questions ?? []).filter(previewEligible).map(externalQuestion);
  const extVerified = extPreview.filter(row => row.validationStatus === 'verified');
  const examIds = new Set((external?.questions ?? []).filter(row => row.eligible_for_external_mock === true).map(row => row.id));
  const assessmentRows = (external?.questions ?? []).filter(row => assessmentEligible(row) &&
    (external.bundled || get('points', row.primary_knowledge_point_id)?.chapter === row.chapter_id)).map(row => ({
    ...externalQuestion(row), assessmentConflicts: row.duplicates.map(match => match.with)
  }));
  const strictRows = assessmentRows.filter(question => examIds.has(question.id) && question.validationStatus === 'verified');
  let cached;
  function assessmentContext(native) {
    const key = JSON.stringify(native.map(question => [question.id, question.family, question.examFamily]));
    if (cached?.key === key) return cached;
    const pools = {
      external: { reference: groupAssessment(assessmentRows), strict: groupAssessment(strictRows) },
      mixed: { reference: groupAssessment([...native, ...assessmentRows]), strict: groupAssessment([...native, ...strictRows]) }
    };
    const availability = Object.fromEntries(assessmentSources.map(source => [source, Object.fromEntries(answerModes.map(mode =>
      [mode, assessmentAvailability(pools[source][mode], source === 'mixed')]))]));
    cached = { key, pools, availability };
    return cached;
  }

  function start(input) {
    return transaction(() => {
      const { mode } = input;
      requireThat(['chapter', 'focus', 'exam', 'wrong'].includes(mode), '未知练习模式');
      const sourcePool = input.sourcePool ?? 'native';
      requireThat(['native', 'all', 'external', 'mixed'].includes(sourcePool), '未知题库来源');
      requireThat(mode !== 'exam' || sourcePool !== 'all', '模考需要单独选择题源');
      requireThat(mode === 'exam' || sourcePool !== 'mixed', '混合题库仅用于模考');
      const expanded = isAssessment({ mode, sourcePool });
      requireThat(!expanded || assessmentsEnabled, '扩展与混合模考当前已停用。');
      const answerMode = input.answerMode ?? 'strict';
      requireThat(answerModes.includes(answerMode) && (expanded || answerMode === 'strict'), '未知的考试评分模式');
      const native = approvedQuestions();
      const available = sourcePool === 'external' ? extPreview :
        sourcePool === 'all' ? [...native, ...extVerified] : native;
      let chosen;
      let blueprint;
      let randomOptions;
      if (mode === 'exam') {
        const sessions = all('sessions');
        const active = sessions.find(session => session.mode === mode && !session.report);
        if (active && active.deadline > stamp()) {
          requireThat(sameAssessment(active, { sourcePool, answerMode }), '已有进行中的其他模考，请先完成该场考试。');
          return present(active);
        }
        if (active) finish(active, 'timeout');
        const seed = id();
        const pool = expanded ? assessmentContext(native).pools[sourcePool][answerMode] : native;
        const recent = expanded ? sessions.filter(item => item.mode === 'exam' && item.report).slice(-3) : [];
        const paper = expanded ? assembleAssessment(pool, seed, { mixed: sourcePool === 'mixed', recent }) :
          assemble(pool, seededChooser(seed));
        requireThat(paper.total === 60, expanded ?
          `当前模式不能按 V2.0 组出完整试卷（${paper.total}/60），请查看外部扩展首页的缺口矩阵。` :
          `题库尚未满足完整模考要求。当前最多可按配额组合 ${paper.total}/60 题，请补足覆盖表中的领域或题型。`);
        chosen = paper.questions;
        blueprint = { seed, rules: 'V2.0', algorithm: expanded ? 'assessment-v1' : 'native-seeded-v1',
          questionIds: chosen.map(question => question.id), recentExamIds: recent.map(item => item.id),
          poolSha256: digest(JSON.stringify(pool.map(question => [question.id, question.examFamily, question.family]))) };
        randomOptions = seededChooser(`${seed}:options`);
      } else {
        let pool = shuffle(available);
        if (mode === 'chapter') pool = pool.filter(question => question.chapter === Number(input.chapter));
        if (mode === 'focus') {
          requireThat(input.domain || input.pointId, '请选择考纲领域或具体知识点');
          pool = pool.filter(question => (!input.domain || question.domain === Number(input.domain)) &&
            (!input.pointId || question.pointId === input.pointId));
        }
        if (mode === 'wrong') {
          const weaknesses = new Map(progress().filter(point => point.wrong).map(point => [point.id, point]));
          const seen = new Set(all('answers').filter(row => !row.assessment).map(row => row.questionId));
          pool = pool.filter(question => weaknesses.has(question.pointId)).sort((a, b) =>
            weaknesses.get(b.pointId).priority - weaknesses.get(a.pointId).priority || Number(seen.has(a.id)) - Number(seen.has(b.id)));
          const firstPass = new Map();
          for (const question of pool) if (!firstPass.has(question.pointId)) firstPass.set(question.pointId, question);
          const primary = new Set([...firstPass.values()].map(question => question.id));
          pool = [...firstPass.values(), ...pool.filter(question => !primary.has(question.id))];
        }
        const distinct = distinctQuestions(pool);
        requireThat(distinct.length > 0, mode === 'wrong' ? '完成一次练习并产生错题后，可在这里重练' : '当前范围没有可用的已审核题目');
        let count = 15;
        if (mode === 'chapter') {
          const { min, max } = practiceRange(distinct.length);
          if (min === max) {
            requireThat(input.count === min, `本章可练 ${min} 道，请按本章可用题量开始练习`);
            count = min;
          } else {
            count = integer(input.count, min, max, '本章可练题量');
          }
        }
        chosen = distinct.slice(0, count);
      }
      const started = stamp();
      const session = save('sessions', { id: id(), mode, ...(sourcePool !== 'native' && { sourcePool }), started,
        ...(expanded && { answerMode }), ...(blueprint && { blueprint }),
        deadline: mode === 'exam' ? started + examSeconds * 1000 : null,
        questions: chosen.map(question => snapshot(question, randomOptions)), selections: {}, marked: {}, checked: {}, report: null });
      return present(session);
    });
  }

  function present(session) {
    const { questions, ...state } = session;
    return { ...state, serverNow: stamp(), questions: questions.map((question, index) => {
      if (session.report || session.checked[index]) return question;
      const { id, stem, type, options, domain, sourceType } = question;
      return { id, stem, type, domain, ...(sourceType && { sourceType }), options: options.map(option => ({ text: option.text })) };
    }) };
  }

  function logAnswer(session, index, row) {
    save('answers', { id: `${session.id}:${index}`, sessionId: session.id, questionId: row.question.id,
      pointId: row.question.pointId, correct: row.correct, selection: row.selection, date: stamp(),
      ...(isAssessment(session) && { assessment: true, sourcePool: session.sourcePool, answerMode: session.answerMode ?? 'strict' }) });
  }

  function grade(session, index) {
    const question = session.questions[index];
    const expected = question.options.flatMap((option, i) => option.correct ? [i] : []);
    const selection = session.selections[index] ?? [];
    const correct = sameAnswers(selection, expected);
    return { index, question, selection, expected, correct, value: values[question.type] / 2 };
  }

  function aggregate(rows) {
    const correct = rows.filter(row => row.correct);
    const sum = items => items.reduce((total, row) => total + row.value, 0);
    return { total: rows.length, correct: correct.length, accuracy: rows.length ? correct.length / rows.length : null,
      score: sum(correct), max: sum(rows) };
  }

  function finish(session, reason) {
    if (session.report) return session;
    const rows = session.questions.map((_, index) => grade(session, index));
    const tracked = session.mode === 'exam' ? rows : rows.filter(row => row.selection.length > 0);
    for (const row of tracked) if (!session.checked[row.index]) logAnswer(session, row.index, row);
    const weak = new Map();
    for (const row of rows) {
      const point = get('points', row.question.pointId) ?? { id: row.question.pointId,
        name: row.question.topic ?? row.question.pointId, chapter: row.question.chapter, importance: 0 };
      if (!weak.has(point.id)) weak.set(point.id, { id: point.id, name: point.name, importance: point.importance,
        chapter: point.chapter, total: 0, errors: 0, lost: 0, source: row.question.source });
      const entry = weak.get(point.id);
      entry.total++;
      if (!row.correct) { entry.errors++; entry.lost += row.value; }
    }
    const weakness = [...weak.values()].filter(point => point.errors).sort((a, b) =>
      b.lost - a.lost || b.errors / b.total - a.errors / a.total || b.importance - a.importance).slice(0, 5);
    const overall = aggregate(rows);
    session.report = {
      ...overall, reason, date: reason === 'timeout' ? session.deadline : stamp(),
      ...(isAssessment(session) && { scoreKind: session.answerMode === 'reference' ? 'reference' : 'verified' }),
      passed: session.mode === 'exam' ? overall.score >= passingScore : null,
      targetReached: session.mode === 'exam' ? overall.score >= targetScore : null,
      types: Object.fromEntries(Object.keys(values).map(type => [type, aggregate(rows.filter(row => row.question.type === type))])),
      domains: domains.map(domain => ({ ...domain, ...aggregate(rows.filter(row => row.question.domain === domain.id)) })),
      wrong: rows.filter(row => !row.correct).map(row => row.index), weakness,
      history: session.mode === 'exam' ? all('sessions').filter(old => old.mode === 'exam' && old.report &&
        sameAssessment(old, session)).map(historyEntry) : []
    };
    return save('sessions', session);
  }

  function expired(session) {
    return !session.report && session.deadline && session.deadline <= stamp();
  }

  function expire() {
    const ended = all('sessions').filter(expired);
    if (ended.length) transaction(() => {
      for (const item of ended) {
        const session = get('sessions', item.id);
        if (expired(session)) finish(session, 'timeout');
      }
    });
  }

  function sessionAction(key, action, input = {}) {
    return transaction(() => {
      const session = get('sessions', key);
      requireThat(session, '答题记录不存在');
      if (expired(session)) finish(session, 'timeout');
      if (session.report || action === 'read') return present(session);
      if (action === 'submit') return present(finish(session, 'submitted'));
      const index = integer(input.index, 0, session.questions.length - 1, '题号');
      if (action === 'mark') {
        requireThat(typeof input.marked === 'boolean', '待检查标记无效');
        session.marked[index] = input.marked;
      } else {
        requireThat(!session.checked[index], '本题已查看解析');
        const selection = list(input.selection, '所选答案', 4);
        requireThat(new Set(selection).size === selection.length &&
          selection.every(index => Number.isInteger(index) && index >= 0 && index < 4), '所选答案无效');
        requireThat(session.questions[index].type !== 'single' || selection.length <= 1, '单选题只能选择一项');
        session.selections[index] = selection;
        if (action === 'check') {
          requireThat(session.mode !== 'exam' && selection.length, '练习时作答后才能查看解析');
          session.checked[index] = true;
          logAnswer(session, index, grade(session, index));
        }
      }
      return present(save('sessions', session));
    });
  }

  return {
    close: () => db.close(), importCourse, review, reference, expire, status, start, sessionAction,
    getCourse: key => get('courses', key),
    externalCatalog: () => (external?.questions ?? []).map(row => ({
      id: row.id, stem: row.original.q, domain: row.exam_domain_id, chapter: row.chapter_id,
      point: row.primary_knowledge_point_id, confidence: row.mapping_confidence, location: row.original.src,
      unmapped: row.unmapped_reason, preview: Boolean(previewEligible(row)), flags: row.issues.map(issue => issue.code),
      structural: assessmentStructure(row), assessmentEligible: assessmentRows.some(question => question.id === row.id),
      validation: row.validation_status
    })),
    externalReferences: () => (external?.references ?? []).map(row => ({
      id: row.id, question: row.original.q, options: row.original.o, source: row.original.src,
      answer: row.original.a, duplicates: row.duplicates
    })),
    bank: () => {
      const records = all('answers').filter(row => !row.assessment);
      return all('questions').map(question => ({ ...details(question), ...statsOf(records, question) }));
    },
    references: () => all('references_archive').map(({ image, ...entry }) => ({ ...entry, hasImage: Boolean(image) })),
    getReference: key => get('references_archive', key),
    projects: () => all('projects'),
    addProject: input => save('projects', { id: id(), title: field(input.title, '实战主题', 150),
      plan: field(input.plan, '实战记录'), created: stamp() })
  };
}
