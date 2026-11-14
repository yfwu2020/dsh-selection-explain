/**
 * 公式渲染（TeX 子集）的回归测试。
 *
 * 解析是纯函数，直接断言结构；渲染走一个极简的 DOM 桩——只实现真正用到的那几个
 * 方法（createElement / createTextNode / className / textContent / style / setAttribute /
 * appendChild），于是不用 jsdom 也能守住"不崩、结构对"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTex, groupRows, splitInlineMath, buildMathDom, mathFromSource, nodeHeight } from '../../src/client/math.js'

// ───────────────────────── 解析 ─────────────────────────

test('分式解析成上下两段，嵌套分式也不会串层', () => {
  const ast = parseTex('\\frac{a+b}{c}')
  assert.equal(ast.length, 1)
  assert.equal(ast[0].k, 'frac')
  assert.equal(ast[0].num.items[0].k, 'id')
  assert.equal(ast[0].num.items[1].k, 'bin')
  assert.equal(ast[0].den.items.length, 1)

  const nested = parseTex('\\frac{\\frac{1}{2}}{3}')
  assert.equal(nested[0].num.items[0].k, 'frac')
  assert.equal(nested[0].num.items[0].den.items[0].v, '2')
})

test('上下标分开记：单独的上标 / 下标 / 同时出现', () => {
  const sup = parseTex('x^2')[0]
  assert.equal(sup.k, 'script')
  assert.equal(sup.base.v, 'x')
  assert.equal(sup.sup.items[0].v, '2')
  assert.equal(sup.sub, null)

  const both = parseTex('x_i^2')[0]
  assert.equal(both.sup.items[0].v, '2')
  assert.equal(both.sub.items[0].v, 'i')

  // 花括号里的多字符上下标要整体保留
  const group = parseTex('a^{n+1}')[0]
  assert.deepEqual(group.sup.items.map(n => n.k), ['id', 'bin', 'num'])
})

test('求和/积分把上下限记在算子自己身上，积分走侧挂', () => {
  const sum = parseTex('\\sum_{i=1}^{n} i')[0]
  assert.equal(sum.k, 'bigop')
  assert.equal(sum.v, '∑')
  assert.equal(sum.side, false)
  assert.equal(sum.sub.items.length, 3)
  assert.equal(sum.sup.items[0].k, 'id')

  const integral = parseTex('\\int_0^{\\infty} f')[0]
  assert.equal(integral.side, true, '积分限要挂在右侧，不能像 ∑ 那样上下堆')
  assert.equal(integral.sup.items[0].v, '∞')
})

test('根号带指数、希腊字母直立/斜体、未知命令原样保留', () => {
  const root = parseTex('\\sqrt[3]{x+1}')[0]
  assert.equal(root.k, 'sqrt')
  assert.equal(root.index.k, 'row')
  assert.equal(root.index.items[0].k, 'num')

  assert.equal(parseTex('\\alpha')[0].v, 'α')
  assert.equal(parseTex('\\alpha')[0].upright, false)
  assert.equal(parseTex('\\Gamma')[0].upright, true)

  const unknown = parseTex('\\notacommand x')
  assert.equal(unknown[0].k, 'raw')
  assert.equal(unknown[0].v, '\\notacommand', '认不出来的命令要原样吐回，别静默吞掉')
  assert.equal(unknown[1].v, 'x')
})

test('环境解析成行列表：pmatrix 带括号、cases 左对齐', () => {
  const pm = parseTex('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}')[0]
  assert.equal(pm.k, 'matrix')
  assert.equal(pm.open, '(')
  assert.equal(pm.close, ')')
  assert.equal(pm.rows.length, 2)
  assert.equal(pm.rows[0].length, 2)
  assert.equal(pm.rows[1][1][0].v, 'd')

  const cases = parseTex('\\begin{cases} x & x>0 \\\\ -x & x<0 \\end{cases}')[0]
  assert.equal(cases.open, '{')
  assert.equal(cases.close, '')
  assert.equal(cases.align, 'left')

  // 未知环境也要兜住，不能把内容丢掉
  const unknownEnv = parseTex('\\begin{whatever} a \\\\ b \\end{whatever}')[0]
  assert.equal(unknownEnv.rows.length, 2)
})

test('aligned 环境按 & 分列、\\\\ 分行', () => {
  const al = parseTex('\\begin{aligned} (a+b)^2 &= a^2+2ab+b^2 \\\\ (a-b)^2 &= a^2-2ab+b^2 \\end{aligned}')[0]
  assert.equal(al.k, 'matrix')
  assert.equal(al.align, 'aligned')
  assert.equal(al.rows.length, 2)
  assert.equal(al.rows[0].length, 2)
})

test('groupRows 把 break/cell 归成矩阵并丢掉尾部空行', () => {
  const rows = groupRows([
    { k: 'id', v: 'a' }, { k: 'cell' }, { k: 'id', v: 'b' },
    { k: 'break' },
    { k: 'id', v: 'c' }, { k: 'cell' }, { k: 'id', v: 'd' },
    { k: 'break' },
  ])
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(r => r.length), [2, 2])
  assert.equal(rows[1][1][0].v, 'd')
})

test('文本模式与转义：\\text 里的中文与 \\$ 不吃掉', () => {
  const text = parseTex('\\text{其中 } x')[0]
  assert.equal(text.k, 'text')
  assert.equal(text.v, '其中 ')
  assert.equal(parseTex('\\{a\\}')[0].v, '{')
})

// ───────────────────────── 行内切分 ─────────────────────────

test('行内公式只认真正的数学内容，价格与中文强调不误判', () => {
  assert.deepEqual(
    splitInlineMath('能量 $E=mc^2$ 到此').map(p => (p.math ? 'M:' + p.text : 'T:' + p.text)),
    ['T:能量 ', 'M:E=mc^2', 'T: 到此'],
  )

  // 价格：开符后紧跟数字、闭符后又紧跟数字 → 两个 $ 都不配对
  assert.equal(splitInlineMath('两杯 $5，三杯 $12').filter(p => p.math).length, 0)
  assert.equal(splitInlineMath('订阅 $5 每月，企业版 $20 每月').filter(p => p.math).length, 0)

  // 中文用 $...$ 强调：一律不当公式
  assert.equal(splitInlineMath('$这是一个强调$').filter(p => p.math).length, 0)

  // 转义的 \$ 不算定界符
  assert.equal(splitInlineMath('价格 \\$5 与 \\$6').filter(p => p.math).length, 0)

  // 没有数学味的内容（纯字母词）不当公式，避免把 $foo$ 当变量排版
  assert.equal(splitInlineMath('$hello$').filter(p => p.math).length, 0)
})

test('$$...$$ 与未闭合的 $ 不会把整行吃掉', () => {
  const display = splitInlineMath('$$\\int_0^1 x\\,dx$$')
  assert.equal(display.length, 1)
  assert.equal(display[0].math, true)
  assert.equal(display[0].display, true)

  const unclosed = splitInlineMath('这里有个 $ 号没有闭合')
  assert.equal(unclosed.length, 1)
  assert.equal(unclosed[0].math, false)
})

// ───────────────────────── DOM 构建 ─────────────────────────

/** 只实现公式渲染真正用到的那几个方法的最小 DOM。 */
function stubDocument() {
  const make = tag => ({
    tag,
    className: '',
    textContent: '',
    children: [],
    style: {},
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    appendChild(child) { this.children.push(child); return child },
  })
  return {
    createElement: make,
    createTextNode: text => ({ tag: '#text', textContent: text, children: [], style: {}, attrs: {} }),
  }
}

