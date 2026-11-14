// ────────────────────── 轻量公式渲染（TeX 子集，零依赖） ──────────────────────
//
// 为什么不用 KaTeX：插件要离线可用（不引 CDN）、小窗里字号/主题色必须跟着面板走，
// 而 KaTeX 还要塞 ~30 个 woff2 字体（打包后 300KB+，且字体缺失就掉成豆腐块）。
// 这里只实现"看得懂"的子集：分式 / 上下标 / 根号 / 希腊字母 / 大大小小算子 /
// 自动缩放括号 / 矩阵与 cases / 重音。认不出来的命令**原样吐回**（`\foo`），
// 而不是静默吞掉——写错的人一眼就能看见，比空白好。
//
// 全 DOM 构建（与 render.js 的约定一致：没有 innerHTML，也不吃用户字符串当标记）。
// 解析（parseTex）与渲染（buildMathDom）分开：解析是纯函数，单测不用桩 DOM。

// ────────────────────────── 符号表 ──────────────────────────

/** 希腊字母（小写按数学惯例斜体，大写直立）。 */
export var GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', varkappa: 'ϰ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
  phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}

/** 非字母符号：v = 字形，c = 间距类别（bin 二元运算 / rel 关系 / op 普通算子）。 */
export var SYMBOLS = {
  times: { v: '×', c: 'bin' }, cdot: { v: '⋅', c: 'bin' }, div: { v: '÷', c: 'bin' },
  pm: { v: '±', c: 'bin' }, mp: { v: '∓', c: 'bin' }, ast: { v: '∗', c: 'bin' },
  star: { v: '⋆', c: 'bin' }, circ: { v: '∘', c: 'bin' }, bullet: { v: '∙', c: 'bin' },
  oplus: { v: '⊕', c: 'bin' }, ominus: { v: '⊖', c: 'bin' }, otimes: { v: '⊗', c: 'bin' },
  odot: { v: '⊙', c: 'bin' }, cup: { v: '∪', c: 'bin' }, cap: { v: '∩', c: 'bin' },
  setminus: { v: '∖', c: 'bin' }, wedge: { v: '∧', c: 'bin' }, land: { v: '∧', c: 'bin' },
  vee: { v: '∨', c: 'bin' }, lor: { v: '∨', c: 'bin' }, neg: { v: '¬', c: 'op' },
  lnot: { v: '¬', c: 'op' }, leq: { v: '≤', c: 'rel' }, le: { v: '≤', c: 'rel' },
  geq: { v: '≥', c: 'rel' }, ge: { v: '≥', c: 'rel' }, neq: { v: '≠', c: 'rel' },
  ne: { v: '≠', c: 'rel' }, approx: { v: '≈', c: 'rel' }, equiv: { v: '≡', c: 'rel' },
  sim: { v: '∼', c: 'rel' }, simeq: { v: '≃', c: 'rel' }, cong: { v: '≅', c: 'rel' },
  propto: { v: '∝', c: 'rel' }, ll: { v: '≪', c: 'rel' }, gg: { v: '≫', c: 'rel' },
  in: { v: '∈', c: 'rel' }, notin: { v: '∉', c: 'rel' }, ni: { v: '∋', c: 'rel' },
  subset: { v: '⊂', c: 'rel' }, subseteq: { v: '⊆', c: 'rel' }, supset: { v: '⊃', c: 'rel' },
  supseteq: { v: '⊇', c: 'rel' }, perp: { v: '⊥', c: 'rel' }, parallel: { v: '∥', c: 'rel' },
  to: { v: '→', c: 'rel' }, rightarrow: { v: '→', c: 'rel' }, leftarrow: { v: '←', c: 'rel' },
  gets: { v: '←', c: 'rel' }, Rightarrow: { v: '⇒', c: 'rel' }, Leftarrow: { v: '⇐', c: 'rel' },
  Leftrightarrow: { v: '⇔', c: 'rel' }, iff: { v: '⟺', c: 'rel' }, implies: { v: '⟹', c: 'rel' },
  mapsto: { v: '↦', c: 'rel' }, uparrow: { v: '↑', c: 'rel' }, downarrow: { v: '↓', c: 'rel' },
  infty: { v: '∞', c: 'op' }, partial: { v: '∂', c: 'op' }, nabla: { v: '∇', c: 'op' },
  forall: { v: '∀', c: 'op' }, exists: { v: '∃', c: 'op' }, emptyset: { v: '∅', c: 'op' },
  varnothing: { v: '∅', c: 'op' }, cdots: { v: '⋯', c: 'op' }, ldots: { v: '…', c: 'op' },
  dots: { v: '…', c: 'op' }, vdots: { v: '⋮', c: 'op' }, ddots: { v: '⋱', c: 'op' },
  prime: { v: '′', c: 'op' }, degree: { v: '°', c: 'op' }, angle: { v: '∠', c: 'op' },
  triangle: { v: '△', c: 'op' }, ell: { v: 'ℓ', c: 'op' }, hbar: { v: 'ℏ', c: 'op' },
  Re: { v: 'ℜ', c: 'op' }, Im: { v: 'ℑ', c: 'op' }, aleph: { v: 'ℵ', c: 'op' },
  langle: { v: '⟨', c: 'op' }, rangle: { v: '⟩', c: 'op' }, lvert: { v: '|', c: 'op' },
  rvert: { v: '|', c: 'op' }, vert: { v: '|', c: 'op' }, mid: { v: '∣', c: 'rel' },
  lVert: { v: '‖', c: 'op' }, rVert: { v: '‖', c: 'op' }, Vert: { v: '‖', c: 'op' },
  lbrace: { v: '{', c: 'op' }, rbrace: { v: '}', c: 'op' }, backslash: { v: '\\', c: 'op' },
  therefore: { v: '∴', c: 'rel' }, because: { v: '∵', c: 'rel' },
}

