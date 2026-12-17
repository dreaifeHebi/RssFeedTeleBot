import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderFeedMessage, resolveFeedDisplayName } from '../src/telegram.js';

test('compact Telegram HTML escapes fields, validates href and normalizes dates', () => {
  assert.equal(renderFeedMessage({title:'<News>',link:'https://test.org/a?a=1&b="2"',pubDate:'2026-03-01T10:14:00+02:00'},'A & B'),
    '<b>📌 A &amp; B</b>\n<a href="https://test.org/a?a=1&amp;b=&quot;2&quot;">&lt;News&gt;</a>\n<i>2026-03-01 08:14 UTC</i>');
  assert.equal(renderFeedMessage({ title:'Hi',link:'javascript:alert(1)',pubDate:'invalid' },'Source'),'<b>📌 Source</b>\nHi');
  assert.equal(renderFeedMessage({ link:'https://test.org' },'Source'),'<b>📌 Source</b>\n<a href="https://test.org">https://test.org</a>');
});

test('cards defang source and title mentions once and preserve the original href',()=>{
  const link = 'https://site.test/@handle';
  assert.equal(renderFeedMessage({link,title:'@handle & @\u2060other'},'X @inkks1996'),
    '<b>📌 X @\u2060inkks1996</b>\n<a href="'+link+'">@\u2060handle &amp; @\u2060other</a>');
  assert.equal(renderFeedMessage({title:'@author'},'YouTube @channel'),
    '<b>📌 YouTube @\u2060channel</b>\n@\u2060author');
});

test('source labels use custom name, discovered title, route or safe host and path', () => {
  const url = 'https://user:password@site.test/blog/rss?token=secret';
  assert.equal(resolveFeedDisplayName({url}),'site.test/blog');
  assert.equal(resolveFeedDisplayName({url,discoveredTitle:'Daily'}),'Daily');
  assert.equal(resolveFeedDisplayName({url,discoveredTitle:'Daily',name:'Custom'}),'Custom');
  assert.equal(resolveFeedDisplayName({url:'https://rss.test/twitter/user/name',type:'x'}),'X @name');
  assert.equal(resolveFeedDisplayName({url:'https://rss.test/youtube/user/name',type:'youtube'}),'YouTube @name');
});
