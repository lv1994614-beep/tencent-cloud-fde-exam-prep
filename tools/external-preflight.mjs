import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalize, nearDuplicate } from '../exam.mjs';
import { candidateBank, canonical, externalBank, previewEligible, repository, sha256 } from '../external.mjs';
import { chapterAliases } from './chapter-aliases.mjs';

const words = text => {
  const result = new Map();
  for (const token of text.normalize('NFKC').toLowerCase().match(/[a-z][a-z0-9_-]+|[\p{Script=Han}]+/gu) ?? []) {
    if (/^[a-z]/.test(token)) result.set(token, 2);
    else for (let i = 1; i < token.length; i++) result.set(token.slice(i - 1, i + 1), 1);
  }
  return result;
};
const aliases = new Map(chapterAliases.flatMap(group => group.map(key => [key, group[0]])));
const names = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const countBy = (items, predicate) => items.filter(predicate).length;
const isText = value => typeof value === 'string' && value.trim().length > 0;
const numeric = text => [...new Set(text.normalize('NFKC').match(/\d+(?:\.\d+)?\s*(?:%|ms\b|MB\b|GB\b|分钟|小时|天|周|岁|秒|项|级|次|个月|人月|倍)/gi) ?? [])];
const signature = options => Array.isArray(options) && options.every(isText) ? options.map(normalize).sort().join('|') : '';
const answerSignature = (options, answer) => Array.isArray(answer) && answer.every(i => isText(options?.[i])) ?
  answer.map(i => normalize(options[i])).sort().join('|') : null;
const isMatch = (a, b) => a !== '' && a === b;

export function readManifest(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.repo, repository);
  assert.match(manifest.sha, /^[a-f\d]{40}$/);
  assert.ok(manifest.downloadedAt);
  const files = new Map(manifest.files.map(item => [item.path, item]));
  for (const file of [...Array.from({ length: 10 }, (_, i) => `data/m${i}.json`), 'data/official.json', 'README.md']) {
    assert.equal(sha256(readFileSync(join(root, file))), files.get(file)?.sha256, file);
  }
  return manifest;
}

export function inspectLocal(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = ['courses', 'points', 'questions', 'references_archive', 'sessions', 'answers', 'projects'];
    const snapshot = {};
    const rows = {};
    for (const table of tables) {
      const values = db.prepare(`SELECT id,value FROM ${table} ORDER BY id`).all();
      snapshot[table] = { count: values.length, sha256: sha256(JSON.stringify(values)) };
      if (!['sessions', 'answers', 'projects'].includes(table)) rows[table] = values.map(row => JSON.parse(row.value));
    }
    return { rows, snapshot };
  } finally { db.close(); }
}

