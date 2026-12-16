import { ipcRenderer } from 'electron';

import { BrowserCredentialGuestChannel } from '../../shared/browser/browser-import.js';

/** A top-level, user-activated form may offer a login to the desktop's native save prompt. */
export function installBrowserCredentialGuest() {
  if (window.top !== window) return;
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!event.isTrusted || !navigator.userActivation.isActive || !(form instanceof HTMLFormElement)) return;
    const submitter = event.submitter;
    const control = submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined;
    const method = control?.hasAttribute('formmethod') ? control.formMethod : form.method;
    const action = URL.parse(control?.hasAttribute('formaction') ? control.formAction : form.action);
    if (method.toLowerCase() !== 'post' || action?.origin !== location.origin) return;
    const fields = [...form.elements].filter((input): input is HTMLInputElement =>
      input instanceof HTMLInputElement && !input.disabled && !input.readOnly && input.getClientRects().length > 0);
    const passwords = fields.filter(input => input.type === 'password');
    if (passwords.length !== 1 || passwords[0].autocomplete === 'new-password') return;
    const field = passwords[0];
    if (!field.value || field.value.length > 4096) return;
    const candidates = fields.filter(input => ['text', 'email', 'tel'].includes(input.type) &&
      !!(input.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING));
    const account = candidates.find(input => input.autocomplete === 'username') ?? candidates.at(-1);
    const username = account?.value ?? '';
    if (username.length <= 512) ipcRenderer.send(BrowserCredentialGuestChannel.Submitted, location.origin, username, field.value);
  }, true);
}
