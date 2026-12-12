import { contextBridge } from 'electron';

import { maintenanceRepairMode } from './repairModeBridge';

contextBridge.exposeInMainWorld('repairMode', maintenanceRepairMode);
