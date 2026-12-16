/* global Menu, Menus */
// Appended before the editor starts. Exports use the parent's native file
// dialog. No file capability is available to the sandboxed frame.
(() => {
  const init = Menus.prototype.init;
  Menus.prototype.init = function () {
    init.apply(this, arguments);
    this.put(
      'exportAs',
      new Menu((menu, parentItem) => {
        for (const [label, format] of [
          ['PNG', 'png'],
          ['SVG', 'svg'],
          ['draw.io', 'drawio'],
        ]) {
          menu.addItem(
            label,
            null,
            () => {
              this.editorUi.editor.graph.stopEditing(false);
              parent.postMessage(JSON.stringify({ event: 'diagram-export', format }), '*');
            },
            parentItem,
          );
        }
      }),
    );
    this.editorUi.actions.get('print')?.setEnabled(false);
    const ui = this.editorUi;
    let observed;
    const invalidate = () => { observed = undefined; };
    ui.editor.graph.getModel().addListener('change', invalidate);
    const serialize = () => {
      const document = ui.getXmlFileData(true, false, true);
      const models = document.nodeName === 'mxGraphModel' ? [document] : document.getElementsByTagName('mxGraphModel');
      for (const model of models) {
        model.removeAttribute('dx');
        model.removeAttribute('dy');
      }
      return new XMLSerializer().serializeToString(document);
    };
    // Run the last comparison and replacement on the iframe's own event loop.
    // A parent-side autosave notification alone can arrive after an edit.
    function canvasCommand(data) {
      const reply = { event: 'diagram-result', requestId: data.id, ok: false };
      try {
        if (!(data.expiresAt > Date.now()) || !ui.editor.graph.isEnabled()) return;
        if (data.canvasAction === 'read') {
          ui.editor.graph.stopEditing(false);
          const xml = serialize();
          if (xml.length > 1024 * 1024) return;
          observed = { version: data.version, xml, page: ui.currentPage };
          reply.xml = xml;
        } else if (data.canvasAction === 'check' || data.canvasAction === 'replace') {
          const previous = observed;
          if (!previous || previous.version !== data.version ||
              ui.editor.graph.isEditing() || previous.page !== ui.currentPage || previous.xml !== serialize()) return;
          if (data.canvasAction === 'check') {
            previous.ticket = data.id;
            reply.event = 'diagram-checked';
            reply.previous = previous.xml;
            return;
          }
          if (previous.ticket !== data.id || typeof data.xml !== 'string' || Date.now() >= data.expiresAt) return;
          if (!ui.isFileDataLoadable(data.xml)) return;
          const root = new DOMParser().parseFromString(data.xml, 'application/xml').documentElement;
          const pages = root.nodeName === 'mxfile' ? root.children.length : 1;
          if (pages < (ui.pages?.length ?? 1) || Date.now() >= data.expiresAt) return;
          invalidate();
          try {
            // The pinned editor applies the document as one undoable action.
            ui.replaceFileData(data.xml);
            ui.editor.setModified(true);
          } catch {
            // The editor may already have applied part of the operation.
            // Leave the exact outcome unknown and retain the App restore point.
            return;
          }
        } else return;
        reply.ok = true;
      } finally {
        parent.postMessage(JSON.stringify(reply), '*');
      }
    }
    // Autosave follows commit. Notify the parent about text still being edited.
    document.addEventListener('input', event => {
      if (event.isTrusted && event.target?.closest?.('.mxCellEditor')) {
        invalidate();
        parent.postMessage(JSON.stringify({ event: 'diagram-editing' }), '*');
      }
    }, true);
    window.addEventListener('message', event => {
      if (event.source !== parent || typeof event.data !== 'string') return;
      try {
        const data = JSON.parse(event.data);
        if (data.action === 'load') invalidate();
        if (data.canvasAction && typeof data.id === 'string' && typeof data.version === 'string') {
          event.stopImmediatePropagation();
          canvasCommand(data);
          return;
        }
        if (data.action === 'diagram-theme' && typeof data.dark === 'boolean')
          ui.setDarkMode(data.dark);
        if (data.action === 'diagram-readonly' && typeof data.readOnly === 'boolean') {
          if (data.readOnly) ui.editor.graph.stopEditing(false);
          ui.editor.graph.setEnabled(!data.readOnly);
        }
        if (
          data.action === 'diagram-commit' &&
          typeof data.requestId === 'string' &&
          data.requestId.length <= 128
        ) {
          ui.editor.graph.stopEditing(false);
          parent.postMessage(
            JSON.stringify({ event: 'diagram-committed', requestId: data.requestId }),
            '*',
          );
        }
      } catch {
        /* Ignore other embed protocol messages. */
      }
    }, true);
  };
  const addItems = Menus.prototype.addMenuItems;
  Menus.prototype.addMenuItems = function (menu, keys, ...rest) {
    return addItems.call(
      this,
      menu,
      keys.filter(key => key !== 'print'),
      ...rest,
    );
  };
  const addSubmenu = Menus.prototype.addSubmenu;
  Menus.prototype.addSubmenu = function (name, ...args) {
    if (name !== 'help') return addSubmenu.call(this, name, ...args);
  };
})();
