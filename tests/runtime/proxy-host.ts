import assert from 'node:assert/strict';
import { configureProxy } from '../../src/host/providers/proxy.js';

async function check() {
  await configureProxy();
  const response = await fetch('http://routing.invalid/chat?request=1#ignored');
  assert.equal(await response.text(), 'second');
}

void check().finally(() => process.disconnect());
