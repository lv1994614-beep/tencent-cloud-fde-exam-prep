import { createHash, randomInt, randomUUID } from 'node:crypto';

export const domains = [
  ['概览与方法论', 11.5, 7], ['腾讯云 AI 体系矩阵', 8.5, 5],
  ['人工智能工程', 10, 6], ['WorkBuddy 上手实操', 10, 6],
  ['企业后台与 WMA 配置实战', 10, 6], ['进场—挖真需求', 10, 6],
  ['交付—做成且验得动', 10, 6], ['沉淀—把经验变成组织资产', 10.5, 6],
  ['FDE 养成计划', 10, 6], ['安全治理与护栏', 9.5, 6]
].map(([name, weight, count], index) => ({ id: index + 1, name, weight, count }));
export const dimensions = ['知识记忆', '概念辨析', '业务场景', '操作流程', '错误排查', '方法论应用'];
export const categories = ['定义', '判断原则', '数字', '条件', '操作步骤', '注意事项'];
export const values = { single: 3, multiple: 4 }; // Half-point units.
export const examSeconds = 120 * 60;
export const passingScore = 70;
export const targetScore = 85;
export const id = randomUUID;
export const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export const sameAnswers = (actual, expected) => actual.length === expected.length && expected.every(item => actual.includes(item));
export const familyOf = question => `${question.domain}:${normalize(question.family)}`;

export function shuffle(items, chooseIndex = randomInt) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = chooseIndex(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

export function seededChooser(seed) {
  let counter = 0;
  return limit => {
    const bound = Math.floor(0x100000000 / limit) * limit;
    let value;
    do { value = createHash('sha256').update(`${seed}:${counter++}`).digest().readUInt32LE(); } while (value >= bound);
    return value % limit;
  };
}

export function nearDuplicate(first, second) {
  const left = normalize(first);
  const right = normalize(second);
  if (!left || !right) return false;
  if (left === right) return true;
  if (Math.min(left.length, right.length) < 12) return false;
  const grams = value => new Set(Array.from({ length: value.length - 2 }, (_, i) => value.slice(i, i + 3)));
  const a = grams(left);
  const b = grams(right);
  const intersection = [...a].filter(gram => b.has(gram)).length;
  return intersection / (a.size + b.size - intersection) >= 0.72;
}

// Maximum flow chooses one question per domain-local family and enforces both sets of quotas.
function selectForQuotas(questions, domainOrder, forced) {
  const graph = new Map();
  function connect(from, to, capacity, question) {
    const forward = { to, capacity, question };
    const reverse = { to: from, capacity: 0, reverse: forward };
    forward.reverse = reverse;
    for (const key of [from, to]) if (!graph.has(key)) graph.set(key, []);
    graph.get(from).push(forward);
    graph.get(to).push(reverse);
    return forward;
  }
  const pools = new Map();
  for (const question of questions) {
    const key = familyOf(question);
    if (!pools.has(key)) pools.set(key, new Map());
    const variants = pools.get(key);
    if (!variants.has(question.type)) variants.set(question.type, question);
  }
  domainOrder.forEach(domain => connect('source', `domain:${domain.id}`,
    domain.count - forced.filter(question => question.domain === domain.id).length));
  connect('single', 'sink', 40 - forced.filter(question => question.type === 'single').length);
  connect('multiple', 'sink', 20 - forced.filter(question => question.type === 'multiple').length);
  const selections = [];
  for (const [key, variants] of pools) {
    const family = `family:${key}`;
    const { domain } = variants.values().next().value;
    connect(`domain:${domain}`, family, 1);
    for (const [type, question] of variants) selections.push(connect(family, type, 1, question));
  }
  let total = forced.length;
  while (total < 60) {
    const previous = new Map([['source', null]]);
    const queue = ['source'];
    for (const node of queue) {
      if (previous.has('sink')) break;
      for (const edge of graph.get(node)) {
        if (!edge.capacity || previous.has(edge.to)) continue;
        previous.set(edge.to, edge);
        queue.push(edge.to);
      }
    }
    if (!previous.has('sink')) break;
    for (let node = 'sink'; node !== 'source';) {
      const edge = previous.get(node);
      edge.capacity--;
      edge.reverse.capacity++;
      node = edge.reverse.to;
    }
    total++;
  }
  return { total, questions: [...forced, ...selections.filter(edge => edge.capacity === 0).map(edge => edge.question)] };
}

function selectDistinctPaper(questions, domainOrder, best, required, forced = []) {
  const result = selectForQuotas(questions, domainOrder, forced);
  if (result.total <= best.total) return best;
  const used = new Map();
  for (const question of result.questions) {
    const key = question.examFamily;
    if (!key) continue;
    const other = used.get(key);
    if (other) {
      // Any valid answer must omit at least one of these domain-local assignments.
      // Either branch may still use questions in the local family that test a different decision.
      for (const conflict of [question, other]) {
        const family = familyOf(conflict);
        const candidates = questions.filter(item => item.examFamily !== key || familyOf(item) !== family);
        best = selectDistinctPaper(candidates, domainOrder, best, required, forced);
        if (best.total === result.total) break;
      }
      return best;
    }
    used.set(key, question);
  }
  const missing = required.find(source => !result.questions.some(question => Boolean(question.sourceType) === source));
  if (missing !== undefined) {
    for (const candidate of questions) {
      if (Boolean(candidate.sourceType) !== missing) continue;
      const candidates = questions.filter(item => familyOf(item) !== familyOf(candidate) &&
        (!candidate.examFamily || candidate.examFamily !== item.examFamily));
      best = selectDistinctPaper(candidates, domainOrder, best, required, [...forced, candidate]);
      if (best.total === result.total) break;
    }
    return best;
  }
  return result;
}

export function assemble(questions, chooseIndex = randomInt, { fixedDomainOrder = false, priority, requireBoth = false } = {}) {
  const candidates = shuffle(questions, chooseIndex);
  if (priority) candidates.sort((a, b) => priority(a) - priority(b));
  const domainOrder = fixedDomainOrder ? domains : shuffle(domains, chooseIndex);
  const result = selectDistinctPaper(candidates, domainOrder, { total: 0, questions: [] }, requireBoth ? [false, true] : []);
  return { ...result, questions: shuffle(result.questions, chooseIndex) };
}
