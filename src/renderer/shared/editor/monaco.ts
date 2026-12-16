import * as monaco from 'monaco-editor';

const editorWorker = () => import('monaco-editor/esm/vs/editor/editor.worker.js?worker&inline');
const cssWorker = () => import('monaco-editor/esm/vs/language/css/css.worker.js?worker&inline');
const htmlWorker = () => import('monaco-editor/esm/vs/language/html/html.worker.js?worker&inline');
const jsonWorker = () => import('monaco-editor/esm/vs/language/json/json.worker.js?worker&inline');
const typeScriptWorker = () => import('monaco-editor/esm/vs/language/typescript/ts.worker.js?worker&inline');

const workerLoaders = new Map<string, typeof editorWorker>([
  ['css', cssWorker], ['less', cssWorker], ['scss', cssWorker],
  ['html', htmlWorker], ['handlebars', htmlWorker], ['razor', htmlWorker],
  ['json', jsonWorker], ['javascript', typeScriptWorker], ['typescript', typeScriptWorker],
]);

// Load only the worker Monaco requests as a local Blob URL allowed by the renderer CSP.
const environment = globalThis as typeof globalThis & { MonacoEnvironment?: monaco.Environment };
environment.MonacoEnvironment = {
  async getWorker(_moduleId, label) {
    const loadWorker = workerLoaders.get(label) ?? editorWorker;
    const { default: Worker } = await loadWorker();
    return new Worker();
  },
};

export function fileEditorLanguage(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  const languages = monaco.languages.getLanguages();
  const detected = languages.find(item => item.filenames?.some(file => file.toLowerCase() === name)) ??
    languages.find(item => item.extensions?.some(extension => name.endsWith(extension.toLowerCase())));
  return detected?.id ?? 'plaintext';
}

export { monaco };
