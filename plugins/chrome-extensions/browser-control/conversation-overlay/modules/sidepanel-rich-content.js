/* global navigator */
import { createMarkdownRenderer, renderMarkdownHtml } from './sidepanel-markdown.js';
import { installMessageFileLinks, messageFileTarget, parseMessageFileDestination } from './sidepanel-file-links.js';
import { renderFileIcon } from './sidepanel-file-icons.js';
import { sidePanelText as t } from './sidepanel-i18n.js';

const language = () => navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
const label = (zh, en) => language() === 'zh' ? zh : en;
const safeImage = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/u;
const imageRetries = new WeakMap();
const localLinks = createMarkdownRenderer(markdown => {
  installMessageFileLinks(markdown);
  const escape = markdown.utils.escapeHtml;
  const link = markdown.renderer.rules.link_open;
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const href = token.attrGet('href');
    const reference = messageFileTarget(token) ?? (href && parseMessageFileDestination(href, href));
    if (reference && env.registerFile) {
      return '<a class="chrome-message-file-link" role="button" tabindex="0" data-message-file-token="' +
        escape(String(env.registerFile(reference))) + '">';
    }
    return link(tokens, index, options, env, renderer);
  };
  const code = markdown.renderer.rules.code_inline;
  markdown.renderer.rules.code_inline = (tokens, index, options, env, renderer) => {
    const content = code(tokens, index, options, env, renderer);
    const reference = messageFileTarget(tokens[index]);
    return reference && env.registerFile
      ? '<a class="chrome-message-file-link" role="button" tabindex="0" data-message-file-token="' +
        escape(String(env.registerFile(reference))) + '">' + content + '</a>'
      : content;
  };
});

export function formatGroupTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const twoDigits = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ` +
    `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export function processDetailLabels() {
  return {
    thinkingExpand: label('展开思考', 'Expand thinking'),
    thinkingCollapse: label('收起思考', 'Collapse thinking'),
    toolInput: label('参数', 'Input'),
    toolResult: label('结果', 'Output'),
  };
}

export const isIncompleteFileLinkSource = entry =>
  ['streaming', 'running', 'inProgress'].includes(entry.status);

export const messageCopyText = entry => entry.text ?? (Array.isArray(entry.rawMessage?.content)
  ? entry.rawMessage.content.filter(part => part?.type === 'text').map(part => part.text).join('\n\n') : '');

export function renderThinkingMarkdown(host, text) {
  if (text.length > 120_000) host.textContent = text;
  else host.innerHTML = renderMarkdownHtml(text);
}

export function retryRichImages(host) {
  for (const image of host.querySelectorAll('img')) imageRetries.get(image)?.();
}

function imagePreview(image) {
  const source = image.getAttribute('src');
  if (!source || image.ownerDocument.querySelector('.image-preview[open]')) return;
  const doc = image.ownerDocument;
  const preview = doc.createElement('dialog');
  preview.className = 'image-preview';
  preview.setAttribute('aria-label', t('imagePreviewTitle'));
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', t('closeImagePreview'));
  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'image-preview-reset';
  reset.textContent = t('resetImagePreview');
  const full = doc.createElement('img');
  full.src = source;
  full.alt = image.alt;
  full.draggable = false;
  let scale = 1;
  let x = 0;
  let y = 0;
  const transform = () => { full.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; };
  reset.addEventListener('click', () => {
    scale = 1;
    x = y = 0;
    transform();
  });
  full.addEventListener('wheel', event => {
    event.preventDefault();
    scale = Math.max(0.25, Math.min(8, scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    transform();
  }, { passive: false });
  full.addEventListener('pointerdown', event => {
    if (event.button === 0) full.setPointerCapture(event.pointerId);
  });
  full.addEventListener('pointermove', event => {
    if (!full.hasPointerCapture(event.pointerId)) return;
    x += event.movementX;
    y += event.movementY;
    transform();
  });
  close.addEventListener('click', () => preview.close());
  preview.addEventListener('click', event => { if (event.target === preview) preview.close(); });
  preview.addEventListener('close', () => {
    preview.remove();
    if (image.isConnected) image.focus({ preventScroll: true });
  }, { once: true });
  preview.append(close, reset, full);
  doc.body.append(preview);
  preview.showModal();
}

function prepareImage(image, source, readImage, hideUntilReady = false) {
  if (!source) return;
  image.classList.add('chat-bubble__image');
  image.tabIndex = 0;
  image.title = t('openImagePreview');
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('dblclick', () => imagePreview(image));
  image.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    imagePreview(image);
  });
  image.hidden = hideUntilReady;
  const show = url => {
    image.src = url;
    image.hidden = false;
  };
  let working = false;
  const load = () => {
    if (working || image.hasAttribute('src')) return;
    if (safeImage.test(source)) {
      show(source);
      return;
    }
    working = true;
    void Promise.resolve().then(() => readImage(source)).then(url => {
      if (image.isConnected && safeImage.test(url)) show(url);
    }).catch(() => {}).finally(() => { working = false; });
  };
  imageRetries.set(image, load);
  load();
}

