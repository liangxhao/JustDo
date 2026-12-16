export function downloadText(from: HTMLElement, source: string, filename: string) {
  const owner = from.ownerDocument;
  const href = URL.createObjectURL(new Blob([source], { type: 'text/plain;charset=utf-8' }));
  const link = owner.createElement('a');
  link.href = href;
  link.download = filename;
  link.click();
  (owner.defaultView ?? window).setTimeout(() => URL.revokeObjectURL(href), 1000);
}
