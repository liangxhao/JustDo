import 'katex/dist/katex.min.css';
import '../shared/documentPreview.css';

import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowTurnDownLeftIcon,
  ArrowUturnLeftIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import Editor, { type BeforeMount, type EditorProps, type OnMount } from '@monaco-editor/react';
import { isLocalHtmlFilePath } from '@shared/browser/browserLinkOpening';
import {
  type BrowserFilePreview,
  getPreviewableFileExtension,
  isBrowserFilePreview,
  UNSUPPORTED_ENCODING_PREVIEW_KIND,
  type UnsupportedEncodingFilePreview,
} from '@shared/preview/filePreview';
import type { IPosition } from 'monaco-editor';
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import {
  deferFilePreviewGrantRevocation,
  getFilePreviewEditorLanguage,
  hasUnsavedFilePreviewChanges,
  isFilePreviewCleanAfterSave,
  isValidJsonDocument,
  runFilePreviewSingleFlight,
} from '@/features/cowork/components/preview/filePreviewEditor';
import PreviewMarkdown from '@/features/cowork/components/preview/PreviewMarkdown';
import { i18nService } from '@/services/i18n';
import Modal from '@/shared/components/ui/Modal';
import { observeEditorLayout } from '@/shared/dom/observeEditorLayout';
import { OwnerDocumentContext, useOwnerDocument, useOwnerWindow } from '@/shared/dom/ownerDocument';
import { retainFileEditorMonacoTheme } from '@/shared/editor/file-editor-monaco-theme';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

import { FilePreviewToolbarContext } from '../shared/FilePreviewToolbarContext';
import BrowserFilePreviewPanel from './BrowserFilePreviewPanel';
import FilePreviewEditorPane from './FilePreviewEditorPane';
import HtmlFilePreview from './HtmlFilePreview';
import type { ImageFilePreview } from './imageFilePreview';
import ImageFilePreviewPanel from './ImageFilePreviewPanel';
import { renderMarkdownFilePreview } from './markdownFilePreview';
import UnsupportedFilePreview from './UnsupportedFilePreview';

export interface TextFilePreview {
  kind?: 'text';
  content: string;
  editToken: string;
  filePath: string;
  version: string;
  resourcePreviewId?: string;
}

export type FilePreview = (TextFilePreview | ImageFilePreview | BrowserFilePreview | UnsupportedEncodingFilePreview | {
  kind: 'unsupported'; filePath: string;
}) & { resourcePreviewId?: string };

export interface FilePreviewDrawerHandle {
  requestTransition: (confirmationDocument?: Document) => Promise<boolean>;
}

interface FilePreviewDrawerProps {
  preview: FilePreview;
  onClose: () => void;
  isObscured?: boolean;
  embedded?: boolean;
}

type TextPreviewProps = Omit<FilePreviewDrawerProps, 'preview'> & {
  preview: (TextFilePreview | UnsupportedEncodingFilePreview) & { resourcePreviewId?: string };
};

type PreviewMode = 'preview' | 'edit';
type ConfirmationKind = 'unsaved' | 'invalid-json' | 'reload';
type ConfirmationChoice = 'save' | 'discard' | 'cancel' | 'overwrite' | 'reload';

interface ConfirmationRequest {
  kind: ConfirmationKind;
  resolve: (choice: ConfirmationChoice) => void;
}

const DRAWER_DEFAULT_WIDTH = 820;
const DRAWER_MIN_WIDTH = 420;
const DRAWER_WINDOW_MARGIN = 24;
const FILE_PREVIEW_DARK_THEME = 'justdo-monokai';
const FILE_PREVIEW_LIGHT_THEME = 'justdo-monokai-light';
const FILE_PREVIEW_UNICODE_HIGHLIGHT = {
  allowedLocales: { 'zh-hans': true, 'zh-hant': true },
  invisibleCharacters: true,
} as const;

