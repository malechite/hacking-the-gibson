import type { GibsonEvent } from './events.ts';

const run: GibsonEvent = { kind: 'state', state: 'running' };
const wait: GibsonEvent = { kind: 'state', state: 'waiting' };

/** A canned session, for trying the scene without Claude running. `at` is seconds from start. */
export const DEMO: { at: number; event: GibsonEvent }[] = [
  { at: 0.3, event: { kind: 'prompt', text: 'add rate limiting to the uplink handler' } },
  { at: 0.3, event: run },
  { at: 1.5, event: { kind: 'text', text: "I'll find where the uplink handler takes requests, then add a per-client limit in front of it." } },
  { at: 3.0, event: { kind: 'tool', text: '$ grep -rn "uplink" src/' } },
  { at: 4.0, event: { kind: 'result', text: 'src/net/uplink.ts:14:export async function handleUplink(req) {\nsrc/net/router.ts:31:  router.post("/uplink", handleUplink)\nsrc/net/uplink.test.ts:8:describe("uplink", () => {' } },
  { at: 6.0, event: { kind: 'tool', text: 'Read src/net/uplink.ts' } },
  { at: 7.5, event: { kind: 'text', text: 'The handler has no throttling at all. A token bucket keyed by client id fits here: 20 requests burst, refilling at 5 per second.' } },
  { at: 9.5, event: { kind: 'tool', text: 'Edit src/net/uplink.ts' } },
  { at: 10.5, event: { kind: 'tool', text: 'Write src/net/tokenBucket.ts' } },
  { at: 12.5, event: { kind: 'tool', text: '$ npm test' } },
  { at: 15.0, event: { kind: 'result', text: '> gibson@1.0.0 test\n\n  uplink\n    ✓ accepts a request under the limit\n    ✓ rejects with 429 over the limit\n  42 passing (1s)' } },
  { at: 17.0, event: { kind: 'text', text: 'Rate limiting is in place on the uplink handler and all 42 tests pass.\n\nThe admin routes share the same handler shape. Do you want the limit there too?' } },
  { at: 17.1, event: wait },
  { at: 29.0, event: { kind: 'prompt', text: 'yes, do the admin routes too' } },
  { at: 29.0, event: run },
  { at: 31.0, event: { kind: 'tool', text: 'Edit src/net/admin.ts' } },
  { at: 33.0, event: { kind: 'tool', text: '$ npm test' } },
  { at: 35.0, event: { kind: 'result', text: '  47 passing (1s)' } },
  { at: 36.5, event: { kind: 'tool', text: 'Agent: Audit the remaining routes' } },
  { at: 37.5, event: { kind: 'text', text: "The admin routes now use the same token bucket. An audit of the remaining routes is running in the background; I'll report when it is back." } },
  { at: 37.6, event: { kind: 'state', state: 'background', jobs: 1 } },
  { at: 46.0, event: run },
  { at: 47.0, event: { kind: 'text', text: 'Done. The audit found no other unthrottled routes, and all 47 tests pass.' } },
  { at: 47.1, event: wait },
];

export const DEMO_LENGTH = 60;
