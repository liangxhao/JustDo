const privateElement = '[hidden], [inert], [aria-hidden="true"], input[type="hidden"], input[type="file"]';

export function isPrivateRecordingElement(element: Element): boolean {
  return !!element.closest(privateElement) ||
    !element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
}
