/** `background`: Claude's turn has ended but jobs it started are still running, so it will carry on by itself. */
export type GibsonState = 'idle' | 'running' | 'background' | 'waiting';
export type TextKind = 'text' | 'tool' | 'result' | 'prompt';

export type GibsonEvent =
  | { kind: TextKind; text: string }
  | {
      kind: 'state';
      state: GibsonState;
      reason?: string;
      /** How many background jobs are still running (with `background`). */
      jobs?: number;
      /** The turn ended, as opposed to Claude asking something: outstanding background jobs take precedence. */
      turnEnd?: boolean;
    };

export type ToWebview =
  | { type: 'event'; event: GibsonEvent }
  | { type: 'config'; speed: number; bloom: boolean }
  | { type: 'reset' };
