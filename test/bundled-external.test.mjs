import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleAssessment, groupAssessment } from '../assessment.mjs';
import { domains, examSeconds } from '../exam.mjs';
import { assessmentEligible, externalQuestion, openBundledExternal } from '../external.mjs';
import { createStore } from '../store.mjs';

test('随附题库可在空库练习和参考模考，严格题源保持隔离', () => {
  const bank = openBundledExternal(new URL('../third-party/metafeng/questions.json', import.meta.url));
  assert.equal(bank.questions.length, 600);
  assert.equal(bank.questions.filter(row => row.original.t === 's').length, 400);
  assert.equal(bank.references.length, 0);
  const store = createStore(':memory:', bank);
  try {
    const status = store.status();
    assert.equal(status.approved, 0);
    assert.equal(status.external.preview, 149);
    assert.equal(status.external.verifiedAnswers, 0);
    const [chapter, range] = Object.entries(status.external.chapterPractice)[0];
    const practice = store.start({ mode: 'chapter', sourcePool: 'external', chapter: Number(chapter), count: range.min });
    assert.equal(practice.questions.length, range.min);
    store.sessionAction(practice.id, 'submit');

    const exam = store.start({ mode: 'exam', sourcePool: 'external', answerMode: 'reference' });
    assert.equal(exam.deadline - exam.started, examSeconds * 1000);
    assert.equal(exam.questions.length, 60);
    assert.ok(exam.questions.every(question => question.options.every(option => !('correct' in option))));
    const result = store.sessionAction(exam.id, 'submit');
    assert.equal(result.report.scoreKind, 'reference');
    assert.equal(result.report.max, 100);
    assert.equal(result.report.types.single.max, 60);
    assert.equal(result.report.types.multiple.max, 40);
    assert.equal(result.report.wrong.length, 60);
    assert.equal(store.status().history.length, 0);
    assert.equal(store.status().externalHistory.length, 1);
    assert.throws(() => store.start({ mode: 'exam', sourcePool: 'external', answerMode: 'strict' }), /0\/60/);
  } finally {
    store.close();
  }
});

test('随附外部题源过去重后以 100 个可复现种子满足 V2.0', () => {
  const bank = openBundledExternal(new URL('../third-party/metafeng/questions.json', import.meta.url));
  const pool = groupAssessment(bank.questions.filter(assessmentEligible).map(row => ({
    ...externalQuestion(row), assessmentConflicts: row.duplicates.map(match => match.with)
  })));
  for (let index = 0; index < 100; index++) {
    const { questions, total } = assembleAssessment(pool, `release-${index}`);
    assert.equal(total, 60);
    assert.equal(questions.filter(question => question.type === 'single').length, 40);
    assert.equal(questions.filter(question => question.type === 'multiple').length, 20);
    assert.equal(new Set(questions.map(question => question.id)).size, 60);
    assert.equal(new Set(questions.map(question => question.examFamily)).size, 60);
    for (const domain of domains) {
      assert.equal(questions.filter(question => question.domain === domain.id).length, domain.count);
    }
  }
});
