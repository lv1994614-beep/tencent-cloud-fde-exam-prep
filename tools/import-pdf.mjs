import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../store.mjs';

const [chapterInput, title, pdf, transcription, supplemental] = process.argv.slice(2);
if (!chapterInput || !title || !pdf || !transcription) {
  console.error('node tools/import-pdf.mjs <chapter> <title> <original.pdf> <ocr.txt> [supplemental.json]');
  process.exit(1);
}
const chapter = Number(chapterInput);
const root = fileURLToPath(new URL('..', import.meta.url));
const filename = process.env.FDE_DB ?? resolve(root, 'data', 'fde.sqlite');
const ocr = readFileSync(transcription, 'utf8');
const pages = ocr.split('\f').map(page => page.trim());
if (!pages.at(-1)) pages.pop();
if (!pages.some(Boolean)) throw new Error('Missing OCR transcription');
const additional = supplemental ? JSON.parse(readFileSync(supplemental, 'utf8')) : {};
const transcribed = pages.map((page, index) => `【PDF 第 ${index + 1} 页】\n${page}`).join('\n\n');
const text = `【来源：原始 PDF 已存档。以下是可检索的 OCR 转录。】\n\n${transcribed}`;
const bundle = { chapter, title, text: additional.text ?? text,
  points: additional.points ?? [], questions: additional.questions ?? [] };
const courseId = createHash('sha256').update(JSON.stringify([chapter, bundle.text])).digest('hex');
const sourceDir = resolve(dirname(filename), 'sources');
const source = resolve(sourceDir, `${courseId}.pdf`);
mkdirSync(sourceDir, { recursive: true });
if (!readFileSync(pdf).subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Missing PDF signature');
try {
  copyFileSync(pdf, source, 1);
} catch (error) {
  if (error.code !== 'EEXIST' || !readFileSync(pdf).equals(readFileSync(source))) throw error;
}
const store = createStore(filename);
try {
  const result = store.importCourse({ ...bundle, pdf: true });
  console.log(JSON.stringify(result));
} finally { store.close(); }