function mapper(points, courses) {
  const prepared = points.map(point => ({ ...point, nameWords: words(point.name), factWords: words(point.fact),
    sourceWords: words(point.sources.map(item => item.quote.replace(/\s+/g, '')).join('。')) }));
  const frequency = new Map();
  for (const point of prepared) for (const key of new Set([...point.nameWords.keys(), ...point.factWords.keys()])) {
    frequency.set(key, (frequency.get(key) ?? 0) + 1);
  }
  const weight = key => Math.log(1 + points.length / (1 + (frequency.get(key) ?? 0)));
  const similarity = (query, target) => {
    let top = 0, bottom = 0;
    for (const [key, strength] of target) {
      const w = weight(key) * strength;
      bottom += w;
      if (query.has(key)) top += w;
    }
    return bottom ? top / bottom : 0;
  };
  const chaptersIn = source => [...new Set([...source.matchAll(/第\s*(\d+|[一二三四五六七八九十]+)\s*章/g)]
    .map(match => Number(match[1]) || names.indexOf(match[1])).filter(chapter => courses.some(course => course.chapter === chapter)))];
  const localPages = courses.flatMap(course => {
    const parts = course.text.split(/【PDF 第 (\d+) 页】/);
    return parts.slice(1).flatMap((part, index) => index % 2 ? [] : [{ chapter: course.chapter, page: Number(part), body: parts[index + 2] }]);
  });
  return (item, domain) => {
    const src = String(item.src ?? '');
    const declared = chaptersIn(src);
    const sourceChapter = declared.length === 1 ? declared[0] : null;
    const none = reason => ({ chapter_id: sourceChapter, primary_knowledge_point_id: null, secondary_knowledge_point_ids: [],
      mapping_confidence: 0, mapping_status: 'unmapped', mapping_evidence: src, unmapped_reason: reason });
    if (!declared.length || !domain) return none('缺少可定位的本地章节或有效考纲领域');
    const candidates = prepared.filter(point => declared.includes(point.chapter) && point.domain === domain);
    if (!candidates.length) return none('出处章节内暂无同领域知识点可比对');
    const stem = words(`${item.k}。${item.q}`);
    const key = words(String(item.k ?? ''));
    const context = words(String(item.c ?? ''));
    const identity = normalize(`${item.k} ${item.q}`);
    const sourceLines = [...src.matchAll(/\b(\d{1,2})\.(\d{1,2})\b/g)].map(match => ({
      chapter: Number(match[1]), key: match[0], pattern: new RegExp(`^\\s*${match[1]}\\s*[.．]\\s*${match[2]}(?!\\d)`, 'm')
    }));
    const localSections = sourceLines.flatMap(section => localPages.filter(page =>
      page.chapter === section.chapter && section.pattern.test(page.body)).map(page => ({ ...page, key: section.key })));
    const faq = [...src.matchAll(/Q\s*(\d+)/gi)].map(match => match[1]);
    const localFaq = faq.flatMap(number => localPages.filter(page => page.chapter === 12 &&
      new RegExp(`^\\s*Q\\s*${number}(?!\\d)`, 'im').test(page.body)).map(page => ({ ...page, key: `Q${number}` })));
    const anchors = [...localSections, ...localFaq];
    const ranked = candidates.map(point => {
      const name = normalize(point.name);
      const direct = name.length >= 4 && identity.includes(name);
      const lexical = .36 * similarity(stem, point.nameWords) + .22 * similarity(key, point.factWords) +
        .19 * similarity(stem, point.factWords) + .15 * similarity(context, point.factWords) + .08 * similarity(stem, point.sourceWords);
      const headingMatch = anchors.some(anchor => anchor.chapter === point.chapter &&
        point.sources.some(citation => Number(citation.locator.match(/PDF 第 (\d+) 页/)?.[1]) === anchor.page));
      return { point, score: lexical + (direct ? .24 : 0) + (headingMatch ? .045 : 0), direct };
    }).sort((a, b) => b.score - a.score || Number(b.direct) - Number(a.direct) || a.point.id.localeCompare(b.point.id));
    const top = ranked[0];
    const keyOf = rank => aliases.get(rank.point.id) ?? rank.point.id;
    const runner = ranked.find(rank => keyOf(rank) !== keyOf(top));
    const margin = top.score - (runner?.score ?? 0);
    const clear = top.score >= .34 && margin >= .075 || top.direct && top.score >= .5 && margin >= .055;
    const confidence = Math.round(Math.min(.95, .32 + top.score * .63 + margin * .35) * 100) / 100;
    const trace = anchors.length ? anchors.map(anchor => `${anchor.key} PDF第${anchor.page}页`).join('、') : '小节标题未在 OCR 中定位，按出处章与正文线索比较';
    const evidence = `${src} | ${trace} | 比较 k/q/c、知识点名称与事实、原文摘录 | ${top.point.id} ${top.point.name} (${top.score.toFixed(3)}) | ${top.point.sources.map(ref => ref.locator).join('、')}${runner ? ` | 次选 ${runner.point.id} (${runner.score.toFixed(3)})` : ''}`;
    if (!clear || confidence < .65) return { ...none(margin < .075 ? '多个知识点相近，需人工确定主知识点' : '证据不足或 158 个知识点暂无足够匹配'), mapping_confidence: Math.min(.64, confidence), mapping_evidence: evidence };
    return { chapter_id: top.point.chapter, primary_knowledge_point_id: top.point.id,
      secondary_knowledge_point_ids: ranked.slice(1).filter(rank => keyOf(rank) !== keyOf(top) && rank.direct && rank.score >= .44)
        .slice(0, 2).map(rank => rank.point.id),
      mapping_confidence: confidence, mapping_status: 'mapped', mapping_evidence: evidence, unmapped_reason: '' };
  };
}

