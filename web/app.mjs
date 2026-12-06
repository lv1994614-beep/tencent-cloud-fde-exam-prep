const view = document.querySelector('#view');
const notice = document.querySelector('#notice');
const letters = ['A', 'B', 'C', 'D'];
const modes = { home: '学习总览', chapter: '章节学习', focus: '专项强化', exam: '正式模考',
  wrong: '错题重练', course: '课程与知识点', bank: '题库审核', reference: '参考题存档',
  projects: '企业实战', external: '外部扩展题库' };
const labels = { draft: '待审核', approved: '已审核', pending: '待核实', rejected: '已退回' };
const typeName = { single: '单选题', multiple: '多选题' };
const topics = ['WorkBuddy', 'WMA', 'MCP', 'Harness', 'Agent Loop', 'PEV', 'L0—L4', 'Skill', '护栏'];
let data;
let page = 'home';
let session;
let index = 0;
let tick;
let timeDelta = 0;
let requestBusy = false;
let screen = 0;
let checkingTime = false;
let bankFilter = 'draft';
let searchPoints = '';
let focusRequest = '';
let chapterSource = 'all';
let modelName = localStorage.getItem('fde-model') ?? '';
let jobKey = localStorage.getItem('fde-job');
let polling = false;
const savedSession = 'fde-session';
const savedPosition = id => `fde-position:${id}`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const h = escape;
const pct = value => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const date = value => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(value);
const button = (label, action, value = '', tone = 'secondary') =>
  `<button type="button" class="${tone}" data-action="${action}" data-value="${h(value)}">${h(label)}</button>`;
