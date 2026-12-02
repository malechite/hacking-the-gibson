export type GibsonState = 'idle' | 'running' | 'waiting';
export type TextKind = 'text' | 'tool' | 'result' | 'prompt';

export type GibsonEvent =
  | { kind: TextKind; text: string }
  | { kind: 'state'; state: GibsonState; reason?: string };

export type ToWebview =
  | { type: 'event'; event: GibsonEvent }
  | { type: 'config'; speed: number; bloom: boolean }
  | { type: 'reset' };
