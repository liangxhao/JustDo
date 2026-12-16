export interface CanvasView {
  canvasId: string;
  revision: number;
  title: string;
  diagramId?: string;
}

export const drawioStateNotification = 'ui/drawio-state';
export const drawioOpenFileMethod = 'ui/drawio-open-file';
export const drawioInspectTool = 'drawio_app_inspect';
export const drawioSnapshotTool = 'drawio_app_snapshot';
export const drawioApplyTool = 'drawio_app_apply';
export const drawioAppId = 'drawio';
export const drawioAppServer = 'builtin:drawio';
export const drawioAppResource = 'ui://drawio/editor';
export const drawioManualTool = 'mcp_drawio_open_editor';
export const drawioFileTool = 'mcp_drawio_open_file';
export const drawioCreateTool = 'create_diagram';
export const drawioUpdateTool = 'update_diagram';

export interface DrawioRevision {
  diagramId: string;
  title: string;
  revision: number;
}