/** 直立函数名（\sin 之类）。 */
export var FUNCS = 'sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp det dim ker deg gcd hom Pr'.split(' ')

/** 大大小小的算子：既要有极限位置（上下限），又要按显示模式缩放。 */
export var BIGOPS = {
  sum: { v: '∑', big: true }, prod: { v: '∏', big: true }, coprod: { v: '∐', big: true },
  int: { v: '∫', big: true, side: true }, iint: { v: '∬', big: true, side: true },
  iiint: { v: '∭', big: true, side: true }, oint: { v: '∮', big: true, side: true },
  bigcup: { v: '⋃', big: true }, bigcap: { v: '⋂', big: true },
  bigoplus: { v: '⨁', big: true }, bigotimes: { v: '⨂', big: true },
  lim: { v: 'lim', big: false }, liminf: { v: 'lim inf', big: false }, limsup: { v: 'lim sup', big: false },
  max: { v: 'max', big: false }, min: { v: 'min', big: false }, sup: { v: 'sup', big: false },
  inf: { v: 'inf', big: false }, det: { v: 'det', big: false }, gcd: { v: 'gcd', big: false },
  argmax: { v: 'arg max', big: false }, argmin: { v: 'arg min', big: false },
}

/**
 * \overline 这类重音。
 *
 * draw：char 用字形（^ ~ → ¨ ˇ …），bar / dot 交给 CSS 画（border-top / 小圆点）——
 * 因为 ˜ ¯ ˙ 这几个修饰符字形在正文里又小又淡，30px 下几乎看不见（实测过），
 * 用 CSS 画反而更清楚，也不会被字体替换掉。
 */
export var ACCENTS = {
  hat: { mark: '^', draw: 'char', kind: 'above' }, widehat: { mark: '^', draw: 'char', kind: 'above' },
  bar: { draw: 'bar', kind: 'above' }, vec: { mark: '→', draw: 'char', kind: 'above' },
  tilde: { mark: '~', draw: 'char', kind: 'above' }, dot: { draw: 'dot', kind: 'above' },
  ddot: { mark: '¨', draw: 'char', kind: 'above' }, check: { mark: 'ˇ', draw: 'char', kind: 'above' },
  breve: { mark: '˘', draw: 'char', kind: 'above' }, acute: { mark: '´', draw: 'char', kind: 'above' },
  grave: { mark: '`', draw: 'char', kind: 'above' }, overrightarrow: { mark: '→', draw: 'char', kind: 'above' },
  overline: { mark: '', kind: 'overline' }, underline: { mark: '', kind: 'underline' },
}

/** 环境 → 定界符与对齐方式。 */
export var ENVS = {
  matrix: { open: '', close: '', align: 'center' },
  pmatrix: { open: '(', close: ')', align: 'center' },
  bmatrix: { open: '[', close: ']', align: 'center' },
  Bmatrix: { open: '{', close: '}', align: 'center' },
  vmatrix: { open: '|', close: '|', align: 'center' },
  Vmatrix: { open: '‖', close: '‖', align: 'center' },
  smallmatrix: { open: '', close: '', align: 'center', small: true },
  cases: { open: '{', close: '', align: 'left' },
  dcases: { open: '{', close: '', align: 'left' },
  aligned: { open: '', close: '', align: 'aligned' },
  align: { open: '', close: '', align: 'aligned' },
  'align*': { open: '', close: '', align: 'aligned' },
  alignedat: { open: '', close: '', align: 'aligned' },
  split: { open: '', close: '', align: 'aligned' },
  gathered: { open: '', close: '', align: 'center' },
  gather: { open: '', close: '', align: 'center' },
  'gather*': { open: '', close: '', align: 'center' },
  array: { open: '', close: '', align: 'center' },
  equation: { open: '', close: '', align: 'center', transparent: true },
  'equation*': { open: '', close: '', align: 'center', transparent: true },
  displaymath: { open: '', close: '', align: 'center', transparent: true },
}

// ────────────────────────── 解析 ──────────────────────────

var ASCII_LETTER = /[A-Za-z]/
var GREEK_CAPS = { Γ: 1, Δ: 1, Θ: 1, Λ: 1, Ξ: 1, Π: 1, Σ: 1, Υ: 1, Φ: 1, Ψ: 1, Ω: 1 }

