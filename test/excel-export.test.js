const test = require('node:test');
const assert = require('node:assert/strict');
const { excelXml } = require('../public/excel-export');

test('Excel XML export escapes cells and preserves primitive types without formulas', () => {
  const xml = excelXml([{
    label: '<Parts & "service">',
    amount: 125.5,
    active: true,
    formulaLike: '=1+1',
    detail: { note: 'safe <data>' }
  }], ['label', 'amount', 'active', 'formulaLike', 'detail']);

  assert.match(xml, /mso-application progid="Excel\.Sheet"/);
  assert.match(xml, /ss:Type="Number">125\.5<\/Data>/);
  assert.match(xml, /ss:Type="Boolean">1<\/Data>/);
  assert.match(xml, /ss:Type="String">=1\+1<\/Data>/);
  assert.match(xml, /&lt;Parts &amp; &quot;service&quot;&gt;/);
  assert.match(xml, /\{&quot;note&quot;:&quot;safe &lt;data&gt;&quot;\}/);
  assert.doesNotMatch(xml, /<Formula>/);
});

test('Excel XML export drops invalid XML control and unpaired surrogate characters', () => {
  const xml = excelXml([{ value: `before\u0001after\uD800` }]);
  assert.match(xml, /beforeafter/);
  assert.doesNotMatch(xml, /\u0001|\uD800/);
});
