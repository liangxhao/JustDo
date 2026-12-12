export interface Diagram {
  title: string;
  xml: string;
}

export interface SaveInput {
  format: 'drawio' | 'png' | 'svg';
  title: string;
  data: string;
}

export interface DrawioBridge {
  url(): Promise<string>;
  open(): Promise<Diagram | null>;
  save(input: SaveInput): Promise<boolean>;
}
