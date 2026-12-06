import assert from 'node:assert/strict';
import test from 'node:test';
import { generate } from '../generate.mjs';
import { createStore } from '../store.mjs';

test('本地生成先校验引文，再追加待审题，针对错题可沿用知识点', async t => {
  const store = createStore(':memory:');
  try {
    const text = '课程测试夹具。验收需要冻结样本。';
    const source = { quote: '验收需要冻结样本。' };
    const point = { key: 'K1', domain: 7, name: '冻结样本', fact: source.quote, category: '条件', importance: 5, source };
    const options = ['冻结样本', '演示截图', '口头说明', '临时提示'].map((text, index) => ({
      text, correct: index === 0, reason: source.quote, source
    }));
    const question = { point: 'K1', family: '冻结样本', type: 'single', dimension: '业务场景', difficulty: 3,
      stem: '采购团队的验收依据是什么？', source, options };
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, request) => {
      requests.push({ url, request: JSON.parse(request.body) });
      const content = requests.length === 1 ? { points: [point], questions: [question] } :
        { points: [], questions: [{ ...question, stem: '客服试点如何保留评测依据？', status: 'pending',
          concern: '题干涉及原文未说明的口径', options: options.map(option => ({ text: option.text, correct: null })) }] };
      return { ok: true, json: async () => ({ message: { content: JSON.stringify(content) } }) };
    });
    store.reference({ origin: '截图测试', stem: '参考题原始题干', options: [], answer: '待核实' });
    const { courseId } = store.importCourse({ chapter: 7, title: '测试', text });
    const course = store.getCourse(courseId);
    const job = { questions: 0, points: 0, completed: 0 };
    await generate(store, course, 'mock-model', job);
    assert.equal(job.completed, 1);
    assert.equal(job.points, 1);
    assert.equal(job.questions, 1);
    assert.equal(store.status().queue.draft, 1);
    assert.equal(store.status().approved, 0);
    assert.equal(requests[0].url, 'http://127.0.0.1:11434/api/chat');
    assert.match(requests[0].request.messages[1].content, /参考题原始题干/);
    const pointId = store.status().points[0].id;
    await generate(store, course, 'mock-model', job, pointId);
    assert.equal(store.status().queue.pending, 1);
    assert.ok(store.bank().every(question => question.pointId === pointId));
    assert.equal(store.getCourse(courseId).text, text);
  } finally { store.close(); }
});
