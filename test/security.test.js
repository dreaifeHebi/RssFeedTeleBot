import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canManageChat,
  parseCommand,
  verifyWebhookRequest
} from '../src/security.js';

test('verifyWebhookRequest rejects missing or incorrect secrets', () => {
  const good = new Request('https://worker.test', {
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'secret' }
  });
  const bad = new Request('https://worker.test', {
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }
  });

  assert.equal(verifyWebhookRequest(good, 'secret'), true);
  assert.equal(verifyWebhookRequest(bad, 'secret'), false);
  assert.equal(verifyWebhookRequest(new Request('https://worker.test'), 'secret'), false);
});

test('parseCommand matches exact command tokens and bot mentions', () => {
  assert.deepEqual(parseCommand('/add rss https://example.test', 'mybot'), {
    name: 'add',
    args: ['rss', 'https://example.test'],
    mentionedBot: null
  });
  assert.equal(parseCommand('/add@otherbot rss x', 'mybot'), null);
  assert.equal(parseCommand('/add@mybot rss x', '')?.name, 'add');
  assert.equal(parseCommand('/add@mybot rss x', 'mybot')?.name, 'add');
  assert.equal(parseCommand('/add-extra rss x', 'mybot'), null);
  assert.equal(parseCommand('hello'), null);
});

test('canManageChat uses an explicit allowlist when configured', async () => {
  const message = { from: { id: 10 }, chat: { id: -100, type: 'supergroup' } };
  assert.equal(await canManageChat({
    message,
    config: { adminUserIds: new Set(['10']) },
    getChatMemberFn: async () => ({ status: 'member' })
  }), true);
  assert.equal(await canManageChat({
    message,
    config: { adminUserIds: new Set(['11']) },
    getChatMemberFn: async () => ({ status: 'administrator' })
  }), false);
});

test('canManageChat allows private chats and Telegram administrators', async () => {
  assert.equal(await canManageChat({
    message: { from: { id: 10 }, chat: { id: 10, type: 'private' } },
    config: { adminUserIds: new Set() }
  }), true);
  assert.equal(await canManageChat({
    message: { from: { id: 10 }, chat: { id: -100, type: 'supergroup' } },
    config: { adminUserIds: new Set() },
    getChatMemberFn: async () => ({ status: 'administrator' })
  }), true);
});
