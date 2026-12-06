import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble, domains, familyOf } from '../exam.mjs';
import { assessmentAvailability } from '../assessment.mjs';
import { createStore } from '../store.mjs';

const terms = ['flight', 'metal', 'ocean', 'herb', 'slope', 'station', 'paint', 'lamp', 'fabric', 'food'];
const stems = ['浮桥通行', '画室领料', '仓区物流', '高校排班', '园区通行', '食堂结算', '冬季品控',
  '票据核验', '新校选址', '雨季巡查', '码头分流', '手册维护', '药厂停机', '木工测距', '地铁保洁'];
const build = (chapter, count = 15) => {
  const term = terms[(chapter - 1) % 10];
  const quote = `仅当 ${term} 符合条件甲和条件乙时准入。`;
  const source = { quote, locator: '示例文本' };
  return {
    chapter, title: '测试夹具', text: quote,
    points: [{ key: '1', domain: Math.min(10, chapter), name: term, importance: 4, fact: quote, category: '条件', source }],
    questions: Array.from({ length: count }, (_, index) => {
      const type = index % 2 === 0 ? 'single' : 'multiple';
      return {
        point: '1', family: `rule-${index}`, type,
        difficulty: 3, dimension: '业务场景', stem: `${term}${stems[index]}`, source,
        options: ['甲乙同时满足', '只有条件甲', '只有条件乙', '满足全部准入条件'].map((text, i) => ({
          text, correct: i === 0 || type === 'multiple' && i === 3, reason: quote, source
        }))
      };
    })
  };
};

function importApproved(store, bundle) {
  const result = store.importCourse(bundle);
  for (const question of store.bank().filter(item => item.status === 'draft')) {
    store.review(question.id, { decision: 'approve', confirmed: true });
  }
  return result;
}

function choices(question) {
  return question.options.flatMap((item, index) => item.text === '甲乙同时满足' ||
    question.type === 'multiple' && item.text === '满足全部准入条件' ? [index] : []);
}

test('原文、审核、章节练习、专项与不同错题变式', () => {
  const store = createStore(':memory:');
  try {
    const bundle = build(1);
    assert.throws(() => store.importCourse({ ...bundle, text: '未包含引用' }), /引文未在/);
    assert.equal(store.status().courses.length, 0);
    store.importCourse(bundle);
    assert.equal(store.status().ready, 0);
    assert.throws(() => store.start({ mode: 'exam' }), /0\/60/);
    const first = store.bank()[0];
    assert.throws(() => store.review(first.id, { decision: 'approve' }), /请完成/);
    const imported = importApproved(store, bundle);
    assert.equal(imported.newPoints, 0);
    assert.equal(imported.newQuestions, 0);
    assert.equal(store.getCourse(imported.courseId).text, bundle.text);
    const chapter = store.start({ mode: 'chapter', chapter: 1, count: 10 });
    assert.equal(chapter.questions.length, 10);
    const wrong = chapter.questions[0].options.findIndex(option => option.text === '只有条件甲');
    assert.equal(chapter.questions[0].options[0].correct, undefined);
    const checked = store.sessionAction(chapter.id, 'check', { index: 0, selection: [wrong] });
    assert.equal(checked.questions[0].options.filter(option => option.correct).length,
      chapter.questions[0].type === 'single' ? 1 : 2);
    assert.equal(store.status().points[0].priority, 2);
    assert.equal(store.bank().find(question => question.id === first.id)?.accuracy,
      chapter.questions[0].id === first.id ? 0 : null);
    const focus = store.start({ mode: 'focus', pointId: '1:1' });
    assert.equal(focus.questions.length, 15);
    const retry = store.start({ mode: 'wrong' });
    assert.notEqual(chapter.questions[0].id, retry.questions[0].id);
    for (const index of [0, 1]) store.sessionAction(retry.id, 'check', { index, selection: choices(retry.questions[index]) });
    assert.equal(store.status().points[0].priority, 0);
    assert.equal(store.status().points[0].streak, 2);
    store.reference({ origin: '测试存档', stem: chapter.questions[0].stem, answer: '待核实', options: [] });
    assert.equal(store.status().approved, 14);
  } finally { store.close(); }
});

test('不同题型的等义变体共享题组容量', () => {
  const questions = domains.flatMap(({ id: domain, count }) => Array.from({ length: count }, (_, index) =>
    ['single', 'multiple'].map(type => ({ id: `${domain}-${index}-${type}`, domain, family: `point-${index}`, type }))).flat());
  for (let run = 0; run < 8; run++) {
    const paper = assemble(questions);
    assert.equal(paper.total, 60);
    assert.equal(paper.questions.filter(question => question.type === 'single').length, 40);
    assert.equal(new Set(paper.questions.map(familyOf)).size, 60);
    for (const { id, count } of domains) assert.equal(paper.questions.filter(question => question.domain === id).length, count);
  }
});

test('混合卷必须实际用到两类题源，诊断区分题源与题型不足', () => {
  const native = domains.flatMap(({ id: domain, count }) => Array.from({ length: count }, (_, index) => ({
    id: `${domain}-${index}`, family: `rule-${index}`, domain,
    examFamily: `${domain}-${index}`, type: index < 2 ? 'multiple' : 'single'
  })));
  const missing = assessmentAvailability(native, true);
  assert.equal(missing.total, 0);
  assert.equal(missing.sourceRequirementUnmet, true);
  assert.equal(missing.types.multiple.missing, 0);
  const alternate = { ...native[0], id: 'external-variant', sourceType: 'third_party_ai_mock' };
  const mixed = assemble([...native, alternate], limit => limit - 1, { requireBoth: true });
  assert.equal(mixed.total, 60);
  assert.ok(mixed.questions.includes(alternate));
  assert.ok(!mixed.questions.includes(native[0]));
  const onlySingles = assessmentAvailability(native.map(question => ({ ...question, type: 'single' })));
  assert.equal(onlySingles.total, 40);
  assert.equal(onlySingles.types.multiple.missing, 20);
  assert.equal(onlySingles.domains.reduce((sum, domain) => sum + domain.missing, 0), 20);
});