/**
 * 把 TeX 子集解析成节点数组（顶层可能含 {k:'break'} / {k:'cell'} 分隔标记，
 * 交给 groupRows 归档）。纯函数：不碰 DOM，单测直接断言结构。
 */
export function parseTex(source) {
  var src = String(source == null ? '' : source)
  var pos = 0

  function peek(n) {
    return src.charAt(pos + (n || 0))
  }
  function eof() {
    return pos >= src.length
  }
  function skipSpace() {
    while (!eof() && /\s/.test(src.charAt(pos))) pos += 1
  }
  /** 读一个命令名：`\alpha` → 'alpha'，`\,` → ','，`\\` → '\\'。 */
  function readCommandName() {
    pos += 1 // 吃掉反斜杠
    if (eof()) return ''
    var ch = peek()
    if (!ASCII_LETTER.test(ch)) {
      pos += 1
      return ch
    }
    var start = pos
    while (!eof() && ASCII_LETTER.test(peek())) pos += 1
    if (peek() === '*') pos += 1 // align* 之类
    return src.slice(start, pos).replace(/\*$/, '')
  }
  /** 读 {...} 里的**原文**（\text 用），支持 \{ \} 转义与一层嵌套。 */
  function readBraceRaw() {
    skipSpace()
    if (peek() !== '{') return ''
    pos += 1
    var depth = 1
    var out = ''
    while (!eof()) {
      var ch = peek()
      if (ch === '\\') {
        pos += 1
        var next = peek()
        if (next === '{' || next === '}' || next === '\\' || next === '%' || next === '$' || next === '&' || next === '_' || next === '#') {
          out += next
          pos += 1
          continue
        }
        out += '\\' + next
        pos += 1
        continue
      }
      if (ch === '{') { depth += 1; out += ch; pos += 1; continue }
      if (ch === '}') {
        depth -= 1
        pos += 1
        if (depth === 0) break
        out += ch
        continue
      }
      out += ch
      pos += 1
    }
    return out
  }
  /** 读定界符（\left( 之后的那一个字符/命令）。 */
  function readDelimiter() {
    skipSpace()
    if (eof()) return ''
    var ch = peek()
    if (ch === '\\') {
      var name = readCommandName()
      var table = { '{': '{', '}': '}', '|': '‖', lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', vert: '|', Vert: '‖', lvert: '|', rvert: '|', lVert: '‖', rVert: '‖' }
      return table[name] !== undefined ? table[name] : ''
    }
    pos += 1
    return ch === '.' ? '' : ch // \left. 是"不画定界符"
  }
  function emptyRow() {
    return { k: 'row', items: [] }
  }

  function charAtom(ch) {
    if (/[0-9]/.test(ch)) return { k: 'num', v: ch }
    if (ASCII_LETTER.test(ch)) return { k: 'id', v: ch }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') return { k: 'bin', v: ch }
    if (ch === '=' || ch === '<' || ch === '>' || ch === ':' || ch === '≤' || ch === '≥') return { k: 'rel', v: ch }
    if (ch === ',' || ch === ';') return { k: 'punct', v: ch }
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '|' || ch === '!' || ch === '?') return { k: 'op', v: ch }
    if (ch === "'") return { k: 'op', v: '′' }
    if (ch === '.' || ch === '~') return { k: 'punct', v: ch }
    // 希腊字母 / CJK / 其它直接写进来的字符：直立显示（TeX 里这些本来也不该斜）
    if (GREEK_CAPS[ch] || /[\u0370-\u03ff]/.test(ch)) return { k: 'id', v: ch, upright: true }
    return { k: 'raw', v: ch }
  }

  /** 参数：{...} 或单个原子。返回 {k:'row', items}。 */
  function parseArg() {
    skipSpace()
    if (eof()) return emptyRow()
    var ch = peek()
    if (ch === '{') {
      pos += 1
      var inner = parseList(null)
      return { k: 'row', items: inner.items }
    }
    if (ch === '\\') {
      var name = readCommandName()
      var node = commandNode(name)
      return { k: 'row', items: node ? [node] : [] }
    }
    if (/[0-9]/.test(ch)) {
      // 一个数字就是一个 token（TeX 语义）：\frac13 是 1/3、x^10 是 x¹0。
      // 要 13 请写花括号 —— 与 KaTeX 一致，不猜。
      pos += 1
      return { k: 'row', items: [{ k: 'num', v: ch }] }
    }
    pos += 1
    return { k: 'row', items: [charAtom(ch)] }
  }

  /** 命令 → 节点。认不出来就原样保留 \name。 */
  function commandNode(name) {
    switch (name) {
      case 'frac':
      case 'dfrac':
      case 'tfrac':
      case 'cfrac': {
        var num = parseArg()
        var den = parseArg()
        return { k: 'frac', num: num, den: den }
      }
      case 'binom': {
        var bn = parseArg()
        var bd = parseArg()
        return { k: 'matrix', rows: [[bn.items], [bd.items]], open: '(', close: ')', align: 'center', tight: true }
      }
      case 'sqrt': {
        skipSpace()
        var index = null
        if (peek() === '[') {
          pos += 1
          var close = src.indexOf(']', pos)
          var raw = close < 0 ? src.slice(pos) : src.slice(pos, close)
          pos = close < 0 ? src.length : close + 1
          index = groupRows(parseTex(raw))
          index = index.length ? { k: 'row', items: index[0][0] } : null
        }
        var body = parseArg()
        return { k: 'sqrt', index: index, body: body }
      }
      case 'text':
      case 'textrm':
      case 'textnormal':
      case 'mbox':
      case 'textstyle':
        return { k: 'text', v: readBraceRaw() }
      case 'mathrm':
      case 'mathbf':
      case 'mathit':
      case 'mathbb':
      case 'mathcal':
      case 'mathsf':
      case 'mathtt':
      case 'operatorname':
      case 'boldsymbol':
      case 'bm':
        return { k: 'style', v: name, body: parseArg() }
      case 'left': {
        var open = readDelimiter()
        var innerList = parseList({ cmds: { right: 1 } })
        if (peek() === '\\') readCommandName() // 吃掉 \right
        var close2 = readDelimiter()
        return { k: 'delim', open: open, close: close2, body: { k: 'row', items: innerList.items } }
      }
      case 'right':
        return null // 漏写的 \right：忽略
      case 'begin': {
        var env = readBraceRaw().trim()
        // array 的环境参数 {cc}
        if (env === 'array') readBraceRaw()
        var body2 = parseList({ cmds: { end: 1 } })
        // 吃掉 \end{env}
        if (peek() === '\\') { readCommandName(); readBraceRaw() }
        var spec = ENVS[env] || { open: '', close: '', align: 'center' }
        var rows = groupRows(body2.items)
        if (spec.transparent && !spec.open && !spec.close) {
          if (rows.length === 1) return { k: 'row', items: rows[0][0] }
          return { k: 'matrix', rows: rows, open: '', close: '', align: spec.align }
        }
        return { k: 'matrix', rows: rows, open: spec.open, close: spec.close, align: spec.align, small: spec.small === true }
      }
      case 'end':
        readBraceRaw()
        return null
      case 'quad':
        return { k: 'space', w: 1 }
      case 'qquad':
        return { k: 'space', w: 2 }
      case ',':
      case ':':
      case 'thinspace':
        return { k: 'space', w: 0.17 }
      case ';':
        return { k: 'space', w: 0.28 }
      case '!':
        return { k: 'space', w: -0.17 }
      case ' ':
      case 'nobreakspace':
        return { k: 'space', w: 0.3 }
      case '\\':
      case 'newline':
        return { k: 'break' }
      case '{':
        return { k: 'op', v: '{' }
      case '}':
        return { k: 'op', v: '}' }
      case '%':
        return { k: 'op', v: '%' }
      case '$':
        return { k: 'op', v: '$' }
      case '&':
        return { k: 'op', v: '&' }
      case '_':
        return { k: 'op', v: '_' }
      case '#':
        return { k: 'op', v: '#' }
      default:
        break
    }
    if (GREEK[name]) return { k: 'id', v: GREEK[name], upright: GREEK_CAPS[GREEK[name]] === 1 }
    if (SYMBOLS[name]) return { k: SYMBOLS[name].c, v: SYMBOLS[name].v }
    if (BIGOPS[name]) return { k: 'bigop', v: BIGOPS[name].v, big: BIGOPS[name].big !== false, side: BIGOPS[name].side === true, sub: null, sup: null }
    if (FUNCS.indexOf(name) >= 0) return { k: 'fn', v: name }
    if (ACCENTS[name]) {
      var acc = ACCENTS[name]
      if (acc.kind === 'overline' || acc.kind === 'underline') return { k: 'accent', kind: acc.kind, body: parseArg() }
      return { k: 'accent', kind: acc.kind, mark: acc.mark || '', draw: acc.draw || 'char', body: parseArg() }
    }
    return { k: 'raw', v: '\\' + name }
  }

  /** 上下标：既能接普通原子，也能给 ∑/lim 当上下限。 */
  function attachScripts(node) {
    for (;;) {
      var save = pos
      skipSpace()
      var ch = peek()
      if (ch !== '^' && ch !== '_') {
        pos = save
        return node
      }
      pos += 1
      var arg = parseArg()
      if (node.k === 'bigop') {
        if (ch === '^') node.sup = arg
        else node.sub = arg
        continue
      }
      // 已经包成 script 的直接复用，否则 x_i^2 会套两层（第二层只剩上标，下标丢了）
      if (node.k !== 'script') node = { k: 'script', base: node, sup: null, sub: null }
      if (ch === '^') node.sup = arg
      else node.sub = arg
    }
  }

  /** 列表解析。stop = {chars, cmds}；命中时不吞掉停止符，由调用方决定。 */
  function parseList(stop) {
    var items = []
    for (;;) {
      skipSpace()
      if (eof()) return { items: items, stop: 'eof' }
      var ch = peek()
      if (ch === '}') {
        pos += 1
        return { items: items, stop: '}' }
      }
      if (stop && stop.chars && stop.chars.indexOf(ch) >= 0) {
        pos += 1
        return { items: items, stop: ch }
      }
      if (ch === '&') {
        pos += 1
        items.push({ k: 'cell' })
        continue
      }
      if (ch === '^' || ch === '_') {
        // 前面没有底数（"{^2}" 这种）——造个空底数，别把符号丢了
        pos += 1
        var arg = parseArg()
        var base = { k: 'row', items: [] }
        items.push(attachScripts(ch === '^' ? { k: 'script', base: base, sup: arg, sub: null } : { k: 'script', base: base, sup: null, sub: arg }))
        continue
      }
      var node = null
      if (ch === '\\') {
        var save = pos
        var name = readCommandName()
        if (stop && stop.cmds && stop.cmds[name]) {
          pos = save // 让调用方自己读 \right / \end
          return { items: items, stop: name }
        }
        node = commandNode(name)
        if (!node) continue
        if (node.k === 'break' || node.k === 'cell') {
          items.push(node)
          continue
        }
      } else if (/[0-9]/.test(ch)) {
        var startNum = pos
        while (!eof() && /[0-9.]/.test(peek())) pos += 1
        node = { k: 'num', v: src.slice(startNum, pos) }
      } else if (ASCII_LETTER.test(ch)) {
        // 连续字母合成一个斜体串（TeX 里是一个个变量，视觉上没差别）
        var startWord = pos
        while (!eof() && ASCII_LETTER.test(peek())) pos += 1
        node = { k: 'id', v: src.slice(startWord, pos) }
      } else {
        pos += 1
        node = charAtom(ch)
      }
      items.push(attachScripts(node))
    }
  }

  return parseList(null).items
}