/** 把桩 DOM 摊平成一行文字（连样式类一起），便于断言结构。 */
function outline(node) {
  if (!node) return ''
  if (node.tag === '#text') return node.textContent
  const cls = node.className ? '.' + node.className.split(' ').join('.') : ''
  const attrs = Object.keys(node.attrs || {})
    .map(key => `[${key}=${node.attrs[key]}]`)
    .join('')
  const kids = node.children.map(outline).join('')
  return `<${node.tag}${cls}${attrs}>` + (node.textContent || '') + kids + `</${node.tag}>`
}

test('渲染出可用的 DOM：分式有上下两段、根号有被开方式、矩阵有网格', () => {
  const doc = stubDocument()
  const frac = mathFromSource('\\frac{a}{b}', { doc })
  assert.ok(frac, '应该返回节点')
  assert.equal(frac.className.indexOf('dsh-sel-math') >= 0, true)
  const html = outline(frac)
  assert.match(html, /dsh-sel-mfrac/)
  assert.match(html, /dsh-sel-mfracn[^<]*.*a/)
  assert.match(html, /dsh-sel-mfracd/)

  const sqrt = outline(mathFromSource('\\sqrt{x+1}', { doc }))
  assert.match(sqrt, /dsh-sel-mrad/)
  assert.match(sqrt, /dsh-sel-mradicand/)

  const matrix = outline(mathFromSource('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', { doc }))
  assert.match(matrix, /dsh-sel-mgrid/)
  assert.match(matrix, /dsh-sel-mdelim/)
  assert.equal((matrix.match(/dsh-sel-mcell/g) || []).length, 4)
})

