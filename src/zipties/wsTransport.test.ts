import { describe, expect, it } from 'vitest';
import { isFinalSessionClose } from './wsTransport.js';

describe('isFinalSessionClose', () => {
  it('ends on a session that is over', () => {
    expect(isFinalSessionClose(1000, 'gateway shutdown')).toBe(false);
    expect(isFinalSessionClose(1000, 'session purged')).toBe(true);
    expect(isFinalSessionClose(1000, 'detached_ttl exceeded')).toBe(true);
    expect(isFinalSessionClose(4404, 'unknown session')).toBe(true);
    expect(isFinalSessionClose(4401, '')).toBe(true);
    expect(isFinalSessionClose(4409, 'session is interrupted')).toBe(true);
  });

  it('retries 4503 unless the deployment itself is gone', () => {
    expect(isFinalSessionClose(4503, 'owner node unreachable')).toBe(false);
    expect(isFinalSessionClose(4503, 'the deployment is being taken over')).toBe(false);
    expect(isFinalSessionClose(4503, 'deployment dep_x is gone')).toBe(true);
  });

  it('retries a dropped connection', () => {
    expect(isFinalSessionClose(1006, '')).toBe(false);
    expect(isFinalSessionClose(1001, 'going away')).toBe(false);
  });
});