/** 把 break/cell 标记归档成「行 → 单元格 → 节点数组」。 */
export function groupRows(items) {
  var rows = [[]]
  var cells = [rows[0]]
  for (var i = 0; i < items.length; i += 1) {
    var item = items[i]
    if (item.k === 'break') {
      rows.push([])
      continue
    }
    if (item.k === 'cell') {
      rows[rows.length - 1].push([])
      continue
    }
    var row = rows[rows.length - 1]
    if (!row.length) row.push([])
    row[row.length - 1].push(item)
  }
  // 去掉尾部空行 / 空单元格（$$...\\ 结尾很常见）
  for (var r = rows.length - 1; r >= 0; r -= 1) {
    var cellsOfRow = rows[r]
    for (var c = cellsOfRow.length - 1; c >= 0; c -= 1) if (!cellsOfRow[c].length) cellsOfRow.splice(c, 1)
    if (!cellsOfRow.length) rows.splice(r, 1)
  }
  return rows
}

// ────────────────────────── 行内公式识别 ──────────────────────────

/** 公式体里至少要有一个"一看就是数学"的字符，避免把 $强调$ 当公式。 */
var MATHY = /[\\^_{}=+*/<>|≤≥≠≈∑∏∫√∞∂∇∈∀∃αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ]/

function mathyBody(text) {
  if (!text) return false
  if (text.length > 240) return false
  if (/[\u4e00-\u9fa5]/.test(text)) return false // 中文用 $...$ 强调的场景一律不当公式
  if (!/^[\sA-Za-z0-9.,:;'!?()\[\]{}<>+\-*/=^_|&%~\\#αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ]*$/.test(text)) return false
  return MATHY.test(text)
}

/**
 * 把一行文本切成 text / math 片段。
 *
 * 边界规则（与 KaTeX auto-render 同源，专治"$5 和 $10"这种价格误判）：
 * 开 `$` 后不许紧跟空白或数字后的第二个 $；闭 `$` 前不许是空白、后不许紧跟数字。
 */
export function splitInlineMath(text) {
  var source = String(text == null ? '' : text)
  var out = []
  var buffer = ''
  var i = 0
  while (i < source.length) {
    var ch = source.charAt(i)
    if (ch === '\\') {
      // 转义的 \$ 永远不是定界符
      buffer += source.substr(i, 2)
      i += 2
      continue
    }
    if (ch !== '$') {
      buffer += ch
      i += 1
      continue
    }
    var isDisplay = source.charAt(i + 1) === '$'
    var open = isDisplay ? 2 : 1
    var close = findClose(source, i + open)
    if (close < 0) {
      buffer += ch
      i += 1
      continue
    }
    var body = source.slice(i + open, close)
    if (body.indexOf('\n') >= 0 || !mathyBody(body)) {
      buffer += ch
      i += 1
      continue
    }
    if (buffer) out.push({ text: buffer, math: false })
    buffer = ''
    out.push({ text: body, math: true, display: isDisplay })
    i = close + (isDisplay ? 2 : 1)
  }
  if (buffer) out.push({ text: buffer, math: false })
  return out
}

/** 从 start 起找一个合法的闭定界符；找不到返回 -1。 */
function findClose(source, start) {
  var quote = ''
  for (var j = start; j < source.length; j += 1) {
    var ch = source.charAt(j)
    if (ch === '\\') {
      j += 1
      continue
    }
    if (ch === '\n' || ch === '$') {
      if (ch === '\n') return -1
      // 闭定界符：前面不能是空白，后面不能紧跟数字
      var before = source.charAt(j - 1)
      var after = source.charAt(j + 1)
      var doubleClose = source.charAt(j + 1) === '$'
      if (before === ' ') return -1
      if (doubleClose) {
        if (source.charAt(j + 2) >= '0' && source.charAt(j + 2) <= '9') return -1
        return j
      }
      if (after >= '0' && after <= '9') return -1
      return j
    }
    if (ch === '"' || ch === "'") {
      if (!quote) quote = ch
      else if (quote === ch) quote = ''
    }
  }
  return -1
}

// ────────────────────────── 渲染 ──────────────────────────

var DISPLAY_FONT = '"Latin Modern Math","STIX Two Math","Cambria Math",Cambria,Times,serif'

function make(doc, tag, cls, text) {
  var node = doc.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

/** 这个节点会不会把行撑高（决定括号要放大几档）。 */
export function nodeHeight(node) {
  if (!node) return 1
  switch (node.k) {
    case 'frac': return 2.1
    case 'sqrt': return 1.6
    case 'bigop': return node.big ? 1.7 : 1.2
    case 'matrix': return 1 + Math.max(0, node.rows.length - 1) * 0.75
    case 'delim': return nodeHeight(node.body) + 0.2
    case 'script': return Math.max(nodeHeight(node.base), 1.15)
    case 'accent': return nodeHeight(node.body) + 0.2
    case 'row': {
      var max = 1
      for (var i = 0; i < node.items.length; i += 1) max = Math.max(max, nodeHeight(node.items[i]))
      return max
    }
    case 'style': return nodeHeight(node.body)
    default: return 1
  }
}

function scaleFor(height) {
  if (height >= 3.2) return 2.6
  if (height >= 2.4) return 2.2
  if (height >= 1.9) return 1.85
  if (height >= 1.4) return 1.5
  if (height >= 1.05) return 1.18
  return 1
}

/** 渲染一组节点（行内流）。 */
function fill(box, items, doc, upright) {
  for (var i = 0; i < items.length; i += 1) {
    var node = items[i]
    if (!node) continue
    var built = renderNode(node, doc, upright, items, i)
    if (built) box.appendChild(built)
  }
  return box
}

function renderRow(node, doc, upright) {
  var span = make(doc, 'span', 'dsh-sel-mrow')
  return fill(span, node.items || [], doc, upright)
}

function renderFrac(node, doc, upright) {
  var box = make(doc, 'span', 'dsh-sel-mfrac')
  var num = make(doc, 'span', 'dsh-sel-mfracn')
  var den = make(doc, 'span', 'dsh-sel-mfracd')
  fill(num, node.num.items || [], doc, upright)
  fill(den, node.den.items || [], doc, upright)
  box.appendChild(num)
  box.appendChild(den)
  return box
}

function renderSqrt(node, doc, upright) {
  var box = make(doc, 'span', 'dsh-sel-msqrt')
  if (node.index) {
    var index = make(doc, 'span', 'dsh-sel-mindex')
    fill(index, node.index.items || [], doc, upright)
    box.appendChild(index)
  }
  box.appendChild(make(doc, 'span', 'dsh-sel-mrad', '√'))
  var body = make(doc, 'span', 'dsh-sel-mradicand')
  fill(body, node.body.items || [], doc, upright)
  box.appendChild(body)
  return box
}

function renderScript(node, doc, upright) {
  var box = make(doc, 'span', 'dsh-sel-mbase')
  box.appendChild(renderNode(node.base, doc, upright, null, -1))
  if (node.sup && node.sub) {
    var stack = make(doc, 'span', 'dsh-sel-mscripts')
    var up = make(doc, 'span', 'dsh-sel-msup')
    var low = make(doc, 'span', 'dsh-sel-msub')
    fill(up, node.sup.items || [], doc, upright)
    fill(low, node.sub.items || [], doc, upright)
    stack.appendChild(up)
    stack.appendChild(low)
    box.appendChild(stack)
    return box
  }
  if (node.sup) {
    var only = make(doc, 'span', 'dsh-sel-msup dsh-sel-msolo')
    fill(only, node.sup.items || [], doc, upright)
    box.appendChild(only)
  } else if (node.sub) {
    var onlySub = make(doc, 'span', 'dsh-sel-msub dsh-sel-msolo')
    fill(onlySub, node.sub.items || [], doc, upright)
    box.appendChild(onlySub)
  }
  return box
}

function renderBigop(node, doc, upright) {
  // 积分号把上下限挂右边（TeX 的 \int_a^b），∑/∏/lim 才是上下堆叠
  var side = node.side === true
  var cls = node.big ? 'dsh-sel-mbigop' : 'dsh-sel-mbigop dsh-sel-mbigop-text'
  if (side) cls += ' dsh-sel-mbigop-side'
  var box = make(doc, 'span', cls)
  var glyph = make(doc, 'span', 'dsh-sel-mglyph', node.v)
  if (!side) {
    if (node.sup) {
      var sup = make(doc, 'span', 'dsh-sel-mlimit dsh-sel-mlimit-top')
      fill(sup, node.sup.items || [], doc, upright)
      box.appendChild(sup)
    }
    box.appendChild(glyph)
    if (node.sub) {
      var sub = make(doc, 'span', 'dsh-sel-mlimit dsh-sel-mlimit-bottom')
      fill(sub, node.sub.items || [], doc, upright)
      box.appendChild(sub)
    }
    return box
  }
  box.appendChild(glyph)
  if (node.sup || node.sub) {
    var stack = make(doc, 'span', 'dsh-sel-mbigop-side-limits')
    var top = make(doc, 'span', 'dsh-sel-mlimit dsh-sel-mlimit-top')
    var bottom = make(doc, 'span', 'dsh-sel-mlimit dsh-sel-mlimit-bottom')
    fill(top, (node.sup && node.sup.items) || [], doc, upright)
    fill(bottom, (node.sub && node.sub.items) || [], doc, upright)
    if (node.sup) stack.appendChild(top)
    if (node.sub) stack.appendChild(bottom)
    box.appendChild(stack)
  }
  return box
}

function delimiterSpan(ch, height, doc, cls) {
  var span = make(doc, 'span', 'dsh-sel-mdelim' + (cls ? ' ' + cls : ''), ch)
  var scale = scaleFor(height)
  if (scale > 1) {
    span.setAttribute('data-big', '1')
    span.style.transform = 'scaleY(' + scale + ')'
  }
  return span
}

function renderDelim(node, doc, upright) {
  var height = nodeHeight(node.body)
  var box = make(doc, 'span', 'dsh-sel-mdelimwrap')
  if (node.open) box.appendChild(delimiterSpan(node.open, height, doc, 'dsh-sel-mdelim-open'))
  var inner = make(doc, 'span', 'dsh-sel-mdelimbase')
  fill(inner, node.body.items || [], doc, upright)
  box.appendChild(inner)
  if (node.close) box.appendChild(delimiterSpan(node.close, height, doc, 'dsh-sel-mdelim-close'))
  return box
}

function renderMatrix(node, doc, upright) {
  var wrap = make(doc, 'span', 'dsh-sel-mmatrix' + (node.small ? ' dsh-sel-mmatrix-small' : ''))
  var rows = node.rows || []
  var cols = 0
  for (var r = 0; r < rows.length; r += 1) cols = Math.max(cols, rows[r].length)
  var openH = 1 + Math.max(0, rows.length - 1) * 0.85
  if (node.open) wrap.appendChild(delimiterSpan(node.open, openH, doc, 'dsh-sel-mdelim-open'))

  var grid = make(doc, 'span', 'dsh-sel-mgrid')
  grid.style.gridTemplateColumns = 'repeat(' + Math.max(1, cols) + ',auto)'
  if (node.align === 'aligned') grid.setAttribute('data-align', 'aligned')
  for (var r2 = 0; r2 < rows.length; r2 += 1) {
    for (var c = 0; c < cols; c += 1) {
      var cell = make(doc, 'span', 'dsh-sel-mcell')
      var items = rows[r2][c] || []
      fill(cell, items, doc, upright)
      // aligned：第 1 列右对齐、第 2 列左对齐（和 align 环境的 & 习惯一致）
      if (node.align === 'left') cell.setAttribute('data-left', '1')
      else if (node.align === 'aligned') cell.setAttribute(c % 2 === 0 ? 'data-right' : 'data-left', '1')
      grid.appendChild(cell)
    }
  }
  wrap.appendChild(grid)
  if (node.close) wrap.appendChild(delimiterSpan(node.close, openH, doc, 'dsh-sel-mdelim-close dsh-sel-mdelim-close2'))
  return wrap
}

function renderAccent(node, doc, upright) {
  if (node.kind === 'overline' || node.kind === 'underline') {
    var line = make(doc, 'span', node.kind === 'overline' ? 'dsh-sel-mover' : 'dsh-sel-munder')
    fill(line, node.body.items || [], doc, upright)
    return line
  }
  var box = make(doc, 'span', 'dsh-sel-macc')
  var mark = make(doc, 'span', 'dsh-sel-maccmark', node.draw === 'char' ? node.mark || '' : '')
  if (node.draw) mark.setAttribute('data-draw', node.draw)
  box.appendChild(mark)
  var base = make(doc, 'span', 'dsh-sel-maccbase')
  fill(base, node.body.items || [], doc, upright)
  box.appendChild(base)
  return box
}

function renderStyle(node, doc, upright) {
  var cls = 'dsh-sel-mstyle'
  if (node.v === 'mathbf' || node.v === 'boldsymbol' || node.v === 'bm') cls += ' dsh-sel-mbold'
  if (node.v === 'mathbb' || node.v === 'mathcal' || node.v === 'mathsf' || node.v === 'mathtt') cls += ' dsh-sel-mupright'
  var box = make(doc, 'span', cls)
  var nextUpright = upright || cls.indexOf('dsh-sel-mupright') >= 0 || node.v === 'mathrm' || node.v === 'operatorname'
  if (node.v === 'operatorname') box.setAttribute('data-op', '1')
  fill(box, node.body.items || [], doc, nextUpright)
  return box
}

var INLINE_CLASS = { op: 'dsh-sel-mop', bin: 'dsh-sel-mbin', rel: 'dsh-sel-mrel', punct: 'dsh-sel-mpunct' }

function renderNode(node, doc, upright, list, index) {
  if (!node) return null
  switch (node.k) {
    case 'id': {
      var id = make(doc, 'span', upright || node.upright ? 'dsh-sel-mid dsh-sel-mupright' : 'dsh-sel-mid', node.v)
      return id
    }
    case 'num':
      return make(doc, 'span', 'dsh-sel-mnum', node.v)
    case 'fn':
      return make(doc, 'span', 'dsh-sel-mfn', node.v)
    case 'text':
      return make(doc, 'span', 'dsh-sel-mtext', node.v)
    case 'raw':
      return make(doc, 'span', 'dsh-sel-mraw', node.v)
    case 'space': {
      var sp = make(doc, 'span', 'dsh-sel-mspace')
      if (node.w < 0) sp.style.marginLeft = node.w + 'em'
      else sp.style.width = node.w + 'em'
      return sp
    }
    case 'row':
      return renderRow(node, doc, upright)
    case 'frac':
      return renderFrac(node, doc, upright)
    case 'sqrt':
      return renderSqrt(node, doc, upright)
    case 'script':
      return renderScript(node, doc, upright)
    case 'bigop':
      return renderBigop(node, doc, upright)
    case 'delim':
      return renderDelim(node, doc, upright)
    case 'matrix':
      return renderMatrix(node, doc, upright)
    case 'accent':
      return renderAccent(node, doc, upright)
    case 'style':
      return renderStyle(node, doc, upright)
    case 'op':
    case 'bin':
    case 'rel':
    case 'punct': {
      var span = make(doc, 'span', INLINE_CLASS[node.k], node.v)
      // 一元负号/正号：紧跟在"不可能是右操作数"的东西后面时不占左边距
      if (node.k === 'bin' && list && index === 0) span.className += ' dsh-sel-munary'
      else if (node.k === 'bin' && list) {
        var prev = list[index - 1]
        if (prev && (prev.k === 'op' || prev.k === 'bin' || prev.k === 'rel' || prev.k === 'punct' || prev.k === 'break' || prev.k === 'cell')) span.className += ' dsh-sel-munary'
      }
      return span
    }
    default:
      return null
  }
}

/** 行 → 网格；单行单列时直接平铺（省一层盒子，行内公式跟文字对齐更好）。 */
function renderRows(rows, doc, display) {
  if (!rows.length) return make(doc, 'span', 'dsh-sel-mrow')
  if (rows.length === 1 && rows[0].length <= 1) {
    var only = make(doc, 'span', 'dsh-sel-mrow')
    fill(only, rows[0][0] || [], doc, false)
    return only
  }
  var cols = 0
  var aligned = false
  for (var r = 0; r < rows.length; r += 1) {
    cols = Math.max(cols, rows[r].length)
    if (rows[r].length > 1) aligned = true
  }
  var grid = make(doc, 'span', 'dsh-sel-mgrid')
  grid.style.gridTemplateColumns = 'repeat(' + Math.max(1, cols) + ',auto)'
  if (aligned) grid.setAttribute('data-align', 'aligned')
  for (var r2 = 0; r2 < rows.length; r2 += 1) {
    for (var c = 0; c < cols; c += 1) {
      var cell = make(doc, 'span', 'dsh-sel-mcell')
      fill(cell, rows[r2][c] || [], doc, false)
      if (aligned) cell.setAttribute(c % 2 === 0 ? 'data-right' : 'data-left', '1')
      grid.appendChild(cell)
    }
  }
  return grid
}

/**
 * 公式 DOM。
 *
 * @param {any[]} rows groupRows() 的结果
 * @param {{doc?: Document, display?: boolean}} [opts]
 */
export function buildMathDom(rows, opts) {
  var options = opts || {}
  var doc = options.doc || (typeof document !== 'undefined' ? document : null)
  if (!doc) return null
  var display = options.display === true
  var root = make(doc, display ? 'div' : 'span', 'dsh-sel-math' + (display ? ' dsh-sel-math-display' : ''))
  root.style.fontFamily = DISPLAY_FONT
  var inner = display ? make(doc, 'span', 'dsh-sel-mathbody') : root
  inner.appendChild(renderRows(rows, doc, display))
  if (display) root.appendChild(inner)
  root.setAttribute('data-math', display ? 'display' : 'inline')
  return root
}

/** 一步到位：源码 → DOM。空源码返回 null（调用方退回纯文本）。 */
export function mathFromSource(source, opts) {
  var rows = groupRows(parseTex(source))
  if (!rows.length) return null
  return buildMathDom(rows, opts)
}