function issuesOf(item, courseText, official) {
  const issues = [];
  const add = (code, detail, blocksPractice = false) => issues.push({ code, detail, blocksPractice });
  const required = ['q', 'k', 'e', 'c', 'src'];
  if (!required.every(key => isText(item[key]))) add('missing_field', '缺少题干、知识点、简述、讲解或出处', true);
  if (official ? item.set !== 'official' : !Number.isInteger(item.set) || item.set < 1 || item.set > 10) {
    add('invalid_set', '来源批次超出允许范围', true);
  }
  if (!Array.isArray(item.o) || !item.o.every(isText) || new Set(item.o.map(normalize)).size !== item.o.length) {
    add('invalid_options', '选项为空、重复或无法解析', true);
  }
  if (item.o?.length !== 4) add('option_count', `原始选项数 ${item.o?.length ?? 0}，现有练习支持四选项`, true);
  if (!Array.isArray(item.x) || item.x.length !== item.o?.length || !item.x.every(isText)) add('explanation_alignment', '选项与解析未一一对位', true);
  const validAnswers = Array.isArray(item.a) && new Set(item.a).size === item.a.length &&
    item.a.every(index => Number.isInteger(index) && index >= 0 && index < item.o?.length) &&
    (item.t === 's' && item.a.length === 1 || item.t === 'm' && item.a.length >= 2);
  if (!validAnswers) add('invalid_answer', '题型与 0 基答案数量或范围不符', true);
  if (validAnswers && Array.isArray(item.x)) for (const [index, reason] of item.x.entries()) {
    const label = /^\s*(正确|错误)\s*[:：。]/.exec(reason)?.[1];
    if (label && (label === '正确') !== item.a.includes(index)) add('answer_explanation_conflict', `选项 ${index + 1} 的解析判定与答案冲突`, true);
  }
  if (!courseText) add('source_unverified', '出处未唯一定位到本地章节文本', true);
  if (validAnswers && courseText) {
    const accepted = item.a.map(i => item.o[i]).join('。');
    const missing = numeric(accepted).filter(value => !normalize(courseText).includes(normalize(value)));
    if (missing.length) add('numeric_unverified', `当前章转录未找到正确项数字线索 ${missing.join('、')}，核对原图和条件`, true);
    if (/agent[ -]created\s*:\s*true/i.test(accepted)) add('known_field_risk', '正确项使用疑似错误的 agent_created 字段拼写', true);
  }
  if (validAnswers && item.t === 's' && item.o.length >= 2) {
    const chosen = item.o[item.a[0]].length;
    const other = Math.max(...item.o.filter((_, i) => i !== item.a[0]).map(option => option.length));
    if (chosen > other * 1.7 && chosen - other >= 14) add('long_key_hint', '正确选项明显较长，人工检查提示性');
  }
  for (const [i, option] of (item.o ?? []).entries()) {
    if (!isText(option)) continue;
    if (/一律|无论如何|百分之百|永远|一概/.test(option)) add('distractor_scope', `选项 ${i + 1} 含绝对化表述，检查适用条件`);
    for (const [j, other] of item.o.slice(0, i).entries()) {
      const a = normalize(option), b = normalize(other);
      if (a.length >= 8 && b.length >= 8 && (a.replace(/不|无/, '') === b || b.replace(/不|无/, '') === a)) {
        add('opposing_options', `选项 ${j + 1}、${i + 1} 近似只有肯否差异，核对条件与正确组合`,
          validAnswers && item.a.includes(i) && item.a.includes(j));
      }
    }
  }
  return issues;
}

function indexed(item) {
  return { ...item, stemKey: normalize(item.stem ?? ''), optionsKey: signature(item.options),
    answerKey: answerSignature(item.options, item.answer), observedKey: answerSignature(item.options, item.observed),
    stemWords: words(String(item.stem ?? '')) };
}

function duplicatesOf(item, others) {
  const indexedItem = indexed({ stem: item.original.q, options: item.original.o, answer: item.original.a });
  return others.flatMap(other => {
    const sameStem = isMatch(indexedItem.stemKey, other.stemKey);
    const sameOptions = isMatch(indexedItem.optionsKey, other.optionsKey);
    const shared = indexedItem.optionsKey.split('|').filter(option => option && other.optionsKey.split('|').includes(option)).length;
    const near = !sameStem && (nearDuplicate(indexedItem.stemKey, other.stemKey) ||
      sameOptions && indexedItem.stemKey.length >= 14 && other.stemKey.length >= 14 &&
      (indexedItem.stemKey.includes(other.stemKey) || other.stemKey.includes(indexedItem.stemKey)));
    const samePoint = item.primary_knowledge_point_id && other.pointId === item.primary_knowledge_point_id;
    const sharedTerms = samePoint ? [...indexedItem.stemWords.keys()].filter(term => other.stemWords.has(term)).length : 0;
    const semanticCandidate = samePoint && sharedTerms >= 5 &&
      2 * sharedTerms / (indexedItem.stemWords.size + other.stemWords.size) >= .38;
    if (!sameStem && !near && !semanticCandidate) return [];
    const exact = sameStem && sameOptions;
    const conflict = sameOptions && other.answerKey !== null && indexedItem.answerKey !== null && other.answerKey !== indexedItem.answerKey;
    const comparison = conflict ? 'conflict' : sameOptions && other.answerKey && indexedItem.answerKey ? 'agree' :
      sameOptions && other.observedKey && indexedItem.answerKey ? other.observedKey === indexedItem.answerKey ?
        'matches_unverified_selection' : 'differs_from_unverified_selection' : 'not_comparable';
    return [{ with: other.id, source: other.source, category: exact ? 'exact' : sameStem || near ? 'near' : 'semantic_candidate',
      answerComparison: comparison, blocksPractice: exact || conflict || sameStem || shared >= 3 }];
  });
}

