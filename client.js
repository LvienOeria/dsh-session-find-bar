/**
 * dsh-session-find-bar -- browser half.
 *
 * A minimal find bar for the session currently open in the main conversation:
 *   Ctrl+F / Cmd+F  open the bar (or the search icon in the session header)
 *   Enter / Shift+Enter  next / previous match
 *   Esc  close
 *
 * Matches come from the Host's local session full-text index through the
 * `sessionFind` Remote namespace (see ./index.js). No model call is made and no
 * network request leaves the Host. The bar only renders UI; the Host owns search.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-find-bar',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const NS = 'dshSessionFindBar'
    const HIGHLIGHT_KEY = 'dsh-session-find-bar'
    const POSITION_KEY = 'dsh-session-find-bar:position'
    const QUERY_DEBOUNCE_MS = 160
    const NAVIGATION_TIMEOUT_MS = 3000
    const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]'

    // -----------------------------------------------------------------------
    // Locales
    // -----------------------------------------------------------------------

    const zh = {
      'action.open': '在会话中查找 (Ctrl+F)',
      'find.label': '在会话中查找',
      'find.placeholder': '在会话中查找',
      'find.prev': '上一处',
      'find.next': '下一处',
      'find.close': '关闭查找',
      'find.count': '{current} / {total}',
      'find.countMore': '{current} / {total}+',
      'find.searching': '搜索中…',
      'find.empty': '没有找到',
      'find.error': '搜索失败',
      'find.unavailable': '本机索引不可用',
      'find.chatOnly': '仅对话视图可用',
      'find.loading': '正在加载历史…',
      'find.notFound': '这一条暂时无法定位',
      'find.handle': '拖动查找条（双击复位）',
    }
    const en = {
      'action.open': 'Find in session (Ctrl+F)',
      'find.label': 'Find in session',
      'find.placeholder': 'Find in session',
      'find.prev': 'Previous match',
      'find.next': 'Next match',
      'find.close': 'Close find',
      'find.count': '{current} / {total}',
      'find.countMore': '{current} / {total}+',
      'find.searching': 'Searching…',
      'find.empty': 'No matches',
      'find.error': 'Search failed',
      'find.unavailable': 'Local index unavailable',
      'find.chatOnly': 'Chat view only',
      'find.loading': 'Loading history…',
      'find.notFound': 'This match could not be located',
      'find.handle': 'Drag find bar (double-click to reset)',
    }

    // -----------------------------------------------------------------------
    // Strict wire validators, mirroring the Host descriptors.
    // -----------------------------------------------------------------------

    function fail(message) {
      throw new TypeError(message)
    }
    function record(value, label) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(label + ' must be an object')
      return value
    }
    function onlyKeys(value, label, allowed) {
      for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(label + ' has an unexpected field "' + key + '"')
    }
    function safeNonNegativeInteger(value, label) {
      if (!Number.isSafeInteger(value) || value < 0) fail(label + ' must be a non-negative integer')
      return value
    }
    function parseSessionId(value) {
      if (typeof value !== 'string' || value.length === 0 || value.length > 200) fail('sessionId must be a non-empty string')
      return value
    }
    function parseSearchRequest(value) {
      const request = record(value, 'request')
      onlyKeys(request, 'request', ['query'])
      if (typeof request.query !== 'string') fail('query must be a string')
      const query = request.query.trim()
      if (query.length === 0 || query.length > 300 || query.includes('\u0000')) fail('query must be non-empty text up to 300 characters')
      return { query }
    }
    function parseHighlights(value, label, snippetLength) {
      if (!Array.isArray(value)) fail(label + ' must be an array')
      return value.map((raw, index) => {
        const span = record(raw, label + '[' + index + ']')
        onlyKeys(span, label + '[' + index + ']', ['start', 'end'])
        if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end)) fail(label + ' must carry integer start and end')
        if (span.start < 0 || span.end <= span.start || span.end > snippetLength) fail(label + ' is outside its snippet')
        return { start: span.start, end: span.end }
      })
    }
    function parseMatch(raw, label) {
      const match = record(raw, label)
      onlyKeys(match, label, ['field', 'seq', 'time', 'snippet', 'highlights', 'group'])
      const fields = ['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result']
      if (!fields.includes(match.field)) fail(label + '.field is not a session search field')
      if (match.seq !== null) safeNonNegativeInteger(match.seq, label + '.seq')
      if (typeof match.time !== 'number' || !Number.isFinite(match.time) || match.time < 0) fail(label + '.time must be a non-negative number')
      if (typeof match.snippet !== 'string') fail(label + '.snippet must be a string')
      if (typeof match.group !== 'string' || match.group.length === 0) fail(label + '.group must be a non-empty string')
      return {
        field: match.field,
        seq: match.seq,
        time: match.time,
        snippet: match.snippet,
        highlights: parseHighlights(match.highlights, label + '.highlights', match.snippet.length),
        group: match.group,
      }
    }
    function parseSearchResult(value) {
      const result = record(value, 'result')
      onlyKeys(result, 'result', ['sessionId', 'available', 'items', 'hasMore', 'complete'])
      if (typeof result.sessionId !== 'string') fail('result.sessionId must be a string')
      if (typeof result.available !== 'boolean') fail('result.available must be a boolean')
      if (typeof result.hasMore !== 'boolean') fail('result.hasMore must be a boolean')
      if (typeof result.complete !== 'boolean') fail('result.complete must be a boolean')
      if (!Array.isArray(result.items)) fail('result.items must be an array')
      return {
        sessionId: result.sessionId,
        available: result.available,
        items: result.items.map((item, index) => parseMatch(item, 'items[' + index + ']')),
        hasMore: result.hasMore,
        complete: result.complete,
      }
    }
    function parseLocateResult(value) {
      const result = record(value, 'result')
      onlyKeys(result, 'result', ['eventType', 'turn', 'step', 'callId', 'messageId'])
      if (typeof result.eventType !== 'string' || result.eventType.length === 0) fail('result.eventType must be a non-empty string')
      const parsed = { eventType: result.eventType }
      if (result.turn !== undefined) parsed.turn = safeNonNegativeInteger(result.turn, 'result.turn')
      if (result.step !== undefined) parsed.step = safeNonNegativeInteger(result.step, 'result.step')
      if (result.callId !== undefined) {
        if (typeof result.callId !== 'string' || result.callId.length === 0) fail('result.callId must be non-empty')
        parsed.callId = result.callId
      }
      if (result.messageId !== undefined) {
        if (typeof result.messageId !== 'string' || result.messageId.length === 0) fail('result.messageId must be non-empty')
        parsed.messageId = result.messageId
      }
      return parsed
    }
    function strictCodec(typeSymbol, parse) {
      return {
        mode: 'strict',
        typeSymbol: 'dsh-session-find-bar#' + typeSymbol,
        create: () => ({ parse }),
      }
    }
    function jsonParameter(name, typeSymbol, parse) {
      return { name, wire: name, source: 'json', codec: strictCodec(typeSymbol, parse) }
    }

    const SESSION_FIND_REMOTE = {
      package: 'dsh-session-find-bar',
      descriptors: [
        {
          id: 'dsh-session-find-bar#sessionFind/search',
          service: 'sessionFind',
          namespace: 'sessionFind',
          method: 'search',
          invocation: { kind: 'direct' },
          parameters: [
            jsonParameter('sessionId', 'SessionId', parseSessionId),
            jsonParameter('request', 'SearchRequest', parseSearchRequest),
          ],
          cancellation: { parameter: 'signal' },
          result: strictCodec('SearchResult', parseSearchResult),
        },
        {
          id: 'dsh-session-find-bar#sessionFind/locate',
          service: 'sessionFind',
          namespace: 'sessionFind',
          method: 'locate',
          invocation: { kind: 'direct' },
          parameters: [
            jsonParameter('sessionId', 'SessionId', parseSessionId),
            {
              name: 'seq',
              wire: 'seq',
              source: 'json',
              codec: {
                mode: 'strict',
                typeSymbol: 'dsh-session-find-bar#SessionSeq',
                create: () => ({ parse: value => safeNonNegativeInteger(value, 'seq') }),
              },
            },
          ],
          cancellation: { parameter: 'signal' },
          result: strictCodec('LocateResult', parseLocateResult),
        },
      ],
    }

    // -----------------------------------------------------------------------
    // DOM helpers: find the main Chat, locate a hit, scroll & highlight.
    // -----------------------------------------------------------------------

    function sleep(ms) {
      return new Promise(resolve => setTimeout(resolve, ms))
    }

    function isDisplayed(element) {
      if (!element.isConnected) return false
      for (let parent = element; parent !== null; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        if (style.display === 'none' || style.visibility === 'hidden') return false
      }
      return true
    }

    /** The main Chat's displayed flow column; excludes Sidebar and nested Views. */
    function mainChatRoot() {
      const candidates = document.querySelectorAll('[data-slot="main.conversation"] [data-slot="conversation.view"] [data-chat-flow]')
      for (const element of candidates) {
        if (element.closest('[data-sidebar-right-session], [data-step-process-body]') !== null) continue
        if (isDisplayed(element)) return element
      }
      return null
    }

    function cssEscape(value) {
      if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value)
      return String(value).replace(/["\\]/g, '\\$&')
    }

    function squeeze(text) {
      return String(text === undefined || text === null ? '' : text).replace(/\s+/gu, '').toLowerCase()
    }

    /** Bar geometry anchored below the real conversation scrollport (header height and sidebars vary). */
    function barGeometry() {
      const fallback = { top: 64, right: 20, width: Math.min(420, Math.max(260, window.innerWidth - 24)) }
      const root = mainChatRoot()
      if (root === null) return fallback
      const scroller = root.closest('[data-conversation-scroll]')
      const rect = (scroller || root).getBoundingClientRect()
      if (!(rect.width > 0 && rect.height > 0)) return fallback
      return {
        top: Math.max(8, Math.round(rect.top + 10)),
        right: Math.max(12, Math.round(window.innerWidth - rect.right + 16)),
        width: Math.min(420, Math.max(260, Math.round(rect.width - 32))),
      }
    }

    /** Reject after `ms` so a slow Host read can never block navigation forever. */
    function withTimeout(promise, ms) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), ms)
        Promise.resolve(promise).then(
          value => { clearTimeout(timer); resolve(value) },
          error => { clearTimeout(timer); reject(error) },
        )
      })
    }

    /** Persisted free position of the bar (`null` means the default top-right anchor). */
    function readStoredPosition() {
      try {
        const raw = window.localStorage.getItem(POSITION_KEY)
        if (!raw) return null
        const value = JSON.parse(raw)
        if (value && Number.isFinite(value.left) && Number.isFinite(value.top)) {
          return { left: value.left, top: value.top }
        }
      } catch {
        // No storage or malformed value: fall back to the anchored position.
      }
      return null
    }

    function storePosition(position) {
      try {
        if (position === null) window.localStorage.removeItem(POSITION_KEY)
        else window.localStorage.setItem(POSITION_KEY, JSON.stringify(position))
      } catch {
        // Private mode or full storage simply keeps the position for this page only.
      }
    }

    /** Keep a dragged bar fully inside the viewport. */
    function clampPosition(position, width, height) {
      if (position === null) return null
      const maxLeft = Math.max(8, window.innerWidth - width - 8)
      const maxTop = Math.max(8, window.innerHeight - height - 8)
      return {
        left: Math.min(Math.max(8, position.left), maxLeft),
        top: Math.min(Math.max(8, position.top), maxTop),
      }
    }

    /** Whitespace-free probes taken from the matched snippet, longest first. */
    function probesFor(hit, query) {
      let raw = typeof hit.snippet === 'string' ? hit.snippet : ''
      raw = raw.replace(/^[\u2026\u2022\u00b7\s]+/u, '').replace(/[\u2026\u2022\u00b7\s]+$/u, '')
      const parts = raw.split(/\u2026+|\.{3,}/u).map(squeeze).filter(Boolean)
      const wanted = parts.sort((left, right) => right.length - left.length)[0] || squeeze(query)
      const probes = []
      for (const size of [200, 120, 80, 50, 30, 18, 10, 6]) {
        const probe = wanted.slice(0, Math.min(size, wanted.length))
        if (probe.length >= 2 && !probes.includes(probe)) probes.push(probe)
      }
      if (probes.length === 0 && wanted.length > 0) probes.push(wanted)
      return probes
    }

    const PREFERRED_KINDS = {
      prompt: ['user', 'steering', 'turn-trigger'],
      response: ['assistant-step'],
    }

    /**
     * Collapse flat indexed matches into visible places:
     *   - one group per user prompt;
     *   - one group per turn for all assistant reply texts (intermediate + final) in that turn.
     */
    function groupMatches(matches) {
      const map = new Map()
      for (const match of matches) {
        const key = match.group
        const list = map.get(key)
        if (list === undefined) map.set(key, [match])
        else list.push(match)
      }
      return [...map.values()]
        .sort((left, right) => left[0].seq - right[0].seq)
        .map(matches => ({ matches }))
    }

    /** Exact Chat node key for one indexed event, derived from its located coordinates. */
    function exactKeyFor(hit, loc) {
      if (loc === undefined || loc === null) return null
      if (hit.field === 'prompt' && typeof loc.messageId === 'string' && loc.messageId.length > 0) {
        const kind = 'input-message'
        return `${kind.length}:${kind}${loc.messageId}`
      }
      if (hit.field === 'response' && Number.isSafeInteger(loc.turn) && Number.isSafeInteger(loc.step)) {
        const kind = 'assistant-step'
        return `${kind.length}:${kind}${loc.turn}:${loc.step}`
      }
      return null
    }

    /**
     * Order candidate event blocks by expected flow-kind, then everything else.
     * @param {HTMLElement[]} pool - candidate `[data-chat-node-key]` blocks.
     * @param {string[]} kinds - preferred `data-chat-flow-kind` values.
     * @returns {HTMLElement[]} ordered candidates.
     */
    function orderByKind(pool, kinds) {
      const ordered = []
      for (const kind of kinds) {
        for (const element of pool) {
          if (element.getAttribute('data-chat-flow-kind') === kind && !ordered.includes(element)) ordered.push(element)
        }
      }
      for (const element of pool) if (!ordered.includes(element)) ordered.push(element)
      return ordered
    }

    /**
     * Find rendered event blocks that may own one search hit.
     * @param {object} hit - search match with field and snippet.
     * @param {object | undefined} loc - locate() placement hints.
     * @param {string} query - raw user query.
     * @returns {{ text: HTMLElement[], placement: HTMLElement[] }} candidates; `text` also matches the snippet.
     */
    function collectCandidates(hit, loc, query) {
      const root = mainChatRoot()
      if (root === null) return { text: [], placement: [], chatVisible: false }
      const kinds = PREFERRED_KINDS[hit.field] || []
      let list = Array.from(root.querySelectorAll('[data-chat-node-key]'))
        .filter(element => element.closest('[data-sidebar-right-session]') === null)
      if (hit.field === 'response') {
        // A grouped assistant step is split into a `reasoning` wrapper and a `response`
        // wrapper. Only the response wrapper (or an ungrouped whole-message wrapper) is a
        // valid target; the thinking wrapper must never receive the highlight.
        list = list.filter(element => {
          const part = element.getAttribute('data-chat-group-part')
          return part === null || part === 'response'
        })
      }
      // Exact event identity: an assistant step's node key is the engine key of its
      // (turn, step) definition identity, and a user message's key uses its message id.
      // Matching that key picks the exact message block — several replies in the same
      // turn can contain the query word, so turn-only filtering is not enough.
      let exactKey = null
      if (loc !== undefined) {
        if (hit.field === 'response' && Number.isSafeInteger(loc.turn) && Number.isSafeInteger(loc.step)) {
          const kind = 'assistant-step'
          exactKey = `${kind.length}:${kind}${loc.turn}:${loc.step}`
        } else if (hit.field === 'prompt' && typeof loc.messageId === 'string' && loc.messageId.length > 0) {
          const kind = 'input-message'
          exactKey = `${kind.length}:${kind}${loc.messageId}`
        }
      }
      if (exactKey !== null) {
        const exact = list.filter(element => element.getAttribute('data-chat-node-key') === exactKey)
        if (exact.length > 0) list = exact
      }
      if (loc !== undefined && typeof loc.turn === 'number') {
        const inTurn = list.filter(element => {
          const holder = element.closest('[data-chat-turn]')
          const value = element.getAttribute('data-chat-turn') ?? (holder === null ? null : holder.getAttribute('data-chat-turn'))
          return value === String(loc.turn)
        })
        if (inTurn.length > 0) list = inTurn
      }
      if (loc !== undefined && typeof loc.callId === 'string' && loc.callId.length > 0) {
        const selector = '[data-chat-call-id="' + cssEscape(loc.callId) + '"]'
        const inCall = list.filter(element => element.matches(selector) || element.querySelector(selector) !== null)
        if (inCall.length > 0) list = inCall
      }
      const probeList = probesFor(hit, query)
      const trimmed = typeof query === 'string' ? query.trim() : ''
      const terms = Array.from(new Set([squeeze(trimmed), ...trimmed.split(/\s+/u).map(squeeze)].filter(Boolean)))
      const kindRank = element => {
        const position = kinds.indexOf(element.getAttribute('data-chat-flow-kind'))
        return position < 0 ? kinds.length : position
      }
      const scored = []
      for (const element of list) {
        const value = squeeze(element.textContent)
        if (value === '') continue
        let termHits = 0
        for (const term of terms) if (term.length > 0 && value.includes(term)) termHits += 1
        const snippetHit = probeList.some(probe => value.includes(probe))
        if (termHits === 0 && !snippetHit) continue
        scored.push({ element, score: termHits + (snippetHit ? 1 : 0) })
      }
      // Strongest rendered-text evidence first; ties prefer the expected Chat flow kind.
      scored.sort((left, right) => right.score - left.score || kindRank(left.element) - kindRank(right.element))
      return {
        text: scored.map(entry => entry.element),
        placement: orderByKind(list, kinds),
        chatVisible: true,
      }
    }

    /** Expand `hidden="until-found"` ancestors so the matched content can be shown and scrolled to. */
    function revealHidden(element, root) {
      const hidden = []
      for (let node = element; node !== null && (root === null || node !== root.parentElement); node = node.parentElement) {
        if (node.nodeType === 1 && node.getAttribute('hidden') === 'until-found') hidden.push(node)
      }
      hidden.reverse()
      for (const node of hidden) node.dispatchEvent(new Event('beforematch'))
      return hidden.length
    }

    function clearFindVisuals() {
      try {
        if (window.CSS && CSS.highlights) CSS.highlights.delete(HIGHLIGHT_KEY)
      } catch {
        // Custom Highlight is optional.
      }
    }

    /**
     * Whether a text node belongs to hidden assistant reasoning or to a nested non-message
     * node inside the located block. Only the visible message text may be highlighted:
     * reasoning rows (the "thinking" preview/body), context injections and tool rows are
     * never part of a prompt or response hit inside the index.
     */
    function excludedTextNode(node, root) {
      const rootKind = root.getAttribute('data-chat-flow-kind')
      for (let element = node.parentElement; element !== null && element !== root.parentElement; element = element.parentElement) {
        if (element.getAttribute('data-variant') === 'think') return true
        if (element.getAttribute('data-chat-group-part') === 'reasoning') return true
        const flowKind = element.getAttribute('data-chat-flow-kind')
        if (flowKind !== null && flowKind !== rootKind) return true
      }
      return false
    }

    /** Collect non-overlapping text ranges for every query term inside the visible text of one block. */
    function rangesFor(element, terms) {
      const ranges = []
      const accept = (node) => {
        const tag = node.parentElement === null ? '' : node.parentElement.tagName
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return NodeFilter.FILTER_REJECT
        return excludedTextNode(node, element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      }
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: accept })
      const nodes = []
      let node
      while ((node = walker.nextNode())) {
        if ((node.nodeValue || '').length > 0) nodes.push(node)
      }
      const lowered = terms.map(term => term.toLowerCase()).filter(Boolean)
      for (const textNode of nodes) {
        const raw = textNode.nodeValue || ''
        const lower = raw.toLowerCase()
        for (const term of lowered) {
          if (term.length === 0) continue
          let from = 0
          while (from <= lower.length - term.length) {
            const at = lower.indexOf(term, from)
            if (at < 0) break
            const end = at + term.length
            const duplicate = ranges.some(range => range.node === textNode && at < range.end && end > range.start)
            if (!duplicate) ranges.push({ node: textNode, start: at, end })
            from = at + Math.max(1, term.length)
          }
        }
      }
      return ranges
    }

    /**
     * Highlight every match inside a group's visible message blocks at once and scroll to the
     * earliest matched block. Blocks are ordered by conversation position.
     * @param {HTMLElement[]} blocks - response/prompt wrappers belonging to one hit group.
     * @param {string} query - raw user query.
     * @returns {number} total highlighted text ranges across all blocks.
     */
    function highlightAndReveal(blocks, query) {
      clearFindVisuals()
      const trimmed = query.trim()
      const terms = Array.from(new Set([trimmed, ...trimmed.split(/\s+/u)].filter(Boolean))).sort((left, right) => right.length - left.length)
      const lowerQuery = trimmed.toLowerCase()
      const collected = []
      let anchor = blocks[0] ?? null
      let anchorChosen = false
      for (const element of blocks) {
        const ranges = rangesFor(element, terms)
        if (ranges.length === 0) continue
        if (!anchorChosen) {
          let whole = null
          for (const range of ranges) {
            const value = (range.node.nodeValue || '').slice(range.start, range.end).toLowerCase()
            if (value === lowerQuery) { whole = range; break }
          }
          const best = whole || ranges[0]
          const parent = best.node.parentElement
          anchor = parent ?? element
          anchorChosen = true
        }
        for (const range of ranges) collected.push(range)
      }
      if (window.CSS && CSS.highlights && typeof window.Highlight === 'function' && collected.length > 0) {
        try {
          const domRanges = collected.map(range => {
            const domRange = document.createRange()
            domRange.setStart(range.node, range.start)
            domRange.setEnd(range.node, range.end)
            return domRange
          })
          CSS.highlights.set(HIGHLIGHT_KEY, new window.Highlight(...domRanges))
        } catch {
          // Highlighting is progressive enhancement.
        }
      }
      if (anchor !== null) {
        try {
          const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
          anchor.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
        } catch {
          try { anchor.scrollIntoView() } catch { /* nothing else to do */ }
        }
      }
      return collected.length
    }

    /**
     * Resolve the DOM wrappers for every event of one hit group using exact node keys.
     * Falls back to the heuristic candidates only when a key cannot be computed or found.
     * @param {{hit: object, loc: object | undefined}[]} entries - located hits in seq order.
     * @param {string} rawQuery - raw user query for fallback matching.
     * @returns {{ blocks: HTMLElement[], chatVisible: boolean }} ordered unique wrappers.
     */
    function resolveGroupBlocks(entries, rawQuery) {
      const root = mainChatRoot()
      if (root === null) return { blocks: [], chatVisible: false }
      const all = Array.from(root.querySelectorAll('[data-chat-node-key]'))
        .filter(element => element.closest('[data-sidebar-right-session]') === null)
      const blocks = []
      for (const { hit, loc } of entries) {
        let matched = []
        const key = exactKeyFor(hit, loc)
        if (key !== null) {
          matched = all.filter(element => {
            if (element.getAttribute('data-chat-node-key') !== key) return false
            if (hit.field === 'response') {
              const part = element.getAttribute('data-chat-group-part')
              return part === null || part === 'response'
            }
            return true
          })
        }
        if (matched.length === 0) {
          const candidates = collectCandidates(hit, loc, rawQuery)
          const pick = candidates.text[0] ?? candidates.placement[0]
          if (pick !== undefined) matched = [pick]
        }
        for (const element of matched) if (!blocks.includes(element)) blocks.push(element)
      }
      return { blocks, chatVisible: true }
    }


    // -----------------------------------------------------------------------
    // Icons (inline, inherit currentColor)
    // -----------------------------------------------------------------------

    function SearchIcon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 6.8, cy: 6.8, r: 4.1, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('path', { d: 'M9.9 9.9L13.4 13.4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
    }
    function ChevronUpIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 8.6L7 4.6L11 8.6', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function ChevronDownIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 5.4L7 9.4L11 5.4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function CloseIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
    }
    function GripIcon() {
      const dots = []
      for (const cx of [3.5, 8.5]) {
        for (const cy of [3, 8, 13]) {
          dots.push(h('circle', { key: cx + '-' + cy, cx, cy, r: 1.1 }))
        }
      }
      return h('svg', { width: 12, height: 16, viewBox: '0 0 12 16', fill: 'currentColor', 'aria-hidden': true }, ...dots)
    }

    // -----------------------------------------------------------------------
    // Styles (host theme tokens; the bar lives in the application document portal)
    // -----------------------------------------------------------------------

    const STYLE_TEXT = [
      '::highlight(' + HIGHLIGHT_KEY + ') { background-color: rgba(255, 208, 64, 0.40); background-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 38%, transparent); color: inherit; }',
      '.dsh-session-find-trigger { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; outline: none; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background-color 160ms ease, color 160ms ease, box-shadow 160ms ease; }',
      '.dsh-session-find-trigger:focus-visible { color: var(--dsw-alias-label-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent); }',
      '@media (hover: hover) { .dsh-session-find-trigger:hover { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color: var(--dsw-alias-label-primary); } }',
      '.dsh-session-find-bar { position: fixed; z-index: 1000; display: flex; flex-direction: column; align-items: stretch; max-width: calc(100vw - 24px); box-sizing: border-box; padding: 5px 6px; border-radius: 16px; border: 1px solid var(--dsw-alias-border-l1); border-color: color-mix(in srgb, var(--dsw-alias-border-l2) 48%, transparent); background: var(--dsw-alias-bg-overlay); background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 68%, transparent); -webkit-backdrop-filter: blur(28px) saturate(180%); backdrop-filter: blur(28px) saturate(180%); color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; line-height: 1.4; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 1px 2px rgba(0, 0, 0, 0.06); transition: box-shadow 200ms ease, border-color 200ms ease; }',
      '.dsh-session-find-row { display: flex; align-items: center; gap: 2px; min-width: 0; }',
      '.dsh-session-find-bar:focus-within { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.16), 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); }',
      '.dsh-session-find-grip { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 24px; height: 30px; border-radius: 8px; outline: none; color: var(--dsw-alias-label-secondary); opacity: 0.5; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; transition: opacity 150ms ease, background-color 150ms ease; }',
      '@media (hover: hover) { .dsh-session-find-grip:hover { opacity: 0.9; background: color-mix(in srgb, var(--dsw-alias-label-secondary) 10%, transparent); } }',
      '.dsh-session-find-grip:active { cursor: grabbing; opacity: 0.9; }',
      '.dsh-session-find-input { flex: 1 1 auto; min-width: 0; padding: 5px 2px; border: 0; outline: none; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13.5px; letter-spacing: 0.01em; caret-color: var(--dsw-alias-brand-primary); }',
      '.dsh-session-find-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.7; }',
      '.dsh-session-find-status { flex: none; min-width: 46px; max-width: 150px; overflow: hidden; padding: 0 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; text-align: right; text-overflow: ellipsis; white-space: nowrap; letter-spacing: 0.01em; }',
      '.dsh-session-find-btn { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; outline: none; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background-color 150ms ease, color 150ms ease, box-shadow 150ms ease, transform 120ms ease; }',
      '.dsh-session-find-btn:focus-visible { color: var(--dsw-alias-label-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent); }',
      '.dsh-session-find-btn:disabled { opacity: 0.32; cursor: default; }',
      '@media (hover: hover) { .dsh-session-find-btn:not(:disabled):hover { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color: var(--dsw-alias-label-primary); } }',
      '@media (hover: hover) { .dsh-session-find-btn:not(:disabled):active { transform: scale(0.94); } }',
      '.dsh-session-find-bar--dragging { user-select: none; -webkit-user-select: none; }',
      '@media (prefers-color-scheme: dark) { .dsh-session-find-bar { box-shadow: 0 14px 44px rgba(0, 0, 0, 0.46), 0 1px 1px rgba(0, 0, 0, 0.3); } }',
      '@media (prefers-reduced-motion: reduce) { .dsh-session-find-trigger, .dsh-session-find-bar, .dsh-session-find-btn, .dsh-session-find-grip { transition: none; } .dsh-session-find-btn:not(:disabled):active { transform: none; } }',
    ].join('\n')

    // -----------------------------------------------------------------------
    // Component
    // -----------------------------------------------------------------------

    /**
     * Session-header utility that owns the Ctrl+F binding and the find bar.
     * Slot-injected props: search(query, signal), locate(seq), loadThrough(seq).
     */
    function SessionFindHeader(props) {
      const { t, sessionId, usePanelInfo, useDocumentPortal } = props
      const panelId = usePanelInfo(state => state.activePanelId)
      const Portal = useDocumentPortal()
      // Slot-injected callbacks may be rebuilt per render; always call the latest through one ref
      // so effects and pending navigations never depend on a stale or unstable function identity.
      const latest = useRef(props)
      latest.current = props

      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [groups, setGroups] = useState([])
      const [index, setIndex] = useState(-1)
      const [phase, setPhase] = useState('idle')
      const [hasMore, setHasMore] = useState(false)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState(false)
      const [geometry, setGeometry] = useState({ top: 64, right: 20, width: 360 })
      const [position, setPosition] = useState(readStoredPosition)
      const [dragging, setDragging] = useState(false)

      const phaseRef = useRef(phase)
      phaseRef.current = phase

      const barRef = useRef(null)
      const dragRef = useRef(null)
      const inputRef = useRef(null)
      const restoreFocusRef = useRef(null)
      const navRef = useRef(0)
      const stateRef = useRef({ groups: [], index: -1, query: '' })
      stateRef.current.groups = groups
      stateRef.current.index = index
      stateRef.current.query = query
      const locateCacheRef = useRef(new Map())

      const panelRef = useRef(panelId)
      panelRef.current = panelId

      const focusInput = useCallback(() => {
        const input = inputRef.current
        if (input === null) return
        input.focus()
        input.select()
      }, [])

      const closeFind = useCallback(() => {
        navRef.current += 1
        clearFindVisuals()
        dragRef.current = null
        setDragging(false)
        setOpen(false)
        setBusy(false)
        setNotice(null)
        const restore = restoreFocusRef.current
        restoreFocusRef.current = null
        if (restore !== null && restore.isConnected && typeof restore.focus === 'function') {
          try { restore.focus() } catch { /* previous focus may be gone */ }
        }
      }, [])

      const openFind = useCallback(() => {
        if (open) {
          focusInput()
          return
        }
        const active = document.activeElement
        restoreFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null
        // The header is shared by every conversation view; say so up front when Chat is not showing.
        setNotice(mainChatRoot() === null ? t('find.chatOnly') : null)
        setOpen(true)
      }, [open, focusInput, t])

      const openRef = useRef(null)
      openRef.current = openFind

      // Reset everything when the slot switches to another session.
      const previousSessionRef = useRef(sessionId)
      useEffect(() => {
        if (previousSessionRef.current === sessionId) return
        previousSessionRef.current = sessionId
        navRef.current += 1
        clearFindVisuals()
        restoreFocusRef.current = null
        setOpen(false)
        setQuery('')
        locateCacheRef.current.clear()
        setGroups([])
        setIndex(-1)
        setPhase('idle')
        setHasMore(false)
        setNotice(null)
      }, [sessionId])

      // Focus the input whenever the bar opens.
      useEffect(() => {
        if (!open) return undefined
        const frame = requestAnimationFrame(() => focusInput())
        return () => cancelAnimationFrame(frame)
      }, [open, focusInput])

      // Keep the bar below the real conversation scrollport; header tabs, the right
      // sidebar and the desktop titlebar all change that geometry at runtime.
      // A dragged position is kept, but clamped back inside the viewport on every resize.
      useEffect(() => {
        if (!open) return undefined
        const sync = () => {
          const next = barGeometry()
          setGeometry(next)
          setPosition(current => clampPosition(current, next.width, 44))
        }
        sync()
        window.addEventListener('resize', sync)
        return () => window.removeEventListener('resize', sync)
      }, [open, panelId])

      // Remember where the user dragged the bar across openings and reloads.
      useEffect(() => {
        if (position !== null) storePosition(position)
      }, [position])

      // Leaving the conversation panel (Plugins, Settings, …) closes the bar so it
      // can never float over a page it does not search.
      useEffect(() => {
        if (panelId === null) return
        navRef.current += 1
        clearFindVisuals()
        setOpen(false)
        setBusy(false)
        setNotice(null)
      }, [panelId])

      // Clear visuals when the component unmounts.
      useEffect(() => () => {
        navRef.current += 1
        clearFindVisuals()
      }, [])

      // Ctrl+F / Cmd+F: open and focus the bar, except inside a code viewer (its own find wins).
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.defaultPrevented || event.isComposing) return
          const primary = event.ctrlKey || event.metaKey
          if (!primary || event.altKey || event.shiftKey || event.code !== 'KeyF') return
          if (panelRef.current !== null) return
          const target = event.target
          if (target instanceof Element && target.closest('[data-code-viewer]') !== null) return
          if (document.querySelector(MODAL_SELECTOR) !== null) return
          event.preventDefault()
          openRef.current()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [])

      const onGripPointerDown = useCallback((event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        const bar = barRef.current
        if (bar === null) return
        const rect = bar.getBoundingClientRect()
        dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* older engines */ }
        // Freeze the bar at its current rect so switching from the anchored (right) layout to a
        // free (left/top) layout never makes it jump under the pointer.
        setPosition(clampPosition({ left: rect.left, top: rect.top }, rect.width, rect.height))
        setDragging(true)
        event.preventDefault()
      }, [])

      const onGripPointerMove = useCallback((event) => {
        const drag = dragRef.current
        const bar = barRef.current
        if (drag === null || bar === null) return
        const rect = bar.getBoundingClientRect()
        setPosition(clampPosition(
          { left: event.clientX - drag.dx, top: event.clientY - drag.dy },
          rect.width,
          rect.height,
        ))
      }, [])

      const endDrag = useCallback((event) => {
        if (dragRef.current === null) return
        dragRef.current = null
        setDragging(false)
        try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* already released */ }
      }, [])

      const resetPosition = useCallback(() => {
        dragRef.current = null
        setDragging(false)
        setPosition(null)
        storePosition(null)
      }, [])

      const jumpTo = useCallback(async (position, list, rawQuery) => {
        const group = list[position]
        if (group === undefined || group.matches.length === 0) return
        const hits = group.matches
        if (mainChatRoot() === null) {
          clearFindVisuals()
          setBusy(false)
          setNotice(t('find.chatOnly'))
          return
        }
        const nav = ++navRef.current
        setNotice(null)
        clearFindVisuals()
        // Only show a loading message when history paging is slow enough to notice.
        const busyTimer = setTimeout(() => { if (nav === navRef.current) setBusy(true) }, 140)
        try {
          // Locate every indexed event of this place (a turn's answer can consist of several
          // assistant messages) and cache the placement hints per seq.
          const entries = await Promise.all(hits.map(async (hit) => {
            const cache = locateCacheRef.current
            if (cache.has(hit.seq)) return { hit, loc: cache.get(hit.seq) }
            let loc
            try {
              const located = await withTimeout(latest.current.locate(hit.seq), 2500)
              if (located && located.ok === true) loc = located.value
            } catch {
              loc = undefined
            }
            cache.set(hit.seq, loc)
            return { hit, loc }
          }))
          if (nav !== navRef.current) return
          try {
            await withTimeout(latest.current.loadThrough(hits[hits.length - 1].seq), 12000)
          } catch {
            // The events may already be in the loaded window; DOM polling below still decides.
          }
          if (nav !== navRef.current) return

          const startedAt = Date.now()
          let resolved = resolveGroupBlocks(entries, rawQuery)
          while (resolved.chatVisible && resolved.blocks.length === 0 && Date.now() - startedAt < NAVIGATION_TIMEOUT_MS) {
            await sleep(90)
            if (nav !== navRef.current) return
            resolved = resolveGroupBlocks(entries, rawQuery)
          }
          if (nav !== navRef.current) return
          if (!resolved.chatVisible) {
            setNotice(t('find.chatOnly'))
            return
          }
          if (resolved.blocks.length === 0) {
            setNotice(t('find.notFound'))
            return
          }
          // Matched text may live inside folded (`hidden="until-found"`) content: ask the
          // conversation to reveal those ancestors, then re-resolve after React commits.
          let expanded = 0
          for (const block of resolved.blocks) expanded += revealHidden(block, mainChatRoot())
          if (expanded > 0) {
            await sleep(80)
            if (nav !== navRef.current) return
            const refreshed = resolveGroupBlocks(entries, rawQuery)
            if (refreshed.blocks.length > 0) resolved = refreshed
          }
          const blocks = resolved.blocks.filter(block => block.isConnected)
          if (blocks.length === 0) {
            setNotice(t('find.notFound'))
            return
          }
          highlightAndReveal(blocks, rawQuery)
        } finally {
          clearTimeout(busyTimer)
          if (nav === navRef.current) setBusy(false)
        }
      }, [t])

      const jumpRef = useRef(null)
      jumpRef.current = jumpTo

      // Search the local index whenever the bar is open and the query changes.
      useEffect(() => {
        if (!open) return undefined
        const trimmed = query.trim()
        navRef.current += 1
        clearFindVisuals()
        setBusy(false)
        stateRef.current = { groups: [], index: -1, query }
        setGroups([])
        setIndex(-1)
        setHasMore(false)
        if (trimmed === '') {
          setPhase('idle')
          setNotice(mainChatRoot() === null ? latest.current.t('find.chatOnly') : null)
          return undefined
        }
        setNotice(null)
        if (mainChatRoot() === null) {
          // Trajectory and other conversation views share the header but have no Chat
          // flow to locate a hit in; say so instead of promising a jump that cannot happen.
          setPhase('chatOnly')
          return undefined
        }
        // Clear stale hits immediately: Enter during the debounce must not navigate the previous query.
        setPhase('searching')
        const controller = new AbortController()
        const timer = setTimeout(async () => {
          try {
            const response = await latest.current.search(trimmed, controller.signal)
            if (controller.signal.aborted) return
            if (!response || response.ok !== true) {
              setGroups([])
              setIndex(-1)
              setPhase('error')
              return
            }
            const value = response.value
            if (!value.available) {
              setGroups([])
              setIndex(-1)
              setPhase('unavailable')
              return
            }
            const sorted = value.items.slice().sort((left, right) => {
              const a = left.seq === null ? Number.MAX_SAFE_INTEGER : left.seq
              const b = right.seq === null ? Number.MAX_SAFE_INTEGER : right.seq
              return a - b
            })
            // Flat index matches become visible places: one per prompt and one per turn's
            // assistant answer text, so several assistant messages of one turn count once.
            const grouped = groupMatches(sorted)
            // Start at the newest place in the result: the reader is almost always near the
            // tail, so the first jump stays in the loaded window and needs no history paging.
            const initial = grouped.length > 0 ? grouped.length - 1 : -1
            stateRef.current = { groups: grouped, index: initial, query }
            setGroups(grouped)
            setHasMore(value.hasMore)
            setIndex(initial)
            setPhase('done')
            if (initial >= 0) void jumpRef.current(initial, grouped, trimmed)
          } catch {
            if (controller.signal.aborted) return
            setGroups([])
            setIndex(-1)
            setPhase('error')
          }
        }, QUERY_DEBOUNCE_MS)
        return () => {
          clearTimeout(timer)
          controller.abort()
        }
      }, [open, query, sessionId])

      const step = useCallback((delta) => {
        if (phaseRef.current !== 'done') return
        const current = stateRef.current
        if (current.groups.length === 0) return
        const next = (Math.max(current.index, 0) + delta + current.groups.length) % current.groups.length
        stateRef.current.index = next
        setIndex(next)
        void jumpRef.current(next, current.groups, current.query.trim())
      }, [])

      const onInputKeyDown = useCallback((event) => {
        if ((event.nativeEvent && event.nativeEvent.isComposing) || event.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          step(event.shiftKey ? -1 : 1)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          closeFind()
        }
      }, [step, closeFind])

      const onBarKeyDown = useCallback((event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeFind()
        }
      }, [closeFind])

      let status = ''
      if (notice !== null) status = notice
      else if (phase === 'searching') status = t('find.searching')
      else if (phase === 'chatOnly') status = t('find.chatOnly')
      else if (phase === 'error') status = t('find.error')
      else if (phase === 'unavailable') status = t('find.unavailable')
      else if (busy) status = t('find.loading')
      else if (phase === 'done') {
        if (groups.length === 0) status = t('find.empty')
        else {
          const current = Math.max(index, 0) + 1
          status = hasMore ? t('find.countMore', { current, total: groups.length }) : t('find.count', { current, total: groups.length })
        }
      }
      const hasMatches = groups.length > 0
      const barStyle = position === null
        ? { top: geometry.top + 'px', right: geometry.right + 'px', width: geometry.width + 'px' }
        : { left: position.left + 'px', top: position.top + 'px', width: geometry.width + 'px' }

      const bar = open
        ? h(Portal, null,
          h('div', {
            ref: barRef,
            className: dragging ? 'dsh-session-find-bar dsh-session-find-bar--dragging' : 'dsh-session-find-bar',
            role: 'search',
            'aria-label': t('find.label'),
            style: barStyle,
            onKeyDown: onBarKeyDown,
          },
          h('div', { className: 'dsh-session-find-row' },
            h('span', {
              className: 'dsh-session-find-grip',
              title: t('find.handle'),
              'aria-hidden': true,
              onPointerDown: onGripPointerDown,
              onPointerMove: onGripPointerMove,
              onPointerUp: endDrag,
              onPointerCancel: endDrag,
              onDoubleClick: resetPosition,
            }, h(GripIcon)),
            h('input', {
              ref: inputRef,
              className: 'dsh-session-find-input',
              type: 'text',
              value: query,
              placeholder: t('find.placeholder'),
              'aria-label': t('find.label'),
              spellCheck: false,
              autoComplete: 'off',
              autoCorrect: 'off',
              autoCapitalize: 'off',
              onChange: event => setQuery(event.target.value),
              onKeyDown: onInputKeyDown,
            }),
            h('span', { className: 'dsh-session-find-status', role: 'status', 'aria-live': 'polite', title: status }, status),
            h('button', {
              type: 'button', className: 'dsh-session-find-btn', title: t('find.prev'), 'aria-label': t('find.prev'),
              disabled: !hasMatches, onClick: () => step(-1),
            }, h(ChevronUpIcon)),
            h('button', {
              type: 'button', className: 'dsh-session-find-btn', title: t('find.next'), 'aria-label': t('find.next'),
              disabled: !hasMatches, onClick: () => step(1),
            }, h(ChevronDownIcon)),
            h('button', {
              type: 'button', className: 'dsh-session-find-btn', title: t('find.close'), 'aria-label': t('find.close'),
              onClick: closeFind,
            }, h(CloseIcon)))))
        : null

      return h(React.Fragment, null,
        h('style', null, STYLE_TEXT),
        h('button', {
          type: 'button',
          className: 'dsh-session-find-trigger',
          title: t('action.open'),
          'aria-label': t('action.open'),
          onClick: openFind,
        }, h(SearchIcon)),
        bar)
    }

    // -----------------------------------------------------------------------
    // Plugin definition
    // -----------------------------------------------------------------------

    return {
      inject: ['slots', 'locale', 'remote', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-session-find-bar: dictionaries')

        let service
        ctx.effect(async () => {
          const dispose = await ctx.remote.$mount(SESSION_FIND_REMOTE)
          const reflect = ctx.reflect
          const mounted = reflect !== undefined && typeof reflect.get === 'function'
            ? reflect.get('remote.sessionFind')
            : undefined
          service = mounted ?? (ctx.remote === undefined ? undefined : ctx.remote.sessionFind)
          if (service === undefined) {
            throw new Error('dsh-session-find-bar: the sessionFind Remote namespace did not mount')
          }
          return () => {
            service = undefined
            void dispose()
          }
        }, 'dsh-session-find-bar: remote')

        const notReady = { ok: false, error: { code: 'not-ready', message: 'session find is not ready', details: {} } }

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'session-find-bar',
          order: 10,
          locale: NS,
          inject: (sessionId) => ({
            search: (query, signal) => {
              if (service === undefined) return Promise.resolve(notReady)
              return service.search(sessionId, { query }, signal)
            },
            locate: (seq, signal) => {
              if (service === undefined) return Promise.resolve(notReady)
              return service.locate(sessionId, seq, signal)
            },
            loadThrough: (seq) => {
              const sessions = ctx.sessions
              const binding = sessions !== undefined && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined
              const session = binding !== undefined ? binding.session : undefined
              if (session === undefined || typeof session.loadThrough !== 'function') return Promise.resolve()
              return session.loadThrough(seq)
            },
          }),
        }, SessionFindHeader))
      },
    }
  },
})