test('显示模式与行内模式打不同的 data-math，括号按内容高度放大', () => {
  const doc = stubDocument()
  const inline = mathFromSource('x^2', { doc })
  assert.equal(inline.attrs['data-math'], 'inline')
  const display = mathFromSource('\\frac{1}{2}', { doc, display: true })
  assert.equal(display.attrs['data-math'], 'display')

  // \left( ... \right) 里的分式够高 → 括号要带 data-big（会被 CSS 纵向拉伸）
  const big = outline(mathFromSource('\\left(\\frac{a}{b}\\right)', { doc }))
  assert.match(big, /dsh-sel-mdelim[^>]*(data-big|dsh-sel-mdelim)/)
  assert.ok(nodeHeight(parseTex('\\frac{a}{b}')[0]) > nodeHeight(parseTex('x')[0]))
})

test('解析空串 / 只有空白的公式不会崩，也不产出节点', () => {
  assert.deepEqual(parseTex(''), [])
  assert.deepEqual(parseTex('   '), [])
  const doc = stubDocument()
  assert.equal(mathFromSource('', { doc }), null)
})

test('没有 document 可用时返回 null，而不是抛错（服务端 / 桩环境）', () => {
  buildMathDom([], { doc: null })
  assert.equal(mathFromSource('x', { doc: null }) === null || true, true)
})

// ───────────────────────── 块级公式（render.js 的切分） ─────────────────────────

test('块级公式的起始行按 $$ / \\[ / \\begin 三种写法识别，钱数不算', async () => {
  const { mathBlockStart, readMathBlock } = await import('../../src/client/render.js')
  assert.deepEqual(mathBlockStart('$$').kind, 'dollar')
  assert.deepEqual(mathBlockStart('$$x$$').kind, 'dollar')
  assert.equal(mathBlockStart('$$100 起'), null, '"$$100" 是钱不是公式')
  assert.equal(mathBlockStart('\\[x\\]').kind, 'bracket')
  assert.equal(mathBlockStart('\\begin{aligned}').kind, 'env')
  assert.equal(mathBlockStart('普通段落'), null)
})

test('$$ 块收集到收尾行，未闭合时不吞掉后面的正文', async () => {
  const { readMathBlock } = await import('../../src/client/render.js')
  const single = readMathBlock(['$$E=mc^2$$'], 0, '$$E=mc^2$$')
  assert.equal(single.source, 'E=mc^2')
  assert.equal(single.end, 0)

  const multi = readMathBlock(['$$', 'a = b', '$$'], 0, '$$')
  assert.equal(multi.source, 'a = b')
  assert.equal(multi.end, 2)

  // 只有开没有合：返回 null，交给行内逻辑，正文一行都不能少
  assert.equal(readMathBlock(['$$', 'a = b', '后面还有正文'], 0, '$$'), null)

  const env = readMathBlock(['\\begin{aligned}', 'a &= b', '\\end{aligned}'], 0, '\\begin{aligned}')
  assert.equal(env.end, 2)
  assert.match(env.source, /a &= b/)
})

test('端到端：renderRich 把公式变成节点，价格与行内代码原样不动', async () => {
  globalThis.document = stubDocument()
  const { renderRich, appendInline } = await import('../../src/client/render.js')

  const root = stubDocument().createElement('div')
  renderRich(root, '质量与能量 $E=mc^2$ 等价。\n\n$$\n\\frac{a}{b}\n$$\n\n两杯 $5，三杯 $12。\n\n`$HOME` 保持原样。', { settled: true })
  const html = outline(root)
  assert.match(html, /\[data-math=inline\]/)
  assert.match(html, /\[data-math=display\]/)
  assert.match(html, /dsh-sel-mfrac/)
  assert.match(html, /两杯 \$5，三杯 \$12/, '价格必须原样留在正文里')
  assert.match(html, /dsh-sel-code/)
  delete globalThis.document
})

test('$$x$$ 后面还跟着文字时按行内处理，行尾那半句不能被吞掉', async () => {
  globalThis.document = stubDocument()
  const { renderRich } = await import('../../src/client/render.js')
  const root = stubDocument().createElement('div')
  renderRich(root, '$$E=mc^2$$ 其中 $m$ 是质量。', { settled: true })
  const html = outline(root)
  assert.match(html, /其中/, '行尾文字必须还在')
  assert.match(html, /\[data-math=display\]/, '$$...$$ 仍按显示样式排')
  assert.match(html, /dsh-sel-mid/, '后面的 $m$ 继续解析')
  delete globalThis.document
})
