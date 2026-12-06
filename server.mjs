import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createStore, InputError } from './store.mjs';
import { id } from './exam.mjs';
import { generate } from './generate.mjs';
import { openExternal, openBundledExternal } from './external.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.FDE_PORT ?? 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('FDE_PORT must be an integer between 1 and 65535.');
const database = process.env.FDE_DB ?? resolve(root, 'data', 'fde.sqlite');
const externalFile = process.env.FDE_EXTERNAL_DB ?? resolve(dirname(database), 'external_metafeng.sqlite');
const external = openExternal(externalFile) ?? (process.env.FDE_EXTERNAL_DB === undefined ?
  openBundledExternal(new URL('./third-party/metafeng/questions.json', import.meta.url)) : null);
const store = createStore(database, external, { assessmentsEnabled: process.env.FDE_ASSESSMENTS !== 'off' });
const jobs = new Map();
const files = new Map([
  ['/', ['index.html', 'text/html']], ['/app.mjs', ['app.mjs', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]
]);

function send(res, status, payload, contentType = 'application/json') {
  res.writeHead(status, { 'Content-Type': `${contentType}; charset=utf-8`, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'" });
  res.end(contentType === 'application/json' ? JSON.stringify(payload) : payload);
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new InputError('请发送 JSON 数据');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 10 * 1024 * 1024) throw new InputError('导入数据不能超过 10 MB');
    chunks.push(chunk);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InputError('JSON 须为对象');
  return parsed;
}

function beginGeneration(input) {
  const course = store.getCourse(input.courseId);
  if (!course) throw new InputError('找不到要处理的课程');
  const model = input.model || process.env.FDE_MODEL;
  if (typeof model !== 'string' || !/^[\w.\-/:]{1,200}$/.test(model)) throw new InputError('请输入本机 Ollama 已安装的模型名称');
  if ([...jobs.values()].some(job => job.state === 'running')) throw new InputError('已有生成任务在运行');
  const job = { id: id(), state: 'running', completed: 0, total: 0, points: 0, questions: 0 };
  jobs.set(job.id, job);
  generate(store, course, model, job, input.pointId).then(() => { job.state = 'done'; }).catch(error => {
    job.state = 'failed';
    job.error = error.message;
  });
  return job;
}

const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) return send(res, 403, { error: '仅供本机访问' });
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(res, 403, { error: '仅接受本机网页请求' });
    const path = new URL(req.url, `http://${host}`).pathname;
    const [, api, route, key, action] = path.split('/');
    if (req.method === 'GET' && files.has(path)) {
      const [file, type] = files.get(path);
      return send(res, 200, await readFile(resolve(root, 'web', file)), type);
    }
    if (api !== 'api') return send(res, 404, { error: '页面不存在' });
    let result;
    if (req.method === 'GET') {
      if (route === 'status') result = { ...store.status(), model: process.env.FDE_MODEL ?? '' };
      if (route === 'course' && key) result = store.getCourse(key);
      if (route === 'bank') result = store.bank();
      if (route === 'reference') result = key ? store.getReference(key) : store.references();
      if (route === 'external') result = key === 'references' ? store.externalReferences() : store.externalCatalog();
      if (route === 'projects') result = store.projects();
      if (route === 'session' && key) result = store.sessionAction(key, 'read');
      if (route === 'generate' && key) result = jobs.get(key);
    }
    if (req.method === 'POST') {
      const input = await body(req);
      if (route === 'course') {
        result = store.importCourse({ ...input, pdf: false });
        if (input.generate === true) {
          try {
            result.job = beginGeneration({ courseId: result.courseId, model: input.model });
          } catch (error) {
            if (!(error instanceof InputError)) throw error;
            result.generationError = error.message;
          }
        }
      }
      if (route === 'review' && key) result = store.review(key, input);
      if (route === 'reference') result = store.reference(input);
      if (route === 'projects') result = store.addProject(input);
      if (route === 'session' && !key) result = store.start(input);
      if (route === 'session' && key && ['submit', 'select', 'mark', 'check'].includes(action)) {
        result = store.sessionAction(key, action, input);
      }
      if (route === 'generate') result = beginGeneration(input);
    }
    if (req.method === 'GET' && route === 'pdf' && /^[a-f\d]{64}$/.test(key ?? '') && store.getCourse(key)?.pdf) {
      const pdf = await readFile(resolve(dirname(database), 'sources', `${key}.pdf`));
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'X-Content-Type-Options': 'nosniff' });
      return res.end(pdf);
    }
    if (result === undefined) return send(res, 404, { error: '记录或接口不存在' });
    send(res, 200, result);
  } catch (error) {
    if (error instanceof InputError || error instanceof SyntaxError) return send(res, 400, { error: error.message });
    console.error(error);
    send(res, 500, { error: '本地服务处理失败，请查看启动窗口日志' });
  }
});

const sweep = setInterval(() => {
  try { store.expire(); } catch (error) { console.error(error); }
}, 1000);
sweep.unref();
server.listen(port, '127.0.0.1', () => console.log(`FDE 认证备考 · http://127.0.0.1:${port}`));
