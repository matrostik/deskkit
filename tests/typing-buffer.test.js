const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runLayoutHarness } = require('./helpers/layout-harness');

// See RunBuffer in layout-decider-harness.cs for the notation.
const CASES = [
  ['words are kept in order', 'ab_cd', '>ab_cd'],
  ['Backspace in an empty box does not spoil the next word', '<<<ab', '>ab'],
  ['clearing a word and more, then retyping', 'ab<<<<<cd', '>cd'],
  ['clearing several words, then retyping', 'ab_cd<<<<<<<<ef', '>ef'],
  ['selecting all and erasing, then retyping', 'ab_!<cd', '>cd'],
  ['erasing inside a word', 'abx<c', '>abc'],
  ['erasing back into the word before', 'ab_c<<d', '>abd'],
  ['an unknown character spoils its word', 'a?b', '>ab?'],
  ['a partly erased unknown word stays unknown', 'a?b<', '>ab?'],
  ['a fully erased unknown word is forgotten', 'a?b<<<cd', '>cd'],
  ['words after an unknown one are known again', 'a?_cd', 'cd'],
  ['nothing before a second space is kept', 'ab__cd', 'cd'],
  ['only three finished words are kept', 'a_b_c_d_e', 'b_c_d_e'],
  ['a word too long to keep is unknown until erased', `${'a'.repeat(65)}${'<'.repeat(65)}b`, '>b']
];

test('typing buffer', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, async t => {
  const results = runLayoutHarness(CASES.map(([, actions]) => ({ actions })));
  assert.equal(results.length, CASES.length);
  for (const [index, [name, , expected]] of CASES.entries()) {
    await t.test(name, () => assert.equal(results[index], expected));
  }
});
