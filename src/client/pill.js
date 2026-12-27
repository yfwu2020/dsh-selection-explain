import { createPillState } from './state.js'
import { PILL_POS, PILL_BALL_SIZE, PILL_HEIGHT, PILL_FALLBACK_MAX, PILL_STAR_EASE, PILL_STAR_TIP_END, PILL_STAR_BODY_START, PILL_STAR_SAMPLES, PILL_STAR_POP, PILL_STAR_TWIST, PILL_MORPH_MS, createPreferences, PILL_DRAG_SLOP, PILL_SNAP_RADIUS, PILL_SNAP_MS, PILL_DOCK_GAP, PILL_DOCK_MAX, PILL_DOCK_MIN, PILL_DOCK_ZONE, PILL_DOCK_CACHE_MS, HISTORY } from './constants.js'
import { clamp } from './dom.js'

/** pill state and operations; dependencies are supplied as live node/callback accessors. */
/** @param {import('./controller-contracts.js').PillEnv} env */
export function createPillController(env) {
  var interaction = env.interaction || createPillState()
  var preferences = env.preferences || createPreferences()

  /** 右下角原生浮层（见 dockRects）的探测缓存 —— 重排很频繁，不做重复的几何测量。 */
  var dockCacheAt = 0
  var dockCacheRects = null
  /** 胶囊矩形底下的浮层探测缓存（见 blockersUnder）：同一块矩形短时间内不重复命中测试。 */
  var blockerCacheAt = 0
  var blockerCacheKey = ''
  var blockerCacheRects = []

  /** 胶囊左侧那截"最近一次划的是什么"（太长就截断）。 */
  function pillSnippet() {
    // 截图对话：优先用模型起的标题；还没生成时才退回用户问的那句话
    var title = env.state.shotTitle ? String(env.state.shotTitle) : ''
    title = title.replace(/\s+/g, ' ').trim()
    var text = title || (env.state.payload && env.state.payload.text ? String(env.state.payload.text) : '')
    text = text.replace(/\s+/g, ' ').trim()
    if (!text) return ''
    return text.length > 12 ? text.slice(0, 12) + '…' : text
  }

  /** 胶囊状态：进行中报阶段 + 秒数，其余报结果状态。tone 决定圆点颜色。 */
  function pillStatus() {
    if (env.state.asking) {
      var askingFor = env.state.askingStartedAt ? ((Date.now() - env.state.askingStartedAt) / 1000).toFixed(1) + 's' : ''
      return { tone: 'busy', text: '追问中 ' + askingFor }
    }
    if (env.state.phase === 'loading' || env.state.phase === 'streaming') {
      var label = env.state.toolBusy ? '检索中' : env.state.stage === 'detail' ? '详解中' : env.state.chars > 0 ? '生成中' : '翻译中'
      var seconds = env.state.startedAt ? ((Date.now() - env.state.startedAt) / 1000).toFixed(1) + 's' : ''
      return { tone: 'busy', text: label + ' ' + seconds }
    }
    if (env.state.phase === 'error') return { tone: 'error', text: '失败' }
    if (env.state.phase === 'paused') return { tone: 'paused', text: '已停止' }
    if (env.state.phase === 'done') {
      var rounds = 0
      for (var i = 0; i < env.state.turns.length; i += 1) if (env.state.turns[i].role === 'user') rounds += 1
      return { tone: 'done', text: rounds > 0 ? '完成 · ' + rounds + ' 轮' : '完成' }
    }
    return { tone: 'idle', text: '就绪' }
  }

  /** 画胶囊（只在文本真的变了才写 DOM，避免每帧动布局）。 */
  function paintPill() {
    var status = pillStatus()
    var snippet = pillSnippet()
    var name = snippet || '划词解读'
    var meta = '· ' + status.text
    if (env.pillName.textContent !== name) env.pillName.textContent = name
    if (env.pillMeta.textContent !== meta) env.pillMeta.textContent = meta
    if (env.pill.getAttribute('data-tone') !== status.tone) env.pill.setAttribute('data-tone', status.tone)
    env.pill.setAttribute('data-open', env.panelOpen ? '1' : '0')
    // 和费用胶囊一样的小三角：▴ 收起状态可展开，▾ 已展开
    var caret = env.panelOpen ? '▾' : '▴'
    if (env.pillCaret.textContent !== caret) env.pillCaret.textContent = caret
    env.pill.title = [
      snippet ? (env.state.shotTitle ? '最近一次截图：' : '最近一次划词：') + snippet : '还没有划过词',
      status.text,
      env.panelOpen ? '点击收起小窗' : '点击回到这个小窗',
      '可拖动（拖到右下角附近会吸附回去）',
    ].join('｜')
    // 画一次就算一次活动：状态在变（翻译中/生成中/完成）时不该被收成小球，也顺便重置静置计时
    notePillActivity()
  }

  /**
   * 右下角还"浮"着哪些原生小控件（视口矩形数组）；没有就是空数组。
   *
   * 为什么需要：DSH 0.3 起，原生 inspector 在右下角钉了一枚 34×34 的仪表按钮
   * （点开是「卡顿采样」）。它不在 dsh-spend 那套契约里 —— 以前只认费用胶囊、
   * 量不到就贴 20/20，正好和它叠着。DSH 0.4 又把它从 `position:fixed` 改成了
   * 「fixed 的整列轨道里放一枚 absolute 的按钮」（还能沿轨道拖动）—— 只认自身
   * `position:fixed` 的旧判据当场失效，所以这里改成认「浮着的小盒子」：
   *   自己或最近的定位祖先（fixed / absolute / sticky）是 12–140px 的小盒子。
   * 以后它再换定位写法、换个包渲染，只要还是"角落里浮着的一枚小控件"就认得出来。
   *
   * 判据刻意**不写死类名/尺寸**（那是别人包的内部实现，改版就变），只认"行为"：
   *   · 命中右下角那几个探针点（elementsFromPoint，能穿过我们自己那层 pointer-events:none 的图层）；
   *   · 它是宿主 `shell.overlay`（[data-shell-overlay]）插槽里的小控件，或自己/最近的
   *     定位祖先是小巧的浮层 —— 定位写法换了也认得出（见 dockWidgetOf）；
   *   · 小巧（PILL_DOCK_MIN–PILL_DOCK_MAX 见方）：抽屉、面板、整层蒙版都不算；
   *   · 右边缘和下边缘都贴着角落（≤ PILL_DOCK_ZONE）；
   *   · 不是我们自己的 DOM，也不是输入框（角落里的 textarea 不是"浮层按钮"）。
   * 结果缓存 PILL_DOCK_CACHE_MS：它挂在每次重排上，不能每次都做一套几何测量。
   */
  function dockRects() {
    var now = Date.now()
    if (dockCacheRects && now - dockCacheAt < PILL_DOCK_CACHE_MS) return dockCacheRects
    var rects = []
    if (typeof document.elementsFromPoint === 'function') {
      var W = window.innerWidth
      var H = window.innerHeight
      // 探针点按"离右下角多少像素"给：6 个点覆盖常见贴角按钮（16–70px 那一圈）
      var spots = [[26, 26], [44, 26], [68, 26], [26, 44], [26, 68], [44, 44]]
      for (var s = 0; s < spots.length; s += 1) {
        var stack = null
        try {
          stack = document.elementsFromPoint(W - spots[s][0], H - spots[s][1])
        } catch (error) {
          stack = null
        }
        if (!stack) continue
        for (var i = 0; i < stack.length; i += 1) {
          var box = dockWidgetOf(stack[i])
          if (!box) continue
          if (W - box.right > PILL_DOCK_ZONE || H - box.bottom > PILL_DOCK_ZONE) continue
          pushDockRect(rects, box)
          // 一条探针只认最上面那枚：下面的页面正文 / 容器不是"浮层"
          break
        }
      }
    }
    dockCacheRects = rects
    dockCacheAt = now
    return rects
  }

  /** 同一个节点会被多个探针点命中：按几何去重。 */
  function pushDockRect(list, rect) {
    for (var i = 0; i < list.length; i += 1) {
      var r = list[i]
      if (Math.abs(r.left - rect.left) < 1 && Math.abs(r.top - rect.top) < 1 && Math.abs(r.right - rect.right) < 1 && Math.abs(r.bottom - rect.bottom) < 1) return
    }
    list.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
  }

  /** 是不是我们自己的 DOM（胶囊、浮标、面板……都挂在 .dsh-sel-layer 里）。 */
  function isOwnNode(node) {
    try {
      return !!(node.closest && node.closest('.dsh-sel-layer'))
    } catch (error) {
      return false
    }
  }

  /** 元素本身是不是"浮"出来的（fixed / absolute / sticky）；static / relative 属于正常文档流。 */
  function isFloatingNode(node) {
    try {
      var style = window.getComputedStyle(node)
      if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
      return style.position === 'fixed' || style.position === 'absolute' || style.position === 'sticky'
    } catch (error) {
      return false
    }
  }

  /**
   * 从命中节点往上找它所属的"浮着的小控件"，返回视口矩形；不是浮层就是 null。
   *
   * 关键在"往上找"：DSH 0.4 的 inspector 按钮自身是 `position:absolute`（34×34），
   * 外面套着一整列 `position:fixed; pointer-events:none` 的轨道（34×整屏高）。
   * 只看命中节点自身的 position 会漏掉它，只看父节点又会因为轨道太大被 PILL_DOCK_MAX 过滤。
   * 所以逐级往上：哪一级自己定位了、又是个小盒子，哪一级就是那枚浮层控件。
   * 输入框不算（角落里的 textarea 是在打字，不是"浮层按钮"）。
   */
  function dockWidgetOf(node, seen) {
    if (!node || node.nodeType !== 1) return null
    var tag = node.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return null
    if (isOwnNode(node)) return null
    // 宿主自己的浮层插槽 `shell.overlay`（DSH 布局层里带 data-shell-overlay 的那层）：
    // 里面挂的就是"钉在界面上的浮层控件"（inspector 那枚按钮 0.3/0.4 都在这里）。
    // 这是比"定位写法"更稳的契约：以后宿主把它改成 flex 摆放的普通按钮（自身 static、
    // 没有小盒子的定位祖先），照样认得出来 —— 只看它是不是这层里的一个小控件。
    try {
      var overlay = node.closest ? node.closest('[data-shell-overlay]') : null
      var control = overlay && node.closest ? node.closest('button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [tabindex]') : null
      if (overlay && control && overlay.contains(control)) {
        var controlRect = control.getBoundingClientRect()
        if (
          controlRect.width >= PILL_DOCK_MIN &&
          controlRect.height >= PILL_DOCK_MIN &&
          controlRect.width <= PILL_DOCK_MAX &&
          controlRect.height <= PILL_DOCK_MAX
        ) {
          return { left: controlRect.left, top: controlRect.top, right: controlRect.right, bottom: controlRect.bottom }
        }
      }
    } catch (error) {
      /* noop */
    }
    var el = node
    for (var depth = 0; el && el.nodeType === 1 && depth < 12; depth += 1) {
      if (seen) {
        if (seen.has(el)) return null
        seen.add(el)
      }
      if (isOwnNode(el)) return null
      if (el === document.body || el === document.documentElement) return null
      var rect = el.getBoundingClientRect()
      if (
        rect.width >= PILL_DOCK_MIN &&
        rect.height >= PILL_DOCK_MIN &&
        rect.width <= PILL_DOCK_MAX &&
        rect.height <= PILL_DOCK_MAX &&
        isFloatingNode(el)
      ) {
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
      }
      el = el.parentElement
    }
    return null
  }

  /**
   * 胶囊这块矩形下面压着的"别人家浮层"（视口矩形数组）。
   *
   * 比 dockRects 的固定探针点更彻底：直接问浏览器"这块地方现在盖着谁"
   * （elementsFromPoint），不管对方是 fixed、absolute、藏在轨道里，还是以后又换成别的
   * 结构、挪到别的位置，只要几何上真被胶囊压住就会命中。不写死类名/探针坐标。
   * 按宽高自动分列分行（间距 ≤ PILL_DOCK_MIN）：浮层控件的最小边也有 PILL_DOCK_MIN，
   * 采样够密就漏不掉；200px 宽的胶囊约十几列 × 三四行。
   * 传进来的 rect 可以只有 left/top/right/bottom 四边，宽高从这里自己推。
   */
  function blockersUnder(rect) {
    var out = []
    if (!rect) return out
    var left = rect.left
    var top = rect.top
    var right = rect.right
    var bottom = rect.bottom
    var width = rect.width !== undefined ? rect.width : right - left
    var height = rect.height !== undefined ? rect.height : bottom - top
    if (!(width > 0) || !(height > 0)) return out
    if (typeof document.elementsFromPoint !== 'function') return out
    var key = [Math.round(left), Math.round(top), Math.round(right), Math.round(bottom)].join(',')
    var now = Date.now()
    if (blockerCacheKey === key && blockerCacheAt && now - blockerCacheAt < PILL_DOCK_CACHE_MS) return blockerCacheRects
    var step = PILL_DOCK_MIN
    var cols = Math.max(2, Math.ceil(width / step) + 1)
    var rows = Math.max(2, Math.ceil(height / step) + 1)
    var padX = Math.min(4, width / 4)
    var padY = Math.min(4, height / 4)
    // 同一枚浮层会在很多采样点反复命中：一次探测里把"已经走过的祖先"记下来，
    // 每个节点最多看一次（否则 10 层栈 × 10 层祖先就白算 100 次）。
    var seen = typeof Set === 'function' ? new Set() : null
    for (var c = 0; c < cols; c += 1) {
      var x = left + padX + (c * (width - padX * 2)) / (cols - 1)
      for (var r = 0; r < rows; r += 1) {
        var y = top + padY + (r * (height - padY * 2)) / (rows - 1)
        var stack = null
        try {
          stack = document.elementsFromPoint(x, y)
        } catch (error) {
          stack = null
        }
        if (!stack) continue
        for (var i = 0; i < stack.length; i += 1) {
          var box = dockWidgetOf(stack[i], seen)
          if (!box) continue
          // 采样点在圆角外 / 只是擦边：要真的有面积重叠才算
          if (box.right <= left + 1 || box.left >= right - 1) continue
          if (box.bottom <= top + 1 || box.top >= bottom - 1) continue
          pushDockRect(out, box)
          break
        }
      }
    }
    blockerCacheAt = now
    blockerCacheKey = key
    blockerCacheRects = out
    return out
  }

  /** 矩形里最高（top 最小）的那条上边缘；没有就是 0。 */
  function highestTop(rects) {
    var top = 0
    for (var i = 0; i < rects.length; i += 1) if (!top || rects[i].top < top) top = rects[i].top
    return top
  }

  /**
   * 最上面那枚浮层的位置（视口坐标 + 到视口右/下的边距 + 尺寸）；没有就是 null。
   *
   * 竖向要它的 `top`（把胶囊抬上去），横向要它的**右边距**和宽度 —— 胶囊以前固定
   * `right:20`，而它贴在 16：两枚圆并排看是"错开一格"（用户实拍报的就是这个）。
   */
  function dockAnchor() {
    var rects = dockRects()
    var best = null
    for (var i = 0; i < rects.length; i += 1) if (!best || rects[i].top < best.top) best = rects[i]
    if (!best) return null
    return {
      top: best.top,
      bottom: window.innerHeight - best.bottom,
      right: window.innerWidth - best.right,
      width: best.right - best.left,
      height: best.bottom - best.top,
    }
  }

  /**
   * 找 dsh-spend 那枚费用胶囊的容器。
   *
   * 真实 DOM（0.19.x 实测）：外层 `<div id="dsh-spend-widget">` **没有 class**，
   * 里面才是带 `.dsu-widget` 的那层（position:fixed 的就是它），胶囊本身是 `.dsu-pill`。
   * 之前只按 class `.dsh-spend-widget` 找——真实页面里**永远找不到**，
   * 于是位置退化成兜底值、宽度也固定不了（表现：胶囊随文字伸缩、和费用胶囊差 2px 没对齐）。
   */
  function spendHost() {
    var outer = null
    try {
      if (typeof document.getElementById === 'function') outer = document.getElementById('dsh-spend-widget')
    } catch (error) {
      /* noop */
    }
    if (!outer) outer = document.querySelector('.dsu-widget') || document.querySelector('.dsh-spend-widget')
    if (!outer) return null
    // 真正定位/定宽的是里层那层；外层只是挂载点
    var inner = outer.querySelector ? outer.querySelector('.dsu-widget') : null
    return inner || outer
  }

  /**
   * 量一次"贴哪儿、多宽"。
   * 那个插件不一定装着、也不一定什么时候出现，所以每次都用实测位置，取不到才用兜底偏移。
   * 返回 { right, bottom, width }：right/bottom 是视口右/下边距；width 是那枚胶囊的实测宽度
   * （0 = 没量到 —— 调用方据此决定"跟随它"还是"走兜底"）。
   */
  function measurePillAnchor() {
    // 兜底位置：**贴页面底部**（和费用胶囊自己的 right:20/bottom:20 同高）。
    // 以前兜底是 64，等于永远给"下面那枚胶囊"留位置——没装那个插件时就悬在半空（实测被吐槽）。
    var right = 20
    var bottom = 20
    var width = 0
    try {
      var host = spendHost()
      interaction.pillHost = host || null
      if (host) {
        var rect = host.getBoundingClientRect()
        if (rect.width > 0 || rect.height > 0) {
          right = Math.max(8, Math.round(window.innerWidth - rect.right))
          // 纵向按整个容器算：费用面板展开时，胶囊要待在面板**上方**而不是压住它
          bottom = Math.max(8, Math.round(window.innerHeight - rect.top + 10))
        }
        // 宽度只认那枚胶囊本身（容器展开成面板时会变宽，不能跟着走）
        var capsule = host.querySelector('.dsu-pill') || host.firstElementChild
        if (capsule) {
          var capsuleRect = capsule.getBoundingClientRect()
          if (capsuleRect.width > 0) {
            right = Math.max(8, Math.round(window.innerWidth - capsuleRect.right))
            width = Math.round(capsuleRect.width)
          }
        }
      }
    } catch (error) {
      /* noop：量不到就留在兜底位置 */
    }
    // 右下角还浮着**别人**的小控件（DSH 0.3 的 inspector 仪表球就是那种）：它不在
    // dsh-spend 那套契约里，所以要单独量，量到就整体抬到它上面 —— 否则两枚圆叠在一起。
    // 横向也跟着它：以前固定 right:20，它贴 16，两枚圆看着错开一格（用户实拍报的）。
    var dock = dockAnchor()
    if (dock) {
      bottom = Math.max(bottom, Math.round(dock.bottom + dock.height + PILL_DOCK_GAP))
      if (width === 0) {
        // 展开态对齐**右边缘**；收球态让两枚圆的**圆心**重合（32 vs 34 差 1px，
        // 差这 1px 在 1x 下看不出来，但两个圆叠成一列时值得抠掉）。
        var inset = interaction.pillBall ? (dock.width - PILL_BALL_SIZE) / 2 : 0
        right = Math.max(8, Math.round(dock.right + inset))
      }
    }
    // 最后一道保险：按胶囊**真正要占的矩形**再量一次，压着谁就抬到谁上面。
    // dockRects 的探针点只负责"对齐到角落里那枚浮层"；不重合由实际碰撞兜底 ——
    // 以后 DSH 再把按钮挪位置 / 换结构 / 加第二枚，探针点没覆盖到也不会叠上。
    var W = window.innerWidth
    var H = window.innerHeight
    var pillW = width > 0 ? width : interaction.pillBall ? PILL_BALL_SIZE : env.pill.offsetWidth || 0
    var pillH = interaction.pillBall ? PILL_BALL_SIZE : env.pill.offsetHeight || PILL_HEIGHT
    for (var guard = 0; guard < 6 && pillW > 0 && pillH > 0; guard += 1) {
      var under = blockersUnder({
        left: W - right - pillW,
        right: W - right,
        top: H - bottom - pillH,
        bottom: H - bottom,
      })
      var blockTop = highestTop(under)
      if (!blockTop) break
      var lifted = Math.ceil(H - blockTop + PILL_DOCK_GAP)
      if (lifted <= bottom) break
      bottom = lifted
      if (bottom > H - pillH - 4) {
        bottom = Math.max(0, H - pillH - 4)
        break
      }
    }
    return { right: right, bottom: bottom, width: width }
  }

  /* ── 位置记忆（host 存储）：拖到别处就存，吸附回右下角就清，挂载时读回来 ── */

  function savePillPos() {
    if (!interaction.pillFreeRight) return
    fetch(PILL_POS, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ right: Math.round(interaction.pillFreeRight.right), y: Math.round(interaction.pillFreeRight.y) }),
    }).catch(function () {})
  }

  function clearPillPos() {
    fetch(PILL_POS, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clear: true }),
    }).catch(function () {})
  }

  var pillPosAsked = false

  /** 用户自己拖过位置（拖过就不再用 host 上的存档覆盖） */
  var pillUserPlaced = false

  /** 挂载时读回上次拖到的位置：有就切成自由摆放、按右边缘摆回去（host 不可达时静默忽略）。 */
  function loadPillPos() {
    if (pillPosAsked) return
    pillPosAsked = true
    fetch(PILL_POS)
      .then(function (res) {
        return res.json()
      })
      .then(function (data) {
        var pos = data && data.position
        if (!pos || typeof pos.right !== 'number' || typeof pos.y !== 'number') return
        if (pillUserPlaced) return // 用户已经自己拖过了，别用存档覆盖他
        interaction.pillDock = 'free'
        interaction.pillFreeRight = { right: pos.right, y: pos.y }
        applyFreePill()
        clampFreePill()
        placePill()
      })
      .catch(function () {})
  }

  /** 自由摆放：用 CSS right 钉住右边缘，宽度过渡的每一帧都往左长/往左收。 */
  function applyFreePill() {
    if (!interaction.pillFreeRight) return
    var h = env.pill.offsetHeight || 0
    env.pill.style.left = 'auto'
    env.pill.style.right = Math.round(window.innerWidth - interaction.pillFreeRight.right) + 'px'
    env.pill.style.top = Math.round(interaction.pillFreeRight.y - h / 2) + 'px'
    env.pill.style.bottom = 'auto'
  }

  /**
   * 自由摆放时也必须还在视口里（用户拖出去过 / 窗口变小了）。
   * 右边缘为锚：先把右边缘夹进视口，再保证左边缘不出界（展开变宽时右边缘可能被推右一点）。
   * 位置没变就一个像素都不写。
   *
   * 另外：不管是 fixed 的旧浮层、fixed 轨道里的 absolute 新按钮，还是别的压住的浮层，
   * 只要与胶囊的矩形重叠就把它**抬**上去（只抬不降：用户放在更高的地方就一个像素都不动）。
   */
  function clampFreePill() {
    if (!interaction.pillFreeRight) return false
    var w = env.pill.offsetWidth || 0
    var h = env.pill.offsetHeight || 0
    var W = window.innerWidth
    var H = window.innerHeight
    var right = clamp(interaction.pillFreeRight.right, w + 4, Math.max(w + 4, W - 4))
    var top = clamp(interaction.pillFreeRight.y - h / 2, 4, Math.max(4, H - h - 4))
    var y = top + h / 2
    for (var guard = 0; guard < 6 && w > 0 && h > 0; guard += 1) {
      // 注意：pillFreeRight.right 存的是"胶囊右边缘的视口 x 坐标"（不是到右边的距离），
      // 所以矩形左边 = right - w（applyFreePill 里才换成 CSS right 的边距）。
      var under = blockersUnder({ left: right - w, right: right, top: y - h / 2, bottom: y + h / 2 })
      var blockTop = highestTop(under)
      if (!blockTop) break
      var capped = blockTop - PILL_DOCK_GAP - h / 2
      if (y <= capped) break
      y = Math.max(4 + h / 2, capped)
    }
    if (Math.abs(right - interaction.pillFreeRight.right) < 0.5 && Math.abs(y - interaction.pillFreeRight.y) < 0.5) return false
    interaction.pillFreeRight = { right: right, y: y }
    applyFreePill()
    return true
  }

  /** 贴角/跟随时那枚胶囊会落在哪（视口坐标）—— 松手时拿它判"要不要吸附回去"。 */
  function pillAnchorRect() {
    var anchor = measurePillAnchor()
    var w = anchor.width > 0 ? anchor.width : env.pill.offsetWidth || 0
    var h = env.pill.offsetHeight || 0
    return {
      left: window.innerWidth - anchor.right - w,
      top: window.innerHeight - anchor.bottom - h,
      width: w,
      height: h,
    }
  }

  /**
   * 把胶囊摆到右下角"费用胶囊"上方（费用胶囊不在时，抬到那枚原生浮层上方）。
   *
   * 三种处境：
   *   · anchor（默认）：贴费用胶囊；量不到就贴右下角 20/20 —— 但右下角还有原生浮层
   *     （DSH 0.3 的 inspector 仪表球）时就抬到它上面，宽度收到 PILL_FALLBACK_MAX；
   *   · free：用户把它拖到别处了 —— 位置归用户（**右边缘**为锚，见 applyFreePill），
   *     这里只保证"别掉出视口、别压住右下角那枚浮层"；
   *   · ball：静置太久收成小球 —— 上限收到 PILL_BALL_SIZE（见 collapsePill）。
   * 宽度和上限三种处境都一样算（拖动不该顺手改宽度），只有位置分家。
   */
  function placePill() {
    // 关掉胶囊时不做任何定位工作：它已经 display:none，量位置纯属白费（而且会一直轮询）
    if (interaction.pillHidden) return
    var anchor = measurePillAnchor()
    interaction.pillAnchorWidth = anchor.width
    // 费用胶囊**出现**了：小球没有存在的意义（收球的前提就是"没有可跟随的胶囊"）→ 立刻展开
    if (interaction.pillAnchorWidth > 0 && interaction.pillBall) expandPill()
    // 只在真的变了才写 style（每帧无脑赋值会让浏览器反复标脏样式）
    var changed = false
    function write(prop, value) {
      if (env.pill.style[prop] !== value) {
        env.pill.style[prop] = value
        changed = true
      }
    }
    // 宽度**写死**成费用胶囊的宽度：文字长短不再让它伸缩（长文字自己省略号收尾）
    write('width', anchor.width > 0 ? anchor.width + 'px' : '')
    // 上限分三种情况（前两条是用户定的规则）：
    //   · 收成小球 → 球的尺寸（max-width 参与过渡，收/放才是动画而不是跳变）；
    //   · 量到了费用胶囊 → 清掉内联上限，回到 CSS 那条 280 —— 和它并排时同宽；
    //   · 量不到（没装 dsh-spend / 它的胶囊此刻宽高为 0）→ 收到 PILL_FALLBACK_MAX。
    // 判据是**本次量到的宽度**而不是"有没有找到容器"：容器在但胶囊被折叠/隐藏时同样跟不了，
    // 那种情况也该走兜底。
    write('maxWidth', interaction.pillBall ? PILL_BALL_SIZE + 'px' : anchor.width > 0 ? '' : PILL_FALLBACK_MAX + 'px')
    // min-width 也一起过渡：球是 32×32 的圆，展开时要**平滑回到 0**。
    // 之前它挂在 [data-ball="1"] 上，一摘属性就瞬间失效 → 展开第一帧宽度塌到内容宽（10px）
    // 再长回来，看着就是先抽一下（真时间轴采样到的 0:10）。
    write('minWidth', interaction.pillBall ? PILL_BALL_SIZE + 'px' : '0px')
    if (interaction.pillDock === 'free') {
      // 位置归用户：CSS right 持续钉住右边缘，只保证胶囊还在视口里。
      clampFreePill()
      return changed
    }
    if (Date.now() < interaction.pillSnapUntil) {
      // 吸附那一下的"滑回去"窗口（见 settlePillDrop）：这期间位置仍按 left/top 维持 ——
      // left/top 与 right/bottom 之间**不可插值**（left:124px → auto 会直接瞬移），
      // 所以滑行必须靠 left/top 走完，之后再交还给 right/bottom 那套稳态定位。
      var snapWidth = anchor.width > 0 ? anchor.width : env.pill.offsetWidth || 0
      write('left', Math.round(window.innerWidth - anchor.right - snapWidth) + 'px')
      write('top', Math.round(window.innerHeight - anchor.bottom - (env.pill.offsetHeight || 0)) + 'px')
      write('right', 'auto')
      write('bottom', 'auto')
      return changed
    }
    // 稳态：right/bottom 定位（宽度一变，右边缘仍和费用胶囊对齐）
    write('left', '')
    write('top', '')
    write('right', anchor.right + 'px')
    write('bottom', anchor.bottom + 'px')
    return changed
  }

  /**
   * 静置收球。
   *
   * 规则（用户定的）：**只有量不到费用胶囊时**才收球 —— 有费用胶囊时它是要跟人家并排的，
   * 收成球反而突兀。下面几种情况一律不收：小窗开着、正在翻译/追问、鼠标停在上面、正在拖。
   * 动画靠 max-width 过渡（收球 = 把上限收到 PILL_BALL_SIZE），所以收/放是同一条平滑曲线，
   * 不需要预先量宽度，也不会有跳变。
   */
  function pillCanBall() {
    return (
      interaction.pillAnchorWidth === 0 &&
      !interaction.pillBall &&
      !env.panelOpen &&
      !interaction.pillHover &&
      !interaction.pillDrag &&
      pillStatus().tone !== 'busy'
    )
  }

  /* ── 球心图形的形变：一个纯函数 f(p) + 一条时间对称曲线 ──────────────────
     ⚠️ 这里**不能**用 CSS 的 `transition:d`：两条静态 path 之间 CSS 只能**线性**插值，
        于是中途会经过一个正菱形（谷跟着尖一起动）——正是设计阶段否掉的那版。
        必须在 JS 里按 p 现算路径，才能让"尖先抽出来、身再收进去"这个非线性轨迹成立。
     另：f(p) 只依赖 p，p 又由时间对称曲线给出，所以收/放天然互为倒放（镜像）。 */

  /** 时间对称曲线的 y(x)：和 CSS 的 cubic-bezier 同一套解法（二分 24 次足够）。 */
  function pillStarEase(x) {
    var c = PILL_STAR_EASE
    var cx = 3 * c[0]
    var bx = 3 * (c[2] - c[0]) - cx
    var ax = 1 - cx - bx
    var cy = 3 * c[1]
    var by = 3 * (c[3] - c[1]) - cy
    var ay = 1 - cy - by
    var lo = 0
    var hi = 1
    var t = x
    for (var i = 0; i < 24; i += 1) {
      t = (lo + hi) / 2
      if (((ax * t + bx) * t + cx) * t < x) lo = t
      else hi = t
    }
    t = (lo + hi) / 2
    return ((ay * t + by) * t + cy) * t
  }

  /** smoothstep：两端速度都为 0 —— 段与段交界处不会有速度断点（那正是"生硬"的来源）。 */
  function pillStarSmooth(x) {
    var c = x < 0 ? 0 : x > 1 ? 1 : x
    return c * c * (3 - 2 * c)
  }

  /** 星的多边形顶点（8 个：尖谷交替，与「✦ 解读」那颗星同一条几何）。 */
  function pillStarPolygon() {
    var tip = 6.0 // 墨迹 12.0px：与胶囊里 12px 的文字同高
    var valley = tip * 0.3788
    var pts = []
    for (var k = 0; k < 4; k += 1) {
      pts.push([tip * Math.cos(k * Math.PI / 2), tip * Math.sin(k * Math.PI / 2)])
      pts.push([valley * Math.cos((k * 90 + 45) * Math.PI / 180), valley * Math.sin((k * 90 + 45) * Math.PI / 180)])
    }
    return pts
  }

  /** 从原点沿 angDeg 打射线，和多边形求交 → 该角度的边界半径。 */
  function pillStarBoundaryRadius(poly, angDeg) {
    var a = angDeg * Math.PI / 180
    var dx = Math.cos(a)
    var dy = Math.sin(a)
    var best = Infinity
    for (var i = 0; i < poly.length; i += 1) {
      var p0 = poly[i]
      var p1 = poly[(i + 1) % poly.length]
      var ex = p1[0] - p0[0]
      var ey = p1[1] - p0[1]
      var den = dx * ey - dy * ex
      if (Math.abs(den) < 1e-9) continue
      var t = (p0[0] * ey - p0[1] * ex) / den
      var u = (p0[0] * dy - p0[1] * dx) / den
      if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6 && t < best) best = t
    }
    return best === Infinity ? 4 : best
  }

  var pillStarPoly = pillStarPolygon()

  /**
   * p=0 → 32 个顶点同半径 4（8px 圆点，与正圆最大偏差 0.02px）；
   * p=1 → 32 个顶点正好落在按钮那颗星的边界上（尖与谷仍是精确顶点）。
   * 尖走 p/.62 的 smoothstep、身走 (p-.38)/.62 的 smoothstep —— 两条都两端速度为 0，
   * 于是整个 280ms 里图形一直在动、且没有速度断点（实测：旧版尖在 160ms 速度从 4.98 直接掉到 0）。
   * p 允许略微越界（过冲曲线会给到 -0.03…1.06），半径按同一式子外推 —— 于是"冲出去一点再收回"。
   */
  function pillStarPathAt(p) {
    var pTip = pillStarSmooth(p / PILL_STAR_TIP_END)
    var pBody = pillStarSmooth((p - PILL_STAR_BODY_START) / (1 - PILL_STAR_BODY_START))
    var popEnv = pillStarPopEnvelope(p)
    var out = []
    for (var i = 0; i < PILL_STAR_SAMPLES; i += 1) {
      var ang = i * 360 / PILL_STAR_SAMPLES
      var rStar = pillStarBoundaryRadius(pillStarPoly, ang)
      // 顶点按"要往外长还是要往里收"分流：
      //   目标半径 ≥ 4（尖和紧邻的顶点）跟"尖"的进度 pTip；< 4（往内收的顶点）跟"身"的进度 pBody。
      // 为什么不能按"离尖的角度权重 w"混合（试过）：22.5° 那个顶点目标半径已 < 4（要往里收），却因为
      //   w 不小而跟着尖的进度**提前**内收 → 比谷还深，边上出现一道波浪（缩小尺寸后 22.5° 比 33.75°
      //   还深 0.11px，被冒烟抓到）。分流之后单调性可证：
      //   外扩顶点 r = 4 + (rStar-4)·pTip ≥ 4 ≥ 4 + (rStar-4)·pBody = 内收顶点。
      var prog = rStar >= 4 ? pTip : pBody
      // 过冲只加在"尖"上（外扩顶点）：尖先冲出去一点、谷按部就班收 —— 呼吸感来自这里
      if (rStar >= 4) prog += PILL_STAR_POP * popEnv
      var r = 4 + (rStar - 4) * prog
      var rad = ang * Math.PI / 180
      var x = Math.round(r * Math.cos(rad) * 100) / 100
      var y = Math.round(r * Math.sin(rad) * 100) / 100
      out.push((i ? 'L' : 'M') + x + ' ' + y)
    }
    return out.join('') + 'Z'
  }

  /** 过冲的包络：p≤.55 为 0，p≈.8 到顶，p=1 归零（两端为 0 → 不破坏端点）。 */
  function pillStarPopEnvelope(p) {
    if (p <= 0.55 || p >= 1) return 0
    return Math.sin(Math.PI * (p - 0.55) / 0.45)
  }

  /** 微转：圆点态 -8° → 星芒态 0°。 */
  function pillStarTwistAt(p) {
    return PILL_STAR_TWIST * (1 - p)
  }

  var pillStarP = 0

  var pillStarTargetP = 0

  var pillStarTimer = 0

  var pillStarStarts = 0

  var pillStarLog = ''

  /** 按 p 画一帧（路径 + 微转）。 */
  function paintPillStar(p) {
    pillStarP = p
    env.pillStar.setAttribute('d', pillStarPathAt(p))
    env.pillStar.style.transform = 'rotate(' + (Math.round(pillStarTwistAt(p) * 100) / 100) + 'deg)'
  }

  /**
   * 从当前 p 走到 to（1=收球成星，0=展开回圆点）。
   * 时长与胶囊那条 CSS 过渡一致（PILL_MORPH_MS / PILL_MORPH），两者同拍；
   * 被打断（比如收球途中鼠标移上去）就从当前 p 接着走，不会跳。
   *
   * 为什么用 setTimeout 而不是 requestAnimationFrame：
   *   · 进度是**按时间算的**（Date.now()），不是按帧累加的 —— 所以节奏用什么驱动不影响保真度；
   *   · 冒烟脚本跑在 --virtual-time-budget 下，那个环境**不派发 rAF**（定时器照走），
   *     用 rAF 的话整段动画在测试里根本观察不到（也就会漏掉"中途形状不对"这类 bug）；
   *   · 用 Date.now() 而不是 performance.now()：虚拟时钟下后者是冻住的。
   * 16ms ≈ 60fps，和 rAF 同档；后台标签里被节流也只是直接跳到终值，无副作用。
   */
  function animatePillStar(to) {
    // ① 同目标的重复调用 = 空操作。**不要**重置已经跑了一半的动画 ——
    //    否则"反复收到同一条指令"会让它永远停在半路（实测踩过：序列 10101010、进度卡在 0.158）。
    if (to === pillStarTargetP && (pillStarTimer || pillStarP === to)) return
    if (pillStarTimer) {
      clearTimeout(pillStarTimer)
      pillStarTimer = 0
    }
    pillStarTargetP = to
    pillStarStarts += 1
    pillStarLog = (pillStarLog + (to ? '1' : '0')).slice(-40)
    var from = pillStarP
    if (from === to) {
      paintPillStar(to)
      return
    }
    // ② 打断后接着走：时长按**剩余距离**等比缩短 → 速度不变，而且一定会走到终点。
    //    否则"收球途中被展开"这种来回打断会让每一段都跑满 280ms，永远追不上目标。
    var span = Math.max(60, PILL_MORPH_MS * Math.abs(to - from))
    var done = 0
    var last = Date.now()
    function step() {
      var now = Date.now()
      var elapsed = now - last
      // 时钟被冻住时（--virtual-time-budget 那种虚拟时钟：定时器照走、Date.now() 不动）
      // 按"一拍 16ms"推进 —— 否则动画永远停在第一帧，测试也就看不到中途形状
      //（而"中途形状不对"正是上一版漏掉的那个 bug）。真实环境里 elapsed 就是真实间隔。
      if (elapsed <= 0) elapsed = 16
      last = now
      done += elapsed
      var x = done / span
      if (x >= 1) {
        pillStarTimer = 0
        paintPillStar(to)
        return
      }
      paintPillStar(from + (to - from) * pillStarEase(x))
      pillStarTimer = setTimeout(step, 16)
    }
    step()
  }

  /** 球心里的图形切到"圆点"（展开）或"星芒"（收球）。 */
  function setPillStar(ball) {
    animatePillStar(ball ? 1 : 0)
  }

  function collapsePill() {
    if (interaction.pillBall) return false
    interaction.pillBall = true
    env.pill.setAttribute('data-ball', '1')
    setPillStar(true)
    placePill() // 上限 → 球的尺寸（过渡动画交给 CSS 的 max-width）
    if (interaction.pillDock === 'free') applyFreePill()
    return true
  }

  function expandPill() {
    if (!interaction.pillBall) return false
    interaction.pillBall = false
    env.pill.removeAttribute('data-ball')
    setPillStar(false)
    placePill() // 上限交回 200 / 费用胶囊那条
    if (interaction.pillDock === 'free') applyFreePill()
    return true
  }

  /**
   * 静置计时：任何"活动"都把它重新拨满（见 notePillActivity）。
   * 用裸 setTimeout 而不是 later()：这个计时器每帧都可能被重置，塞进 timers 数组会一直长。
   */
  function schedulePillIdle() {
    if (interaction.pillIdleId) clearTimeout(interaction.pillIdleId)
    interaction.pillIdleId = setTimeout(function () {
      interaction.pillIdleId = 0
      if (pillCanBall()) collapsePill()
    }, preferences.pillIdleMs)
  }

  /** 有活动（点/划过/小窗在动/状态在变）→ 收着球就展开，并把静置计时重新拨满。 */
  function notePillActivity() {
    if (interaction.pillBall) expandPill()
    schedulePillIdle()
  }

  /**
   * 开始拖胶囊（鼠标；和面板拖动同一套写法）。
   *
   * 三个要点：
   *   · 位移超过 PILL_DRAG_SLOP 才算"拖"，否则仍按点击处理（点一下要能开关小窗）；
   *   · 一开拖就切到 free —— 贴角的轮询从此不许再动它（否则拖到一半会被拽回去）；
   *   · 拖动期间关掉过渡（data-drag），松手再打开：吸附那一下才有动画，拖的时候不黏手。
   */
  function beginPillDrag(event) {
    if (event.button !== undefined && event.button !== 0) return
    if (interaction.pillBall) expandPill() // 球也能直接拖：先展开（hover 那条路通常已经展开了）
    var rect = env.pill.getBoundingClientRect()
    var drag = {
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    interaction.pillDrag = drag
    interaction.pillDragMoved = false
    interaction.pillSnapUntil = 0
    var move = function (moveEvent) {
      if (interaction.pillDrag !== drag) return
      if (!drag.moved) {
        var travelled = Math.abs(moveEvent.clientX - drag.startX) + Math.abs(moveEvent.clientY - drag.startY)
        if (travelled < PILL_DRAG_SLOP) return
        drag.moved = true
        interaction.pillDragMoved = true
        env.pill.setAttribute('data-drag', '1')
      }
      var w = env.pill.offsetWidth
      var h = env.pill.offsetHeight
      var left = clamp(moveEvent.clientX - drag.offsetX, 4, Math.max(4, window.innerWidth - w - 4))
      var top = clamp(moveEvent.clientY - drag.offsetY, 4, Math.max(4, window.innerHeight - h - 4))
      // 真的拖了 → 从"贴角/跟随"切成自由摆放：位置归用户，轮询不再动它
      interaction.pillDock = 'free'
      interaction.pillFreeRight = { right: left + w, y: top + h / 2 }
      applyFreePill()
    }
    var up = function () {
      window.removeEventListener('mousemove', move, true)
      window.removeEventListener('mouseup', up, true)
      if (interaction.pillDrag !== drag) return
      var dropRect = drag.moved ? env.pill.getBoundingClientRect() : null
      interaction.pillDrag = null
      if (!drag.moved) {
        env.pill.removeAttribute('data-drag')
        return // 没动 = 点击：交给 click 处理（不在这里 reopen）
      }
      settlePillDrop(dropRect)
      notePillActivity()
    }
    window.addEventListener('mousemove', move, true)
    window.addEventListener('mouseup', up, true)
  }

  /**
   * 松手：拖到贴角位置附近就吸附回去 —— 有费用胶囊就吸附到"跟随它的位置"，
   * 没有就吸附到右下角 20/20；离得远就留在原地（位置归用户）。
   */
  function settlePillDrop(rect) {
    var target = pillAnchorRect()
    var near =
      Math.abs(rect.left - target.left) <= PILL_SNAP_RADIUS && Math.abs(rect.top - target.top) <= PILL_SNAP_RADIUS
    if (!near) {
      interaction.pillDock = 'free'
      pillUserPlaced = true
      clampFreePill()
      savePillPos() // 位置归用户：记住它（存 host 上）
      env.pill.removeAttribute('data-drag')
      return false
    }
    // 吸附：要"滑回去"而不是瞬移。
    // left/top 与 right/bottom 之间不可插值（left:124px → auto 会直接跳），所以先把目标位置
    // 写成 left/top 让过渡跑完，窗口结束（PILL_SNAP_MS）再交还给 right/bottom 那套稳态定位。
    var snappedTo = pillAnchorRect()
    interaction.pillDock = 'anchor'
    interaction.pillFreeRight = null
    clearPillPos() // 吸附回右下角 = 默认位置，不用记了
    interaction.pillSnapUntil = Date.now() + PILL_SNAP_MS
    // 拖动时位置由 right 控制；吸附滑行由 left 控制。先在禁用过渡时
    // 把当前几何位置交给 left，再启用过渡写目标位置，避免 auto 属性瞬跳。
    env.pill.style.left = Math.round(rect.left) + 'px'
    env.pill.style.top = Math.round(rect.top) + 'px'
    env.pill.style.right = 'auto'
    env.pill.style.bottom = 'auto'
    void env.pill.offsetWidth
    env.pill.removeAttribute('data-drag')
    env.pill.style.left = Math.round(snappedTo.left) + 'px'
    env.pill.style.top = Math.round(snappedTo.top) + 'px'
    env.later(function () {
      interaction.pillSnapUntil = 0
      if (interaction.pillDock === 'anchor') placePill()
    }, PILL_SNAP_MS)
    return true
  }

  /**
   * 贴位置的节奏：**自适应退避**。
   *
   * 量一次很便宜（实测 500 次共 2ms ≈ 4µs/次，且 0 次 DOM 写入），但不该永远按固定频率空转：
   * 位置/宽度没变就逐次拉长间隔（2s → 3s → 4.5s … 封顶 60s），一旦发现变化立刻回到 2s。
   * 这样"费用数字在涨、面板在开合"时跟得紧，长时间不动时几乎不占任何东西。
   */
  /**
   * 费用胶囊尺寸一变就立刻重贴（浏览器有 ResizeObserver 就用它，事件驱动、零空转）。
   *
   * 光靠轮询的话，"费用数字变长"要等下一次 tick 才被发现——退避到 15s 时就是最多 15s 的错位。
   * 观察器负责"立刻"，轮询退化成兜底（发现迟到挂载的插件、以及没有 ResizeObserver 的环境）。
   */
  function ensureResizeWatch() {
    if (typeof ResizeObserver !== 'function' || !interaction.pillHost || interaction.pillHost === interaction.pillWatched) return
    if (interaction.pillObserver) {
      try {
        interaction.pillObserver.disconnect()
      } catch (error) {
        /* noop */
      }
    }
    interaction.pillWatched = interaction.pillHost
    try {
      interaction.pillObserver = new ResizeObserver(function () {
        interaction.pillPollDelay = 2000
        placePill()
      })
      interaction.pillObserver.observe(interaction.pillHost)
    } catch (error) {
      interaction.pillObserver = null
    }
  }

  function pillPollStep() {
    var changed = placePill()
    ensureResizeWatch()
    interaction.pillPollDelay = changed ? 2000 : Math.min(60000, Math.round(interaction.pillPollDelay * 1.5))
    return interaction.pillPollDelay
  }

  function schedulePillPlacer() {
    interaction.pillPlacerId = setTimeout(function () {
      pillPollStep()
      schedulePillPlacer()
    }, interaction.pillPollDelay)
  }

  /** 重贴请求的排队句柄（见 schedulePillPlace）。 */
  var pillPlaceId = 0

  /**
   * DOM 变了就"一拍之后"重贴一次（多次触发只算一次）。
   *
   * 为什么不能只靠轮询：右下角那枚原生浮层是 React 后挂上去的，轮询已经退避到
   * 几十秒时，它一出现胶囊就会有一阵子压在它身上。这个入口挂在宿主那个既有的
   * MutationObserver 上（见 index.js），比轮询快、又不额外开观察器。
   */
  function schedulePillPlace() {
    // DOM 变了 → 浮层的几何也可能变了：把缓存打掉，下一次重排必须重新量
    dockCacheAt = 0
    blockerCacheAt = 0
    if (pillPlaceId) return
    pillPlaceId = env.later(function () {
      pillPlaceId = 0
      placePill()
    }, 200)
  }

  /**
   * 点胶囊：**开关小窗**。
   * 关着 → 回到"最近一次小窗"的状态（内存里没有了就回放 host 上的最近一条）；
   * 开着 → 收起（再点一次又能原样打开，不会重新请求）。
   */
  function reopenLast() {
    if (env.panelOpen) {
      // 再点一次 = 收起（和右上角 ✕ 同一条路径：收起不打断生成，模型继续把话说完）
      env.closePanel()
      return
    }
    var hasLive = !!(
      env.state.payload &&
      (env.state.parts.translation ||
        env.state.parts.detail ||
        env.state.turns.length > 0 ||
        env.state.phase === 'error' ||
        env.state.phase === 'paused' ||
        env.state.phase === 'loading' ||
        env.state.phase === 'streaming')
    )
    if (hasLive) {
      // 原位重开：一个字都不重新请求，连进度都是刚才那个
      env.showPanel(rectOfPill())
      env.paint()
      env.renderTurns()
      return
    }
    // 内存里没有：问 host 要最近一条小窗记录（A′ 落盘的历史），回放它
    env.setStatus('正在取回最近一次小窗…')
    fetch(HISTORY)
      .then(function (response) {
        return response.json()
      })
      .then(function (data) {
        var entry = data && data.ok === true && data.entries && data.entries[0] ? data.entries[0] : null
        if (!entry) {
          env.setStatus('还没有可回放的小窗：先选一段文字试试')
          return
        }
        env.loadHistoryEntry(entry.key, rectOfPill())
      })
      .catch(function () {
        env.setStatus('取回最近一次小窗失败')
      })
  }

  /** 胶囊的屏幕矩形（当作面板的锚点：面板会落在它上方）。 */
  function rectOfPill() {
    var rect = env.pill.getBoundingClientRect()
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
  }
  return {
    beginPillDrag,
    reopenLast,
    notePillActivity,
    loadPillPos,
    placePill,
    schedulePillPlace,
    ensureResizeWatch,
    schedulePillPlacer,
    paintPill,
    get pillPosAsked() { return pillPosAsked },
    set pillPosAsked(value) { pillPosAsked = value },
    get pillUserPlaced() { return pillUserPlaced },
    set pillUserPlaced(value) { pillUserPlaced = value },
    pillStarPathAt,
    get pillStarP() { return pillStarP },
    set pillStarP(value) { pillStarP = value },
    get pillStarTargetP() { return pillStarTargetP },
    set pillStarTargetP(value) { pillStarTargetP = value },
    get pillStarStarts() { return pillStarStarts },
    set pillStarStarts(value) { pillStarStarts = value },
    get pillStarLog() { return pillStarLog },
    set pillStarLog(value) { pillStarLog = value },
    animatePillStar,
    get pillStarTimer() { return pillStarTimer },
    set pillStarTimer(value) { pillStarTimer = value },
    paintPillStar,
    pillStarEase,
    pillCanBall,
    collapsePill,
    pillPollStep,
    schedulePillIdle,
    rectOfPill,
  }
}
