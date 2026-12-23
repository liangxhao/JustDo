import path from 'node:path';

import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MCP_APP_DOWNLOAD_MAX_BYTES } from '../../../shared/plugins/mcpAppDownload';

const mocks = vi.hoisted(() => ({
  choose: vi.fn(),
  write: vi.fn(),
  owner: { isDestroyed: () => false },
}));
vi.mock('electron', () => ({ dialog: { showSaveDialog: mocks.choose } }));
vi.mock('node:fs/promises', () => ({ writeFile: mocks.write }));
vi.mock('../../core/window/workspaceWindowManager', () => ({
  getWorkspaceDialogOwner: () => mocks.owner,
}));
import { decodeMcpAppDownload, saveMcpAppDownload } from './mcpAppDownload';

const input = {
  fileName: '流程.drawio',
  mimeType: 'application/vnd.jgraph.mxfile',
  dataBase64: Buffer.from('<mxfile>中文</mxfile>').toString('base64'),
};
beforeEach(() => {
  vi.clearAllMocks();
});
describe('native MCP App file save', () => {
  it('writes exact bytes only to the path selected in the owner-bound native dialog', async () => {
    const cwd = path.resolve('工作目录 with spaces');
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/flow.drawio' });
    await expect(saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, { ...input, cwd })).resolves.toEqual({
      canceled: false,
    });
    expect(mocks.choose).toHaveBeenCalledWith(
      mocks.owner,
      expect.objectContaining({ defaultPath: path.join(cwd, '流程.drawio') }),
    );
    expect(mocks.write).toHaveBeenCalledWith(
      'D:/chosen/flow.drawio',
      Buffer.from('<mxfile>中文</mxfile>'),
    );
  });
  it.each(['relative/workspace', 42, '/workspace\0invalid', 'x'.repeat(4097)])(
    'rejects an invalid host directory before opening the dialog (%#)',
    async cwd => {
      await expect(
        saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, { ...input, cwd }),
      ).rejects.toThrow('Invalid App download');
      expect(mocks.choose).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );
  it('does not write on cancellation or invalid input', async () => {
    mocks.choose.mockResolvedValue({ canceled: true });
    await expect(saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, input)).resolves.toEqual({
      canceled: true,
    });
    expect(mocks.write).not.toHaveBeenCalled();
    await expect(
      saveMcpAppDownload({} as IpcMainInvokeEvent, { ...input, fileName: '../flow.drawio' }),
    ).rejects.toThrow();
    expect(mocks.choose).toHaveBeenCalledTimes(1);
  });
  it('saves embedded spreadsheet bytes through the owner-bound file dialog', async () => {
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80]);
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/预算.xlsx' });
    await expect(
      saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, {
        fileName: '预算.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dataBase64: bytes.toString('base64'),
      }),
    ).resolves.toEqual({ canceled: false });
    expect(mocks.choose).toHaveBeenCalledWith(
      mocks.owner,
      expect.objectContaining({
        defaultPath: '预算.xlsx',
        filters: [{ name: 'XLSX', extensions: ['xlsx'] }],
      }),
    );
    expect(mocks.write).toHaveBeenCalledWith('D:/chosen/预算.xlsx', bytes);
  });
  it.each([
    '../file.png', 'file.png:Zone.Identifier', 'model.glb.EXE', 'link.lnk',
    'NUL.png', 'COM¹ .glb', 'trailing.png ', 'model\u202eglb.png',
  ])(
    'rejects unsafe file name %s',
    fileName => {
      expect(() => decodeMcpAppDownload({ ...input, fileName, mimeType: 'image/png' })).toThrow();
    },
  );
  it('saves a GLB export to the exact native selection regardless of the declared format', async () => {
    const bytes = Buffer.from('glTF\u0000\u0001');
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/model.glb' });
    await expect(
      saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, {
        fileName: '模型.glb',
        mimeType: 'application/octet-stream',
        dataBase64: bytes.toString('base64'),
      }),
    ).resolves.toEqual({ canceled: false });
    expect(mocks.choose).toHaveBeenCalledWith(mocks.owner, expect.objectContaining({
      defaultPath: '模型.glb',
      filters: [{ name: 'GLB', extensions: ['glb'] }],
    }));
    expect(mocks.write).toHaveBeenCalledWith('D:/chosen/model.glb', bytes);
  });
  it('does not use a nonportable suffix as a native dialog filter', async () => {
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/模型.原稿' });
    await expect(saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, {
      ...input, fileName: '模型.原稿',
    })).resolves.toEqual({ canceled: false });
    expect(mocks.choose).toHaveBeenCalledWith(mocks.owner, { defaultPath: '模型.原稿' });
  });
  it('checks the actual selection before writing bytes for a renamed download', async () => {
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/report.url' });
    await expect(saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, input))
      .rejects.toThrow('Invalid App download file name');
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it('saves a generated HTML report only after the native path selection', async () => {
    const html = '<!doctype html><table><tr><th>Amount</th></tr></table>';
    mocks.choose.mockResolvedValue({ canceled: false, filePath: 'D:/chosen/report.html' });
    await expect(saveMcpAppDownload({ sender: {} } as IpcMainInvokeEvent, {
      fileName: 'report.html', mimeType: 'text/html', dataBase64: Buffer.from(html).toString('base64'),
    })).resolves.toEqual({ canceled: false });
    expect(mocks.choose).toHaveBeenCalledWith(mocks.owner, expect.objectContaining({
      filters: [{ name: 'HTML', extensions: ['html'] }],
    }));
    expect(mocks.write).toHaveBeenCalledWith('D:/chosen/report.html', Buffer.from(html));
  });
  it('accepts valid exports larger than the Gateway frame budget on the local download path', () => {
    const size = 26 * 1024 * 1024;
    const { data } = decodeMcpAppDownload({
      fileName: 'data.csv',
      mimeType: 'text/csv',
      dataBase64: Buffer.alloc(size, 0x41).toString('base64'),
    });
    expect(data.length).toBe(size);
    expect(data[size - 1]).toBe(0x41);
  });
  it('rejects malformed metadata and malformed or oversized bytes', () => {
    expect(() => decodeMcpAppDownload({ ...input, mimeType: 'not a media type' })).toThrow();
    expect(() => decodeMcpAppDownload({ ...input, dataBase64: 'invalid!' })).toThrow();
    expect(() =>
      decodeMcpAppDownload({
        ...input,
        dataBase64: 'A'.repeat(Math.ceil(MCP_APP_DOWNLOAD_MAX_BYTES / 3) * 4 + 4),
      }),
    ).toThrow();
    expect(mocks.choose).not.toHaveBeenCalled();
  });
});
