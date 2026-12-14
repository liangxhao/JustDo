export const AnnotationChannel = {
  Start: 'browser:annotation-start',
  Inspect: 'browser:annotation-inspect',
  End: 'browser:annotation-end',
} as const;

export const AnnotationTool = {
  Inspect: 'inspect',
  Pen: 'pen',
  Rectangle: 'rectangle',
} as const;

export type AnnotationTool = typeof AnnotationTool[keyof typeof AnnotationTool];

export interface AnnotationPoint { x: number; y: number }

export interface AnnotationRegion extends AnnotationPoint { width: number; height: number }

export interface BrowserAnnotationElement {
  rect: AnnotationRegion;
  tag: string;
  name: string;
  role: string;
  selector: string;
  color: string;
  background: string;
  font: string;
}

export interface BrowserAnnotationFrame {
  revision: number;
  image: string;
  title: string;
  address: string;
}

export interface BrowserAnnotationBridge {
  start(id: string, documentRevision: number): Promise<BrowserAnnotationFrame | undefined>;
  inspect(id: string, revision: number, point: AnnotationPoint): Promise<BrowserAnnotationElement | undefined>;
  end(id: string, revision: number): Promise<void>;
}