function fileCaption(source) {
  if (typeof source !== 'string' || !source) return '';
  return source.replaceAll('\\', '/').split('/').at(-1).slice(0, 255);
}

function actionCard(document, name, open) {
  const card = document.createElement(open ? 'button' : 'span');
  card.className = 'chrome-delivery-card';
  card.title = name;
  const host = document.createElement('div');
  host.className = 'chrome-delivery-options';
  host.append(card);
  if (open) {
    card.type = 'button';
    card.setAttribute('aria-label', t('openDeliveredFile', { name }));
    const status = document.createElement('span');
    status.className = 'chrome-delivery-card__status';
    status.setAttribute('role', 'status');
    host.append(status);
    card.addEventListener('click', async () => {
      if (card.hasAttribute('aria-busy') || !card.isConnected) return;
      status.textContent = '';
      card.setAttribute('aria-busy', 'true');
      try { await open(); }
      catch { status.textContent = t('openFileFailed'); }
      finally { card.removeAttribute('aria-busy'); }
    });
  }
  const icon = document.createElement('span');
  icon.className = 'message-attachment__icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = renderFileIcon(name);
  const filename = document.createElement('span');
  filename.className = 'chrome-delivery-card__name';
  filename.textContent = name;
  card.append(icon, filename);
  if (open) {
    const action = document.createElement('span');
    action.className = 'chrome-delivery-card__action';
    action.setAttribute('aria-hidden', 'true');
    action.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
      ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7m-10 0h10v10"/></svg>';
    card.append(action);
  }
  return host;
}

function renderQuestions(host, item) {
  const { questions, answers } = item.questionResult;
  const doc = host.ownerDocument;
  const card = doc.createElement('section');
  card.className = 'ask-user-question-presentation';
  const list = doc.createElement('dl');
  for (const [index, question] of questions.entries()) {
    const row = doc.createElement('div');
    const prompt = doc.createElement('dt');
    prompt.textContent = question.question;
    row.append(prompt);
    const answer = answers?.[index];
    if (answer) {
      const response = doc.createElement('dd');
      response.textContent = [...answer.selected, answer.custom].filter(Boolean).join('\n') || t('questionSkipped');
      row.append(response);
    }
    list.append(row);
  }
  card.append(list);
  if (!answers) {
    const status = doc.createElement('small');
    status.textContent = t(({ cancelled: 'cancelled', interrupted: 'interrupted', failed: 'failed',
      unknown: 'checking' })[item.status] ?? 'questionWaiting');
    card.append(status);
  }
  host.replaceChildren(card);
}

function renderCompaction(host, entry) {
  const doc = host.ownerDocument;
  const data = entry.rawMessage?.compaction ?? entry.display;
  const failed = entry.status === 'failed';
  const title = t(failed ? 'compactionFailed' : entry.status === 'inProgress' ? 'compacting' : 'compaction');
  const metrics = [];
  if (Number.isSafeInteger(data?.shadowedTokens) && data.shadowedTokens >= 0) {
    metrics.push(t('compactionEstimatedReplacedTokens', { count: data.shadowedTokens.toLocaleString() }));
  }
  const { inputTokens, outputTokens } = data?.usage ?? {};
  if (Number.isSafeInteger(inputTokens) && inputTokens >= 0 && Number.isSafeInteger(outputTokens) && outputTokens >= 0) {
    metrics.push(t('compactionUsage', { input: inputTokens.toLocaleString(), output: outputTokens.toLocaleString() }));
  }
  const existing = host.querySelector(':scope > details.compaction-content');
  if (!data?.summary && !metrics.length) {
    const status = doc.createElement('div');
    status.className = 'chat-divider chat-divider__status';
    status.textContent = title;
    host.replaceChildren(status);
    return;
  }
  const content = existing ?? doc.createElement('details');
  content.className = 'chat-divider compaction-content';
  const summary = doc.createElement('summary');
  summary.className = 'chat-divider__summary';
  summary.textContent = title;
  content.replaceChildren(summary);
  for (const text of metrics) {
    const metric = doc.createElement('div');
    metric.className = 'chat-divider__description';
    metric.textContent = text;
    content.append(metric);
  }
  if (data?.summary) {
    const description = doc.createElement('div');
    description.className = 'chat-divider__content';
    description.innerHTML = renderMarkdownHtml(data.summary);
    content.append(description);
  }
  if (!existing) host.replaceChildren(content);
}

