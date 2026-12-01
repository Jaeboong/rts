// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { parseEnv } from './env';

describe('parseEnv', () => {
  it('reads keys, skips comments and blanks, strips matching quotes', () => {
    const env = parseEnv('# c\n\nA=1\r\nB = "two words"\nC=\'x=y\'\nbad line\n=nokey\n');
    expect(env).toEqual({ A: '1', B: 'two words', C: 'x=y' });
  });
});