export function buildPlan(root, native) {
  const manifest = readManifest(root);
  const map = mapper(native.points, native.courses);
  const summarize = [];
  const rows = [];
  for (let index = 0; index <= 10; index++) {
    const official = index === 10;
    const source_file = official ? 'data/official.json' : `data/m${index}.json`;
    const input = JSON.parse(readFileSync(join(root, source_file), 'utf8'));
    const actual = [input.length, countBy(input, item => item.t === 's'), countBy(input, item => item.t === 'm')];
    const expected = [[70, 50, 20], [50, 30, 20]][index] ?? (official ? [15, 10, 5] : [60, 40, 20]);
    assert.deepEqual(actual, expected, `源文件题量不符，停止导入 ${source_file}`);
    summarize.push({ source_file, actual });
    for (const [source_item_index, original] of input.entries()) {
      const hash = sha256(canonical(original));
      const bank = official ? candidateBank : externalBank;
      const domain = official ? Number.isInteger(original.m) && original.m >= 0 && original.m <= 9 ? original.m + 1 : null : index + 1;
      const mapping = map(original, domain);
      const courseText = native.courses.filter(course => mapping.chapter_id === course.chapter).map(course => course.text).join('\n');
      rows.push({ id: `metafeng-${sha256(canonical([manifest.sha, source_file, source_item_index, hash]))}`,
        bank, source_repository: repository, source_commit: manifest.sha, source_file, source_set: original.set,
        source_type: official ? 'unverified_reference_candidate' : 'third_party_ai_mock', source_item_index,
        source_data_sha256: hash, exam_domain_id: domain, ...mapping, validation_status: 'pending_review',
        course_verification: 'not_verified', import_status: 'staged', eligible_for_official_mock: false,
        eligible_for_external_mock: false, issues: issuesOf(original, courseText, official), duplicates: [], original });
    }
  }
  const originals = native.questions.map(item => indexed({ id: item.id, source: 'native', stem: item.stem,
    pointId: item.pointId, options: item.options.map(option => option.text),
    answer: item.status === 'approved' ? item.options.flatMap((option, i) => option.correct ? [i] : []) : null }));
  const references = native.references_archive.map(item => indexed({ id: item.id, source: 'local_reference', stem: item.stem,
    options: item.options, answer: item.verifiedAnswer ? String(item.verifiedAnswer).match(/[A-D]/g)?.map(x => x.charCodeAt(0) - 65) : null,
    observed: typeof item.selected === 'string' ? item.selected.match(/[A-D]/g)?.map(x => x.charCodeAt(0) - 65) : null }));
  // Match all pairs but keep the earliest compatible source version as the primary preview candidate.
  const prior = [...originals, ...references, ...rows.filter(item => item.bank === candidateBank).map(item => indexed({
    id: item.id, source: candidateBank, stem: item.original.q, options: item.original.o, answer: null
  }))];
  const byId = new Map(rows.map(item => [item.id, item]));
  for (const item of rows) {
    const matches = duplicatesOf(item, prior.filter(entry => entry.id !== item.id &&
      (item.bank !== candidateBank || ['native', 'local_reference'].includes(entry.source))));
    item.duplicates.push(...matches);
    for (const match of matches.filter(match => match.source === externalBank)) {
      byId.get(match.with).duplicates.push({ ...match, with: item.id, blocksPractice: match.answerComparison === 'conflict' });
    }
    if (item.bank === externalBank) prior.push(indexed({ id: item.id, source: externalBank, stem: item.original.q,
      pointId: item.primary_knowledge_point_id, options: item.original.o, answer: item.original.a }));
  }
  return { manifest, rows, counts: summarize };
}

