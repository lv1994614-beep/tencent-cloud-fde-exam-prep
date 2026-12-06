import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical, candidateBank, externalBank, externalQuestion, openExternal, previewEligible, sha256, stageExternal } from '../external.mjs';

const row = (version, bank = externalBank) => {
  const original = { t: 's', k: '测试考点', q: '测试题干', o: ['甲', '乙', '丙', '丁'],
    a: [2], x: ['甲的说明', '乙的说明', '丙的说明', '丁的说明'], src: '第 2 章 2.1', c: '讲解', e: '简述' };
  return { id: `${bank}-${version}`, bank, source_commit: version, source_data_sha256: sha256(canonical(original)),
    original, primary_knowledge_point_id: '2:K01', mapping_confidence: .83, validation_status: 'pending_review',
    issues: [], duplicates: [], eligible_for_official_mock: false };
};

test('扩展导入按版本幂等，插入中途失败时保留旧分区', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fde-external-test-'));
  const file = join(directory, 'external.sqlite');
  try {
    const first = [row('r1'), row('r1', candidateBank)];
    assert.deepEqual(stageExternal(file, { sha: 'r1' }, first), { [externalBank]: 1, [candidateBank]: 1 });
    assert.deepEqual(stageExternal(file, { sha: 'r1', downloadedAt: 'second download' }, first), { [externalBank]: 0, [candidateBank]: 0 });
    const baseline = openExternal(file);
    assert.throws(() => stageExternal(file, { sha: 'r2' }, [row('r2'), row('r2', candidateBank)],
      item => { if (item.bank === candidateBank) throw Error('模拟失败'); }), /模拟失败/);
    assert.deepEqual(openExternal(file), baseline);
    const db = new DatabaseSync(file, { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS total FROM external_versions').get().total, 1);
    db.close();
    const native = new DatabaseSync(join(directory, 'native.sqlite'));
    native.exec('CREATE TABLE answers(id TEXT)');
    native.close();
    assert.throws(() => stageExternal(join(directory, 'native.sqlite'), { sha: 'r1' }, first), /原库业务表/);
  } finally {
    for (const name of ['external.sqlite', 'external.sqlite-journal', 'native.sqlite']) rmSync(join(directory, name), { force: true });
    rmdirSync(directory);
  }
});

test('外部题保留原顺序和零基的答案解析绑定，低置信度与冲突不试练', () => {
  const item = row('r1');
  const converted = externalQuestion(item);
  assert.deepEqual(converted.options.map(option => option.text), item.original.o);
  assert.deepEqual(converted.options.map(option => option.reason), item.original.x);
  assert.equal(converted.options.findIndex(option => option.correct), 2);
  assert.equal(previewEligible(item), true);
  assert.equal(previewEligible({ ...item, mapping_confidence: .64 }), false);
  assert.equal(previewEligible({ ...item, duplicates: [{ blocksPractice: true }] }), false);
  assert.equal(previewEligible({ ...item, issues: [{ blocksPractice: true }] }), false);
});