const configureFilePreviewThemes: BeforeMount = monaco => {
  monaco.editor.defineTheme(FILE_PREVIEW_DARK_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'E6EDF3' },
      { token: 'comment', foreground: '8B949E' },
      { token: 'keyword', foreground: 'FF7B72' },
      { token: 'string', foreground: 'A5D6FF' },
      { token: 'number', foreground: '79C0FF' },
      { token: 'type', foreground: 'D2A8FF' },
      { token: 'type.identifier', foreground: 'D2A8FF' },
      { token: 'class', foreground: 'D2A8FF' },
      { token: 'function', foreground: 'D2A8FF' },
      { token: 'variable', foreground: 'FFA657' },
      { token: 'constant', foreground: '79C0FF' },
      { token: 'delimiter', foreground: 'E6EDF3' },
      { token: 'operator', foreground: 'FF7B72' },
      { token: 'tag', foreground: '7EE787' },
      { token: 'attribute.name', foreground: '79C0FF' },
    ],
    colors: {
      'editor.background': '#0D1117',
      'editor.foreground': '#E6EDF3',
      'editorGutter.background': '#0D1117',
      'editorLineNumber.foreground': '#6E7681',
      'editorLineNumber.activeForeground': '#E6EDF3',
      'editor.selectionBackground': '#264F78',
      'editor.inactiveSelectionBackground': '#264F7866',
      'editor.lineHighlightBackground': '#161B22',
      'editor.lineHighlightBorder': '#00000000',
      'editorCursor.foreground': '#58A6FF',
      'editorIndentGuide.background1': '#21262D',
      'editorIndentGuide.activeBackground1': '#30363D',
      'editorBracketHighlight.foreground1': '#79C0FF',
      'editorBracketHighlight.foreground2': '#D2A8FF',
      'editorBracketHighlight.foreground3': '#FFA657',
      'scrollbarSlider.background': '#FFFFFF18',
      'scrollbarSlider.hoverBackground': '#FFFFFF2A',
      'scrollbarSlider.activeBackground': '#FFFFFF38',
    },
  });
  monaco.editor.defineTheme(FILE_PREVIEW_LIGHT_THEME, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: '1F2328' },
      { token: 'comment', foreground: '6E7781' },
      { token: 'keyword', foreground: 'CF222E' },
      { token: 'string', foreground: '0A3069' },
      { token: 'number', foreground: '0550AE' },
      { token: 'type', foreground: '8250DF' },
      { token: 'type.identifier', foreground: '8250DF' },
      { token: 'class', foreground: '8250DF' },
      { token: 'function', foreground: '8250DF' },
      { token: 'variable', foreground: '953800' },
      { token: 'constant', foreground: '0550AE' },
      { token: 'delimiter', foreground: '1F2328' },
      { token: 'operator', foreground: 'CF222E' },
      { token: 'tag', foreground: '116329' },
      { token: 'attribute.name', foreground: '0550AE' },
    ],
    colors: {
      'editor.background': '#FFFFFF',
      'editor.foreground': '#1F2328',
      'editorGutter.background': '#FFFFFF',
      'editorLineNumber.foreground': '#8C959F',
      'editorLineNumber.activeForeground': '#1F2328',
      'editor.selectionBackground': '#B6D7FF',
      'editor.inactiveSelectionBackground': '#DDF4FF',
      'editor.lineHighlightBackground': '#F6F8FA',
      'editor.lineHighlightBorder': '#00000000',
      'editorCursor.foreground': '#0969DA',
      'editorIndentGuide.background1': '#D8DEE4',
      'editorIndentGuide.activeBackground1': '#AFB8C1',
      'editorBracketHighlight.foreground1': '#0550AE',
      'editorBracketHighlight.foreground2': '#8250DF',
      'editorBracketHighlight.foreground3': '#953800',
      'scrollbarSlider.background': '#11182716',
      'scrollbarSlider.hoverBackground': '#11182728',
      'scrollbarSlider.activeBackground': '#11182738',
    },
  });
};

const clampDrawerWidth = (width: number, viewportWidth = window.innerWidth): number => {
  const viewportMax = Math.max(DRAWER_MIN_WIDTH, viewportWidth - DRAWER_WINDOW_MARGIN);
  return Math.min(Math.max(width, DRAWER_MIN_WIDTH), viewportMax);
};

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

