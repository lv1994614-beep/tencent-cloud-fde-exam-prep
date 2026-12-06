import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openExternal, stageExternal } from '../external.mjs';
import { buildPlan, inspectLocal, writeAudit } from './external-preflight.mjs';

const [action, source, nativeFile, reportDir, target] = process.argv.slice(2);
if (!['preflight', 'stage'].includes(action) || !source || !nativeFile || !reportDir) {
  throw new Error('用法 node tools/import-external.mjs preflight|stage <原件目录> <原库快照> <报告目录> [独立SQLite文件]');
}
const local = inspectLocal(nativeFile);
const plan = buildPlan(source, local.rows);
if (action === 'preflight') {
  console.log(JSON.stringify(writeAudit(reportDir, plan, local), null, 2));
} else {
  assert.ok(target && resolve(target).toLowerCase() !== realpathSync(nativeFile).toLowerCase(), '必须使用独立的扩展数据库文件');
  const prepared = JSON.parse(readFileSync(join(reportDir, 'summary.json'), 'utf8'));
  assert.deepEqual(prepared.native, local.snapshot, '原库快照与预检不一致');
  assert.equal(prepared.commit, plan.manifest.sha, '预检提交与导入提交不一致');
  const rows = stageExternal(target, plan.manifest, plan.rows);
  const checked = openExternal(target);
  assert.deepEqual([checked.questions.length, checked.references.length], [600, 15]);
  assert.deepEqual(inspectLocal(nativeFile).snapshot, local.snapshot, '原库记录在导入期间发生变化');
  console.log(JSON.stringify({ inserted: rows, counts: [600, 15] }));
}