test('章节练习的范围按可用题组计算，题量不足时可练全部', () => {
  const store = createStore(':memory:');
  try {
    const bundle = build(4, 10);
    bundle.questions[9].family = bundle.questions[0].family;
    importApproved(store, bundle);
    store.importCourse(build(5, 1));
    assert.deepEqual(store.status().chapterPractice, {
      4: { available: 9, min: 9, max: 9 },
      5: { available: 0, min: 0, max: 0 }
    });
    const chapter = store.start({ mode: 'chapter', chapter: 4, count: 9 });
    assert.equal(chapter.questions.length, 9);
    assert.throws(() => store.start({ mode: 'chapter', chapter: 4, count: 10 }), /本章可练 9 道/);
    assert.throws(() => store.start({ mode: 'chapter', chapter: 5, count: 0 }), /没有可用的已审核题目/);
    assert.throws(() => store.start({ mode: 'exam' }), /6\/60/);
  } finally { store.close(); }
});

test('跨领域同义判断不能同卷，有同组替代题时仍维持精确配额', () => {
  const bank = domains.flatMap(({ id: domain, count }) => Array.from({ length: count }, (_, index) => ({
    id: `${domain}-${index}`, family: `p${index}`, domain, type: index < 2 ? 'multiple' : 'single'
  })));
  const first = bank.find(item => item.id === '1-2');
  const second = bank.find(item => item.id === '2-2');
  first.examFamily = second.examFamily = '同一个可迁移判断';
  assert.equal(assemble(bank, limit => limit - 1).total, 59);
  const variant = { ...second, id: 'distinct-alternative', examFamily: undefined };
  for (const pick of [() => 0, limit => limit - 1]) {
    const paper = assemble([...bank, variant], pick);
    assert.equal(paper.total, 60);
    assert.equal(paper.questions.filter(item => item.type === 'multiple').length, 20);
    assert.equal(paper.questions.filter(item => item.examFamily === first.examFamily).length, 1);
    assert.ok(paper.questions.some(item => item.id === variant.id));
  }
});

test('模考配额、完全匹配计分、跨重启恢复、提前交卷和超时自动评分', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fde-test-'));
  const database = join(directory, 'fde.sqlite');
  let store = createStore(database);
  try {
    for (const domain of domains) importApproved(store, build(domain.id));
    const exam = store.start({ mode: 'exam' });
    assert.equal(exam.deadline - exam.started, 7200000);
    assert.equal(exam.questions.length, 60);
    assert.equal(exam.questions.filter(question => question.type === 'single').length, 40);
    assert.equal(exam.questions[0].source, undefined);
    assert.throws(() => store.sessionAction(exam.id, 'check', { index: 0, selection: [0] }), /练习时/);
    let answeredSingle = 0;
    let answeredMultiple = 0;
    const firstMultiple = exam.questions.findIndex(question => question.type === 'multiple');
    for (const [index, question] of exam.questions.entries()) {
      if (question.type === 'single') {
        if (answeredSingle++ >= 36) continue;
      } else if (index === firstMultiple) {
        store.sessionAction(exam.id, 'select', { index, selection: choices(question).slice(0, 1) });
        continue;
      } else if (answeredMultiple++ >= 8) continue;
      store.sessionAction(exam.id, 'select', { index, selection: choices(question) });
    }
    store.sessionAction(exam.id, 'mark', { index: firstMultiple, marked: true });
    store.close();
    store = createStore(database);
    const resumed = store.start({ mode: 'exam' });
    assert.equal(resumed.id, exam.id);
    assert.equal(resumed.marked[firstMultiple], true);
    const { report, questions } = store.sessionAction(exam.id, 'submit');
    assert.equal(report.score, 70);
    assert.equal(report.max, 100);
    assert.equal(report.passed, true);
    assert.equal(report.targetReached, false);
    assert.equal(report.types.single.accuracy, 0.9);
    assert.equal(report.types.multiple.accuracy, 0.4);
    assert.equal(report.domains.length, 10);
    assert.equal(report.weakness.length, 5);
    assert.ok(report.wrong.includes(firstMultiple));
    assert.ok(questions[firstMultiple].options.every(option => option.source.quote));
    assert.equal(store.sessionAction(exam.id, 'submit').report.score, 70);
    const timed = store.start({ mode: 'exam' });
    const direct = new DatabaseSync(database);
    try { direct.prepare("UPDATE sessions SET value = json_set(value, '$.deadline', ?) WHERE id=?").run(Date.now() - 1, timed.id); }
    finally { direct.close(); }
    store.expire();
    const timedReport = store.sessionAction(timed.id, 'read').report;
    assert.equal(timedReport.reason, 'timeout');
    assert.equal(timedReport.score, 0);
    assert.equal(timedReport.passed, false);
    assert.equal(timedReport.history[0].score, 70);
    assert.equal(store.status().history.length, 2);
    assert.equal(store.status().active.length, 0);
  } finally {
    store.close();
    for (const file of [database, database + '-wal', database + '-shm']) rmSync(file, { force: true });
    rmdirSync(directory);
  }
});