const heading = (title, copy = '') => `<header class="heading"><h1>${h(title)}</h1>${copy ? `<p>${h(copy)}</p>` : ''}</header>`;
const table = (headers, rows) => `<div class="scroll"><table><thead><tr>${headers.map(label =>
  `<th scope="col">${h(label)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
  `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const quote = source => {
  if (!source) return '';
  const pdfPage = source.locator?.match(/PDF 第 (\d+) 页/)?.[1];
  const excerpt = source.locator?.includes('OCR') ? source.quote.replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '') : source.quote;
  return `<div class="meta">第 ${source.chapter ?? ''} 章 ${h(source.title)} ${h(source.locator)}
    ${pdfPage && source.pdf ? ` · <a href="/api/pdf/${h(source.courseId)}#page=${pdfPage}" target="_blank" rel="noopener">查看原页</a>` : ''}</div>
    <blockquote class="quote">${h(excerpt)}</blockquote>`;
};
const empty = text => `<p class="empty">${h(text)}</p>`;
const options = data => data.map(([value, label]) => `<option value="${h(value)}">${h(label)}</option>`).join('');
const domainName = domain => data.coverage.find(item => item.id === domain)?.name ?? '';
const scored = value => `${value.score} / ${value.max}`;

async function api(path, payload) {
  const response = await fetch(`/api/${path}`, payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function message(text, error = false) {
  notice.hidden = !text;
  notice.classList.toggle('bad', error);
  notice.textContent = text;
}

async function run(control, work) {
  if (requestBusy) return;
  requestBusy = true;
  message('');
  if (control) control.disabled = true;
  try { await work(); } catch (error) {
    message(error.message, true);
  } finally {
    requestBusy = false;
    if (control) control.disabled = false;
  }
}

function sync() {
  document.body.classList.toggle('exam-running', session?.mode === 'exam' && !session.report);
  document.querySelectorAll('nav button').forEach(item => {
    if (item.dataset.page === page && !session) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
}

function coverage() {
  return table(['考纲领域', '占比', '每卷', '知识点', '单选', '多选', '不同题组'], data.coverage.map(item => [
    h(item.name), `${item.weight}%`, item.count, item.points, item.single, item.multiple,
    `<strong class="${item.unique >= item.count ? 'good' : 'muted'}">${item.unique}</strong>`
  ]));
}

function history(items) {
  return items.length ? table(['交卷时间', '总分', '结果', '详情'], [...items].reverse().map(item => [
    date(item.date), item.score, item.passed ? '通过' : '未通过', button('查看报告', 'open-session', item.id, 'plain')
  ])) : empty('完成正式模考后，成绩将在这里按时间保存。');
}

function home() {
  const chapters = new Set(data.courses.map(course => course.chapter)).size;
  const active = data.active.find(item => item.mode === 'exam') ?? data.active.at(-1);
  return `${heading('学习总览', '查看课程覆盖与题库进度，继续上次练习。')}
    <section class="panel intro"><h2>腾讯云 FDE 认证备考</h2>
    <p>60 题，120 分钟，满分 100 分。70 分通过，个人目标 85 分。</p>
    ${active ? button('继续答题', 'open-session', active.id, 'action') :
      button(chapters ? '开始章节学习' : '录入课程', 'page', chapters ? 'chapter' : 'course', 'action')}</section>
    <div class="metrics">${[[`${chapters}/12`, '课程已录入'], [data.points.length, '知识点'],
      [data.approved, '可用模拟题'], [`${data.ready}/60`, '可按模考配额组卷']].map(([value, label]) =>
      `<div><strong>${value}</strong><span>${label}</span></div>`).join('')}</div>
    <div class="columns"><section class="panel"><h2>考纲覆盖</h2>${coverage()}</section>
    <section class="panel"><h2>模考成绩</h2>${history(data.history)}</section></div>`;
}

const courseChoices = () => {
  const externalChapters = Object.keys(data.external?.chapterPractice ?? {}).map(Number)
    .map(chapter => [chapter, `第 ${chapter} 章 · 外部题源`]);
  const localChapters = data.courses.map(course => [course.chapter, `第 ${course.chapter} 章 · ${course.title}`]);
  return [...new Map([...externalChapters, ...localChapters]).entries()].sort((a, b) => a[0] - b[0]);
};

function syncChapterPractice(form) {
  if (!form) return;
  const pool = form.elements.sourcePool.value;
  const pools = pool === 'external' ? data.external?.chapterPractice : pool === 'all' ?
    data.external?.allChapterPractice ?? data.chapterPractice : data.chapterPractice;
  const { available, min, max } = pools?.[form.elements.chapter.value] ?? { available: 0, min: 0, max: 0 };
  const count = form.elements.count;
  count.min = min;
  count.max = max;
  count.disabled = available === 0;
  count.readOnly = min === max;
  count.value = available ? min : '';
  form.querySelector('button[type=submit]').disabled = available === 0;
  const status = pool === 'external' ? '可试练的外部待审题' : '可用的已审核题';
  form.querySelector('#chapter-count-hint').textContent = available === 0 ?
    `本章暂无${status}。` : available < 10 ?
      `本章有 ${available} 道${status}，本次练习全部 ${available} 道。` :
      `本章可练 ${available} 道，可选 ${min === max ? `${min} 道` : `${min} 至 ${max} 道`}。`;
  form.querySelector('#external-practice-hint').hidden = pool !== 'external';
}

function sourceChoice(selected) {
  return `<label>题库来源<select name="sourcePool">
    ${[['all', '全部练习'], ['native', '原题库'], ['external', '外部扩展']].map(([value, label]) =>
      `<option value="${value}" ${selected === value ? 'selected' : ''} ${value === 'external' && !data.external ? 'disabled' : ''}>${label}</option>`).join('')}
  </select></label>`;
}

function practice(mode) {
  if (mode === 'exam') {
    const active = data.active.find(item => item.mode === 'exam');
    return `${heading(modes.exam, '试卷包含 40 道单选和 20 道多选，限时 120 分钟。')}
      <div class="columns"><section class="panel"><h2>开始考试</h2>
      <p>单选每题 1.5 分，多选每题 2 分。多选完全匹配得分，漏选或错选得 0 分（模拟评分规则）。</p>
      <p>满分 100 分，70 分通过，85 分为个人备考目标。交卷后查看答案和解析。</p>
      <p>每套试卷共 60 道自编模拟题。</p>
      ${active ? button('继续模考', 'open-session', active.id, 'action') :
        data.ready === 60 ? button('开始 120 分钟模考', 'start-exam', '', 'action') :
          `<p class="badge warn">当前可按配额组卷 ${data.ready} / 60 题</p><div>${button('查看题库审核', 'page', 'bank')}</div>`}
      </section><section class="panel"><h2>历次模考</h2>${history(data.history)}</section></div>
      <section class="panel"><h2>组卷配额</h2>${coverage()}</section>`;
  }
  if (mode === 'wrong') {
    const points = data.points.filter(point => point.wrong).sort((a, b) => b.priority - a.priority || b.wrong - a.wrong);
    return `${heading(modes.wrong, '优先练习出错知识点的新题。同一知识点在两道不同题目中连续答对后，复习优先级降低。')}
      <section class="panel"><h2>知识点复习队列</h2>
      ${points.length ? table(['知识点', '历史答错', '连续答对的不同题数', '优先级', '未做新题', '补题'], points.map(point => [
        h(point.name), point.wrong, point.streak, point.priority ? '优先复习' : '已降低', point.unused,
        button('生成新变式', 'generate-point', point.id, 'plain')
      ])) + button('开始错题重练', 'start-wrong', '', 'action') : empty('完成答题并产生错题后，这里会显示复习队列。')}
      </section><section class="panel" id="wrong-list"><h2>历史错题</h2></section>`;
  }
  const chapter = mode === 'chapter';
  return `${heading(modes[mode], chapter ? '通常练习 10 至 20 题。已审核题不足 10 道时，可练完本章现有题目。' : '按考纲领域或知识点筛选，逐题查看解析和原文。')}
    <section class="panel"><h2>${chapter ? '选择章节' : '选择练习范围'}</h2>
      ${chapter && !courseChoices().length ? empty('导入第一章原文并审核题目后即可开始。') + button('录入课程', 'page', 'course') :
        `<form data-form="practice"><input name="mode" type="hidden" value="${mode}">
        ${chapter ? `${sourceChoice(data.courses.length ? chapterSource : 'external')}
          <p id="external-practice-hint" class="badge warn" hidden>非官方模拟题。外部作者答案待核实，仅供试练。</p>
          <label>课程章节<select name="chapter" id="practice-chapter">${options(courseChoices())}</select></label>
          <label>题量<input name="count" type="number" aria-describedby="chapter-count-hint" required></label>
          <small id="chapter-count-hint" class="meta" aria-live="polite"></small>` :
          `<div class="row" aria-label="常见混淆主题">${topics.map(topic => button(topic, 'topic', topic)).join('')}</div>
          <label>考纲领域<select name="domain" id="focus-domain"><option value="">全部领域</option>${options(data.coverage.map(item => [item.id, item.name]))}</select></label>
          <label>搜索知识点<input type="search" id="focus-search" placeholder="输入术语或关键词"></label>
          <label>具体知识点<select name="pointId" id="focus-point">${pointOptions('', '', focusRequest)}</select></label>`}
        <div class="row"><button type="submit" class="action">开始答题</button></div></form>`}
    </section>`;
}

function pointOptions(domain, term = '', selected = '') {
  const search = term.toLowerCase().replace(/[—–-]/g, '');
  const points = data.points.filter(point => (!domain || point.domain === Number(domain)) &&
    `${point.name} ${point.fact}`.toLowerCase().replace(/[—–-]/g, '').includes(search));
  return `<option value="">${points.length ? '不限定知识点' : '暂无匹配知识点'}</option>` +
    points.map(point => `<option value="${h(point.id)}" ${selected === point.id ? 'selected' : ''}>
      第 ${point.chapter} 章 · ${h(point.name)}（${point.available} 题）</option>`).join('');
}

function coursePage() {
  return `${heading(modes.course, '保存完整原文，按章节追踪知识点、重要程度和题库覆盖。')}
    <div class="columns"><section class="panel"><h2>录入课程</h2>
      <form data-form="course">
        <label>章编号<input type="number" name="chapter" min="1" max="12" value="1" required></label>
        <label>章节标题<input name="title" required maxlength="160"></label>
        <label>完整课程原文<textarea name="text" rows="6" required></textarea></label>
        <label class="inline"><input type="checkbox" name="generate" ${modelName || data.model ? 'checked' : ''}> 保存后用本机 Ollama 提取知识点并生成待审核题</label>
        <div><button class="action">保存课程</button></div>
      </form>
      <details><summary>导入结构化 JSON</summary><form data-form="bundle">
        <label>课程资料包<input name="bundle" type="file" accept=".json,application/json" required></label>
        <div><button class="secondary">导入资料包</button></div></form></details>
    </section>
    <section class="panel"><h2>本地生成</h2><p class="meta">填写已安装的 Ollama 模型，点击章节的「生成题库」即可提取知识点并生成草稿。</p>
    <form data-form="model"><label>Ollama 模型名称<input name="model" value="${h(modelName || data.model)}" placeholder="如 qwen3:8b"></label><div><button class="secondary">保存模型名称</button></div></form>
    <p id="job-status" class="meta" role="status"></p></section></div>
    <section class="panel"><h2>课程原文</h2>
      ${data.courses.map(course => `<details data-course="${h(course.id)}"><summary>第 ${course.chapter} 章 · ${h(course.title)}</summary>
      <div class="row">${course.pdf ? `<a href="/api/pdf/${h(course.id)}" target="_blank" rel="noopener">查看原始 PDF</a>` : ''}
      ${button('生成题库', 'generate', course.id, 'plain')}</div><pre class="raw"></pre></details>`).join('') ||
      empty('课程原文将在这里按版本保留。')}</section>
    <section class="panel"><div class="row spread"><h2>知识点覆盖表</h2>
      <label>筛选知识点<input type="search" id="points-search" value="${h(searchPoints)}"></label></div>
      <div id="points-table">${pointTable()}</div></section>`;
}

function pointTable() {
  const points = data.points.filter(point => `${point.name} ${point.fact} ${point.id}`.toLowerCase().includes(searchPoints.toLowerCase()));
  return points.length ? table(['编号及知识点', '考纲领域', '类型', '重要度', '可练 / 待审', '已答 / 答错'], points.map(point => [
    `<details><summary>${h(point.id)} · ${h(point.name)}</summary><p>${h(point.fact)}</p>${point.sources.map(source => {
      const course = data.courses.find(item => item.id === source.courseId);
      return quote({ ...source, chapter: course.chapter, title: course.title, pdf: course.pdf });
    }).join('')}</details>`, h(domainName(point.domain)), h(point.category), `${point.importance} / 5`,
    `${point.available} / ${point.draftCount}`, `${point.attempts} / ${point.wrong}`
  ])) : empty('当前没有匹配的知识点。');
}

function explanation(question, selection) {
  const pending = question.status === 'pending' || question.sourceType && question.validationStatus !== 'verified';
  const keyLabel = pending ? '原标答案（待核实）' : '正确答案';
  const provenance = question.provenance ? `<p class="meta">非官方模拟题 · 来源 ${h(question.provenance.repository)} ·
    ${h(question.provenance.file)} · ${h(question.provenance.locator)} · ${h(question.provenance.commit.slice(0, 12))}</p>
    <p class="meta">${h(question.provenance.originalId ?? '')} ${h(question.provenance.license ?? '')}</p>
    <p>${h(question.provenance.explanation)}</p><p class="quote">${h(question.provenance.context)}</p>` : '';
  return `<div><p><strong>${keyLabel} ${question.options.flatMap((option, i) => option.correct ? [letters[i]] : []).join('、') || '待核实'}</strong>
      ${selection ? `<span class="meta">　你的答案 ${selection.map(i => letters[i]).join('、') || '未答'}</span>` : ''}</p>
      ${question.options.map((option, i) => `<div class="report-item">
        <strong class="${option.correct && !pending ? 'good' : 'muted'}">${letters[i]} · ${option.correct === null ? '待核实' : (pending ? '原标' : '') + (option.correct ? '正确' : '错误')}</strong>
        <span> ${h(option.text)}</span><p>${h(option.reason)}</p>${quote(option.source)}</div>`).join('')}
      <details><summary>${question.provenance ? '外部来源与原讲解' : '题目依据'}</summary>${provenance || quote(question.source)}</details></div>`;
}

function bankPage(questions) {
  const filtered = questions.filter(question => bankFilter === 'all' || question.status === bankFilter);
  return `${heading(modes.bank, '所有题目均为自编模拟题。核对题干条件、唯一答案组合、各选项原文证据及同义题组。')}
    <section class="panel"><div class="row spread"><h2>题库</h2>
    <label>审核状态<select id="bank-filter">${[['draft', '待审核'], ['approved', '已审核'], ['pending', '待核实'],
      ['rejected', '已退回'], ['all', '全部']].map(([value, label]) =>
      `<option value="${value}" ${value === bankFilter ? 'selected' : ''}>${label} (${value === 'all' ? questions.length : data.queue[value] ?? 0})</option>`).join('')}</select></label></div>
    ${filtered.map(question => bankItem(question, true)).join('') || empty('这个状态下暂无题目。')}</section>`;
}

function bankItem(question, review) {
  return `<details><summary>${h(question.stem)}</summary><p class="meta">自编模拟题 · ${typeName[question.type]} · 第 ${question.chapter} 章 ·
    ${h(domainName(question.domain))} · ${h(question.pointId)} · ${h(question.dimension)} · 难度 ${question.difficulty} / 5<br>
    ${labels[question.status]} · 历史正确率 ${pct(question.accuracy)}（${question.attempts} 次）· 曾答错 ${question.everWrong ? '是' : '否'}<br>
    题目 ID ${h(question.id)}</p>${question.concern ? `<p class="badge warn">${h(question.concern)}</p>` : ''}
    ${explanation(question)}
    ${review && question.status === 'draft' ? `<form data-form="review" data-id="${h(question.id)}">
      <label>同义题组<input name="family" value="${h(question.family)}"></label>
      <label class="inline"><input name="confirmed" type="checkbox"> 已核对原文、正确答案组合、适用条件与重复题</label>
      <label>审核意见（待核实或退回时必填）<input name="concern"></label>
      <div class="row"><button name="decision" value="approve" class="action">通过审核</button>
      <button name="decision" value="pending" class="secondary">标记待核实</button>
      <button name="decision" value="reject" class="secondary">退回重写</button></div></form>` : ''}</details>`;
}

function referencePage(refs) {
  return `${heading(modes.reference, '保存截图、题干、选项、答案和来源。存档用于出题风格分析。')}
    <div class="columns"><section class="panel"><h2>新增参考题</h2>
      <form data-form="reference"><label>来源<input name="origin" required></label><label>原始题干<textarea name="stem" required></textarea></label>
      <label>原始选项，每行一项<textarea name="options"></textarea></label><label>答案或核实状态<input name="answer" required></label>
      <label>参考题截图<input name="image" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>风格笔记<textarea name="notes" placeholder="记录题干场景、知识点深度、干扰项的适用条件"></textarea></label>
      <div><button class="action">保存参考题</button></div></form></section>
      <section class="panel"><h2>已存档</h2>${refs.map(ref => `<details data-reference="${ref.hasImage ? h(ref.id) : ''}">
        <summary>${h(ref.stem)}</summary><p class="meta">${h(ref.origin)}</p><ul>${ref.options.map(option => `<li>${h(option)}</li>`).join('')}</ul>
        <p>答案 ${h(ref.answer)}</p><p>${h(ref.notes)}</p>${ref.hasImage ? '<div class="image-slot"></div>' : ''}</details>`).join('') ||
        empty('暂无参考题截图或转录。')}</section></div>`;
}

function projectsPage(projects) {
  return `${heading(modes.projects, '独立记录客户场景、交付证据、验收标准和可复用资产。')}
    <div class="columns"><section class="panel"><h2>新增实战记录</h2>
    <form data-form="projects"><label>实战主题<input name="title" required></label><label>任务、验收与复盘<textarea name="plan" rows="7" required></textarea></label><div><button class="action">保存记录</button></div></form>
    </section><section class="panel"><h2>实战记录</h2>${projects.map(project => `<details><summary>${h(project.title)}</summary>
      <p class="meta">${date(project.created)}</p><div class="quote">${h(project.plan)}</div></details>`).join('') || empty('暂无实战记录。')}</section></div>`;
}

const assessmentNames = { external: '纯外部题库模考', mixed: '混合题库模考' };
const modeNames = { reference: '参考答案待核实', strict: '严格审核' };

function assessmentCard(source, mode) {
  const plan = data.external.assessment[source][mode];
  const ready = plan.total === 60;
  const { single, multiple } = plan.types;
  return `<details ${ready ? '' : 'class="meta"'}><summary>${modeNames[mode]} · ${plan.total}/60</summary>
    <p>可用原题 ${plan.sources.native} 道，外部题 ${plan.sources.external} 道。候选单选 ${single.available} 道、多选 ${multiple.available} 道。</p>
    ${plan.sourceRequirementUnmet ? `<p>${!plan.sources.external ? '外部核验题缺至少 1 道。' :
      !plan.sources.native ? '原题缺至少 1 道。' : '现有候选在配额与互斥条件下无法同时采用两类题源。'}</p>` : ''}
    <p>配额诊断缺口 · 单选 ${single.missing} 道，多选 ${multiple.missing} 道。</p>
    ${table(['考纲领域', '配额', '单选候选', '多选候选', '不同判断组', '示例缺口'], plan.domains.map(row => [
      h(domainName(row.id)), row.required, row.single, row.multiple, row.groups, row.missing
    ]))}
    <small>V2.0 规定各领域总题量，单选和多选配额在全卷计算。缺口为当前配额诊断的结果。</small>
    </details>${ready ? `<div class="row">${button(`开始${mode === 'reference' ? '参考测评' : '严格审核模考'}`,
      'start-assessment', `${source}:${mode}`, mode === 'reference' ? 'action' : 'secondary')}</div>` : ''}`;
}

function assessmentHistory(items) {
  if (!items.length) return empty('完成扩展或混合考试后，此处会显示记录。');
  return table(['交卷时间', '模式', '评分', '分数', '错题', '详情'], [...items].reverse().map(item => [
    date(item.date), assessmentNames[item.sourcePool], item.answerMode === 'reference' ? '参考分' : '核验成绩',
    item.score, item.wrong, button('查看报告', 'open-session', item.id, 'plain')
  ]));
}

function externalPage(questions, refs) {
  if (!data.external) return heading(modes.external) + empty('当前未启用外部扩展题库。');
  return `${heading(modes.external, 'metafeng/fde-mock-exam · AI 辅助编写 · 本机待审试练')}
    <section class="panel"><h2>外部扩展练习</h2>
      <p>已归档 ${data.external.total} 道模拟题，${data.external.preview} 道通过映射与结构预检，可单独试练。答案为上游提供，待核对课程原文。</p>
      ${button('选择外部章节练习', 'external-chapter', '', 'action')}</section>
    <section class="panel"><h2>外部题库审核状态</h2>
      <p>结构符合四选项 ${data.external.structural} 道 · 答案待核实 ${data.external.pendingAnswers} 道 · 答案已核实 ${data.external.verifiedAnswers} 道。</p>
      <p>参考题池 ${data.external.assessmentEligible} 道，覆盖 ${data.external.assessmentCoverage} 个主知识点。严格审核题池 ${data.external.verified} 道。</p>
      <p>参考测评按上游标注评分，参考分独立保存。两种评分模式均按 V2.0 组卷。</p>
      ${button('打开原题库模考', 'page', 'exam')}</section>
    ${data.external.assessment ? `<div class="columns">${['external', 'mixed'].map(source => `<section class="panel"><h2>${assessmentNames[source]}</h2>
      <p>非官方模拟题 · 40 道单选、20 道多选 · 120 分钟 · 70 分及格。</p>
      ${assessmentCard(source, 'reference')}${assessmentCard(source, 'strict')}</section>`).join('')}</div>` :
      '<p class="panel">扩展与混合模考当前已停用。</p>'}
    <section class="panel"><h2>扩展与混合模考历史</h2>${assessmentHistory(data.externalHistory)}</section>
    <section class="panel"><h2>参考材料候选（${refs.length}）</h2>
      <p>上游收录的模拟参考，来源和答案仍待独立核验。</p>
      ${refs.map(ref => `<details><summary>${h(ref.question)}</summary><p class="meta">${h(ref.source)} · 与本地参考精确匹配
        ${ref.duplicates.filter(item => item.source === 'local_reference' && item.category === 'exact').length} 条</p>
        <ol type="A">${ref.options.map(option => `<li>${h(option)}</li>`).join('')}</ol>
        <p>上游标注 ${h(ref.answer.map(index => letters[index]).join('、'))}</p></details>`).join('')}</section>
    <section class="panel"><details><summary>逐题归类（${questions.length}）</summary>
      ${table(['题干', '考纲领域', '课程', '主知识点', '置信度', '状态'], questions.map(item => [
        h(item.stem), h(domainName(item.domain)), h(item.location), h(item.point ?? '未映射'),
        h(item.confidence), item.validation === 'verified' ? '答案已核实' : item.assessmentEligible ? '结构通过 · 答案待核实' :
          h(!item.structural ? '结构需复核' : item.unmapped || '待审')
      ]))}</details></section>`;
}

async function show(next) {
  const version = ++screen;
  page = next;
  session = null;
  clearInterval(tick);
  data = await api('status');
  const active = data.active.find(item => item.mode === 'exam');
  if (active) return openSession(active.id);
  let markup;
  if (next === 'home') markup = home();
  else if (next === 'course') markup = coursePage();
  else if (next === 'bank') markup = bankPage(await api('bank'));
  else if (next === 'reference') markup = referencePage(await api('reference'));
  else if (next === 'projects') markup = projectsPage(await api('projects'));
  else if (next === 'external') markup = externalPage(...await Promise.all([api('external'), api('external/references')]));
  else markup = practice(next);
  if (version !== screen) return;
  view.innerHTML = markup;
  if (next === 'chapter') syncChapterPractice(view.querySelector('form[data-form="practice"]'));
  sync();
  if (next === 'wrong') {
    const questions = (await api('bank')).filter(question => question.everWrong);
    if (version !== screen) return;
    document.querySelector('#wrong-list').insertAdjacentHTML('beforeend', questions.map(question => bankItem(question, false)).join('') ||
      empty('暂无错题。'));
    await generateNeededVariant();
  }
  if (jobKey && next === 'course') pollGeneration();
}

function useSession(result) {
  if (!session || session.id !== result.id) {
    const previousIndex = Number(sessionStorage.getItem(savedPosition(result.id)));
    index = Number.isInteger(previousIndex) && previousIndex >= 0 && previousIndex < result.questions.length ? previousIndex : 0;
  }
  session = result;
  timeDelta = result.serverNow - Date.now();
  if (result.report) {
    if (localStorage.getItem(savedSession) === result.id) localStorage.removeItem(savedSession);
    sessionStorage.removeItem(savedPosition(result.id));
  }
  else localStorage.setItem(savedSession, result.id);
  renderSession();
}

async function openSession(id) {
  if (!data) data = await api('status');
  useSession(await api(`session/${id}`));
}

function renderSession() {
  sync();
  clearInterval(tick);
  if (session.report) {
    view.innerHTML = reportPage(session.report);
    return;
  }
  const question = session.questions[index];
  const isExam = session.mode === 'exam';
  const assessmentTitle = isExam ? assessmentNames[session.sourcePool] : '';
  const sourceLabel = question.sourceType ? 'metafeng/fde-mock-exam · 非官方模拟题' : '自编模拟题';
  const checked = Boolean(session.checked[index]);
  const selected = session.selections[index] ?? [];
  const answered = Object.values(session.selections).filter(value => value.length).length;
  view.innerHTML = `<header class="panel exam-head"><div class="row spread">
      <div><h2>${assessmentTitle || modes[session.mode]}</h2><div class="meta">${sourceLabel}${session.answerMode === 'reference' ? ' · 参考测评' : ''} · 已答 ${answered} / ${session.questions.length}</div></div>
      ${isExam ? '<div><div class="meta">剩余时间</div><time id="timer">--:--</time></div>' : button('暂离练习', 'page', 'home')}</div>
      <progress value="${answered}" max="${session.questions.length}" aria-label="答题进度"></progress></header>
    <div class="columns"><section class="panel"><div class="row spread">
      <span class="badge">${typeName[question.type]} · ${question.type === 'single' ? '1.5' : '2'} 分</span>
      <span class="meta">第 ${index + 1} / ${session.questions.length} 题</span></div>
      <h1 class="question-text">${h(question.stem)}</h1>
      <div role="group" aria-label="作答选项">${question.options.map((option, i) => `<label class="option">
        <input type="${question.type === 'single' ? 'radio' : 'checkbox'}" name="answer" value="${i}" ${selected.includes(i) ? 'checked' : ''} ${checked ? 'disabled' : ''}>
        <strong>${letters[i]}</strong><span>${h(option.text)}</span></label>`).join('')}</div>
      <div class="row actions">
        <button class="secondary" data-action="jump" data-value="${index - 1}" ${index === 0 ? 'disabled' : ''}>上一题</button>
        ${!isExam && !checked ? `<button class="action" data-action="check" ${selected.length ? '' : 'disabled'}>核对答案</button>` : ''}
        <button class="secondary" data-action="jump" data-value="${index + 1}" ${index + 1 === session.questions.length ? 'disabled' : ''}>下一题</button>
        ${!checked && selected.length ? button('清除选择', 'clear', '', 'plain') : ''}
        ${button(session.marked[index] ? '取消待检查' : '标为待检查', 'mark')}</div>
      ${checked ? explanation(question, selected) : ''}</section>
      <section class="panel"><h2>答题卡</h2><p class="meta">蓝底为已答，橙线为待检查。</p><div class="answer-sheet">
      ${session.questions.map((_, i) => `<button data-action="jump" data-value="${i}" class="${i === index ? 'current' : ''} ${session.selections[i]?.length ? 'answered' : ''} ${session.marked[i] ? 'flagged' : ''}"
        aria-label="第 ${i + 1} 题${session.selections[i]?.length ? '，已答' : ''}${session.marked[i] ? '，待检查' : ''}" ${i === index ? 'aria-current="step"' : ''}>${i + 1}</button>`).join('')}
      </div>${button(isExam ? '提前交卷' : '结束练习', 'submit', '', 'action')}</section></div>`;
  if (isExam) {
    updateClock();
    tick = setInterval(updateClock, 250);
  }
}

async function updateClock() {
  const remaining = Math.max(0, Math.ceil((session.deadline - Date.now() - timeDelta) / 1000));
  const display = document.querySelector('#timer');
  if (display) display.textContent = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  if (!remaining && !checkingTime && !requestBusy) {
    checkingTime = true;
    try {
      const result = await api(`session/${session.id}`);
      if (result.report) useSession(result);
      else timeDelta = result.serverNow - Date.now();
    } catch (error) { message(error.message, true); }
    finally { checkingTime = false; }
  }
}

function reportPage(report) {
  const exam = session.mode === 'exam';
  const assessment = exam && assessmentNames[session.sourcePool];
  const reference = report.scoreKind === 'reference';
  const external = session.sourcePool === 'external' || session.sourcePool === 'mixed';
  const latest = report.history.at(-1);
  const diff = latest ? report.score - latest.score : 0;
  return `${heading(exam ? assessment ? assessment + '成绩报告' : '模考成绩报告' : '练习报告', `${report.reason === 'timeout' ? '超时自动交卷' : '已交卷'} · ${date(report.date)}`)}
    ${external ? `<p class="badge warn">非官方模拟题${reference || !exam ? ' · 外部题按上游标注评估，答案待核实' : ''}</p>` : ''}
    ${session.blueprint ? `<p class="meta">组卷种子 ${h(session.blueprint.seed)} · ${h(session.blueprint.rules)}</p>` : ''}
    <div class="columns"><section class="panel"><div class="row spread"><div><div class="meta">${reference ? '参考分' : '总分'} · 正确率 ${pct(report.accuracy)}</div>
      <span class="score">${report.score}</span> / ${report.max}</div>
      ${exam ? `<div><strong class="${report.passed ? 'good' : 'bad'}">${reference ? report.passed ? '参考分达到 70' : '参考分未达 70' : report.passed ? '通过' : '未通过'}</strong>
        <div class="meta">合格线 70 · ${report.targetReached ? '已达到' : '个人目标'} 85 分</div></div>` : ''}</div>
      ${table(['题型', '正确 / 总数', '正确率', '分数'], Object.entries(report.types).map(([type, value]) => [
        typeName[type], `${value.correct} / ${value.total}`, pct(value.accuracy), scored(value)
      ]))}</section>
      <section class="panel"><h2>下一阶段重点复习</h2>${report.weakness.length ? `<ol>${report.weakness.map(point => `<li>
        <strong>${h(point.name)}</strong> · 第 ${point.chapter} 章 · 失 ${point.lost} 分
        <div class="meta">${h(reviewAdvice(point))} ${button('练习此知识点', 'focus-point', point.id, 'plain')}</div>
        ${point.source ? `<details><summary>查看复习依据</summary>${quote(point.source)}</details>` :
          '<span class="meta">上游讲解见错题解析。</span>'}</li>`).join('')}</ol>` : empty('本套试卷没有失分知识点。')}
      <div class="row">${assessment ? button('查看扩展模考历史', 'page', 'external') : button('错题重练', 'page', 'wrong')}${button('返回学习总览', 'page', 'home')}</div></section>
    </div><section class="panel"><h2>考纲领域得分</h2>
      ${table(['领域', '正确 / 总数', '分数'], report.domains.map(item => [h(item.name), `${item.correct} / ${item.total}`, scored(item)]))}
    </section>${exam ? `<section class="panel"><h2>历次模考对比</h2>
      <p class="meta">${latest ? `相较上次同模式 ${diff >= 0 ? '+' : ''}${diff} 分` : '这是此模式的首次考试。'}</p>${latest ? assessment ? assessmentHistory(report.history) : history(report.history) : ''}</section>` : ''}
    <section class="panel"><h2>错题与解析（${report.wrong.length}）</h2>
      ${report.wrong.map(i => `<details><summary>第 ${i + 1} 题 · ${h(session.questions[i].stem)}</summary>
      ${explanation(session.questions[i], session.selections[i] ?? [])}</details>`).join('') || empty('本次全部答对。')}</section>`;
}

function reviewAdvice(weakness) {
  const point = data.points.find(item => item.id === weakness.id);
  return {
    定义: '对照原文辨析相近术语及适用边界。',
    数字: '复核数值、单位及适用场景。',
    条件: '核对必要前提与例外条件。',
    操作步骤: '按原文复盘步骤顺序和进入条件。',
    注意事项: '回看触发风险的条件及对应处置。',
    判断原则: '复盘题干约束，并在另一场景测试判断。'
  }[point?.category] ?? '回看原文依据后练习一个新场景。';
}

async function generation(courseId, pointId) {
  const model = modelName || data.model;
  if (!model) throw new Error('请先在「课程与知识点」保存本机 Ollama 模型名称。');
  const job = await api('generate', { courseId, pointId, model });
  trackJob(job.id);
  message('已开始生成，请在「课程与知识点」查看进度。');
}

async function generateNeededVariant() {
  if (jobKey || !(modelName || data.model)) return;
  const point = data.points.filter(item => item.priority && !item.unused && !item.draftCount)
    .sort((a, b) => b.priority - a.priority || b.wrong - a.wrong).find(item =>
      localStorage.getItem(`fde-auto-variant:${item.id}`) !== String(item.wrong));
  if (!point) return;
  localStorage.setItem(`fde-auto-variant:${point.id}`, String(point.wrong));
  try { await generation(point.sources.at(-1).courseId, point.id); }
  catch (error) { message(error.message, true); }
}

function trackJob(id) {
  jobKey = id;
  localStorage.setItem('fde-job', id);
  pollGeneration();
}

async function pollGeneration() {
  if (polling || !jobKey) return;
  polling = true;
  try {
    const job = await api(`generate/${jobKey}`);
    const info = `已处理 ${job.completed} / ${job.total} 段 · 新增 ${job.points} 个知识点、${job.questions} 道题`;
    const element = document.querySelector('#job-status');
    if (element) element.textContent = info;
    if (job.state === 'running') {
      setTimeout(pollGeneration, 1500);
    } else {
      jobKey = null;
      localStorage.removeItem('fde-job');
      if (!session && (page === 'course' || page === 'bank')) await show(page);
      message(job.state === 'done' ? `生成完成。 ${info}` : `${job.error}。 ${info}`, job.state === 'failed');
    }
  } catch (error) {
    jobKey = null;
    localStorage.removeItem('fde-job');
    message(error.message, true);
  } finally { polling = false; }
}

document.addEventListener('click', event => {
  const control = event.target.closest('button[data-action],button[data-page]');
  if (!control) return;
  const { action = 'page', value, page: nav } = control.dataset;
  run(control, async () => {
    if (action === 'page') { focusRequest = ''; await show(value || nav); }
    if (action === 'focus-point') { focusRequest = value; await show('focus'); }
    if (action === 'open-session') await openSession(value);
    if (action === 'start-exam' || action === 'start-wrong') useSession(await api('session', { mode: action.slice(6) }));
    if (action === 'start-assessment') {
      const [sourcePool, answerMode] = value.split(':');
      useSession(await api('session', { mode: 'exam', sourcePool, answerMode }));
    }
    if (action === 'external-chapter') {
      chapterSource = 'external';
      await show('chapter');
    }
    if (action === 'jump') {
      index = Number(value);
      sessionStorage.setItem(savedPosition(session.id), index);
      renderSession();
      document.querySelector('.question-text')?.scrollIntoView({ block: 'nearest' });
    }
    if (action === 'clear') useSession(await api(`session/${session.id}/select`, { index, selection: [] }));
    if (action === 'mark') useSession(await api(`session/${session.id}/mark`, { index, marked: !session.marked[index] }));
    if (action === 'check') useSession(await api(`session/${session.id}/check`, { index, selection: session.selections[index] }));
    if (action === 'submit') {
      const unanswered = session.questions.length - Object.values(session.selections).filter(value => value.length).length;
      if (!unanswered || confirm(`还剩 ${unanswered} 题未答，确认现在交卷？`)) useSession(await api(`session/${session.id}/submit`, {}));
    }
    if (action === 'topic') {
      const input = document.querySelector('#focus-search');
      input.value = value;
      refreshFocus();
      const select = document.querySelector('#focus-point');
      if (select.options.length > 1) select.selectedIndex = 1;
      else message(`暂无与「${value}」匹配的知识点。`);
    }
    if (action === 'generate') await generation(value);
    if (action === 'generate-point') {
      const point = data.points.find(item => item.id === value);
      await generation(point.sources.at(-1).courseId, value);
    }
  });
});

const refreshFocus = () => {
  document.querySelector('#focus-point').innerHTML = pointOptions(
    document.querySelector('#focus-domain').value, document.querySelector('#focus-search').value);
};

document.addEventListener('input', event => {
  if (event.target.id === 'focus-search') refreshFocus();
  if (event.target.id === 'points-search') {
    searchPoints = event.target.value;
    document.querySelector('#points-table').innerHTML = pointTable();
  }
});

document.addEventListener('change', event => {
  const target = event.target;
  if (target.name === 'sourcePool') chapterSource = target.value;
  if (target.id === 'practice-chapter' || target.name === 'sourcePool') {
    message('');
    syncChapterPractice(target.form);
  }
  if (target.id === 'focus-domain') refreshFocus();
  if (target.id === 'bank-filter') {
    bankFilter = target.value;
    run(null, () => show('bank'));
  }
  if (target.name === 'answer' && session && !session.report) {
    if (requestBusy) { renderSession(); return; }
    const selection = [...document.querySelectorAll('input[name=answer]:checked')].map(option => Number(option.value));
    run(target, async () => {
      document.querySelectorAll('input[name=answer]').forEach(option => { option.disabled = true; });
      try { useSession(await api(`session/${session.id}/select`, { index, selection })); }
      catch (error) { renderSession(); throw error; }
      document.querySelector(`input[name="answer"][value="${target.value}"]`)?.focus({ preventScroll: true });
    });
  }
});

function imageData(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('参考题截图不能超过 5 MB');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

document.addEventListener('submit', event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const input = Object.fromEntries(new FormData(form));
  run(event.submitter, async () => {
    if (form.dataset.form === 'practice') useSession(await api('session', { ...input, count: Number(input.count) }));
    if (form.dataset.form === 'model') {
      modelName = input.model.trim();
      localStorage.setItem('fde-model', modelName);
      message('已保存模型名称。');
    }
    if (['course', 'bundle'].includes(form.dataset.form)) {
      const payload = form.dataset.form === 'bundle' ? JSON.parse(await input.bundle.text()) :
        { ...input, chapter: Number(input.chapter), generate: Boolean(input.generate), model: modelName || data.model };
      const result = await api('course', payload);
      await show('course');
      if (result.job) trackJob(result.job.id);
      message(`原文已保存。新增 ${result.newPoints} 个知识点、${result.newQuestions} 道题。${result.generationError ?? ''}`, Boolean(result.generationError));
    }
    if (form.dataset.form === 'review') {
      await api(`review/${form.dataset.id}`, { ...input, decision: event.submitter.value, confirmed: Boolean(input.confirmed) });
      await show('bank');
      message('已保存审核结果。');
    }
    if (form.dataset.form === 'reference') {
      await api('reference', { ...input, image: input.image.size ? await imageData(input.image) : '',
        options: input.options.split(/\r?\n/).map(text => text.trim()).filter(Boolean) });
      await show('reference');
      message('参考题已保存。');
    }
    if (form.dataset.form === 'projects') {
      await api('projects', input);
      await show('projects');
      message('实战记录已保存。');
    }
  });
});

document.addEventListener('toggle', async event => {
  const item = event.target;
  if (!item.open || item.dataset.loaded) return;
  try {
    if (item.dataset.course) {
      const source = await api(`course/${item.dataset.course}`);
      item.querySelector('pre').textContent = source.text;
      item.dataset.loaded = 'true';
    }
    if (item.dataset.reference) {
      const reference = await api(`reference/${item.dataset.reference}`);
      const image = new Image();
      image.src = reference.image;
      image.alt = '原始参考题截图';
      image.className = 'ref-image';
      item.querySelector('.image-slot').append(image);
      item.dataset.loaded = 'true';
    }
  } catch (error) { message(error.message, true); }
}, true);

run(null, async () => {
  if (new URLSearchParams(location.search).get('page') === 'external') {
    await show('external');
    return;
  }
  const previous = localStorage.getItem(savedSession);
  if (previous) {
    try { await openSession(previous); return; }
    catch { localStorage.removeItem(savedSession); }
  }
  await show('home');
});