const csvCell = value => {
  const cell = String(value ?? '');
  const safe = /^[=+@-]/.test(cell) ? "'" + cell : cell;
  return `"${safe.replaceAll('"', '""')}"`;
};
function writeCsv(folder, name, rows, fields) {
  writeFileSync(join(folder, name), '\uFEFF' + [
    fields.map(csvCell).join(','), ...rows.map(row => fields.map(field => csvCell(row[field])).join(','))
  ].join('\r\n') + '\r\n');
}

export function writeAudit(folder, plan, local) {
  mkdirSync(folder, { recursive: true });
  const { rows, manifest, counts } = plan;
  const external = rows.filter(row => row.bank === externalBank);
  const records = rows.map(row => ({ ...row, preview: row.bank === externalBank && Boolean(previewEligible(row)),
    topic: row.original.k, type: row.original.t, course: row.original.src,
    issue_codes: row.issues.map(item => item.code).join(' | '),
    issue_details: row.issues.map(item => item.detail).join(' | ') }));
  const fields = ['id', 'bank', 'source_file', 'source_set', 'source_item_index', 'source_data_sha256', 'source_commit', 'type', 'topic', 'course',
    'exam_domain_id', 'chapter_id', 'primary_knowledge_point_id', 'secondary_knowledge_point_ids', 'mapping_status', 'mapping_confidence',
    'mapping_evidence', 'unmapped_reason', 'validation_status', 'course_verification', 'preview', 'issue_codes', 'issue_details'];
  writeCsv(folder, '逐题映射.csv', records, fields);
  writeCsv(folder, '待审与未映射.csv', records, fields);
  const duplicateFields = ['id', 'with', 'source', 'category', 'answerComparison', 'blocksPractice'];
  const pairs = new Map();
  for (const row of rows) for (const match of row.duplicates) {
    const key = [row.id, match.with].sort().join('|');
    if (!pairs.has(key)) pairs.set(key, { id: row.id, ...match });
  }
  const duplicates = [...pairs.values()];
  writeCsv(folder, '重复题.csv', duplicates, duplicateFields);
  const conflicts = duplicates.filter(row => row.answerComparison === 'conflict');
  writeCsv(folder, '答案冲突.csv', conflicts, duplicateFields);
  const coverage = local.rows.points.map(point => ({ id: point.id, chapter: point.chapter, domain: point.domain, name: point.name,
    native: countBy(local.rows.questions, row => row.pointId === point.id && row.status === 'approved'),
    mapped: countBy(external, row => row.primary_knowledge_point_id === point.id),
    preview: countBy(external, row => row.primary_knowledge_point_id === point.id && previewEligible(row)),
    officialEligibleAdded: 0 }));
  writeCsv(folder, '知识点覆盖前后.csv', coverage, ['id','chapter','domain','name','native','mapped','preview','officialEligibleAdded']);
  const summary = { commit: manifest.sha, downloadedAt: manifest.downloadedAt, counts, native: local.snapshot,
    mapped: countBy(external, row => row.mapping_status === 'mapped'), preview: countBy(external, previewEligible),
    referenceMapped: countBy(rows, row => row.bank === candidateBank && row.mapping_status === 'mapped'),
    issues: Object.fromEntries([...Map.groupBy(rows.flatMap(row => row.issues), issue => issue.code)].map(([code, entries]) => [code, entries.length])),
    duplication: { localExact: countBy(duplicates, d => d.source === 'native' && d.category === 'exact'),
      localReferenceExact: countBy(duplicates, d => d.source === 'local_reference' && d.category === 'exact'),
      externalExact: countBy(duplicates, d => d.source === externalBank && d.category === 'exact'),
      near: countBy(duplicates, d => d.category === 'near'),
      semanticCandidates: countBy(duplicates, d => d.category === 'semantic_candidate'),
      observedDifferences: countBy(duplicates, d => d.answerComparison === 'differs_from_unverified_selection'),
      conflicts: conflicts.length },
    modules: counts.map(({ source_file, actual }) => {
      const bucket = rows.filter(row => row.source_file === source_file);
      return { source_file, actual, mapped: countBy(bucket, row => row.mapping_status === 'mapped'),
        preview: countBy(bucket, row => row.bank === externalBank && previewEligible(row)) };
    }),
    coverage: { native: countBy(coverage, p => p.native), mapped: countBy(coverage, p => p.mapped),
      unionMapped: countBy(coverage, p => p.native || p.mapped), unionPreview: countBy(coverage, p => p.native || p.preview) }
  };
  writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}