function renderProgress(host, tasks) {
  const doc = host.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'progress-card-receipt todo-progress-receipt';
  const title = doc.createElement('strong');
  title.textContent = t(tasks.length ? 'todoProgress' : 'todoCleared');
  section.append(title);
  if (tasks.length) {
    const statuses = { pending: 'todoPending', in_progress: 'running', completed: 'completed' };
    const list = doc.createElement('ul');
    for (const task of tasks) {
      const item = doc.createElement('li');
      const text = doc.createElement('span');
      const status = doc.createElement('span');
      text.textContent = task.content;
      status.textContent = t(statuses[task.status]);
      item.dataset.status = task.status;
      item.append(text, status);
      list.append(item);
    }
    section.append(list);
  }
  host.append(section);
}

export function renderRichContent(host, entry, readImage, openDelivery, openMessageFile) {
  if (entry.role === 'question-presentation' && entry.item) return renderQuestions(host, entry.item);
  if (entry.role === 'compaction') return renderCompaction(host, entry);
  if (entry.role === 'todo-progress') return renderProgress(host, entry.tasks);
  const doc = host.ownerDocument;
  const raw = entry.rawMessage;
  const content = Array.isArray(raw?.content) ? raw.content : [];
  const text = entry.text ?? messageCopyText(entry);
  if (text) {
    const body = doc.createElement('div');
    const references = [];
    body.innerHTML = localLinks(text, {
      workspace: Boolean(openMessageFile),
      registerFile: openMessageFile && !isIncompleteFileLinkSource(entry) ? reference => references.push(reference) - 1 : undefined,
      streaming: isIncompleteFileLinkSource(entry),
    });
    for (const link of body.querySelectorAll('a[data-message-file-token]')) {
      const reference = references[Number(link.dataset.messageFileToken)];
      if (!reference || !openMessageFile) continue;
      const status = doc.createElement('span');
      status.className = 'chrome-message-file-link__status';
      status.setAttribute('role', 'status');
      link.after(status);
      const open = async event => {
        event.preventDefault();
        if (!link.isConnected || link.hasAttribute('aria-busy')) return;
        status.textContent = '';
        link.setAttribute('aria-busy', 'true');
        try { await openMessageFile(reference); }
        catch { status.textContent = t('openFileFailed'); }
        finally { link.removeAttribute('aria-busy'); }
      };
      link.addEventListener('click', open);
      link.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') void open(event);
      });
    }
    host.append(body);
    for (const img of body.querySelectorAll('img[data-image-source]'))
      prepareImage(img, img.dataset.imageSource, readImage);
  }
  const media = new Set();
  let images;
  function add(source, name, mimeType, delivery) {
    if (typeof source !== 'string' || !source || media.has(source)) return;
    media.add(source);
    if (mimeType?.startsWith('image/') || /\.(?:apng|png|jpe?g|gif|webp|avif|bmp|ico|svg)$/iu.test(name)) {
      if (!images) {
        images = doc.createElement('div');
        images.className = 'chat-bubble__images';
        host.append(images);
      }
      const image = doc.createElement('img');
      image.className = 'chat-bubble__image';
      image.alt = name || label('图片', 'Image');
      images.append(image);
      images.style.setProperty('--image-columns', String(images.childElementCount));
      prepareImage(image, source, readImage, delivery);
    }
    if (delivery || !mimeType?.startsWith('image/')) {
      images = undefined;
      host.append(actionCard(doc, name || label('附件', 'Attachment'), delivery && openDelivery
        ? () => openDelivery(source) : undefined));
    }
  }
  for (const part of content) {
    const attachment = part?.attachment ?? part;
    if (part?.type === 'attachment' || part?.type === 'image') {
      const source = attachment.url ?? attachment.path ?? attachment.source ??
        (attachment.data && attachment.mimeType ? 'data:' + attachment.mimeType + ';base64,' + attachment.data : undefined);
      add(source, attachment.label ?? attachment.name ?? fileCaption(source),
        attachment.mimeType ?? (attachment.kind === 'image' ? 'image/png' : undefined), false);
    }
  }
  for (const source of raw?.delivery?.mediaUrls ?? [])
    add(source, fileCaption(source), undefined, true);
}
