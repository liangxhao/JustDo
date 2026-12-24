import { expect, test, vi } from 'vitest';

import { summarizeGatewayWorkingSet } from './memorySnapshot';

vi.mock('electron', () => ({ app: {} }));

test('counts only the managed Gateway tree and identifies its bundled Python by image path', () => {
  const row = (
    pid: number,
    parentPid: number,
    createdAt: number,
    name: string,
    workingSetBytes: number,
    imagePath = '',
  ) => ({
    pid, parentPid, createdAt, name, workingSetBytes, imagePath,
    creationFileTime: (134000000000000000n + BigInt(createdAt) * 10_000n).toString(),
  });
  const bundled = 'C:\\App Runtime\\python-win\\python.exe';
  const processes = [
    row(11, 1, 10, 'Product.exe', 800),
    row(12, 11, 20, 'node.exe', 500),
    row(13, 12, 30, 'NODE.EXE', 100),
    row(14, 13, 31, 'Python3.12.exe', 80),
    row(15, 12, 15, 'node.exe', 800),
    row(16, 15, 40, 'python.exe', 800, bundled),
    row(17, 11, 25, 'python.exe', 800, bundled),
    row(18, 14, 38, 'cmd.exe', 20),
    row(21, 12, 41, 'python.exe', 40, 'C:\\Python\\python.exe'),
    row(19, 12, 38, 'python-host.exe', 40),
    row(20, 13, 39, 'PYTHON.EXE', 60, bundled.toUpperCase()),
    {
      ...row(22, 12, 20, 'python.exe', 900, bundled),
      creationFileTime: (134000000000000000n + 199_990n).toString(),
    },
  ];

  expect(summarizeGatewayWorkingSet(processes, 11, 12, 50, [bundled])).toEqual({
    workingSetBytes: 500,
    children: {
      node: {
        count: 1,
        workingSetBytes: 100,
        processes: [{ pid: 13, name: 'NODE.EXE', workingSetBytes: 100 }],
      },
      bundledPython: {
        count: 1,
        workingSetBytes: 60,
        processes: [{ pid: 20, name: 'PYTHON.EXE', workingSetBytes: 60 }],
      },
      other: {
        count: 4,
        workingSetBytes: 180,
        processes: [
          { pid: 14, name: 'Python3.12.exe', workingSetBytes: 80 },
          { pid: 19, name: 'python-host.exe', workingSetBytes: 40 },
          { pid: 21, name: 'python.exe', workingSetBytes: 40 },
          { pid: 18, name: 'cmd.exe', workingSetBytes: 20 },
        ],
      },
    },
  });
  expect(summarizeGatewayWorkingSet(processes, 11, 12, 19)).toBeNull();
  expect(summarizeGatewayWorkingSet(processes, 1, 12, 50)).toBeNull();
});