function FilePreviewConfirmationDialog({ kind, fileName, onChoice }: {
  kind: ConfirmationKind;
  fileName?: string;
  onChoice: (choice: ConfirmationChoice) => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useDialogFocusTrap(dialogRef, cancelRef, kind);

  const copy = {
    unsaved: {
      title: i18nService.t('coworkFilePreviewUnsavedTitle'),
      description: i18nService.t('coworkFilePreviewUnsavedDescription'),
    },
    'invalid-json': {
      title: i18nService.t('coworkFilePreviewInvalidJsonTitle'),
      description: i18nService.t('coworkFilePreviewInvalidJsonDescription'),
    },
    reload: {
      title: i18nService.t('coworkFilePreviewReloadTitle'),
      description: i18nService.t('coworkFilePreviewReloadDescription'),
    },
  }[kind];
  const cancel = () => onChoice('cancel');

  return (
    <Modal
      onClose={cancel}
      overlayClassName="file-preview-modal-overlay fixed inset-0 z-[110] flex items-center justify-center p-5"
      className="file-preview-modal w-full max-w-md"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }}
      >
        <div className="file-preview-modal-heading">
          <div className="file-preview-modal-icon">
            <ExclamationTriangleIcon />
          </div>
          <div>
            <h3 id={titleId}>{copy.title}</h3>
            {fileName !== undefined && <p className="break-all">{fileName}</p>}
            <p>{copy.description}</p>
          </div>
        </div>
        <div className="file-preview-modal-actions">
          <button ref={cancelRef} type="button" onClick={cancel} className="is-secondary">
            {i18nService.t('cancel')}
          </button>
          {kind === 'unsaved' && (
            <>
              <button type="button" onClick={() => onChoice('discard')} className="is-destructive">
                {i18nService.t('coworkFilePreviewDiscard')}
              </button>
              <button type="button" onClick={() => onChoice('save')} className="is-primary">
                {i18nService.t('save')}
              </button>
            </>
          )}
          {kind === 'invalid-json' && (
            <button type="button" onClick={() => onChoice('overwrite')} className="is-primary">
              {i18nService.t('coworkFilePreviewSaveAnyway')}
            </button>
          )}
          {kind === 'reload' && (
            <button type="button" onClick={() => onChoice('reload')} className="is-destructive">
              {i18nService.t('coworkFilePreviewReload')}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

const TextPreviewDrawer = forwardRef<FilePreviewDrawerHandle, TextPreviewProps>(
  ({ preview, onClose, isObscured = false, embedded = false }, ref) => {
    const ownerDocument = useOwnerDocument();
    const ownerWindow = useOwnerWindow();
    const sharedToolbarTarget = useContext(FilePreviewToolbarContext);
    const toolbarTarget = embedded ? sharedToolbarTarget : null;
    const extension = getPreviewableFileExtension(preview.filePath) ?? '.txt';
    const archived = Boolean(preview.resourcePreviewId);
    const unsupportedEncoding = preview.kind === UNSUPPORTED_ENCODING_PREVIEW_KIND;
    const { content: initialContent = '', editToken: initialEditToken = '', version: initialVersion = '' } =
      unsupportedEncoding ? {} : preview;
    const readOnly = archived || unsupportedEncoding;
    const isMarkdown = !archived && (extension === '.md' || extension === '.markdown');
    const isHtml = !archived && isLocalHtmlFilePath(preview.filePath);
    const hasRenderedPreview = isMarkdown || isHtml;
    const [drawerWidth, setDrawerWidth] = useState(() => clampDrawerWidth(DRAWER_DEFAULT_WIDTH));
    const [mode, setMode] = useState<PreviewMode>(() => (hasRenderedPreview || readOnly ? 'preview' : 'edit'));
    const [savedContent, setSavedContent] = useState(initialContent);
    const [draft, setDraft] = useState(initialContent);
    const [isAuthorizing, setIsAuthorizing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isShowingInFolder, setIsShowingInFolder] = useState(false);
    const [sourceEditor, setSourceEditor] = useState<Parameters<OnMount>[0] | null>(null);
    const [cursorPosition, setCursorPosition] = useState<IPosition | null>(null);
    const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
    const [isDark, setIsDark] = useState(() =>
      ownerDocument.documentElement.classList.contains('dark'),
    );
    const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);
    const [transitionDocument, setTransitionDocument] = useState<Document>();
    const drawerRef = useRef<HTMLElement>(null);
    const mountedRef = useRef(true);
    const cancelDeferredRevokeRef = useRef<(() => void) | null>(null);
    const confirmationRef = useRef<ConfirmationRequest | null>(null);
    const authorizationPromiseRef = useRef<Promise<boolean> | null>(null);
    const draftRef = useRef(initialContent);
    const editTokenRef = useRef(initialEditToken);
    const isEditAuthorizedRef = useRef(false);
    const savedContentRef = useRef(initialContent);
    const versionRef = useRef(initialVersion);
    const savePromiseRef = useRef<Promise<boolean> | null>(null);
    const transitionPromiseRef = useRef<Promise<boolean> | null>(null);
    const saveActionRef = useRef<() => void>(() => undefined);
    const fileName = preview.filePath.split(/[\\/]/).pop() || preview.filePath;
    const isJson = extension === '.json';
    const isPreformatted = !isMarkdown;
    const usesMonacoEditor = mode === 'edit' || (!isHtml && isPreformatted);
    const isDirty = hasUnsavedFilePreviewChanges(draft, savedContent);
    const editorLanguage = getFilePreviewEditorLanguage(extension);
    const wordWrap = wordWrapOverride ?? (editorLanguage === 'plaintext' || editorLanguage === 'markdown');
    const sourceEditorOptions = useMemo<EditorProps['options']>(() => ({
      automaticLayout: false,
      bracketPairColorization: { enabled: true },
      cursorBlinking: 'smooth',
      fontFamily: "'SFMono-Regular', 'Cascadia Code', 'Fira Code', Consolas, monospace",
      fontLigatures: true,
      fontSize: 14,
      guides: { bracketPairs: true, indentation: true },
      lineHeight: 22,
      minimap: { enabled: false },
      padding: { top: 18, bottom: 24 },
      renderLineHighlight: 'all',
      roundedSelection: true,
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      unicodeHighlight: FILE_PREVIEW_UNICODE_HIGHLIGHT,
      wordWrap: wordWrap ? 'on' : 'off',
    }), [wordWrap]);
    const fileTypeLabel = extension.slice(1).toUpperCase();
    const content = useMemo(() => {
      if (readOnly || !isJson) return draft;
      try {
        return JSON.stringify(JSON.parse(draft), null, 2);
      } catch {
        return draft;
      }
    }, [draft, isJson, readOnly]);
    const markdownHtml = useMemo(
      () => isMarkdown ? renderMarkdownFilePreview(content, preview.filePath) : '',
      [content, isMarkdown, preview.filePath],
    );

    // Reserve the shared palette before Monaco mounts, including hidden file tabs.
    useLayoutEffect(() => {
      if (usesMonacoEditor) return retainFileEditorMonacoTheme();
    }, [usesMonacoEditor]);

    useEffect(() => {
      const previousEditToken = editTokenRef.current;
      setSavedContent(initialContent);
      setDraft(initialContent);
      draftRef.current = initialContent;
      editTokenRef.current = initialEditToken;
      isEditAuthorizedRef.current = false;
      savedContentRef.current = initialContent;
      versionRef.current = initialVersion;
      setMode(hasRenderedPreview || readOnly ? 'preview' : 'edit');
      if (previousEditToken && previousEditToken !== initialEditToken) {
        void window.electron.shell
          .revokePreviewFileEdit(previousEditToken)
          .catch((): undefined => undefined);
      }
    }, [hasRenderedPreview, initialContent, initialEditToken, initialVersion, preview.filePath, readOnly]);

    useEffect(() => {
      if (!drawerRef.current) return;
      (drawerRef.current as HTMLElement & { inert: boolean }).inert = isObscured;
    }, [isObscured]);

    useEffect(() => {
      cancelDeferredRevokeRef.current?.();
      cancelDeferredRevokeRef.current = null;
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        confirmationRef.current?.resolve('cancel');
        confirmationRef.current = null;
        const editToken = editTokenRef.current;
        if (!editToken) return;
        cancelDeferredRevokeRef.current = deferFilePreviewGrantRevocation(
          editToken,
          token => {
            void window.electron.shell
              .revokePreviewFileEdit(token)
              .catch((): undefined => undefined);
          },
          callback => {
            window.setTimeout(callback, 0);
          },
        );
      };
    }, []);

    useEffect(() => {
      const observer = new MutationObserver(() => {
        setIsDark(ownerDocument.documentElement.classList.contains('dark'));
      });
      observer.observe(ownerDocument.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
      return () => observer.disconnect();
    }, [ownerDocument]);

    const askForConfirmation = useCallback(
      (kind: ConfirmationKind): Promise<ConfirmationChoice> => {
        if (!mountedRef.current || confirmationRef.current) return Promise.resolve('cancel');
        return new Promise(resolve => {
          const request = { kind, resolve };
          confirmationRef.current = request;
          setConfirmation(request);
        });
      },
      [],
    );

    const settleConfirmation = useCallback((choice: ConfirmationChoice) => {
      confirmationRef.current?.resolve(choice);
      confirmationRef.current = null;
      setConfirmation(null);
    }, []);

    const showInFolder = useCallback(async (): Promise<void> => {
      try {
        setIsShowingInFolder(true);
        const result = await window.electron.shell.showItemInFolder(preview.filePath);
        if (!result.success) {
          showToast(result.error || i18nService.t('coworkFilePreviewShowInFolderFailed'));
        }
      } catch {
        showToast(i18nService.t('coworkFilePreviewShowInFolderFailed'));
      } finally {
        if (mountedRef.current) setIsShowingInFolder(false);
      }
    }, [preview.filePath]);

    const reloadFromDisk = useCallback(async (confirmedDraft?: string): Promise<boolean> => {
      const previousEditToken = editTokenRef.current;
      const draftToReload = draftRef.current;
      const reloadIsCurrent = () =>
        mountedRef.current && editTokenRef.current === previousEditToken &&
        draftRef.current === draftToReload;

      if (draftToReload !== savedContentRef.current && draftToReload !== confirmedDraft) {
        if (drawerRef.current?.getAttribute('aria-hidden') === 'true') return false;
        if ((await askForConfirmation('reload')) !== 'reload') return false;
      }
      if (!reloadIsCurrent()) return false;

      try {
        const result = await window.electron.shell.readPreviewFile(preview.filePath);
        if (!reloadIsCurrent()) {
          if (result.success && 'editToken' in result) {
            void window.electron.shell.revokePreviewFileEdit(result.editToken).catch(() => undefined);
          }
          if (mountedRef.current && editTokenRef.current === previousEditToken) {
            showToast(i18nService.t('coworkFilePreviewReloadDraftKept'));
          }
          return false;
        }
        if (result.success && result.kind === UNSUPPORTED_ENCODING_PREVIEW_KIND) {
          showToast(i18nService.t('coworkFilePreviewEncodingChanged'));
          return false;
        }
        if (!result.success || isBrowserFilePreview(result)) {
          showToast(
            !result.success && result.tooLarge
              ? i18nService.t('coworkFilePreviewTooLarge')
              : (!result.success && result.error) || i18nService.t('coworkFilePreviewReloadFailed'),
          );
          return false;
        }
        setSavedContent(result.content);
        setDraft(result.content);
        draftRef.current = result.content;
        editTokenRef.current = result.editToken;
        isEditAuthorizedRef.current = false;
        savedContentRef.current = result.content;
        versionRef.current = result.version;
        void window.electron.shell
          .revokePreviewFileEdit(previousEditToken)
          .catch((): undefined => undefined);
        showToast(i18nService.t('coworkFilePreviewReloaded'));
        return true;
      } catch {
        if (reloadIsCurrent()) showToast(i18nService.t('coworkFilePreviewReloadFailed'));
        return false;
      }
    }, [askForConfirmation, preview.filePath]);

    const requestEditAuthorization = useCallback((): Promise<boolean> => {
      if (readOnly) return Promise.resolve(false);
      if (isEditAuthorizedRef.current) return Promise.resolve(true);
      return runFilePreviewSingleFlight(authorizationPromiseRef, async () => {
        const editToken = editTokenRef.current;
        try {
          setIsAuthorizing(true);
          const result = await window.electron.shell.authorizePreviewFileEdit({
            editToken,
            expectedVersion: versionRef.current,
          });
          if (!mountedRef.current || editTokenRef.current !== editToken) return false;
          if (result.success) {
            isEditAuthorizedRef.current = true;
            return true;
          }
          if (result.unsupportedEncoding) showToast(i18nService.t('coworkFilePreviewEncodingChanged'));
          else if (result.reload) await reloadFromDisk();
          else if (result.error) {
            showToast(
              result.tooLarge
                ? i18nService.t('coworkFilePreviewTooLarge')
                : i18nService.t('coworkFilePreviewAuthorizationFailed'),
            );
          }
          return false;
        } catch {
          showToast(i18nService.t('coworkFilePreviewAuthorizationFailed'));
          return false;
        } finally {
          if (mountedRef.current) setIsAuthorizing(false);
        }
      });
    }, [reloadFromDisk, readOnly]);

    useEffect(() => {
      if (!hasRenderedPreview && !readOnly) void requestEditAuthorization();
    }, [hasRenderedPreview, initialEditToken, readOnly, requestEditAuthorization]);

    const performSaveDraft = useCallback(async (): Promise<boolean> => {
      if (!(await requestEditAuthorization())) return false;
      const contentToSave = draftRef.current;
      if (isJson && !isValidJsonDocument(contentToSave)) {
        const invalidChoice = await askForConfirmation('invalid-json');
        if (invalidChoice !== 'overwrite') return false;
      }

      try {
        setIsSaving(true);
        const editToken = editTokenRef.current;
        const result = await window.electron.shell.writePreviewFile({
          content: contentToSave,
          editToken,
          expectedVersion: versionRef.current,
        });
        if (!mountedRef.current || editTokenRef.current !== editToken) return false;

        if (result.success) {
          savedContentRef.current = contentToSave;
          setSavedContent(contentToSave);
          versionRef.current = result.version;
          showToast(i18nService.t('coworkFilePreviewSaved'));
          return draftRef.current === contentToSave;
        }
        if (result.reload) return reloadFromDisk(contentToSave);
        if (result.unsupportedEncoding) {
          showToast(i18nService.t('coworkFilePreviewEncodingChanged'));
          return false;
        }
        if (result.unauthorized) {
          isEditAuthorizedRef.current = false;
          showToast(i18nService.t('coworkFilePreviewAuthorizationFailed'));
          return false;
        }
        if (result.conflict) return false;
        showToast(
          result.tooLarge
            ? i18nService.t('coworkFilePreviewTooLarge')
            : result.error || i18nService.t('coworkFilePreviewSaveFailed'),
        );
        return false;
      } catch {
        showToast(i18nService.t('coworkFilePreviewSaveFailed'));
        return false;
      } finally {
        if (mountedRef.current) setIsSaving(false);
      }
    }, [askForConfirmation, isJson, reloadFromDisk, requestEditAuthorization]);

    const saveDraft = useCallback((): Promise<boolean> => {
      return runFilePreviewSingleFlight(savePromiseRef, performSaveDraft);
    }, [performSaveDraft]);

    const discardDraft = useCallback(() => {
      draftRef.current = savedContentRef.current;
      setDraft(savedContentRef.current);
    }, []);

    const handleSourceChange = useCallback((value: string | undefined) => {
      const nextDraft = value ?? '';
      draftRef.current = nextDraft;
      setDraft(nextDraft);
    }, []);

    saveActionRef.current = () => {
      void saveDraft();
    };

    const requestTransition = useCallback((confirmationDocument?: Document): Promise<boolean> => {
      if (confirmationDocument) setTransitionDocument(confirmationDocument);
      const transition = runFilePreviewSingleFlight(transitionPromiseRef, async () => {
        if (
          await isFilePreviewCleanAfterSave(
            savePromiseRef.current,
            () => draftRef.current,
            () => savedContentRef.current,
          )
        ) {
          return true;
        }
        const choice = await askForConfirmation('unsaved');
        if (choice === 'discard') return true;
        if (choice !== 'save') return false;
        await saveDraft();
        return isFilePreviewCleanAfterSave(
          null,
          () => draftRef.current,
          () => savedContentRef.current,
        );
      });
      if (!confirmationDocument) return transition;
      return transition.finally(() => {
        if (mountedRef.current) setTransitionDocument(undefined);
      });
    }, [askForConfirmation, saveDraft]);

    useImperativeHandle(ref, () => ({ requestTransition }), [requestTransition]);

    const applyEditorLanguage: OnMount = useCallback(
      (editor, monaco) => {
        observeEditorLayout(editor);
        const model = editor.getModel();
        if (model && model.getLanguageId() !== editorLanguage) {
          monaco.editor.setModelLanguage(model, editorLanguage);
        }
      },
      [editorLanguage],
    );

    const handleEditorMount: OnMount = useCallback(
      (editor, monaco) => {
        applyEditorLanguage(editor, monaco);
        setSourceEditor(editor);
        setCursorPosition(editor.getPosition());
        editor.onDidChangeCursorPosition(({ position }) => setCursorPosition(position));
        editor.onDidDispose(() => setSourceEditor(current => current === editor ? null : current));
        editor.addAction({
          id: 'file-preview.save',
          label: i18nService.t('save'),
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
          run: () => saveActionRef.current(),
        });
        editor.focus();
      },
      [applyEditorLanguage],
    );

    const runEditorAction = (action: string) => {
      sourceEditor?.focus();
      void sourceEditor?.getAction(action)?.run();
    };
    const cursorLabel = sourceEditor && cursorPosition && i18nService.t('coworkFilePreviewCursorPosition')
      .replace('{line}', String(cursorPosition.lineNumber))
      .replace('{column}', String(cursorPosition.column));

    useEffect(() => {
      const handleResize = () => setDrawerWidth(width => clampDrawerWidth(width));
      ownerWindow.addEventListener('resize', handleResize);
      return () => ownerWindow.removeEventListener('resize', handleResize);
    }, [ownerWindow]);

    const handleResizeStart = useCallback(
      (event: React.MouseEvent<HTMLDivElement>) => {
        const right = drawerRef.current?.getBoundingClientRect().right ?? ownerWindow.innerWidth;
        event.preventDefault();

        const handleMouseMove = (moveEvent: MouseEvent) => {
          setDrawerWidth(clampDrawerWidth(right - moveEvent.clientX));
        };
        const handleMouseUp = () => {
          ownerDocument.body.style.cursor = '';
          ownerDocument.body.style.userSelect = '';
          ownerWindow.removeEventListener('mousemove', handleMouseMove);
          ownerWindow.removeEventListener('mouseup', handleMouseUp);
        };

        ownerDocument.body.style.cursor = 'col-resize';
        ownerDocument.body.style.userSelect = 'none';
        ownerWindow.addEventListener('mousemove', handleMouseMove);
        ownerWindow.addEventListener('mouseup', handleMouseUp);
      },
      [ownerDocument, ownerWindow],
    );

    const confirmationDialog = confirmation && (
      <FilePreviewConfirmationDialog
        kind={confirmation.kind}
        fileName={transitionDocument ? fileName : undefined}
        onChoice={settleConfirmation}
      />
    );

    const fileActions = (
      <>
        <div className="file-preview-primary-actions">
          {hasRenderedPreview && !readOnly && (
            <div className="file-preview-mode-switch" role="group">
              <button
                type="button"
                onClick={() => {
                  // Native file rendering reads the saved document, so make saving explicit.
                  if (isHtml && isDirty) {
                    void saveDraft().then(saved => {
                      if (saved && mountedRef.current) setMode('preview');
                    });
                  } else setMode('preview');
                }}
                disabled={isSaving}
                className={mode === 'preview' ? 'is-active' : ''}
                aria-label={i18nService.t(
                  isHtml && isDirty
                    ? 'coworkFilePreviewSaveAndPreview'
                    : 'coworkFilePreviewModePreview',
                )}
                aria-pressed={mode === 'preview'}
                title={i18nService.t(
                  isHtml && isDirty
                    ? 'coworkFilePreviewSaveAndPreview'
                    : 'coworkFilePreviewModePreview',
                )}
              >
                <EyeIcon />
              </button>
              <button
                type="button"
                onClick={() => {
                  void requestEditAuthorization().then(authorized => {
                    if (authorized && mountedRef.current) setMode('edit');
                  });
                }}
                disabled={isAuthorizing}
                className={mode === 'edit' ? 'is-active' : ''}
                aria-label={i18nService.t('coworkFilePreviewModeEdit')}
                aria-pressed={mode === 'edit'}
                title={i18nService.t('coworkFilePreviewModeEdit')}
              >
                {isAuthorizing ? <ArrowPathIcon className="animate-spin" /> : <PencilSquareIcon />}
              </button>
            </div>
          )}

          {mode === 'edit' && (
            <button
              type="button"
              className="file-preview-icon-button"
              disabled={!sourceEditor}
              aria-label={i18nService.t('coworkFilePreviewFind')}
              title={i18nService.t('coworkFilePreviewFindShortcut')}
              onClick={() => runEditorAction('actions.find')}
            >
              <MagnifyingGlassIcon />
            </button>
          )}

          {isDirty && (
            <>
              <button
                type="button"
                onClick={discardDraft}
                disabled={isSaving}
                className="file-preview-icon-button"
                aria-label={i18nService.t('coworkFilePreviewRevert')}
                title={i18nService.t('coworkFilePreviewRevert')}
              >
                <ArrowUturnLeftIcon />
              </button>
              <button
                type="button"
                onClick={() => void saveDraft()}
                disabled={isSaving}
                className="file-preview-icon-button file-preview-save-icon-button"
                aria-label={i18nService.t('coworkFilePreviewSaveShortcut')}
                title={i18nService.t('coworkFilePreviewSaveShortcut')}
              >
                {isSaving ? <ArrowPathIcon className="animate-spin" /> : <ArrowDownTrayIcon />}
              </button>
            </>
          )}
        </div>
        <div className="file-preview-title-actions">
          {!archived && <button
            type="button"
            onClick={() => void showInFolder()}
            disabled={isShowingInFolder}
            className="file-preview-icon-button"
            aria-label={i18nService.t('coworkFilePreviewShowInFolder')}
            title={i18nService.t('coworkFilePreviewShowInFolder')}
          >
            {isShowingInFolder ? <ArrowPathIcon className="animate-spin" /> : <FolderOpenIcon />}
          </button>}
          {!toolbarTarget && (
            <button
              type="button"
              onClick={() => {
                void requestTransition().then(canClose => {
                  if (canClose) onClose();
                });
              }}
              disabled={isSaving}
              className="file-preview-icon-button"
              aria-label={i18nService.t('close')}
              title={i18nService.t('close')}
            >
              <XMarkIcon />
            </button>
          )}
        </div>
      </>
    );

    return (
      <>
        {toolbarTarget &&
          !isObscured &&
          createPortal(
            <div className="file-preview-toolbar-actions">
              {isDirty && (
                <span
                  className="file-preview-title-dirty"
                  title={i18nService.t('coworkFilePreviewUnsaved')}
                >
                  <span aria-hidden="true" />
                  {i18nService.t('coworkFilePreviewUnsavedShort')}
                </span>
              )}
              {fileActions}
            </div>,
            toolbarTarget,
          )}
        <aside
          ref={drawerRef}
          className={`file-preview-shell flex max-w-full flex-col overflow-hidden ${
            embedded
              ? 'is-embedded absolute inset-0 min-h-0 min-w-0'
              : 'absolute bottom-3 right-3 top-3 z-[70]'
          } ${isObscured ? 'is-obscured' : ''}`}
          style={embedded ? undefined : { width: drawerWidth }}
          aria-hidden={isObscured || undefined}
        >
          {!embedded && (
            <div
              className="file-preview-resize-handle"
              onMouseDown={handleResizeStart}
              role="separator"
              aria-orientation="vertical"
              aria-label={i18nService.t('coworkFilePreviewResize')}
              title={i18nService.t('coworkFilePreviewResize')}
            >
              <span />
            </div>
          )}

          {!toolbarTarget && (
            <header className="file-preview-header">
              <div className="file-preview-titlebar">
                <div className="file-preview-file-icon" aria-hidden="true">
                  <DocumentTextIcon />
                </div>
                <div className="file-preview-title-copy">
                  <div className="file-preview-title-line">
                    <h2 title={fileName}>{fileName}</h2>
                    <span className="file-preview-type-badge">{fileTypeLabel}</span>
                    {isDirty && (
                      <span
                        className="file-preview-title-dirty"
                        title={i18nService.t('coworkFilePreviewUnsaved')}
                      >
                        <span aria-hidden="true" />
                        {i18nService.t('coworkFilePreviewUnsavedShort')}
                      </span>
                    )}
                  </div>
                  {!embedded && <p title={preview.filePath}>{preview.filePath}</p>}
                </div>
                {fileActions}
              </div>
            </header>
          )}

          {unsupportedEncoding && (
            <p role="status" className="shrink-0 px-3 py-2 text-xs text-secondary">
              {i18nService.t('coworkFilePreviewHtmlEncodingUnsupported')}
            </p>
          )}
          <div className={`file-preview-workspace ${mode === 'edit' ? 'is-editing' : ''}`}>
            {mode === 'edit' ? (
              <div className="file-preview-editor-stage">
                <div className="file-preview-editor-frame">
                  <div className="file-preview-editor-meta">
                    <span>{fileTypeLabel}</span>
                    <div className="file-preview-editor-tools">
                      <span>{i18nService.t('coworkFilePreviewSaveShortcut')}</span>
                      {cursorLabel && (
                        <button
                          type="button"
                          title={i18nService.t('coworkFilePreviewGoToLine')}
                          aria-label={`${i18nService.t('coworkFilePreviewGoToLine')} · ${cursorLabel}`}
                          onClick={() => runEditorAction('editor.action.gotoLine')}
                        >
                          {cursorLabel}
                        </button>
                      )}
                      <button
                        type="button"
                        title={i18nService.t('coworkFilePreviewWordWrap')}
                        aria-label={i18nService.t('coworkFilePreviewWordWrap')}
                        aria-pressed={wordWrap}
                        onClick={() => setWordWrapOverride(!wordWrap)}
                      >
                        <ArrowTurnDownLeftIcon />
                      </button>
                    </div>
                  </div>
                  <FilePreviewEditorPane
                    height="100%"
                    path={preview.filePath}
                    language={editorLanguage}
                    theme={isDark ? FILE_PREVIEW_DARK_THEME : FILE_PREVIEW_LIGHT_THEME}
                    beforeMount={configureFilePreviewThemes}
                    value={draft}
                    onChange={handleSourceChange}
                    onMount={handleEditorMount}
                    loading={
                      <div className="file-preview-editor-loading">
                        <ArrowPathIcon className="animate-spin" />
                        {i18nService.t('loading')}
                      </div>
                    }
                    options={sourceEditorOptions}
                  />
                </div>
              </div>
            ) : isHtml ? (
              <HtmlFilePreview filePath={preview.filePath} isVisible={!isObscured} />
            ) : (
              <div
                className={`file-preview-preview-scroll ${isPreformatted ? 'is-preformatted' : ''}`}
              >
                <div className={`file-preview-document ${isPreformatted ? 'is-preformatted' : ''}`}>
                  {isPreformatted ? (
                    <div className="file-preview-readonly-editor">
                      <Editor
                        height="100%"
                        path={preview.filePath}
                        language={editorLanguage}
                        theme={isDark ? FILE_PREVIEW_DARK_THEME : FILE_PREVIEW_LIGHT_THEME}
                        beforeMount={configureFilePreviewThemes}
                        value={content}
                        onMount={applyEditorLanguage}
                        loading={
                          <div className="file-preview-editor-loading">
                            <ArrowPathIcon className="animate-spin" />
                            {i18nService.t('loading')}
                          </div>
                        }
                        options={{
                          automaticLayout: false,
                          bracketPairColorization: { enabled: true },
                          domReadOnly: true,
                          fontFamily:
                            "'SFMono-Regular', 'Cascadia Code', 'Fira Code', Consolas, monospace",
                          fontLigatures: true,
                          fontSize: 14,
                          guides: { bracketPairs: true, indentation: true },
                          lineHeight: 22,
                          minimap: { enabled: false },
                          padding: { top: 30, bottom: 48 },
                          readOnly: true,
                          renderLineHighlight: 'none',
                          scrollBeyondLastLine: false,
                          scrollbar: {
                            horizontal: 'visible',
                            horizontalScrollbarSize: 12,
                            vertical: 'visible',
                            verticalScrollbarSize: 12,
                          },
                          smoothScrolling: true,
                          unicodeHighlight: FILE_PREVIEW_UNICODE_HIGHLIGHT,
                          wordWrap: 'off',
                        }}
                      />
                    </div>
                  ) : (
                    <PreviewMarkdown html={markdownHtml} mermaidIdPrefix="file-preview-mermaid" />
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>

        {transitionDocument && confirmationDialog
          ? createPortal(
              <OwnerDocumentContext.Provider value={transitionDocument}>
                {confirmationDialog}
              </OwnerDocumentContext.Provider>,
              transitionDocument.body,
            )
          : confirmationDialog}
      </>
    );
  },
);

TextPreviewDrawer.displayName = 'TextPreviewDrawer';

const FilePreviewDrawer = forwardRef<FilePreviewDrawerHandle, FilePreviewDrawerProps>(
  (props, ref) =>
    props.preview.kind === 'image' ? (
      <ImageFilePreviewPanel
        preview={props.preview}
        onClose={props.onClose}
        isObscured={props.isObscured}
        embedded={props.embedded}
      />
    ) : props.preview.kind === 'unsupported' || (
      props.preview.kind === UNSUPPORTED_ENCODING_PREVIEW_KIND && !isLocalHtmlFilePath(props.preview.filePath)
    ) ? (
      <UnsupportedFilePreview
        filePath={props.preview.filePath}
        onClose={props.onClose}
        isObscured={props.isObscured}
        readOnly={props.preview.kind === 'unsupported'}
        unsupportedEncoding={props.preview.kind === UNSUPPORTED_ENCODING_PREVIEW_KIND}
      />
    ) : isBrowserFilePreview(props.preview) ? (
      <BrowserFilePreviewPanel
        preview={props.preview}
        onClose={props.onClose}
        isObscured={props.isObscured}
        embedded={props.embedded}
        readOnly={Boolean(props.preview.resourcePreviewId)}
      />
    ) : (
      <TextPreviewDrawer {...props} preview={props.preview} ref={ref} />
    ),
);

FilePreviewDrawer.displayName = 'FilePreviewDrawer';

export default FilePreviewDrawer;
