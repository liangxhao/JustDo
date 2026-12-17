import { createAppServerBinding, type AppServerBackend, type ChromeAppServerOptions } from '../clients/appServer/binding.js';
import type { AppServerConnectionContext } from '../clients/appServer/protocol/appServerProtocol.js';
import { activeTurn, chromeDisplay, chromeRetryStatus } from './chat-projection.js';
import { chromeQuestions } from './chat-questions.js';

export function createChromeAppServerBinding(backend: AppServerBackend, context: AppServerConnectionContext,
  options: ChromeAppServerOptions) {
  return createAppServerBinding(backend, context, {
    ...options, source: 'chrome',
    projection: { display: chromeDisplay, activeTurn, retryStatus: chromeRetryStatus },
    operations: peer => ({ ...chromeQuestions(peer), ...options.operations?.(peer) }),
  });
}
