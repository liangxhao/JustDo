import katexStyles from 'katex/dist/katex.min.css?inline';
import { css, unsafeCSS } from 'lit';
import monacoEditorStyles from 'monaco-editor/min/vs/editor/editor.main.css?inline';

import questionAnswerStyles from '../../../../../plugins/extensions/ask-user-question/browser/presentation.css?inline';
import codeBlockStyles from './markdown/code-block.css?inline';
import browserRecordingStyles from './message/browser-recording-presentation.css?inline';
import chatAvatarStyles from './message/chat-avatar.css?inline';
import processMotionStyles from './timeline/process-motion.css?inline';
import toolPreviewStyles from './tools/tool-preview.css?inline';
import { vscodeCodeStyles } from './tools/vscode-code.styles';

export const chatStyles = [
  unsafeCSS(questionAnswerStyles),
  unsafeCSS(chatAvatarStyles),
  css`
    .tool-agent-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 5px;
      color: var(--justdo-chat-muted, #64748b);
      background: transparent;
      cursor: pointer;
    }
    .tool-agent-link svg {
      display: block;
    }
    .tool-agent-link:hover,
    .tool-agent-link:focus-visible {
      color: var(--justdo-chat-accent, #6366f1);
      background: color-mix(in srgb, currentColor 10%, transparent);
    }
    .tool-agent-link:active {
      background: color-mix(in srgb, currentColor 18%, transparent);
    }
    .tool-agent-link:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: 1px;
    }
    .process-summary__tool-title:has(.tool-agent-link) {
      padding: 3px 6px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--justdo-chat-accent, #6366f1) 5%, transparent);
    }
    .process-summary__tool-title:has(.tool-agent-link) strong {
      color: var(--justdo-chat-accent, #6366f1);
    }

    justdo-tool-output {
      display: block;
      min-width: 0;
      white-space: normal;
    }

    .tool-output-bubble {
      position: relative;
      min-width: 0;
      border-radius: 6px;
      background: var(--justdo-chat-code-bg, rgba(15, 23, 42, 0.05));
    }
    .tool-output-bubble > pre,
    .process-summary__tool-detail .tool-output-bubble > pre {
      margin: 0;
      padding: 8px 40px 8px 8px;
      background: transparent;
      white-space: pre;
      overflow-wrap: normal;
      overflow: auto;
    }
    /* Reference-inspired dark terminal card in both application themes. */
    .tool-output-bubble--terminal {
      --terminal-foreground: #f8f8f2;
      --terminal-path: #66d9ef;
      --terminal-header: #f92672;
      --terminal-number: #ae81ff;
      --terminal-file: #a6e22e;
      --terminal-muted: #a6a69c;
      --justdo-chat-muted: #a6a69c;
      --justdo-chat-text: #f8f8f2;
      --justdo-chat-bg: #272822;
      background: #272822;
      border: 1px solid #414339;
      border-radius: 9px;
      overflow: hidden;
    }
    .tool-output-terminal-chrome {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 36px;
      padding: 0 16px;
    }
    .tool-output-terminal-chrome span {
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #ff5f57;
    }
    .tool-output-terminal-chrome span:nth-child(2) {
      background: #febc2e;
    }
    .tool-output-terminal-chrome span:nth-child(3) {
      background: #28c840;
    }
    .tool-output-bubble > pre.tool-output-terminal,
    .process-summary__tool-detail .tool-output-bubble > pre.tool-output-terminal {
      padding: 6px 16px 16px;
      color: var(--terminal-foreground);
      font:
        12px/1.65 Menlo,
        Monaco,
        Consolas,
        'Cascadia Mono',
        'Courier New',
        monospace;
      white-space: pre;
      overflow-wrap: normal;
      overflow: auto;
      tab-size: 4;
      max-height: 360px;
      font-variant-ligatures: none;
    }
    .tool-output-copy {
      position: absolute;
      top: 5px;
      right: 7px;
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      padding: 0;
      border: 0;
      border-radius: 4px;
      color: var(--justdo-chat-muted, #64748b);
      background: transparent;
      cursor: pointer;
    }
    .tool-output-copy:hover {
      color: var(--justdo-chat-text, #111827);
      background: var(--justdo-chat-code-bg, rgba(15, 23, 42, 0.05));
    }
    .tool-output-copy:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: 2px;
    }
    .tool-output-feedback {
      position: absolute;
      top: 7px;
      right: 39px;
      border-radius: 4px;
      background: var(--justdo-chat-bg, #fff);
      color: var(--justdo-chat-text, #111827);
      font-size: 11px;
    }
    .tool-output-feedback:not(:empty) {
      padding: 2px 5px;
    }
    .message-selection-actions {
      position: fixed;
      z-index: 1000;
      display: grid;
      gap: 2px;
      min-width: 208px;
      max-width: calc(100vw - 16px);
      padding: 6px;
      border: 1px solid color-mix(in srgb, var(--justdo-chat-text, #111827) 10%, transparent);
      border-radius: 12px;
      background: var(--justdo-chat-bg, #fff);
      color: var(--justdo-chat-text, #111827);
      box-shadow:
        0 12px 32px rgba(15, 23, 42, 0.14),
        0 2px 6px rgba(15, 23, 42, 0.06);
      white-space: normal;
      user-select: none;
    }
    .message-selection-actions button {
      display: flex;
      align-items: center;
      gap: 11px;
      min-height: 36px;
      border: 0;
      border-radius: 7px;
      padding: 8px 11px;
      background: transparent;
      color: inherit;
      text-align: start;
      font-weight: 500;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.4;
      cursor: pointer;
      transition:
        background-color 120ms ease,
        color 120ms ease;
    }
    .message-selection-actions button svg {
      width: 16px;
      height: 16px;
      flex: 0 0 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.7;
      stroke-linecap: round;
      stroke-linejoin: round;
      color: var(--justdo-chat-muted, #64748b);
    }
    .message-selection-actions button.message-selection-actions__group-start {
      margin-top: 7px;
      position: relative;
    }
    .message-selection-actions__group-start::before {
      content: '';
      position: absolute;
      left: 7px;
      right: 7px;
      top: -5px;
      height: 1px;
      background: color-mix(in srgb, var(--justdo-chat-text, #111827) 10%, transparent);
      pointer-events: none;
    }
    .message-selection-actions button:hover,
    .message-selection-actions button:focus-visible {
      outline: none;
      color: var(--justdo-chat-accent, #6366f1);
      background: color-mix(in srgb, var(--justdo-chat-accent, #6366f1) 10%, transparent);
    }
    .message-selection-actions button:hover svg,
    .message-selection-actions button:focus-visible svg {
      color: inherit;
    }
    @media (prefers-reduced-motion: reduce) {
      .message-selection-actions button {
        transition: none;
      }
    }
    .message-reader-actions .message-icon-button,
    .message-reader-dialog > .message-icon-button {
      display: inline-grid;
      place-items: center;
      width: 28px;
      height: 28px;
      padding: 5px;
      border: 0;
      background: transparent;
    }
    .message-icon-button svg {
      width: 16px;
      height: 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.7;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .message-reader-dialog.message-mermaid-dialog {
      width: 90vw;
      height: 85vh;
      max-width: 1400px;
      padding: 0;
      overflow: hidden;
    }
    .message-mermaid-dialog .message-mermaid-close {
      position: absolute;
      right: 12px;
      top: 10px;
      z-index: 2;
      cursor: pointer;
    }
    .message-mermaid-viewport {
      position: absolute;
      inset: 46px 16px 16px;
      overflow: hidden;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }
    .message-mermaid-viewport.is-dragging {
      cursor: grabbing;
    }
    .message-mermaid-viewport > svg {
      display: block;
      width: 100%;
      height: 100%;
      max-width: none !important;
    }
    .message-reader-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
      font-size: 12px;
    }
    .message-reader-actions button,
    .message-reader-dialog > button {
      cursor: pointer;
      color: inherit;
      background: transparent;
      border: 1px solid currentColor;
      border-radius: 5px;
      padding: 3px 8px;
    }
    .message-reader-actions button:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .code-block-wrapper:not(.is-expanded) > pre {
      max-height: 640px;
      overflow: auto;
    }
    .code-block-wrapper.is-expanded > pre {
      max-height: none;
      overflow: auto;
    }
    .code-block-wrapper.is-wrapped {
      --justdo-code-width: 100%;
    }
    .code-block-wrapper.is-wrapped pre,
    .code-block-wrapper.is-wrapped code {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .message-json-tree {
      padding: 12px;
      max-height: 480px;
      overflow: auto;
      font-family: monospace;
    }
    .message-json-children {
      padding-inline-start: 16px;
    }
    .message-reader-dialog {
      width: min(1200px, 90vw);
      max-height: 85vh;
      overflow: auto;
      color: var(--text-primary, #222);
      background: var(--bg-primary, #fff);
      border: 1px solid #888;
      border-radius: 10px;
      padding: 16px;
    }
    .message-reader-dialog::backdrop {
      background: #0008;
    }
    .message-reader-dialog .mermaid-preview {
      overflow: auto;
    }
    justdo-tool-output {
      display: block;
      min-width: 0;
    }
    justdo-tool-output pre {
      max-height: 420px;
      overflow: auto;
    }
  `,
  unsafeCSS(browserRecordingStyles),
  unsafeCSS(katexStyles),
  unsafeCSS(monacoEditorStyles),
  css`
    .edit-diff__review {
      display: none;
    }
    :host-context([data-review-session-id]) .edit-diff__review {
      display: inline-flex;
    }
    :host {
      display: block;
      font-family: var(
        --justdo-font-family,
        -apple-system,
        BlinkMacSystemFont,
        'Segoe UI',
        Roboto,
        'Helvetica Neue',
        Arial,
        sans-serif
      );
      font-size: var(--justdo-chat-font-size, 14px);
      line-height: 1.6;
      color: var(--justdo-chat-text, #1a1a1a);
      background: var(--justdo-chat-bg, transparent);
      overflow-y: auto;
      /* The chat scroll controller restores the reading anchor after each commit. */
      overflow-anchor: none;
      height: 100%;
      scrollbar-width: thin;
      scrollbar-color: var(--justdo-scroll-thumb, rgba(148, 163, 184, 0.55)) transparent;
      scrollbar-gutter: stable;
    }

    :host::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }

    :host::-webkit-scrollbar-track {
      background: transparent;
    }

    :host::-webkit-scrollbar-thumb {
      background-color: var(--justdo-scroll-thumb, rgba(148, 163, 184, 0.55));
      border-radius: 3px;
    }

    :host::-webkit-scrollbar-thumb:hover {
      background-color: var(--justdo-scroll-thumb-hover, rgba(100, 116, 139, 0.75));
    }

    .chat-shell {
      position: relative;
      min-height: 100%;
      container-type: inline-size;
    }

    .history-page-loading {
      position: sticky;
      top: 8px;
      z-index: 12;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      height: 0;
      pointer-events: none;
    }

    .history-page-loading__label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 12px;
      border: 1px solid var(--justdo-chat-border, #d1d5db);
      border-radius: 999px;
      background: var(--justdo-chat-bg, #fff);
      color: var(--justdo-chat-text-secondary, #475569);
      font-size: 12px;
    }

    .history-page-loading__label[data-loaded] {
      animation: history-page-loaded-fade 180ms ease-out 3s forwards;
    }

    @keyframes history-page-loaded-fade {
      to { opacity: 0; visibility: hidden; }
    }

    .history-page-loading__spinner {
      box-sizing: border-box;
      flex: none;
      width: 14px;
      height: 14px;
      border: 2px solid currentColor;
      border-inline-end-color: transparent;
      border-radius: 50%;
      animation: history-page-loading-spin 800ms linear infinite;
    }

    @keyframes history-page-loading-spin {
      to { transform: rotate(360deg); }
    }

    .history-empty {
      position: absolute;
      inset: 0;
      display: grid;
      align-content: center;
      justify-items: center;
      gap: 8px;
      padding-inline: 16px;
      color: var(--justdo-chat-text-secondary, #475569);
      text-align: center;
      pointer-events: none;
    }

    .history-empty button {
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--justdo-chat-accent, #3b82f6);
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
      pointer-events: auto;
    }

    .chat-container {
      /* Match .cowork-content-width so the composer aligns with message text. */
      --chat-content-available-width: calc(
        100% - 2 * clamp(2px, (100% - 440px) / 4, var(--chat-content-max-gutter, 48px))
      );
      width: calc(
        100% - (100% - var(--justdo-chat-content-width, 60%)) *
          var(--chat-content-width-progress, 0)
      );
      max-width: var(--chat-content-available-width);
      min-width: min(320px, var(--chat-content-available-width));
      box-sizing: border-box;
      margin: 0 auto;
      padding: 16px 0;
    }

    .history-viewport-row {
      display: flow-root;
      min-width: 0;
      list-style: none;
    }

    .history-viewport-spacer {
      margin: 0;
      padding: 0;
      list-style: none;
      pointer-events: none;
    }

    .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content))
      + .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content)) {
      padding-top: max(var(--justdo-message-gap, 8px), var(--justdo-assistant-row-gap, 0px));
    }

    .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process))
      + .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process)) {
      padding-top: max(var(--justdo-timeline-gap, 4px), var(--justdo-assistant-row-gap, 0px));
    }

    .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process))
      + .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content)),
    .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content))
      + .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process)) {
      padding-top: var(--justdo-assistant-row-gap, 0px);
    }

    .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content))
      + .history-viewport-spacer[data-viewport-edge='after']
      + :is(.chat-history-row, .chat-group--content) {
      margin-top: max(var(--justdo-message-gap, 8px), var(--justdo-assistant-row-gap, 0px));
    }

    .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process))
      + .history-viewport-spacer[data-viewport-edge='after']
      + :is(.chat-group--timeline, .completed-process) {
      margin-top: max(var(--justdo-timeline-gap, 4px), var(--justdo-assistant-row-gap, 0px));
    }

    .history-viewport-row:has(> :is(.chat-group--timeline, .completed-process))
      + .history-viewport-spacer[data-viewport-edge='after']
      + :is(.chat-history-row, .chat-group--content),
    .history-viewport-row:has(> :is(.chat-history-row, .chat-group--content))
      + .history-viewport-spacer[data-viewport-edge='after']
      + :is(.chat-group--timeline, .completed-process) {
      margin-top: var(--justdo-assistant-row-gap, 0px);
    }

    .phase-boundary {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 28px 0;
      color: var(--justdo-chat-muted, #737373);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
    }

    .phase-boundary::before,
    .phase-boundary::after {
      height: 1px;
      flex: 1;
      content: '';
      background: var(--justdo-chat-border, rgba(148, 163, 184, 0.35));
    }

    .chat-minimap-overlay {
      position: absolute;
      inset: 0;
      z-index: 20;
      pointer-events: none;
    }

    .chat-minimap {
      position: sticky;
      top: 50%;
      display: flex;
      width: 20px;
      max-height: min(68vh, 560px);
      box-sizing: border-box;
      margin-left: 12px;
      transform: translateY(-50%);
      color: #a3a3a3;
      pointer-events: auto;
      transition: width 120ms ease;
    }

    .chat-minimap:is(:hover, :has(:focus-visible)) {
      width: 28px;
    }

    .chat-minimap__track {
      width: 100%;
      max-height: min(68vh, 560px);
      box-sizing: border-box;
      padding: 7px 0 7px 4px;
      overflow-y: auto;
      border-left: 1px solid rgba(163, 163, 163, 0.28);
      scrollbar-width: none;
    }

    .chat-minimap__track::-webkit-scrollbar {
      display: none;
    }

    .chat-minimap__item {
      display: flex;
      align-items: center;
      width: 100%;
      height: 14px;
      margin: 0;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }

    .chat-minimap__line {
      display: block;
      width: var(--minimap-line-width, 5px);
      height: 1px;
      border-radius: 999px;
      background: currentColor;
      opacity: 0.62;
      transition:
        width 120ms ease,
        height 120ms ease,
        color 120ms ease,
        opacity 120ms ease;
    }

    .chat-minimap:is(:hover, :has(:focus-visible)) .chat-minimap__line {
      width: min(14px, calc(var(--minimap-line-width, 5px) * 2));
    }

    .chat-minimap__item:hover .chat-minimap__line,
    .chat-minimap__item:focus-visible .chat-minimap__line {
      width: 16px;
      height: 2px;
      opacity: 0.92;
    }

    .chat-minimap__item--active {
      color: #525252;
    }

    .chat-minimap__item--active .chat-minimap__line {
      height: 2px;
      opacity: 1;
    }

    .chat-minimap__item:focus-visible {
      outline: none;
    }

    .chat-minimap__preview {
      position: absolute;
      left: calc(100% + 8px);
      top: 0;
      width: min(320px, calc(100cqw - 48px));
      box-sizing: border-box;
      padding: 10px 12px;
      transform: translateY(-50%);
      border: 1px solid rgba(0, 0, 0, 0.08);
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.98);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14);
      pointer-events: none;
    }

    .chat-minimap__preview-user,
    .chat-minimap__preview-assistant {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      word-break: break-word;
    }

    .chat-minimap__preview-user {
      -webkit-line-clamp: 1;
      color: #262626;
      font-size: 13px;
      font-weight: 650;
      line-height: 1.45;
    }

    .chat-minimap__preview-assistant {
      margin-top: 4px;
      -webkit-line-clamp: 2;
      color: #a3a3a3;
      font-size: 12px;
      line-height: 1.45;
    }

    :host(.dark) .chat-minimap,
    :host([data-theme='dark']) .chat-minimap {
      color: #737373;
    }

    :host(.dark) .chat-minimap__item--active,
    :host([data-theme='dark']) .chat-minimap__item--active {
      color: #d4d4d4;
    }

    :host(.dark) .chat-minimap__preview,
    :host([data-theme='dark']) .chat-minimap__preview {
      border-color: rgba(255, 255, 255, 0.06);
      background: rgba(38, 38, 38, 0.98);
      box-shadow: 0 10px 32px rgba(0, 0, 0, 0.38);
    }

    :host(.dark) .chat-minimap__preview-user,
    :host([data-theme='dark']) .chat-minimap__preview-user {
      color: #f5f5f5;
    }

    :host(.dark) .chat-minimap__preview-assistant,
    :host([data-theme='dark']) .chat-minimap__preview-assistant {
      color: #a3a3a3;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    :host(.full-width) .chat-container {
      width: 100%;
    }

    :host(.full-width) .chat-shell:not(:has(.chat-minimap)) .chat-container {
      --chat-content-max-gutter: 8px;
    }

    /* ── Chat Group ─────────────────────────────────────────────────── */

    .chat-group {
      display: flex;
      gap: 12px;
      padding: 2px 0;
      align-items: flex-start;
    }

    .chat-group--continuation {
      padding-top: 0;
      padding-bottom: 0;
    }

    .chat-group--assistant.chat-group--content {
      padding-block: 0;
    }

    .chat-group--assistant:not(.chat-group--continuation) {
      position: relative;
    }

    .chat-group--assistant:not(.chat-group--continuation) > .chat-group__avatar {
      position: var(--justdo-assistant-leading-avatar-position, static);
      top: 0;
      left: 0;
    }

    .chat-group--assistant:not(.chat-group--continuation) > .chat-group__content {
      margin-left: var(--justdo-assistant-leading-content-margin-left, 0px);
    }

    .chat-group--assistant.chat-group--content:not(.chat-group--continuation)
      > .chat-group__content {
      padding-top: var(--justdo-assistant-avatar-first-line-offset, 0px);
    }

    .chat-group--content + .chat-group--content,
    :is(.chat-container, .completed-process__items) > .chat-history-row + .chat-history-row {
      margin-top: max(var(--justdo-message-gap, 8px), var(--justdo-assistant-row-gap, 0px));
    }

    :is(.chat-container, .completed-process__items)
      > :is(.chat-group--timeline, .completed-process)
      + :is(.chat-group--timeline, .completed-process) {
      margin-top: max(var(--justdo-timeline-gap, 4px), var(--justdo-assistant-row-gap, 0px));
    }

    :is(.chat-container, .completed-process__items)
      > :is(.chat-group--timeline, .completed-process)
      + .chat-group--content,
    :is(.chat-container, .completed-process__items)
      > .chat-group--content
      + :is(.chat-group--timeline, .completed-process),
    :is(.chat-container, .completed-process__items)
      > .chat-history-row
      + :is(.chat-group--timeline, .completed-process),
    :is(.chat-container, .completed-process__items)
      > :is(.chat-group--timeline, .completed-process)
      + .chat-history-row {
      margin-top: var(--justdo-assistant-row-gap, 0px);
    }

    .chat-group--content .chat-bubble + .chat-bubble {
      margin-top: var(--justdo-message-gap, 8px);
    }

    .chat-group--assistant .chat-bubble + .chat-bubble {
      margin-top: max(var(--justdo-message-gap, 8px), var(--justdo-assistant-row-gap, 0px));
    }

    .chat-group--user {
      flex-direction: row-reverse;
    }

    [data-send-motion-pending] .chat-bubble--user {
      visibility: hidden;
    }

    [data-send-motion-active] .chat-group--user .chat-group__footer {
      visibility: hidden;
    }

    .chat-divider {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      margin: 10px 0;
      color: var(--justdo-chat-text-secondary, #6b7280);
    }

    .chat-divider::before,
    .chat-divider::after {
      content: '';
      flex: 1;
      height: 1px;
      margin-top: 9px;
      background: var(--justdo-chat-border, rgba(0, 0, 0, 0.12));
    }

    .chat-divider__details,
    .chat-divider__status {
      min-width: 0;
      max-width: min(720px, 80%);
    }

    .chat-divider__status {
      text-align: center;
    }

    .chat-divider__summary {
      cursor: pointer;
      font-size: 12px;
      text-align: center;
      white-space: nowrap;
      user-select: none;
    }

    .chat-divider__status .chat-divider__summary {
      cursor: default;
      white-space: normal;
    }

    .chat-divider__description {
      margin-top: 4px;
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .chat-divider__content {
      margin-top: 8px;
      padding: 10px 12px;
      border: 1px solid var(--justdo-chat-border, rgba(0, 0, 0, 0.08));
      border-radius: 8px;
      background: var(--justdo-chat-thinking-bg, rgba(0, 0, 0, 0.02));
      font-size: 13px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .chat-group__avatar {
      flex-shrink: 0;
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .chat-group--continuation .chat-group__avatar {
      height: 0;
      overflow: hidden;
    }

    .chat-group__content {
      flex: 1;
      min-width: 0;
    }

    .chat-group--assistant .chat-group__content {
      margin-right: 44px;
    }

    .chat-group__footer {
      font-size: 11px;
      color: var(--justdo-chat-text-secondary, #9ca3af);
      margin-top: 2px;
      display: flex;
      align-items: center;
      gap: 6px;
      line-height: 1.45;
    }

    .chat-group--user .chat-group__footer {
      justify-content: flex-end;
    }

    .user-message-actions {
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
      gap: 2px;
      margin-right: 2px;
      position: relative;
      z-index: 2;
      opacity: 0.55;
      pointer-events: auto;
      transition: opacity 120ms ease;
    }

    .chat-group--user:hover .user-message-actions,
    .user-message-actions:focus-within {
      opacity: 1;
    }

    .user-message-action {
      display: inline-grid;
      width: 30px;
      height: 30px;
      place-items: center;
      border: 0;
      border-radius: 5px;
      padding: 0;
      background: transparent;
      color: var(--justdo-chat-text-secondary, #6b7280);
      cursor: pointer;
      -webkit-app-region: no-drag;
    }

    .user-message-action:hover,
    .user-message-action:focus-visible {
      outline: none;
      background: color-mix(in srgb, currentColor 10%, transparent);
      color: var(--justdo-chat-text, #1a1a1a);
    }

    .user-message-action--withdraw:hover,
    .user-message-action--withdraw:focus-visible {
      color: #dc2626;
    }

    .user-message-action svg {
      width: 15px;
      height: 15px;
    }

    .assistant-message-action {
      display: inline-grid;
      width: 24px;
      height: 24px;
      flex: 0 0 auto;
      place-items: center;
      border: 0;
      border-radius: 5px;
      padding: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      opacity: 0.7;
      -webkit-app-region: no-drag;
    }

    .assistant-message-action:hover,
    .assistant-message-action:focus-visible {
      outline: none;
      background: color-mix(in srgb, currentColor 10%, transparent);
      color: var(--justdo-chat-text, #1a1a1a);
      opacity: 1;
    }

    .assistant-message-action svg {
      width: 14px;
      height: 14px;
    }

    .user-message-editor {
      width: min(620px, 72vw);
      max-width: 100%;
      margin-left: auto;
      box-sizing: border-box;
      border-radius: 16px;
      background: var(--justdo-chat-user-bg, #f3f4f6);
      padding: 12px;
    }

    .user-message-editor__input {
      display: block;
      width: 100%;
      min-height: 96px;
      max-height: 320px;
      resize: vertical;
      border: 0;
      outline: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      line-height: 1.55;
    }

    .user-message-editor__actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 10px;
    }

    .user-message-editor__actions button {
      border: 1px solid var(--justdo-chat-border, #d1d5db);
      border-radius: 999px;
      background: var(--justdo-chat-bg, #fff);
      color: var(--justdo-chat-text, #1a1a1a);
      padding: 6px 14px;
      cursor: pointer;
    }

    .user-message-editor__actions button:disabled {
      cursor: default;
      opacity: 0.55;
    }

    .user-message-editor__actions .user-message-editor__submit {
      border-color: transparent;
      background: var(--justdo-chat-accent, #2563eb);
      color: white;
    }

    @media (hover: none) {
      .user-message-actions {
        opacity: 1;
        pointer-events: auto;
      }
    }

    .chat-group--assistant .chat-group__footer,
    .active-turn__footer {
      padding-left: var(--justdo-assistant-footer-padding-left, 0px);
    }

    .chat-group--assistant .chat-group__footer {
      margin-top: var(--justdo-assistant-footer-margin-top, 2px);
    }

    .chat-group__sender {
      font-weight: 400;
    }

    .chat-footer-metadata {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chat-group__footer-separator {
      opacity: 0.6;
    }

    .chat-footer-metadata .chat-group__footer-separator {
      margin-inline: 3px;
    }

    /* ── Chat Bubble ────────────────────────────────────────────────── */

    .chat-bubble {
      padding: 10px 14px;
      border-radius: 12px;
      max-width: 100%;
      box-sizing: border-box;
      min-width: 0;
      word-wrap: break-word;
      overflow-wrap: break-word;
      position: relative;
    }

    .message-copy {
      position: absolute;
      top: 6px;
      right: 6px;
      z-index: 2;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 5px;
      background: color-mix(in srgb, var(--justdo-chat-assistant-bg, #ffffff) 86%, transparent);
      color: var(--justdo-chat-text-secondary, #6b7280);
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
      backdrop-filter: blur(4px);
      transition:
        opacity 120ms ease,
        background 120ms ease,
        color 120ms ease;
    }

    .chat-bubble:hover .message-copy,
    .process-terminal--error:hover .message-copy,
    .message-copy:focus-visible {
      opacity: 1;
      pointer-events: auto;
    }

    .message-copy:hover {
      background: color-mix(
        in srgb,
        var(--justdo-chat-assistant-bg, #ffffff) 74%,
        rgba(0, 0, 0, 0.14)
      );
    }

    .message-copy--copied {
      color: #16a34a;
      opacity: 1;
    }

    .message-speech {
      position: absolute;
      right: 6px;
      bottom: 6px;
      z-index: 2;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 5px;
      background: color-mix(in srgb, var(--justdo-chat-assistant-bg, #ffffff) 86%, transparent);
      color: var(--justdo-chat-text-secondary, #6b7280);
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
      backdrop-filter: blur(4px);
      transition:
        opacity 120ms ease,
        background 120ms ease,
        color 120ms ease;
    }

    .chat-bubble:hover .message-speech,
    .message-speech:focus-visible,
    .message-speech--loading,
    .message-speech--playing {
      opacity: 1;
      pointer-events: auto;
    }

    .message-speech:hover,
    .message-speech--playing {
      color: var(--justdo-chat-text, #1a1a1a);
      background: color-mix(
        in srgb,
        var(--justdo-chat-assistant-bg, #ffffff) 74%,
        rgba(0, 0, 0, 0.14)
      );
    }

    .message-speech__icon {
      width: 16px;
      height: 16px;
    }

    .message-speech__loading {
      width: 13px;
      height: 13px;
      border: 1.5px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      animation: message-speech-spin 700ms linear infinite;
    }

    .message-speech__wave {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 2px;
      width: 16px;
      height: 16px;
    }

    .message-speech__wave > span {
      width: 2px;
      height: 10px;
      border-radius: 999px;
      background: currentColor;
      transform-origin: center;
      animation: message-speech-wave 720ms ease-in-out infinite;
    }

    .message-speech__wave > span:nth-child(2),
    .message-speech__wave > span:nth-child(4) {
      animation-delay: -360ms;
    }

    .message-speech__wave > span:nth-child(3) {
      animation-delay: -180ms;
    }

    @keyframes message-speech-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @keyframes message-speech-wave {
      0%,
      100% {
        transform: scaleY(0.35);
      }
      50% {
        transform: scaleY(1);
      }
    }

    .chat-bubble--user {
      background: var(--justdo-chat-user-bg, #eaf1fc);
      color: var(--justdo-chat-user-text, #1a1a1a);
      border-bottom-right-radius: 4px;
      margin-left: auto;
      max-width: calc(100% - 44px);
      width: fit-content;
    }

    /* Code cards use inline-size containment, so they cannot size a fit-content bubble. */
    .chat-bubble--user:has(.code-block-wrapper:not(.mermaid-block)) {
      width: 100%;
    }

    :host(.dark) .chat-bubble--user,
    :host([data-theme='dark']) .chat-bubble--user {
      padding: 10px 16px;
      border-radius: 20px;
    }

    .chat-bubble--user .message-copy {
      background: color-mix(in srgb, var(--justdo-chat-user-bg, #eaf1fc) 86%, transparent);
    }

    .chat-bubble--user .message-copy:hover {
      background: color-mix(in srgb, var(--justdo-chat-user-bg, #eaf1fc) 74%, rgba(0, 0, 0, 0.14));
    }

    /* Remove default <p> margins inside user bubble — these add
       ~28px of phantom vertical space per paragraph.
       Also override pre-wrap → normal so trailing \n after </p>
       does not create an empty line at the bottom. */
    .chat-bubble--user .chat-bubble__text {
      white-space: normal;
    }

    .chat-bubble--user .chat-bubble__text > p {
      margin: 0;
      padding: 0;
    }

    .chat-bubble--user .chat-bubble__text > p + p {
      margin-top: 8px;
    }

    :host(.dark) .chat-bubble--user .chat-bubble__text > p + p,
    :host([data-theme='dark']) .chat-bubble--user .chat-bubble__text > p + p {
      margin-top: 16px;
    }

    .chat-bubble--user a {
      color: inherit;
      text-decoration: underline;
    }

    :host(.dark) .chat-bubble--user a,
    :host([data-theme='dark']) .chat-bubble--user a {
      color: inherit;
    }

    .chat-bubble__content {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: 8px;
    }

    .chat-bubble__images {
      display: grid;
      grid-template-columns: repeat(var(--image-columns, 1), minmax(0, 200px));
      justify-content: center;
      justify-items: center;
      max-width: 100%;
      gap: 8px;
      align-items: flex-start;
      margin: 0;
    }

    .chat-bubble__images > .chat-bubble__image,
    .chat-bubble__images > .message-attachment-list-item {
      min-width: 0;
      max-width: 100%;
    }

    .chat-bubble__images:last-child {
      margin-bottom: 0;
    }

    .chat-bubble__images--assistant {
      margin: 0;
    }

    .chat-bubble__image {
      display: block;
      max-width: min(200px, 100%);
      max-height: 200px;
      border-radius: 8px;
      cursor: zoom-in;
      object-fit: contain;
    }

    .chat-bubble--assistant {
      padding: var(--justdo-assistant-bubble-padding, 10px 14px);
      background: color-mix(
        in srgb,
        var(--justdo-chat-assistant-bg, #ffffff)
          var(--justdo-assistant-bubble-background-strength, 100%),
        transparent
      );
      color: var(--justdo-chat-assistant-text, inherit);
      border-radius: var(--justdo-assistant-bubble-radius, 12px 12px 12px 4px);
      min-width: var(--justdo-assistant-bubble-min-width, 0);
      max-width: 100%;
      width: var(--justdo-assistant-bubble-width, fit-content);
    }

    .chat-bubble--assistant:has(> .message-copy) {
      padding-right: var(--justdo-assistant-bubble-copy-padding-right, 14px);
    }

    .chat-bubble--streaming {
      border-left: var(--justdo-assistant-stream-border-width, 3px) solid
        var(--justdo-chat-accent, #6366f1);
    }

    .chat-bubble__text {
      min-width: 0;
      max-width: 100%;
      white-space: pre-wrap;
    }

    .chat-bubble__text.markdown-content {
      display: flow-root;
      white-space: normal;
    }

    .markdown-content {
      --code-block-bg: var(--justdo-chat-code-light-bg, #f6f8fa);
      --code-block-border: #d0d7de;
      --code-block-text: var(--justdo-chat-code-text, #1f2328);
      --code-block-muted: #656d76;
      min-width: 0;
      max-width: 100%;
      line-height: 1.65;
      overflow-wrap: anywhere;
    }

    /* ── Markdown Content ───────────────────────────────────────────── */

    .markdown-content details.markdown-disclosure {
      padding-inline-start: 22px;
      margin-block: 0.5em;
      min-width: 0;
    }

    .markdown-content details.markdown-disclosure > summary {
      position: relative;
      margin-inline-start: -22px;
      padding-block: 6px;
      padding-inline: 22px 6px;
      border-radius: 6px;
      list-style: none;
      cursor: pointer;
    }

    .markdown-content details.markdown-disclosure > summary::-webkit-details-marker {
      display: none;
    }

    .markdown-content details.markdown-disclosure > summary::before {
      content: '';
      position: absolute;
      inset-inline-start: 5px;
      top: calc(6px + 0.65em);
      width: 6px;
      height: 6px;
      border-right: 1.5px solid currentColor;
      border-bottom: 1.5px solid currentColor;
      transform: rotate(-45deg);
      transition: transform 160ms ease;
    }

    .markdown-content details.markdown-disclosure[open] > summary::before {
      transform: rotate(45deg);
    }

    .markdown-content details.markdown-disclosure:dir(rtl) > summary::before {
      transform: rotate(135deg);
    }

    .markdown-content details.markdown-disclosure[open]:dir(rtl) > summary::before {
      transform: rotate(45deg);
    }

    .markdown-content details.markdown-disclosure[open] > summary {
      margin-bottom: 0.5em;
    }

    .markdown-content details.markdown-disclosure > summary:hover {
      background: color-mix(in srgb, var(--justdo-chat-accent, #6366f1) 7%, transparent);
    }

    .markdown-content details.markdown-disclosure > summary:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #3b82f6);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .markdown-content details.markdown-disclosure > summary::before {
        transition: transform 160ms ease;
      }
    }

    .markdown-content p {
      margin: 0 0 0.9em;
    }

    .markdown-content p:last-child {
      margin-bottom: 0;
    }

    .markdown-content h1,
    .markdown-content h2,
    .markdown-content h3,
    .markdown-content h4,
    .markdown-content h5,
    .markdown-content h6 {
      margin: 1.5em 0 0.6em;
      font-weight: 600;
      line-height: 1.35;
    }

    .markdown-content h1 {
      font-size: 1.75em;
    }
    .markdown-content h2 {
      font-size: 1.5em;
    }
    .markdown-content h3 {
      font-size: 1.25em;
    }
    .markdown-content h4,
    .markdown-content h5,
    .markdown-content h6 {
      font-size: 1em;
    }

    .markdown-content ul,
    .markdown-content ol {
      padding-inline-start: 1.65em;
      margin: 0.6em 0 0.9em;
    }

    .markdown-content li {
      padding-inline-start: 0.15em;
      margin: 0.35em 0;
    }

    .markdown-content li > ul,
    .markdown-content li > ol {
      margin: 0.3em 0 0;
    }

    .markdown-content li > p {
      margin: 0.5em 0;
    }

    .markdown-content li > p:first-child {
      margin-top: 0;
    }

    .markdown-content li > :last-child {
      margin-bottom: 0;
    }

    .markdown-content blockquote {
      border-left: 3px solid var(--justdo-chat-border, #d1d5db);
      margin: 0.9em 0;
      padding: 0.15em 1em;
      color: var(--justdo-chat-text-secondary, #6b7280);
    }

    .markdown-content blockquote p {
      margin: 0.6em 0;
    }

    .markdown-content blockquote > :first-child {
      margin-top: 0;
    }

    .markdown-content blockquote > :last-child {
      margin-bottom: 0;
    }

    .markdown-content hr {
      margin: 1.5em 0;
      border: 0;
      border-top: 1px solid var(--justdo-chat-border, #e5e7eb);
    }

    .message-table-wrapper {
      position: relative;
      margin: 4px 0;
    }
    .message-table-wrapper > .message-reader-actions {
      position: absolute;
      top: 4px;
      right: 4px;
      z-index: 1;
      flex-wrap: nowrap;
      gap: 3px;
      padding: 2px;
      border-radius: 6px;
      background: var(--code-block-bg, #f6f7f9);
      box-shadow: 0 1px 4px rgb(0 0 0 / 12%);
      opacity: 0;
      pointer-events: none;
    }
    .message-table-wrapper:hover > .message-reader-actions,
    .message-table-wrapper:focus-within > .message-reader-actions {
      opacity: 1;
      pointer-events: auto;
    }
    .markdown-content .message-table-wrapper {
      margin: 0.9em 0;
    }
    .markdown-content .message-table-wrapper > .markdown-table-scroll {
      margin: 0;
    }
    .markdown-content .markdown-table-scroll {
      max-width: 100%;
      margin: 0.9em 0;
      overflow-x: auto;
      overflow-y: hidden;
      overscroll-behavior-inline: contain;
    }

    .markdown-content table {
      border-collapse: collapse;
      width: max-content;
      min-width: 100%;
      max-width: none;
    }

    .markdown-content th,
    .markdown-content td {
      border: 1px solid var(--justdo-chat-border, #e5e7eb);
      padding: 6px 10px;
      text-align: left;
      overflow-wrap: normal;
      word-break: normal;
    }

    .markdown-content th {
      background: var(--justdo-chat-table-header-bg, rgba(0, 0, 0, 0.03));
      font-weight: 600;
    }

    .markdown-content a {
      color: var(--justdo-chat-link, #6366f1);
      text-decoration: none;
    }

    .markdown-content a:hover {
      text-decoration: underline;
    }

    .markdown-content img.markdown-inline-image {
      max-width: min(200px, 100%);
      max-height: 200px;
      object-fit: contain;
      border-radius: 8px;
      margin: 2px 0;
      cursor: zoom-in;
    }

    .markdown-content .markdown-plain-text-fallback {
      white-space: pre-wrap;
      font: inherit;
    }

    .markdown-content > :first-child {
      margin-top: 0;
    }

    .markdown-content > :last-child {
      margin-bottom: 0;
    }

    .markdown-box-drawing-diagram {
      display: block;
      max-width: 100%;
      overflow-x: auto;
      overflow-y: hidden;
      white-space: pre;
      overflow-wrap: normal;
      word-break: normal;
      font-family:
        -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, 'Segoe UI', Roboto,
        sans-serif;
      font-size: 15px;
      line-height: 24px;
    }

    pre.markdown-box-drawing-code,
    pre.markdown-box-drawing-code > code {
      font-family:
        -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, 'Segoe UI', Roboto,
        sans-serif;
      font-size: 15px;
      line-height: 24px;
    }

    /* ── Code Blocks ────────────────────────────────────────────────── */

    .markdown-content pre {
      width: 100%;
      min-width: 0;
      background: var(--code-block-bg);
      color: var(--code-block-text);
      padding: 16px;
      border-radius: 6px;
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: auto;
      overflow-y: hidden;
      white-space: var(--justdo-code-white-space, pre);
      overflow-wrap: var(--justdo-code-overflow-wrap, normal);
      word-break: normal;
      font-size: 14px;
      line-height: 1.5;
      margin: 8px 0;
      tab-size: 4;
    }

    .markdown-content code {
      font-family: 'SFMono-Regular', 'Cascadia Code', 'Fira Code', Consolas, monospace;
      font-size: 0.9em;
    }

    .markdown-content :not(pre) > code {
      padding: 0.08em 0.28em;
      color: inherit;
      font-weight: 400;
      background: var(--justdo-chat-inline-code-bg, rgba(175, 184, 193, 0.2));
      border: 0;
      border-radius: 4px;
    }

    .code-block-wrapper {
      position: relative;
      width: 100%;
      min-width: 0;
      max-width: 100%;
      margin: 8px 0;
      overflow: visible;
      background: var(--code-block-bg);
      border: 0;
      border-radius: 6px;
      box-shadow: none;
      box-sizing: border-box;
    }

    .code-block-header {
      position: absolute;
      z-index: 4;
      top: 7px;
      right: 7px;
      display: flex;
      align-items: center;
      padding: 0;
      background: transparent;
      border: 0;
    }

    .code-block-wrapper pre {
      width: 100%;
      margin-top: 0;
      margin-bottom: 0;
      border: 0;
      border-radius: 6px;
    }

    .code-block-wrapper pre > code {
      display: block;
      width: var(--justdo-code-width, max-content);
      min-width: 100%;
      box-sizing: border-box;
      font-size: inherit;
    }

    .markdown-content pre.markdown-box-drawing-code,
    .markdown-content pre.markdown-box-drawing-code > code {
      width: max-content;
      white-space: pre;
      overflow-wrap: normal;
    }

    .code-block-lang {
      overflow: hidden;
      color: var(--code-block-muted);
      font-family: 'SFMono-Regular', 'Cascadia Code', 'Fira Code', Consolas, monospace;
      font-size: 12px;
      font-weight: 400;
      letter-spacing: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .code-block-copy {
      position: relative;
      z-index: 4;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      background: var(--code-block-bg);
      border: 1px solid var(--code-block-border);
      color: var(--code-block-muted);
      cursor: pointer;
      flex: 0 0 auto;
      margin-left: auto;
      padding: 0;
      border-radius: 6px;
      font-size: 0;
      opacity: 0;
      transition:
        color 140ms ease,
        background 140ms ease,
        border-color 140ms ease,
        opacity 140ms ease;
    }

    .code-block-copy::before {
      width: 16px;
      height: 16px;
      content: '';
      background: currentColor;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M0 6.75C0 5.784.784 5 1.75 5h6.5C9.216 5 10 5.784 10 6.75v7.5A1.75 1.75 0 0 1 8.25 16h-6.5A1.75 1.75 0 0 1 0 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h6.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z'/%3E%3Cpath d='M6 1.75C6 .784 6.784 0 7.75 0h6.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11H12.5V9.5h1.75a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25h-6.5a.25.25 0 0 0-.25.25V3H6Z'/%3E%3C/svg%3E")
        center / contain no-repeat;
    }

    .code-block-wrapper:hover .code-block-copy,
    .code-block-copy:focus-visible,
    .code-block-copy.copied {
      opacity: 1;
    }

    .code-block-copy:hover {
      color: var(--code-block-text);
      background: #f3f4f6;
      border-color: #8c959f;
    }

    .code-block-copy:focus-visible {
      outline: 2px solid #0969da;
      outline-offset: 2px;
    }

    .code-block-copy.copied {
      color: #1a7f37;
    }

    .code-block-copy.copied::before {
      mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M13.78 4.22a.75.75 0 0 1 0 1.06l-6.25 6.25a.75.75 0 0 1-1.06 0l-3.25-3.25a.75.75 0 0 1 1.06-1.06L7 9.94l5.72-5.72a.75.75 0 0 1 1.06 0Z'/%3E%3C/svg%3E");
    }

    .assistant-canvas {
      width: min(760px, 100%);
      margin-top: 8px;
      overflow: hidden;
      background: var(--justdo-chat-assistant-bg, #ffffff);
      border: 1px solid var(--justdo-chat-border, #e5e7eb);
      border-radius: 10px;
    }

    .assistant-canvas__title {
      padding: 7px 10px;
      overflow: hidden;
      color: var(--justdo-chat-text-secondary, #6b7280);
      font-size: 12px;
      font-weight: 500;
      text-overflow: ellipsis;
      white-space: nowrap;
      border-bottom: 1px solid var(--justdo-chat-border, #e5e7eb);
    }

    .assistant-canvas__frame {
      display: block;
      width: 100%;
      min-height: 160px;
      background: #fff;
      border: 0;
    }

    .assistant-canvas__unavailable {
      padding: 18px;
      color: var(--justdo-chat-text-secondary, #6b7280);
      font-size: 13px;
      text-align: center;
    }

    .message-attachments {
      display: flex;
      flex-flow: row wrap;
      gap: 8px;
      max-width: 100%;
      margin: 0;
    }

    .browser-annotation-message {
      width: min(420px, 100%);
      overflow: hidden;
      color: var(--text-primary);
      background: var(--surface-raised, #ffffff);
      border: 1px solid color-mix(in srgb, var(--text-primary) 9%, transparent);
      border-radius: 12px;
      box-shadow: 0 2px 8px color-mix(in srgb, #000000 5%, transparent);
      transition:
        border-color 160ms ease,
        box-shadow 160ms ease;
    }

    .browser-annotation-message:hover,
    .browser-annotation-message[open] {
      border-color: color-mix(in srgb, var(--text-primary) 15%, transparent);
      box-shadow: 0 3px 12px color-mix(in srgb, #000000 7%, transparent);
    }

    .browser-annotation-message__summary {
      display: flex;
      gap: 9px;
      align-items: center;
      min-width: 0;
      padding: 9px 10px;
      cursor: pointer;
      list-style: none;
      transition: background 140ms ease;
    }

    .browser-annotation-message__summary:hover {
      background: color-mix(in srgb, var(--text-primary) 2.5%, transparent);
    }

    .browser-annotation-message[open] .browser-annotation-message__summary {
      background: transparent;
      border-bottom: 1px solid color-mix(in srgb, var(--text-primary) 7%, transparent);
    }

    .browser-annotation-message__summary::-webkit-details-marker {
      display: none;
    }

    .browser-annotation-message__summary:focus-visible {
      outline: 2px solid var(--accent, #4f7cff);
      outline-offset: -3px;
      border-radius: 13px;
    }

    .browser-annotation-message__icon {
      display: grid;
      flex: 0 0 28px;
      width: 28px;
      height: 28px;
      color: #1683f8;
      background: color-mix(in srgb, #1683f8 10%, transparent);
      border-radius: 8px;
      place-items: center;
    }

    .browser-annotation-message__icon svg {
      width: 17px;
      height: 17px;
    }

    .browser-annotation-message__main {
      display: flex;
      flex: 1 1 auto;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .browser-annotation-message__source {
      display: flex;
      gap: 4px;
      align-items: center;
      overflow: hidden;
      color: var(--text-secondary);
      font-size: 10.5px;
      line-height: 15px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .browser-annotation-message__source-icon {
      display: inline-flex;
      flex: 0 0 auto;
      opacity: 0.72;
    }

    .browser-annotation-message__source-icon svg {
      width: 12px;
      height: 12px;
    }

    .browser-annotation-message__label {
      display: flex;
      align-items: center;
      overflow: hidden;
      font-size: 13px;
      line-height: 19px;
      white-space: nowrap;
    }

    .browser-annotation-message__title {
      overflow: hidden;
      color: var(--text-primary);
      font-weight: 550;
      letter-spacing: -0.01em;
      text-overflow: ellipsis;
    }

    .browser-annotation-message__chevron {
      display: grid;
      flex: 0 0 auto;
      width: 24px;
      height: 24px;
      color: var(--text-secondary);
      border-radius: 7px;
      place-items: center;
      transform: rotate(0deg);
      transition:
        color 120ms ease,
        background 120ms ease,
        transform 160ms ease;
    }

    .browser-annotation-message__summary:hover .browser-annotation-message__chevron {
      color: var(--text-primary);
      background: color-mix(in srgb, var(--text-primary) 7%, transparent);
    }

    .browser-annotation-message__chevron svg {
      width: 14px;
      height: 14px;
    }

    .browser-annotation-message[open] .browser-annotation-message__chevron {
      transform: rotate(180deg);
    }

    .browser-annotation-message__details {
      display: grid;
      gap: 8px;
      padding: 10px 12px 11px;
      margin: 0;
      overflow-wrap: anywhere;
      font-size: 11px;
      line-height: 17px;
      background: color-mix(in srgb, var(--text-primary) 1.5%, transparent);
    }

    .browser-annotation-message__property {
      display: grid;
      grid-template-columns: 66px minmax(0, 1fr);
      gap: 10px;
      min-width: 0;
    }

    .browser-annotation-message__property dt,
    .browser-annotation-message__property dd {
      min-width: 0;
      margin: 0;
    }

    .browser-annotation-message__property dt {
      color: var(--text-secondary);
      font-family: 'SF Mono', 'Cascadia Code', Consolas, monospace;
      font-size: 10px;
      letter-spacing: 0.01em;
    }

    .browser-annotation-message__property dd {
      overflow: hidden;
      color: color-mix(in srgb, var(--text-primary) 92%, transparent);
      text-overflow: ellipsis;
    }

    .browser-annotation-message__property code {
      padding: 1px 4px;
      overflow-wrap: anywhere;
      color: inherit;
      font-family: 'SF Mono', 'Cascadia Code', Consolas, monospace;
      font-size: 10.5px;
      background: color-mix(in srgb, var(--text-primary) 5%, transparent);
      border-radius: 4px;
      white-space: normal;
    }

    .message-attachment-list-item {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      max-width: 100%;
    }

    .message-attachment-list-item__marker {
      display: inline-flex;
      flex: 0 0 auto;
      align-items: center;
      justify-content: flex-end;
      min-width: 1.25em;
      height: 42px;
    }

    .message-attachment-list-item__content {
      flex: 1 1 auto;
      min-width: 0;
      max-width: 100%;
    }

    .message-attachment {
      display: flex;
      align-items: center;
      box-sizing: border-box;
      gap: 10px;
      min-width: 0;
      width: fit-content;
      max-width: min(360px, 100%);
      min-height: 42px;
      padding: 6px 10px 6px 8px;
      color: var(--justdo-chat-text, #1a1a1a);
      font: inherit;
      text-align: left;
      background: color-mix(
        in srgb,
        var(--justdo-chat-text, #1a1a1a) 4%,
        var(--justdo-chat-bg, #ffffff)
      );
      border: 1px solid color-mix(in srgb, var(--justdo-chat-text, #1a1a1a) 10%, transparent);
      border-radius: 10px;
      cursor: pointer;
      transition:
        border-color 150ms ease,
        background-color 150ms ease;
    }

    .message-attachment:hover {
      background: color-mix(
        in srgb,
        var(--justdo-chat-text, #1a1a1a) 7%,
        var(--justdo-chat-bg, #ffffff)
      );
      border-color: color-mix(in srgb, var(--justdo-chat-accent, #4f7cff) 40%, transparent);
    }

    .message-attachment:active {
      background: color-mix(
        in srgb,
        var(--justdo-chat-text, #1a1a1a) 10%,
        var(--justdo-chat-bg, #ffffff)
      );
    }

    .message-attachment:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #4f7cff);
      outline-offset: 2px;
    }

    .message-attachment__icon {
      display: grid;
      flex: 0 0 28px;
      width: 28px;
      height: 28px;
      color: var(--justdo-chat-accent, #4f7cff);
      background: color-mix(in srgb, currentColor 10%, transparent);
      border-radius: 7px;
      place-items: center;
    }

    .message-attachment__icon svg {
      width: 16px;
      height: 16px;
      stroke-width: 1.7;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .message-attachment__glyph {
      font-family: var(
        --font-mono,
        ui-monospace,
        SFMono-Regular,
        Menlo,
        Monaco,
        Consolas,
        monospace
      );
      font-size: 12px;
      font-weight: 700;
      line-height: 1;
    }

    .message-attachment__content {
      overflow: hidden;
      min-width: 0;
      flex: 1;
    }

    .message-attachment__name {
      display: block;
      overflow: hidden;
      min-width: 0;
      font-size: 13px;
      font-weight: 500;
      line-height: 20px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .message-attachment__open {
      display: grid;
      flex: 0 0 auto;
      width: 16px;
      height: 16px;
      margin-left: 2px;
      color: var(--justdo-chat-text-secondary, #6b7280);
      opacity: 0.65;
      place-items: center;
      transition:
        color 150ms ease,
        opacity 150ms ease;
    }

    .message-attachments--alternatives .message-attachment__open,
    .message-attachment:hover .message-attachment__open,
    .message-attachment:focus-visible .message-attachment__open {
      color: var(--justdo-chat-accent, #4f7cff);
      opacity: 1;
    }

    .message-attachments--paired {
      display: flex;
      flex-wrap: nowrap;
      align-items: stretch;
      gap: 0;
      width: fit-content;
      max-width: 100%;
      border: 1px solid color-mix(in srgb, var(--justdo-chat-text, #1a1a1a) 10%, transparent);
      border-radius: 10px;
    }

    .message-attachments--paired .message-attachment {
      border-color: transparent;
      background: none;
    }

    .message-attachments--paired .message-attachment:hover {
      background: color-mix(in srgb, var(--justdo-chat-text, #1a1a1a) 7%, transparent);
    }

    .message-attachment--secondary {
      flex: 0 0 auto;
      min-width: 36px;
      justify-content: center;
    }

    .mermaid-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      padding: 2px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--justdo-chat-text-secondary, #6b7280);
      cursor: pointer;
    }

    .mermaid-toggle:hover {
      color: var(--justdo-chat-text, #1f2937);
      background: rgba(0, 0, 0, 0.06);
    }

    .mermaid-block.is-source .mermaid-toggle span {
      color: var(--justdo-chat-accent, #3b82f6);
    }

    .mermaid-block {
      overflow: hidden;
      border: 1px solid var(--justdo-chat-border, #e5e7eb);
      border-radius: 4px;
      background: var(--justdo-chat-code-light-bg, #f0f2f5);
    }

    .mermaid-block .code-block-header {
      position: relative;
      inset: auto;
      justify-content: space-between;
      min-height: 20px;
      padding: 2px 8px;
      color: var(--justdo-chat-text-secondary, #6b7280);
      background: var(--justdo-chat-code-light-bg, #f0f2f5);
      border-radius: 0;
      line-height: 1.25;
    }

    .mermaid-block .code-block-lang {
      font-size: 12px;
      font-weight: 500;
      text-transform: none;
    }

    .mermaid-preview {
      overflow-x: auto;
      padding: 16px;
      text-align: center;
      background: var(--justdo-chat-code-light-bg, #f0f2f5);
      border-top: 1px solid var(--justdo-chat-border, #e5e7eb);
      border-radius: 0;
    }

    .mermaid-preview svg {
      max-width: 100%;
      height: auto;
    }

    .mermaid-source pre,
    .mermaid-source pre code {
      background: var(--justdo-chat-code-light-bg, #f0f2f5);
    }

    .mermaid-source pre {
      padding: 4px 8px;
      font-size: 13px;
      line-height: 1.5;
    }

    .mermaid-source code {
      color: #383a42;
    }

    .mermaid-source .hljs-keyword {
      color: #a626a4;
    }

    .mermaid-source .hljs-built_in,
    .mermaid-source .hljs-number {
      color: #986801;
    }

    .mermaid-source .hljs-string {
      color: #50a14f;
    }

    .mermaid-source .hljs-comment {
      color: #a0a1a7;
    }

    .mermaid-source .hljs-symbol {
      color: #0184bc;
    }

    .mermaid-error {
      color: var(--justdo-chat-error, #dc2626);
      white-space: pre-wrap;
      text-align: left;
      font-size: 12px;
    }

    .code-block-copy__done {
      display: none;
    }

    .code-block-copy.copied .code-block-copy__idle {
      display: none;
    }

    .code-block-copy.copied .code-block-copy__done {
      display: inline;
    }

    /* ── highlight.js (GitHub theme) ────────────────────────────────── */

    :host(.dark) .tool-output-bubble--code,
    :host([data-theme='dark']) .tool-output-bubble--code {
      --tool-output-preview-fade: #161b22;
      background: var(--tool-output-preview-fade);
    }
    :host(.dark) .tool-output-bubble--code > pre,
    :host([data-theme='dark']) .tool-output-bubble--code > pre {
      color: #e6edf3;
    }
    :host(.dark) .message-media,
    :host([data-theme='dark']) .message-media {
      color-scheme: dark;
    }
    :host(.dark) .tool-output-bubble--code .hljs-addition,
    :host([data-theme='dark']) .tool-output-bubble--code .hljs-addition {
      color: #aff5b4;
      background: #19362a;
    }
    :host(.dark) .tool-output-bubble--code .hljs-deletion,
    :host([data-theme='dark']) .tool-output-bubble--code .hljs-deletion {
      color: #ffdcd7;
      background: #4a2026;
    }
    .file-patch {
      margin: 8px 0;
    }
    .file-patch__file-card {
      --file-patch-accent: var(--justdo-chat-success, #15803d);
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid color-mix(in srgb, var(--file-patch-accent) 22%, transparent);
      border-radius: 8px;
      background: color-mix(in srgb, var(--file-patch-accent) 5%, transparent);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .file-patch__file-card--removed {
      --file-patch-accent: var(--justdo-chat-danger, #b91c1c);
    }
    .file-patch__file-icon {
      display: grid;
      flex: 0 0 32px;
      place-items: center;
      height: 32px;
      border-radius: 6px;
      background: color-mix(in srgb, var(--file-patch-accent) 12%, transparent);
      color: var(--file-patch-accent);
    }
    .file-patch__file-icon svg {
      width: 18px;
      height: 18px;
    }
    .file-patch__file-card s {
      text-decoration-color: var(--file-patch-accent);
    }
    justdo-message-media {
      display: block;
      min-width: 0;
      max-width: 100%;
    }
    .message-media {
      margin: 8px 0;
      max-width: 640px;
    }
    .message-media figcaption {
      font-size: 12px;
      opacity: 0.75;
      margin-bottom: 6px;
      overflow-wrap: anywhere;
    }
    .message-media audio {
      width: 360px;
      max-width: 100%;
    }
    .message-media video {
      display: block;
      width: 100%;
      max-height: 420px;
      border-radius: 8px;
      background: #181818;
    }
    .hljs {
      color: #24292e;
    }
    .hljs-comment,
    .hljs-quote {
      color: #6a737d;
      font-style: italic;
    }
    .hljs-keyword,
    .hljs-selector-tag {
      color: #d73a49;
    }
    .hljs-literal,
    .hljs-number,
    .hljs-tag .hljs-attr {
      color: #005cc5;
    }
    .hljs-string,
    .hljs-doctag,
    .hljs-regexp {
      color: #032f62;
    }
    .hljs-title,
    .hljs-section,
    .hljs-selector-id {
      color: #6f42c1;
      font-weight: 600;
    }
    .hljs-subst {
      font-weight: normal;
    }
    .hljs-type,
    .hljs-class .hljs-title {
      color: #6f42c1;
    }
    .hljs-tag,
    .hljs-name,
    .hljs-attribute {
      color: #22863a;
    }
    .hljs-symbol,
    .hljs-bullet {
      color: #e36209;
    }
    .hljs-built_in,
    .hljs-builtin-name {
      color: #005cc5;
    }
    .hljs-meta {
      color: #735c0f;
    }
    .hljs-deletion {
      color: #b31d28;
      background: #ffeef0;
    }
    .hljs-addition {
      color: #22863a;
      background: #f0fff4;
    }
    .hljs-emphasis {
      font-style: italic;
    }
    .hljs-strong {
      font-weight: bold;
    }

    :host(.dark) .hljs,
    :host([data-theme='dark']) .hljs {
      color: #e1e4e8;
    }

    :host(.dark) .markdown-content,
    :host([data-theme='dark']) .markdown-content {
      --code-block-bg: #161b22;
      --code-block-border: #30363d;
      --code-block-text: #e6edf3;
      --code-block-muted: #8b949e;
    }

    :host(.dark) .code-block-copy:hover,
    :host([data-theme='dark']) .code-block-copy:hover {
      background: #21262d;
      border-color: #8b949e;
    }
    :host(.dark) .hljs-comment,
    :host([data-theme='dark']) .hljs-comment {
      color: #7d8998;
    }
    :host(.dark) .hljs-keyword,
    :host([data-theme='dark']) .hljs-keyword {
      color: #ff7b72;
    }
    :host(.dark) .hljs-string,
    :host([data-theme='dark']) .hljs-string {
      color: #a5d6ff;
    }
    :host(.dark) .hljs-number,
    :host([data-theme='dark']) .hljs-number {
      color: #79c0ff;
    }
    :host(.dark) .hljs-title,
    :host([data-theme='dark']) .hljs-title {
      color: #d2a8ff;
    }
    :host(.dark) .hljs-tag,
    :host([data-theme='dark']) .hljs-tag {
      color: #7ee787;
    }
    :host(.dark) .hljs-attr,
    :host([data-theme='dark']) .hljs-attr {
      color: #79c0ff;
    }

    /* Detect dark mode via host class — follows app theme, not OS */
    :host(.dark) .hljs {
      color: #e1e4e8;
    }
    :host(.dark) .hljs-comment {
      color: #6a737d;
    }
    :host(.dark) .hljs-keyword {
      color: #ff7b72;
    }
    :host(.dark) .hljs-string {
      color: #a5d6ff;
    }
    :host(.dark) .hljs-number {
      color: #79c0ff;
    }
    :host(.dark) .hljs-title {
      color: #d2a8ff;
    }
    :host(.dark) .hljs-tag {
      color: #7ee787;
    }
    :host(.dark) .hljs-attr {
      color: #79c0ff;
    }
    :host(.dark) .mermaid-block {
      border-color: rgba(255, 255, 255, 0.1);
      background: #282c34;
    }
    :host(.dark) .mermaid-block .code-block-header {
      color: #9ca3af;
      background: #282c34;
    }
    :host(.dark) .mermaid-preview {
      background: #282c34;
      border-top-color: rgba(255, 255, 255, 0.1);
    }
    :host(.dark) .mermaid-source pre,
    :host(.dark) .mermaid-source pre code {
      background: #282c34;
    }
    :host(.dark) .mermaid-source code {
      color: #abb2bf;
    }
    :host(.dark) .mermaid-source .hljs-keyword {
      color: #c678dd;
    }
    :host(.dark) .mermaid-source .hljs-built_in,
    :host(.dark) .mermaid-source .hljs-number {
      color: #d19a66;
    }
    :host(.dark) .mermaid-source .hljs-string {
      color: #98c379;
    }
    :host(.dark) .mermaid-source .hljs-comment {
      color: #5c6370;
    }
    :host(.dark) .mermaid-source .hljs-symbol {
      color: #56b6c2;
    }
    :host(.dark) .mermaid-toggle:hover {
      color: #f3f4f6;
      background: rgba(255, 255, 255, 0.1);
    }
    :host(.dark) .markdown-content pre {
      background: var(--code-block-bg);
      color: var(--code-block-text);
    }

    :host(.dark) .markdown-content :not(pre) > code,
    :host([data-theme='dark']) .markdown-content :not(pre) > code {
      background: rgba(110, 118, 129, 0.14);
    }

    :host(.dark) .hljs-comment,
    :host(.dark) .hljs-quote,
    :host([data-theme='dark']) .hljs-comment,
    :host([data-theme='dark']) .hljs-quote {
      color: #8b949e;
    }

    /* ── Thinking Block ─────────────────────────────────────────────── */

    .chat-thinking {
      width: fit-content;
      max-width: 100%;
      margin: 1px 0 4px;
      box-sizing: border-box;
    }

    .chat-thinking:has(
      [data-thinking-content]
        :is(.code-block-wrapper, .markdown-table-scroll, .markdown-box-drawing-diagram)
    ) {
      width: 100%;
    }

    .chat-thinking__content,
    .process-summary__thinking {
      background: var(--justdo-chat-thinking-bg, rgba(0, 0, 0, 0.05));
    }

    .chat-thinking__content {
      --thinking-toggle-bottom: -18px;
      padding: 6px 10px;
      border-radius: 8px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--justdo-chat-text-secondary, #6b7280);
      margin-top: 2px;
      border: 1px solid var(--justdo-chat-border, rgba(0, 0, 0, 0.04));
    }

    .thinking-content.markdown-content {
      position: relative;
      min-width: 0;
      max-width: 100%;
      font: inherit;
      overflow-wrap: anywhere;
    }

    .thinking-content__viewport:not(.is-expanded) {
      max-height: calc(var(--thinking-preview-lines, 10) * 1lh);
      overflow: hidden;
      overflow-anchor: none;
      scroll-behavior: auto;
    }

    .thinking-content__viewport.has-hidden-prefix:not(.is-expanded) {
      mask-image: linear-gradient(to bottom, transparent, black 1lh);
    }

    .thinking-content__body {
      display: flow-root;
    }

    .thinking-content__disclosure {
      display: flex;
      justify-content: center;
      height: 10px;
    }

    .thinking-content__toggle {
      position: absolute;
      bottom: var(--thinking-toggle-bottom, -19px);
      display: grid;
      place-items: center;
      width: 32px;
      height: 22px;
      padding: 0;
      border: 1px solid var(--justdo-chat-border, rgba(0, 0, 0, 0.08));
      border-radius: 12px;
      background: var(--justdo-chat-bg, #fff);
      color: var(--justdo-chat-text-secondary, #6b7280);
      cursor: pointer;
    }

    .thinking-content__toggle:hover {
      color: var(--justdo-chat-accent, #6366f1);
    }

    .thinking-content__toggle:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #6366f1);
      outline-offset: 2px;
    }

    .thinking-content__toggle svg {
      width: 16px;
      height: 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.6;
      stroke-linecap: round;
      stroke-linejoin: round;
      transition: transform 120ms ease;
    }

    .thinking-content__toggle[aria-expanded='true'] svg {
      transform: rotate(180deg);
    }

    .thinking-content__tail {
      min-width: 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .thinking-content.markdown-content .code-block-wrapper:not(.mermaid-block) > pre {
      max-height: none;
    }

    .thinking-content.markdown-content
      .code-block-wrapper:not(.mermaid-block)
      > pre:not(.markdown-box-drawing-code),
    .thinking-content.markdown-content
      .code-block-wrapper:not(.mermaid-block)
      > pre:not(.markdown-box-drawing-code)
      > code {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      overflow: visible;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: normal;
    }

    .thinking-content.markdown-content
      .code-block-wrapper:not(.mermaid-block)
      > pre.markdown-box-drawing-code {
      width: 100%;
      overflow-x: auto;
      overflow-y: hidden;
    }

    .thinking-content.markdown-content
      .code-block-wrapper:not(.mermaid-block)
      > pre.markdown-box-drawing-code
      > code {
      width: max-content;
      min-width: 100%;
      white-space: pre;
      overflow-wrap: normal;
    }

    .chat-thinking__content p,
    .chat-thinking__content ul,
    .chat-thinking__content ol,
    .chat-thinking__content pre {
      margin: 0;
    }

    .chat-thinking__content p + p,
    .chat-thinking__content ul + p,
    .chat-thinking__content ol + p,
    .chat-thinking__content pre + p {
      margin-top: 2px;
    }

    .chat-thinking__header {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--justdo-chat-text-secondary, #9ca3af);
      padding: 1px 0 2px;
    }

    .chat-thinking__indicator {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--justdo-chat-accent, #6366f1);
    }
    .chat-thinking--streaming .chat-thinking__indicator {
      animation: thinking-pulse 1.5s infinite ease-in-out;
    }

    .chat-thinking__label {
      font-weight: 500;
    }

    @keyframes thinking-pulse {
      0%,
      100% {
        opacity: 0.4;
        transform: scale(0.8);
      }
      50% {
        opacity: 1;
        transform: scale(1.2);
      }
    }

    /* ── Reading Indicator ──────────────────────────────────────────── */

    .chat-group--reading-indicator > .chat-group__avatar {
      height: 32px;
      overflow: visible;
    }

    .chat-working-indicator {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 8px;
      min-height: 32px;
      padding: 6px 0;
      box-sizing: border-box;
      line-height: 20px;
      color: var(--justdo-chat-text-secondary, #6b7280);
      font-size: 12px;
    }
    .chat-working-indicator__spark {
      display: block;
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      color: var(--justdo-chat-accent, #6366f1);
      animation: working-spark 3.6s ease-in-out infinite;
      transform-origin: center;
    }
    .chat-working-indicator__label,
    .chat-thinking--streaming .chat-thinking__label {
      background: linear-gradient(
        110deg,
        var(--justdo-chat-text-secondary, #6b7280) 30%,
        var(--justdo-chat-accent, #6366f1) 48%,
        var(--justdo-chat-text-secondary, #6b7280) 65%
      );
      background-size: 240% 100%;
      background-clip: text;
      -webkit-background-clip: text;
      color: transparent;
      animation: working-shimmer 3s linear infinite;
      font-weight: 500;
    }
    .chat-working-indicator__elapsed {
      flex-shrink: 0;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
      color: var(--justdo-chat-muted, #737373);
    }
    .chat-working-indicator__detail {
      min-width: 0;
      overflow-wrap: anywhere;
      color: var(--justdo-chat-muted, #737373);
    }
    .chat-working-indicator__label {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .chat-working-indicator--warning .chat-working-indicator__label {
      animation: none;
      background: none;
      color: var(--justdo-chat-warning, #946200);
    }
    :host(.dark) .chat-working-indicator--warning .chat-working-indicator__label {
      color: var(--justdo-chat-warning, #f6c453);
    }
    @keyframes working-spark {
      0%,
      100% {
        transform: rotate(0deg) scale(0.85);
        opacity: 0.65;
      }
      50% {
        transform: rotate(90deg) scale(1.08);
        opacity: 1;
      }
    }
    @keyframes working-shimmer {
      from {
        background-position: 180% 0;
      }
      to {
        background-position: -60% 0;
      }
    }

    .chat-reading-indicator {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 0;
    }

    .chat-reading-indicator span {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--justdo-chat-accent, #6366f1);
      animation: reading-pulse 1.4s infinite ease-in-out;
    }

    .chat-reading-indicator span:nth-child(2) {
      animation-delay: 0.2s;
    }
    .chat-reading-indicator span:nth-child(3) {
      animation-delay: 0.4s;
    }

    @keyframes reading-pulse {
      0%,
      80%,
      100% {
        transform: scale(0.7);
        opacity: 0.35;
      }
      40% {
        transform: scale(1);
        opacity: 0.9;
      }
    }

    /* ── Empty State ────────────────────────────────────────────────── */

    .empty-state {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      color: var(--justdo-chat-text-secondary, #9ca3af);
      font-size: 14px;
    }

    /* ── Dark mode overrides ────────────────────────────────────────── */

    /* Use CSS custom properties controlled by the app's data-theme,
       NOT prefers-color-scheme which follows the OS setting. */
    :host(.dark) {
      color: var(--justdo-chat-text, #e5e7eb);
    }
    :host(.dark) .chat-bubble--assistant {
      background: color-mix(
        in srgb,
        var(--justdo-chat-assistant-bg, #1f2937)
          var(--justdo-assistant-bubble-background-strength, 100%),
        transparent
      );
      border-color: rgba(255, 255, 255, 0.06);
    }

    .chat-search-mark {
      border-radius: 3px;
      background: rgba(250, 204, 21, 0.75);
      color: #422006;
      box-shadow: 0 0 0 2px rgba(234, 179, 8, 0.45);
    }

    .chat-history-row--revealed {
      border-radius: 14px;
      animation: history-reveal 1.8s ease-out;
    }

    @keyframes history-reveal {
      0%,
      35% {
        background: color-mix(in srgb, var(--justdo-chat-accent, #2563eb) 16%, transparent);
        box-shadow: 0 0 0 4px
          color-mix(in srgb, var(--justdo-chat-accent, #2563eb) 10%, transparent);
      }
      100% {
        background: transparent;
        box-shadow: none;
      }
    }

    .active-turn {
      position: relative;
      width: 100%;
      box-sizing: border-box;
      margin-top: var(--justdo-assistant-footer-margin-top, 2px);
      color: var(--justdo-chat-text, #111827);
    }
    .active-turn__footer {
      display: flex;
      flex: 1;
      min-width: 0;
      align-items: center;
      gap: 6px;
      color: var(--justdo-chat-muted, #64748b);
      font-size: 11px;
      line-height: 1.45;
    }
    .active-turn-timeline {
      display: grid;
      gap: max(var(--justdo-timeline-gap, 4px), var(--justdo-assistant-row-gap, 0px));
    }
    .chat-group--timeline {
      padding-block: 0;
    }
    .chat-group--progress-receipt {
      margin-bottom: 2px;
    }
    .chat-group--plan-presentation {
      margin: 3px 0 6px;
    }
    .plan-presentation-card {
      display: grid;
      width: min(100%, 460px);
      grid-template-columns: 32px minmax(0, 1fr) 16px;
      align-items: center;
      gap: 9px;
      border: 1px solid var(--justdo-chat-border, rgba(148, 163, 184, 0.32));
      border-radius: 12px;
      padding: 9px 11px;
      background: var(--justdo-surface, rgba(248, 250, 252, 0.72));
      color: var(--justdo-chat-text, #1e293b);
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition:
        border-color 120ms ease,
        background 120ms ease,
        box-shadow 120ms ease;
    }
    .plan-presentation-card:hover,
    .plan-presentation-card:focus-visible {
      border-color: var(--justdo-chat-accent, #2563eb);
      background: rgba(59, 130, 246, 0.07);
      box-shadow: 0 5px 18px rgba(15, 23, 42, 0.07);
      outline: none;
    }
    .plan-presentation-card:disabled {
      cursor: default;
      opacity: 0.65;
    }
    .plan-presentation-card__icon {
      display: grid;
      width: 32px;
      height: 32px;
      place-items: center;
      border-radius: 10px;
      background: rgba(59, 130, 246, 0.1);
      color: var(--justdo-chat-accent, #2563eb);
    }
    .plan-presentation-card__icon svg {
      width: 18px;
      height: 18px;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.45;
    }
    .plan-presentation-card__copy {
      display: block;
      min-width: 0;
    }
    .plan-presentation-card__copy strong {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 13px;
      font-weight: 650;
    }
    .plan-presentation-card__arrow {
      display: grid;
      width: 16px;
      height: 16px;
      place-items: center;
      color: var(--justdo-chat-muted, #64748b);
    }
    .plan-presentation-card__arrow svg {
      width: 14px;
      height: 14px;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.8;
    }
    .chat-group--timeline .chat-group__content {
      padding-top: 0;
    }
    .process-summary {
      display: flex;
      box-sizing: border-box;
      width: fit-content;
      max-width: 100%;
      min-height: 28px;
      align-items: center;
      gap: 8px;
      border: 0;
      border-radius: 6px;
      padding: 3px 8px;
      background: color-mix(in srgb, var(--justdo-chat-text, #1e293b) 4%, transparent);
      color: var(--justdo-chat-muted, #64748b);
      font: inherit;
      font-size: var(--justdo-chat-font-size, 14px);
      font-weight: 400;
      line-height: 1.5;
      cursor: pointer;
      transition: color 180ms ease, background-color 180ms ease;
    }
    .process-summary:is(:hover, :focus-visible, [aria-expanded='true']) {
      background-color: color-mix(in srgb, var(--justdo-chat-text, #1e293b) 7%, transparent);
      color: color-mix(in srgb, var(--justdo-chat-muted, #64748b) 75%, var(--justdo-chat-text, #1e293b));
    }
    .process-summary:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #2563eb);
      outline-offset: 2px;
    }
    .process-summary__metrics,
    .process-summary__metric {
      display: inline-flex;
      align-items: center;
    }
    .process-summary__metrics {
      min-width: 0;
      gap: 8px;
    }
    .process-summary__metric {
      gap: 5px;
    }
    .process-summary__metric + .process-summary__metric {
      border-inline-start: 1px solid var(--justdo-chat-border, #cbd5e1);
      padding-inline-start: 8px;
    }
    .process-summary__count {
      font-variant-numeric: tabular-nums;
    }
    .process-summary__chevron {
      flex: 0 0 auto;
      font-size: 1.15em;
      line-height: 1;
    }
    .process-summary[aria-expanded='true'] .process-summary__chevron {
      transform: rotate(90deg);
    }
    .completed-process > summary {
      list-style: none;
      cursor: pointer;
    }
    .completed-process__trigger {
      display: inline-flex;
      box-sizing: border-box;
      min-height: 32px;
      max-width: 100%;
      align-items: center;
      gap: 8px;
      padding: 5px 0;
      color: var(--justdo-chat-muted, #64748b);
      font-size: 13px;
      font-weight: 500;
      line-height: 20px;
      transition: color 120ms ease;
    }
    .completed-process__trigger:hover,
    .completed-process > summary:focus-visible .completed-process__trigger {
      color: var(--justdo-chat-text, #1e293b);
    }
    .completed-process > summary:focus-visible {
      outline: none;
    }
    .completed-process > summary:focus-visible .completed-process__trigger {
      text-decoration: underline;
      text-decoration-thickness: 2px;
      text-underline-offset: 4px;
    }
    .completed-process__label--expanded,
    .completed-process[open] > summary .completed-process__label--collapsed {
      display: none;
    }
    .completed-process[open] > summary .completed-process__label--expanded {
      display: inline;
    }
    .completed-process__icon,
    .completed-process__chevron {
      flex: 0 0 auto;
      width: 15px;
      height: 15px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.65;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .completed-process__chevron {
      width: 13px;
      height: 13px;
      transition: transform 120ms ease;
    }
    .completed-process > summary::-webkit-details-marker {
      display: none;
    }
    .completed-process[open] > summary .completed-process__chevron {
      transform: rotate(90deg);
    }
    .completed-process__items .chat-group__avatar {
      /* Keep native row dimensions while the header owns the visible avatar. */
      visibility: hidden;
    }
    .completed-process__items {
      min-width: 0;
      margin-top: var(--justdo-message-gap, 8px);
    }
    .process-summary__items {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      min-width: 0;
      gap: 12px;
      margin: 2px 0 8px 18px;
      padding: 0 0 0 14px;
      border-left: 1px solid var(--justdo-chat-border, rgba(148, 163, 184, 0.32));
      list-style: none;
    }
    .process-summary__items:has(> .history-viewport-row) {
      display: block;
    }
    .process-summary__items > .history-viewport-row:not([data-history-row-index='0']) {
      padding-top: 12px;
    }
    .process-summary__item {
      min-width: 0;
      padding: 4px 2px;
      border: 0;
      background: transparent;
      font-size: 12px;
      font-style: normal;
    }
    .process-summary__item:focus {
      outline: 2px solid var(--justdo-chat-accent, #2563eb);
      outline-offset: 2px;
    }
    .process-summary__item-heading {
      display: grid;
      grid-template-columns: 9px minmax(0, 1fr);
      gap: 7px;
      align-items: center;
      color: var(--justdo-chat-muted, #64748b);
    }
    .process-summary__thinking-marker {
      width: 9px;
      height: 9px;
      background: var(--justdo-chat-accent, #6366f1);
      clip-path: polygon(50% 0, 61% 36%, 100% 50%, 61% 64%, 50% 100%, 39% 64%, 0 50%, 39% 36%);
    }
    .process-summary__thinking-marker--running {
      animation: thinking-pulse 1.5s infinite ease-in-out;
    }
    .process-summary__thinking-marker--failed {
      background: #ef4444;
    }
    .process-summary__thinking-marker--cancelled,
    .process-summary__thinking-marker--interrupted {
      background: #f59e0b;
    }
    .process-summary__item-heading strong {
      overflow: hidden;
      color: var(--justdo-chat-text, #111827);
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .process-summary__thinking {
      margin: 6px 0 0 16px;
      padding: 8px 10px;
      border-radius: 8px;
      color: var(--justdo-chat-text-secondary, #64748b);
      font-size: 13px;
      line-height: 1.65;
    }
    .process-summary__thinking > :first-child {
      margin-top: 0;
    }
    .process-summary__thinking > :last-child {
      margin-bottom: 0;
    }
    .process-summary__error {
      margin: 5px 0 0;
      color: var(--justdo-chat-danger, #b91c1c);
      font: inherit;
      white-space: pre-wrap;
    }
    .process-summary__tool-result,
    .process-summary__tool-result.process-summary__error {
      margin: 0;
      min-width: 0;
      white-space: normal;
    }
    .process-summary__tool {
      min-width: 0;
    }
    .process-tool-images {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-block-start: 6px;
    }
    .process-tool-images > tool-image-artifact {
      display: block;
      flex: 0 1 320px;
      min-width: 0;
      min-height: 24px;
      max-width: 100%;
      color: var(--justdo-chat-muted, #64748b);
    }
    .process-tool-images .chat-bubble__images {
      grid-template-columns: minmax(0, 1fr);
      justify-items: start;
    }
    .process-tool-images .chat-bubble__image {
      max-width: 100%;
      max-height: 240px;
    }
    .process-summary__tool-title {
      display: flex;
      min-width: 0;
      align-items: center;
      gap: 7px;
      color: var(--justdo-chat-text, #111827);
      cursor: pointer;
      list-style-position: outside;
    }
    .process-summary__tool-title::after {
      content: '';
      flex: 0 0 5px;
      width: 5px;
      height: 5px;
      margin-left: 4px;
      border-right: 1.5px solid currentColor;
      border-bottom: 1.5px solid currentColor;
      color: var(--justdo-chat-muted, #64748b);
      transform: rotate(-45deg);
    }
    .process-summary__tool[open] > .process-summary__tool-title::after {
      transform: rotate(45deg);
    }
    .process-summary__tool-title:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #2563eb);
      outline-offset: 4px;
      border-radius: 3px;
    }
    .process-summary__tool-status {
      width: 7px;
      height: 7px;
      flex: 0 0 auto;
      border-radius: 999px;
      background: #f59e0b;
    }
    .process-summary__tool-status--running {
      background: #3b82f6;
      animation: process-pulse 1.4s ease-in-out infinite;
    }
    .process-summary__tool-status--completed {
      background: #22c55e;
    }
    .process-summary__tool-status--failed {
      background: #ef4444;
    }
    .process-summary__tool-status--cancelled,
    .process-summary__tool-status--interrupted {
      background: #f59e0b;
    }
    .process-summary__tool-title strong {
      flex: 0 1 auto;
      max-width: 40%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }
    .process-summary__tool-input {
      flex: 1 1 0;
      min-width: 0;
      overflow: hidden;
      color: var(--justdo-chat-muted, #64748b);
      font-weight: 400;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .process-summary__tool-input[data-tool-search-source='edit-path']:has(.chat-search-mark) {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .process-summary__tool-detail {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      min-width: 0;
      gap: 4px;
      margin: 7px 0 0 14px;
    }
    .process-summary__detail-label {
      color: var(--justdo-chat-muted, #64748b);
      font-size: 11px;
      font-weight: 600;
    }
    .process-summary__tool-detail pre {
      max-height: 280px;
      margin: 0 0 4px;
      overflow: auto;
      border-radius: 6px;
      padding: 7px 8px;
      background: var(--justdo-chat-code-bg, rgba(15, 23, 42, 0.05));
      color: var(--justdo-chat-text, #111827);
      font:
        11px/1.5 ui-monospace,
        SFMono-Regular,
        Menlo,
        Monaco,
        Consolas,
        monospace;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .process-summary__item--edit,
    .process-summary__tool--edit {
      width: 100%;
      box-sizing: border-box;
    }
    .process-summary__tool--edit .process-summary__tool-detail {
      width: calc(100% - 14px);
      box-sizing: border-box;
    }
    .edit-diff {
      width: 100%;
      max-height: 420px;
      box-sizing: border-box;
      overflow: auto;
      border: 1px solid var(--edit-diff-border);
      border-radius: 6px;
      background: var(--edit-diff-background);
      color: var(--edit-diff-foreground);
      font: 14px/20px var(--edit-diff-font-family);
      font-weight: 400;
      font-variant-ligatures: none;
      scrollbar-color: var(--edit-diff-scrollbar-thumb) var(--edit-diff-background-deep);
    }
    .edit-diff__header {
      position: sticky;
      z-index: 1;
      top: 0;
      left: 0;
      display: flex;
      flex-wrap: wrap;
      width: 100%;
      box-sizing: border-box;
      align-items: center;
      justify-content: flex-end;
      gap: 3px 6px;
      border-bottom: 1px solid color-mix(in srgb, var(--edit-diff-border) 70%, transparent);
      padding: 1px 6px;
      background: var(--edit-diff-background);
    }
    .edit-diff__file-header {
      cursor: pointer;
    }
    .edit-diff__file-header::-webkit-details-marker {
      display: none;
    }
    .edit-diff__file-header:focus-visible {
      outline: 2px solid var(--edit-diff-muted);
      outline-offset: -2px;
    }
    .edit-diff__file-title {
      display: flex;
      flex: 1 1 10rem;
      min-width: 0;
      align-items: center;
      gap: 6px;
      font-size: 12px;
    }
    .edit-diff__file-path {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .edit-diff__file-chevron {
      flex: 0 0 12px;
      width: 12px;
      height: 12px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .edit-diff[open] > .edit-diff__file-header .edit-diff__file-chevron {
      transform: rotate(90deg);
    }
    .edit-diff__stats {
      display: inline-flex;
      align-items: center;
      flex: 0 0 auto;
      gap: 4px;
      padding-inline-start: 6px;
      border-inline-start: 1px solid var(--edit-diff-border);
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
    }
    .edit-diff__stat--added {
      color: var(--edit-diff-added);
    }
    .edit-diff__stat--removed {
      color: var(--edit-diff-removed);
    }
    .edit-diff__mode-switch {
      display: inline-flex;
      flex: 0 0 auto;
      overflow: hidden;
      border-radius: 4px;
      background: color-mix(in srgb, var(--edit-diff-background-muted) 45%, var(--edit-diff-background));
    }
    .edit-diff__mode-button {
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 24px;
      height: 24px;
      border: 0;
      padding: 0;
      background: transparent;
      color: var(--edit-diff-muted);
      cursor: pointer;
    }
    .edit-diff__mode-switch > .edit-diff__mode-button {
      display: inline-flex;
    }
    .edit-diff__mode-button > svg {
      width: 14px;
      height: 14px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .edit-diff__mode-button.edit-diff__review {
      border-radius: 4px;
    }
    .edit-diff__mode-button:hover {
      background: var(--edit-diff-background-muted);
      color: var(--edit-diff-foreground);
    }
    .edit-diff__mode-button:focus-visible {
      outline: 2px solid #99947c;
      outline-offset: -2px;
    }
    .edit-diff__mode-button.is-active {
      background: color-mix(in srgb, var(--edit-diff-foreground) 14%, var(--edit-diff-background-muted));
      color: var(--edit-diff-foreground);
    }
    .edit-diff__hunk-header {
      min-width: 100%;
      width: max-content;
      box-sizing: border-box;
      padding: 3px 9px;
      border-bottom: 1px solid var(--edit-diff-border);
      background: var(--edit-diff-background-muted);
      color: #75715e;
    }
    .edit-diff__edits-omitted {
      min-width: 100%;
      width: max-content;
      box-sizing: border-box;
      padding: 5px 9px;
      background: var(--edit-diff-background-muted);
      color: var(--edit-diff-muted);
      font-style: italic;
    }
    .edit-diff__line {
      display: grid;
      grid-template-columns: 28px auto;
      min-width: 100%;
      width: max-content;
      box-sizing: border-box;
    }
    .edit-diff__line--removed {
      background: var(--edit-diff-removed-background);
    }
    .edit-diff__line--added {
      background: var(--edit-diff-added-background);
    }
    .edit-diff__line--omitted {
      background: var(--edit-diff-background-muted);
      color: var(--edit-diff-muted);
      font-style: italic;
    }
    .edit-diff__marker {
      padding: 0 7px;
      border-right: 1px solid #41433980;
      background: #1e1f1c66;
      color: var(--edit-diff-muted);
      text-align: center;
      user-select: none;
    }
    .edit-diff__line--removed .edit-diff__marker {
      color: var(--edit-diff-removed);
    }
    .edit-diff__line--added .edit-diff__marker {
      color: var(--edit-diff-added);
    }
    .edit-diff__line code,
    .edit-diff__split-cell code {
      padding-right: 10px;
      color: inherit;
      font: inherit;
      white-space: pre;
    }
    .edit-diff__monaco-host {
      position: relative;
      min-width: 100%;
      overflow: hidden;
      background: var(--edit-diff-background);
    }
    .edit-diff__monaco-host[data-edit-diff-mode='split'] {
      min-width: 720px;
    }
    .edit-diff__monaco-fallback {
      height: 100%;
      overflow: auto;
    }
    .edit-diff__monaco-host.is-ready .edit-diff__monaco-fallback {
      visibility: hidden;
    }
    .edit-diff__monaco-host.is-search-fallback .edit-diff__monaco-fallback {
      visibility: visible;
    }
    .edit-diff__monaco-host.is-search-fallback .edit-diff__monaco-editor {
      visibility: hidden;
      pointer-events: none;
    }
    .edit-diff__monaco-editor {
      position: absolute;
      inset: 0;
    }
    .edit-diff:has(.edit-diff__monaco-host.is-ready:not(.is-search-fallback)) .edit-diff__split-header {
      display: none;
    }
    .edit-diff__split-rows {
      min-width: 720px;
    }
    .edit-diff__split-header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      min-width: 720px;
      border-bottom: 1px solid var(--edit-diff-border);
      background: var(--edit-diff-background-muted);
      color: #ccccc7;
    }
    .edit-diff__split-header span {
      padding: 3px 9px;
    }
    .edit-diff__split-header span + span {
      border-left: 1px solid var(--edit-diff-border);
    }
    .edit-diff__split-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
    .edit-diff__split-cell {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      min-width: 0;
      box-sizing: border-box;
    }
    .edit-diff__split-cell code {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .edit-diff__split-cell--after {
      border-left: 1px solid var(--edit-diff-border);
    }
    .edit-diff__split-cell.is-empty {
      min-height: 1lh;
      background: var(--edit-diff-background-deep);
    }
    .process-live {
      width: 100%;
      box-sizing: border-box;
      padding: 4px 2px;
      border: 0;
      background: transparent;
      font-size: 12px;
    }
    .process-live--tool,
    .process-summary__item--tool {
      padding-inline-start: calc(2px + var(--tool-nesting-indent, 0px));
    }
    .process-live__tool > summary {
      list-style-position: outside;
    }
    .progress-card-receipt {
      display: flex;
      width: fit-content;
      max-width: 100%;
      min-width: 0;
      align-items: center;
      gap: 7px;
      padding: 4px 7px;
      color: var(--justdo-chat-muted, #64748b);
      font-size: 12px;
      line-height: 1.4;
    }
    .progress-card-receipt__icon {
      display: inline-flex;
      width: 16px;
      height: 16px;
      flex: 0 0 16px;
      align-items: center;
      justify-content: center;
      color: color-mix(in srgb, var(--justdo-chat-muted, #64748b) 86%, transparent);
    }
    .progress-card-receipt__icon svg {
      width: 14px;
      height: 14px;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.35;
    }
    .timeline-content__body > :first-child {
      margin-top: 0;
    }
    .timeline-content__body > :last-child {
      margin-bottom: 0;
    }
    .timeline-content {
      width: 100%;
      min-width: 0;
      padding: 4px 2px 8px;
      font-size: 14px;
      line-height: 1.65;
    }
    .process-terminal {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      border-radius: 9px;
      padding: 9px 11px;
      color: #b91c1c;
      font-size: 13px;
    }
    .process-terminal--error {
      position: relative;
      width: var(--justdo-assistant-bubble-width, fit-content);
      max-width: 100%;
      box-sizing: border-box;
      padding: var(--justdo-assistant-bubble-padding, 10px 14px);
      /* Align the first error line with the center of the 32px avatar. */
      padding-block: calc(16px - 0.8em);
      padding-right: max(var(--justdo-assistant-bubble-copy-padding-right, 14px), 34px);
      line-height: 1.6;
      border-radius: var(--justdo-assistant-bubble-radius, 12px 12px 12px 4px);
      background: color-mix(
        in srgb,
        var(--justdo-terminal-error-background, rgba(254, 242, 242, 0.86))
          var(--justdo-assistant-bubble-background-strength, 100%),
        transparent
      );
    }
    .process-terminal--error > span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .process-terminal__text,
    chat-terminal-error {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    chat-terminal-error {
      display: block;
      flex: 1;
    }
    .process-terminal__error-text {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: var(--terminal-error-preview-lines);
      overflow: hidden;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      line-height: 1.6;
    }
    .process-terminal__error-text.is-expanded {
      display: block;
      -webkit-line-clamp: unset;
      overflow: visible;
    }
    .process-terminal__details-label {
      display: flex;
      align-items: center;
      gap: 3px;
      margin-top: 4px;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .process-terminal__details-label[hidden] {
      display: none;
    }
    .process-terminal__details-label:focus-visible {
      outline: 2px solid var(--justdo-chat-accent, #6366f1);
      outline-offset: 4px;
      border-radius: 3px;
    }
    .process-terminal__details-label svg {
      width: 12px;
      height: 12px;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.5;
    }
    .process-terminal__details-label[aria-expanded='true'] svg {
      transform: rotate(180deg);
    }
    .process-terminal--aborted {
      width: fit-content;
      max-width: 100%;
      align-items: center;
      box-sizing: border-box;
      gap: 6px;
      border-radius: 6px;
      padding: 4px 8px;
      background: rgba(254, 242, 242, 0.56);
      color: #b45b5b;
      font-size: 12px;
      line-height: 1.4;
    }
    .process-terminal--aborted > [aria-hidden='true'] {
      font-size: 11px;
      opacity: 0.78;
    }
    .process-terminal__footer {
      min-height: 0;
      margin-top: 2px;
    }
    .new-messages-indicator[hidden] {
      display: none;
    }

    .new-messages-indicator {
      position: sticky;
      z-index: 12;
      bottom: 14px;
      display: grid;
      width: 34px;
      height: 34px;
      place-items: center;
      /* A visibility change must not resize the native scrollbar mid-drag. */
      margin: -34px auto 0;
      border: 1px solid rgba(100, 116, 139, 0.2);
      border-radius: 999px;
      padding: 0;
      background: rgba(248, 250, 252, 0.92);
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.1);
      color: #64748b;
      cursor: pointer;
      transition:
        background 120ms ease,
        color 120ms ease,
        transform 120ms ease;
      backdrop-filter: blur(8px);
    }

    .waiting-status {
      margin-top: 2px;
    }

    .waiting-status__message {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-height: 24px;
      color: var(--justdo-chat-muted, #737373);
      font-size: 12px;
      line-height: 1.5;
    }

    .waiting-status--warning .waiting-status__message {
      color: var(--justdo-chat-warning, #946200);
    }

    .waiting-status__indicator {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: currentColor;
      opacity: 0.72;
      animation: waiting-status-pulse 1.5s ease-in-out infinite;
    }

    @keyframes waiting-status-pulse {
      0%,
      100% {
        opacity: 0.35;
        transform: scale(0.85);
      }
      50% {
        opacity: 0.9;
        transform: scale(1);
      }
    }
    .new-messages-indicator:hover,
    .new-messages-indicator:focus-visible {
      background: rgba(241, 245, 249, 0.98);
      color: #475569;
      outline: none;
      transform: translateY(-1px);
    }
    .new-messages-indicator svg {
      width: 17px;
      height: 17px;
      fill: none;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.8;
    }
    :host(.dark) .process-terminal {
      color: #fca5a5;
    }
    :host(.dark) .process-terminal--error {
      --justdo-terminal-error-background: rgba(127, 29, 29, 0.2);
    }
    :host(.dark) .process-terminal--aborted {
      background: rgba(127, 29, 29, 0.12);
      color: #e8a3a3;
    }
    :host(.dark) .waiting-status--warning .waiting-status__message {
      color: var(--justdo-chat-warning, #f6c453);
    }
    :host(.dark) .new-messages-indicator {
      border-color: rgba(148, 163, 184, 0.18);
      background: rgba(30, 41, 59, 0.88);
      color: #94a3b8;
    }
    :host(.dark) .new-messages-indicator:hover,
    :host(.dark) .new-messages-indicator:focus-visible {
      background: rgba(51, 65, 85, 0.94);
      color: #cbd5e1;
    }
    @keyframes process-pulse {
      50% {
        opacity: 0.35;
        transform: scale(0.82);
      }
    }
    @media (max-width: 760px) {
      .process-summary__items {
        margin-left: 8px;
      }
    }
  `,
  css`
    .code-block-wrapper[data-reader-ready] .code-block-header {
      position: relative;
      inset: auto;
      flex-wrap: nowrap;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      min-height: 36px;
      box-sizing: border-box;
    }
    .code-block-wrapper[data-reader-ready]:not(.mermaid-block) pre {
      padding-top: 12px;
    }
    .code-block-wrapper[data-reader-ready] .code-block-copy {
      position: static;
      opacity: 1;
      flex-shrink: 0;
    }
    .code-block-wrapper[data-reader-ready] .message-reader-actions {
      margin-inline-start: auto;
      flex-wrap: nowrap;
      gap: 3px;
      flex-shrink: 0;
    }
    .message-reader-actions button,
    .message-reader-dialog > button {
      border-color: var(--code-block-border, #d1d5db);
      background: var(--code-block-bg, #f6f7f9);
      color: var(--justdo-chat-muted, #64748b);
      font: inherit;
      border-radius: 6px;
    }
    .message-reader-actions button:hover {
      color: var(--justdo-chat-text, #111827);
    }
    .message-reader-actions button:focus-visible {
      outline: 2px solid #6366f1;
      outline-offset: 2px;
    }
    :host(.dark) .message-reader-actions button,
    :host(.dark) .message-reader-dialog > button {
      color: #cbd5e1;
    }
    :host(.dark) .message-reader-dialog {
      color: #e5e7eb;
      background: #20242c;
    }
    .message-reader-dialog .markdown-table-scroll {
      overflow: auto;
    }
    .message-reader-dialog .message-reader-actions {
      display: none;
    }
  `,
  unsafeCSS(codeBlockStyles),
  unsafeCSS(processMotionStyles),
  unsafeCSS(toolPreviewStyles),
  vscodeCodeStyles,
];
