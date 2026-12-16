type ControlQuery = { selector?: string; label?: string; action: 'click' | 'fill' };

export type FrameControlKind = 'button' | 'checkbox' | 'field' | 'link' | 'radio' | 'summary';
export type FrameControlPoint = { x: number; y: number; width: number; height: number };
export type FrameControlDescription = { kind: FrameControlKind; label: string; signature: string; point: FrameControlPoint; destination?: string };
export type FrameControlProbe = ControlQuery & { origin: string; address: string;
  approval?: { signature: string; point: FrameControlPoint; expires: number; text?: string } };

// Serialized into the existing isolated world. All arguments are typed data, and the
// optional element is the native object that Main checked against the approved backend node.
export function probeBrowserFrameControl(query: FrameControlProbe,
  inspectDocument: () => { origin: string; address: string } | null, exact?: HTMLElement) {
  const rejected = query.approval ? 'rejected' : null;
  const documentIdentity = inspectDocument();
  if (documentIdentity?.origin !== query.origin || documentIdentity.address !== query.address) return rejected;

  const secret = /password|passcode|credential|saml|oauth|sign[-_\s]?in|log[-_\s]?in|secret|token|one[-_\s]?time|verification|2fa|\bmfa\b|\botp\b|\bpin\b|credit[-_\s]?card|\bcc[-_]|\bcvv\b|密码|口令|验证码|密钥|安全码|卡号|登录/i;
  const hidden = '[hidden],[inert],[aria-hidden=true],[aria-disabled=true]';
  const button = 'button,[role=button],input[type=button]';
  const clickables = button + ',a[href],summary,input[type=radio],input[type=checkbox]';
  const fields = 'input,textarea';
  const editable = ':is([contenteditable]:not([contenteditable=false]),[role=textbox])';
  const signInAddress = /(?:^|[./_-])(?:sso|saml|oidc|oauth2?|auth(?:enticate|entication)?|sign[-_]?in|log[-_]?in|authorize|mfa)(?:[./_-]|$)/i;

  function clean(text: string) {
    return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  }

  function staticText(root: Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node instanceof Element && (node.matches('input,textarea,select,iframe,script,style,template,' + hidden + ',' + editable) ||
            !node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })))
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let text = '';
    for (let count = 0, node: Node | null; count < 48 && text.length < 200 && (node = walker.nextNode()); count++)
      if (node.nodeType === Node.TEXT_NODE) text += ' ' + (node.nodeValue ?? '').slice(0, 200 - text.length);
    return clean(text);
  }

  function labelFor(node: HTMLElement) {
    const linked = (node.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/u).slice(0, 5)
      .map(id => document.getElementById(id)).filter((label): label is HTMLElement => !!label && !label.closest(hidden))
      .map(staticText).join(' ');
    const field = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
    const associated = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? []).slice(0, 5)
      .filter(label => !label.closest(hidden)).map(staticText).join(' ') : '';
    const source = clean(linked) || clean(node.getAttribute('aria-label') ?? '') || clean(associated) ||
      (field ? (node instanceof HTMLInputElement && node.type === 'button' ? node.value : '') : staticText(node)) ||
      node.title || (field ? node.placeholder : '');
    const label = clean(source.slice(0, 200));
    return label && !secret.test(label) ? label.slice(0, 180) : '';
  }

  function ownTarget(target: string | null) {
    return !target || target.toLowerCase() === '_self';
  }

  function ordinaryDestination(address: string) {
    const url = URL.parse(address);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== query.origin || url.username || url.password ||
        signInAddress.test(url.hostname + url.pathname) || Array.from(url.searchParams.keys()).some(key => secret.test(key))) return '';
    return url.href;
  }

  function visiblePoint(node: HTMLElement): FrameControlPoint | undefined {
    if (node.ownerDocument !== document || !node.isConnected || node.closest(hidden) || node.matches(':disabled') ||
        node.parentElement?.closest(editable) || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return;
    const box = node.getBoundingClientRect();
    const left = Math.max(0, box.left), right = Math.min(innerWidth, box.right);
    const top = Math.max(0, box.top), bottom = Math.min(innerHeight, box.bottom);
    if (right <= left || bottom <= top) return;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    if (document.elementFromPoint(x, y)?.closest(clickables + ',' + fields) === node) return { x, y, width: innerWidth, height: innerHeight };
  }

  function describe(node: Element): FrameControlDescription | undefined {
    if (!(node instanceof HTMLElement) || node.parentElement?.closest('a[href],button,[role=button]')) return;
    const point = visiblePoint(node);
    if (!point) return;
    const labelOwner = node.closest('label');
    if (labelOwner && labelOwner.control !== node) return;
    const label = labelFor(node);
    if (!label || secret.test([node.id, node.getAttribute('name'), node.getAttribute('title')].join(' '))) return;
    const form = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLButtonElement
      ? node.form : node.closest('form');
    const baseTarget = document.querySelector('base[target]')?.getAttribute('target') ?? null;
    let formDestination = '';
    if (form) {
      formDestination = ordinaryDestination(form.action);
      if (!formDestination || !ownTarget(form.getAttribute('target') ?? baseTarget) || secret.test(form.id + ' ' + form.name)) return;
    }
    let kind: FrameControlKind;
    let destination = '';
    let checked: boolean | undefined;
    if (query.action === 'fill') {
      if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) ||
          !['text', 'search', 'textarea', 'email', 'tel', 'url', 'number'].includes(node.type) || node.readOnly ||
          node.getAttribute('aria-readonly') === 'true' || !['', 'on', 'off'].includes(node.autocomplete) ||
          secret.test(node.placeholder) || !['', 'none'].includes(getComputedStyle(node).getPropertyValue('-webkit-text-security'))) return;
      kind = 'field';
    } else if (node instanceof HTMLAnchorElement) {
      destination = ordinaryDestination(node.href);
      if (!destination || node.hasAttribute('download') || node.hasAttribute('ping') || node.hasAttribute('attributionsrc') ||
          !ownTarget(node.getAttribute('target') ?? baseTarget)) return;
      kind = 'link';
    } else if (node instanceof HTMLInputElement) {
      if (node.type !== 'checkbox' && node.type !== 'radio' && node.type !== 'button') return;
      kind = node.type;
      if (kind !== 'button') checked = node.checked;
    } else if (node instanceof HTMLButtonElement) {
      if (node.form && node.type !== 'button') return;
      kind = 'button';
    } else if (node.matches('details > summary') && node.parentElement?.querySelector(':scope > summary') === node) {
      kind = 'summary';
      checked = node.parentElement.hasAttribute('open');
    } else if (node.matches('[role=button]')) kind = 'button';
    else return;
    const signature = JSON.stringify([kind, label, node.tagName, node.id, node.getAttribute('type'), node.getAttribute('name'),
      destination, formDestination, form?.method, form?.enctype, checked, node.getAttribute('aria-pressed'), node.getAttribute('maxlength')]);
    const link = URL.parse(destination);
    return { kind, label, signature, point, ...(link && { destination: (link.origin + link.pathname).slice(0, 512) }) };
  }

  let node: HTMLElement | undefined;
  let description: FrameControlDescription | undefined;
  if (query.selector) {
    const matches = document.querySelectorAll(query.selector);
    if (matches.length !== 1) return rejected;
    description = describe(matches[0]);
    if (description) node = matches[0] as HTMLElement;
  } else if (query.label) {
    const matches = document.querySelectorAll(query.action === 'click' ? clickables : fields);
    if (matches.length > 600) return rejected;
    for (const match of matches) {
      const candidate = describe(match);
      if (candidate?.label !== clean(query.label)) continue;
      if (node) return rejected;
      node = match as HTMLElement;
      description = candidate;
    }
  }
  if (!node || !description || (exact && node !== exact)) return rejected;
  if (!exact) return node;
  if (!query.approval) return description;
  const { signature, point, text, expires } = query.approval;
  if (description.signature !== signature || description.point.x !== point.x || description.point.y !== point.y ||
      description.point.width !== point.width || description.point.height !== point.height || Date.now() >= expires) return rejected;
  if (query.action === 'click') {
    node.click();
  } else {
    if (typeof text !== 'string' || !(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) ||
        (node.maxLength >= 0 && text.length > node.maxLength)) return rejected;
    const input = node instanceof HTMLInputElement;
    const probe = input ? document.createElement('input') : document.createElement('textarea');
    if (probe instanceof HTMLInputElement) probe.type = node.type;
    probe.value = text;
    if (probe.value !== text) return rejected;
    const set = Object.getOwnPropertyDescriptor(input ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')?.set;
    if (!set || Date.now() >= expires) return rejected;
    set.call(node, text);
    node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    if (node.isConnected) node.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return 'dispatched';
}
