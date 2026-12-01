import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import { OwnerDocumentContext, useOwnerDocument } from '@/shared/dom/ownerDocument';
import { useDialogFocusTrap } from '@/shared/hooks/useDialogFocusTrap';

import Modal from './Modal';

interface ConfirmationDialogProps {
  title: string;
  description?: string;
  confirmLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  ownerDocument?: Document;
}

function ConfirmationDialogContent({
  title,
  description,
  confirmLabel = i18nService.t('confirm'),
  danger = false,
  onCancel,
  onConfirm,
}: Omit<ConfirmationDialogProps, 'ownerDocument'>) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useDialogFocusTrap(dialogRef, cancelRef, titleId);

  return (
    <Modal
      onClose={onCancel}
      overlayClassName="fixed inset-0 z-[120] flex items-center justify-center bg-black/35 p-4"
      className="flex max-h-full w-full min-w-0 max-w-md flex-col rounded-2xl border border-border bg-background p-5 shadow-modal"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className="flex min-h-0 flex-col"
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <h3 id={titleId} className="shrink-0 text-base font-semibold text-foreground">
          {title}
        </h3>
        {description && (
          <p
            id={descriptionId}
            tabIndex={0}
            className="mt-3 min-h-0 overflow-y-auto break-words text-sm leading-6 text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          >
            {description}
          </p>
        )}
        <div className="mt-5 flex shrink-0 flex-wrap justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-raised"
          >
            {i18nService.t('cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-xl px-4 py-2 text-sm font-medium text-white ${
              danger ? 'bg-danger hover:bg-danger/90' : 'bg-primary hover:bg-primary-hover'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default function ConfirmationDialog({ ownerDocument, ...props }: ConfirmationDialogProps) {
  const surfaceDocument = useOwnerDocument();
  const dialogDocument = ownerDocument ?? surfaceDocument;
  return createPortal(
    <OwnerDocumentContext.Provider value={dialogDocument}>
      <ConfirmationDialogContent {...props} />
    </OwnerDocumentContext.Provider>,
    dialogDocument.body,
  );
}
