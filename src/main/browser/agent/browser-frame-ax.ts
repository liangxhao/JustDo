export interface BrowserFrameAxNode {
  nodeId?: string;
  childIds?: string[];
  frameId?: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
}

const controls = new Set(['button', 'checkbox', 'combobox', 'link', 'menuitem', 'option', 'radio', 'searchbox', 'switch', 'tab', 'textbox', 'treeitem']);
const otherRoles = new Set(['article', 'cell', 'heading', 'image', 'listitem', 'rowheader', 'columnheader', 'statictext', 'status']);
const protectedRoles = new Set(['iframe', 'iframepresentational', 'spinbutton']);
const confidential = /password|passcode|\bpin\b|credential|secret|token|one[-_ ]?time|\botp\b|verification code|credit[-_ ]?card|\bcvv\b|密码|口令|验证码|密钥|安全码|卡号/i;

function label(value: unknown) {
  if (typeof value !== 'string') return '';
  const text = value.slice(0, 500).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  if (confidential.test(text)) return '';
  return text.replace(/https?:\/\/[^\s<>"']+/giu, raw => {
    const url = URL.parse(raw);
    return url && !url.username && !url.password && !confidential.test(url.pathname)
      ? url.origin + url.pathname : '[URL]';
  }).slice(0, 180);
}

/** Project only the native tree requested for this iframe. No AX values or actionable references leave Main. */
export function projectBrowserFrameAx(nodes: BrowserFrameAxNode[], frameId: string, options: {
  query?: string;
  interactive?: boolean;
  limit?: number;
  maxChars?: number;
}) {
  const root = nodes[0];
  if (root?.role?.value !== 'RootWebArea' || !root.nodeId || (root.frameId && root.frameId !== frameId))
    return [];
  const byId = new Map(nodes.slice(0, 4000).map(node => [node.nodeId, node] as const));
  const seen = new Set<string>();
  const outstanding: { id: string; ancestorName?: string }[] = [{ id: root.nodeId }];
  const query = options.query?.toLocaleLowerCase();
  const accessible: { role: string; name: string }[] = [];
  let budget = Math.min(options.maxChars ?? 6000, 12000);
  while (outstanding.length && seen.size < 4000 && budget > 0 && accessible.length < Math.min(options.limit ?? 40, 80)) {
    const { id, ancestorName } = outstanding.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node || (node.frameId && node.frameId !== frameId)) continue;
    const role = typeof node.role?.value === 'string' ? node.role.value.toLowerCase() : '';
    if (protectedRoles.has(role) || (id !== root.nodeId && role === 'rootwebarea')) continue;
    if (typeof node.name?.value === 'string' && confidential.test(node.name.value.slice(0, 500))) continue;
    const name = label(node.name?.value);
    const match = !node.ignored && name && (controls.has(role) || (!options.interactive && otherRoles.has(role))) &&
      (role !== 'statictext' || name !== ancestorName) && (!query || name.toLocaleLowerCase().includes(query));
    if (match) {
      accessible.push({ role, name: name.slice(0, budget) });
      budget -= name.length;
    }
    // A control's descendants cannot add another observation or reveal a field value.
    if (controls.has(role)) continue;
    for (const child of (node.childIds ?? []).slice(0, 4000).reverse())
      outstanding.push({ id: child, ancestorName: match ? name : ancestorName });
  }
  return accessible;
}
