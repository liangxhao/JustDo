export interface AppServerThreadSelection {
  id: string;
  cwd: string;
  modelRef?: string;
}

export interface AppServerThreadMetadata extends AppServerThreadSelection {
  name: string;
  createdAt: number;
  updatedAt: number;
  permissionMode: string;
  status: string;
  source?: string;
}

export interface AppServerModel {
  id: string;
  name: string;
  isDefault: boolean;
  inputModalities?: readonly ('text' | 'image')[];
}
