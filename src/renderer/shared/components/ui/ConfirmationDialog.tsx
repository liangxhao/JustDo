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
      overlayClassName="fixed inset-0 z-[120] flex items-center justify-center bg-black/35 px-4"
      className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-modal"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <h3 id={titleId} className="text-base font-semibold text-foreground">
          {title}
        </h3>
        {description && (
          <p id={descriptionId} className="mt-3 break-words text-sm leading-6 text-secondary">
            {description}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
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
