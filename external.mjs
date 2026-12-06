import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalize } from './exam.mjs';

export const repository = 'metafeng/fde-mock-exam';
export const externalBank = 'external_metafeng';
export const candidateBank = 'reference_official_candidate';
export const sha256 = input => createHash('sha256').update(input).digest('hex');

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

const versionIdentity = manifest => canonical([
  manifest.repo, manifest.sha, (manifest.files ?? []).map(file => [file.path, file.sha256]).sort(([a], [b]) => a.localeCompare(b))
]);

export function stageExternal(filename, manifest, records, checkDuringImport = () => {}) {
  const db = new DatabaseSync(filename);
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('courses','answers','sessions')").get()) {
      throw new Error('目标包含原库业务表，扩展导入只接受独立 SQLite');
    }
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE IF NOT EXISTS external_versions (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS external_metafeng (id TEXT PRIMARY KEY, commit_sha TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reference_official_candidate (id TEXT PRIMARY KEY, commit_sha TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS external_active (singleton INTEGER PRIMARY KEY CHECK(singleton=1), commit_sha TEXT NOT NULL);
    `);
    const previous = db.prepare('SELECT value FROM external_versions WHERE id=?').get(manifest.sha);
    if (previous && versionIdentity(JSON.parse(previous.value)) !== versionIdentity(manifest)) {
      throw new Error('该提交的源文件指纹发生变化');
    }
    db.prepare('INSERT OR IGNORE INTO external_versions VALUES(?,?)').run(manifest.sha, JSON.stringify(manifest));
    const counts = { [externalBank]: 0, [candidateBank]: 0 };
    for (const table of [externalBank, candidateBank]) {
      const insert = db.prepare(`INSERT OR IGNORE INTO ${table} VALUES(?,?,?)`);
      const stored = db.prepare(`SELECT value FROM ${table} WHERE id=?`);
      for (const row of records.filter(item => item.bank === table)) {
        if (row.source_commit !== manifest.sha) throw new Error('提交与源题版本不一致');
        const result = insert.run(row.id, manifest.sha, JSON.stringify(row));
        if (!result.changes && JSON.parse(stored.get(row.id).value).source_data_sha256 !== row.source_data_sha256) {
          throw new Error(`来源 ID 冲突 ${row.id}`);
        }
        counts[table] += result.changes;
        checkDuringImport(row);
      }
    }
    db.prepare('INSERT INTO external_active VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET commit_sha=excluded.commit_sha')
      .run(manifest.sha);
    db.exec('COMMIT');
    return counts;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally { db.close(); }
}

export function openExternal(filename) {
  if (!filename || !existsSync(filename)) return null;
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const read = table => db.prepare(`SELECT value FROM ${table} WHERE commit_sha =
      (SELECT commit_sha FROM external_active WHERE singleton=1) ORDER BY rowid`).all().map(row => JSON.parse(row.value));
    return { questions: read(externalBank), references: read(candidateBank) };
  } finally { db.close(); }
}

export function openBundledExternal(filename) {
  if (!existsSync(filename)) return null;
  const questions = JSON.parse(readFileSync(filename, 'utf8'));
  if (!Array.isArray(questions) || questions.some(row => row.bank !== externalBank ||
    row.source_type !== 'third_party_ai_mock' || row.validation_status !== 'pending_review' ||
    sha256(canonical(row.original)) !== row.source_data_sha256)) {
    throw new Error('随附扩展题库校验失败');
  }
  return { questions, references: [], bundled: true };
}

export function previewEligible(row) {
  return row.validation_status !== 'rejected' && row.primary_knowledge_point_id && row.mapping_confidence >= 0.65 &&
    row.issues.every(issue => !issue.blocksPractice) && row.duplicates.every(match => !match.blocksPractice);
}

export function assessmentStructure(row) {
  const item = row.original;
  return Boolean(row.source_type === 'third_party_ai_mock' &&
    Number.isInteger(row.exam_domain_id) && row.exam_domain_id >= 1 && row.exam_domain_id <= 10 &&
    [item.q, item.k, item.e, item.c, item.src].every(value => typeof value === 'string' && value.trim()) &&
    Array.isArray(item.o) && item.o.length === 4 && item.o.every(value => typeof value === 'string' && value.trim()) &&
    new Set(item.o.map(normalize)).size === 4 &&
    Array.isArray(item.x) && item.x.length === 4 && item.x.every(value => typeof value === 'string' && value.trim()) &&
    Array.isArray(item.a) && new Set(item.a).size === item.a.length &&
    item.a.every(index => Number.isInteger(index) && index >= 0 && index < 4) &&
    (item.t === 's' && item.a.length === 1 || item.t === 'm' && item.a.length >= 2));
}

export function assessmentEligible(row) {
  return ['pending_review', 'verified'].includes(row.validation_status) &&
    assessmentStructure(row) && Boolean(previewEligible(row));
}

export function externalQuestion(row) {
  return {
    id: row.id, chapter: row.chapter_id, domain: row.exam_domain_id, pointId: row.primary_knowledge_point_id,
    family: `external:${normalize(row.original.k)}`,
    sourceType: row.source_type, validationStatus: row.validation_status, stem: row.original.q, topic: row.original.k,
    type: row.original.t === 's' ? 'single' : 'multiple',
    options: row.original.o.map((text, i) => ({ text, reason: row.original.x[i], correct: row.original.a.includes(i) })),
    provenance: { locator: row.original.src, file: row.source_file, commit: row.source_commit,
      repository: row.source_repository, itemIndex: row.source_item_index,
      originalId: row.original.id ?? `${row.source_file}#${row.source_item_index}`,
      license: row.license ?? '上游根目录未声明许可证',
      explanation: row.original.e, context: row.original.c }
  };
}
