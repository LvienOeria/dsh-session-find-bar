/**
 * dsh-session-find-bar -- Host half.
 *
 * Exposes two read-only Host methods through a strict Typert Remote namespace
 * (`sessionFind`):
 *
 *   search(sessionId, { query })  full-text search of the user prompts and
 *                                 assistant replies inside one session, backed by
 *                                 the deployment's local session search index
 *                                 (`ctx.sessionSearch.searchSession`). Thinking
 *                                 and tool calls/results are not searched. No
 *                                 model call, no network request.
 *   locate(sessionId, seq)        event metadata (turn, step, message id) for
 *                                 one indexed event seq, so the browser find bar
 *                                 can scroll to and highlight that exact event.
 *
 * The browser half mounts the matching descriptors and renders the find bar;
 * see ./client.js. Search text and session content never leave this Host.
 */
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export const name = 'dsh-session-find-bar'

/** `sessionSearch` is optional (search can be disabled); `sessionQuery` ships in every Web/Desktop profile. */
export const inject = ['typert', 'sessionQuery']

/** Only human-visible conversation text: user prompts and assistant replies. */
const CONTENT_FIELDS = ['prompt', 'response']
const ALL_FIELDS = ['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result']
/** Safety ceiling for one query; reaching it is reported as `hasMore` (shown with a trailing `+`). */
const MAX_MATCHES = 5000
const MAX_PAGES = 600
const MAX_QUERY_CHARS = 300
const EVENT_WINDOW_BEFORE = 50

// ---------------------------------------------------------------------------
// Strict wire validators. The client contribution carries the same shapes.
// ---------------------------------------------------------------------------

function fail(message) {
  throw new TypeError(message)
}

function record(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${label} must be an object`)
  }
  return value
}

function onlyKeys(value, label, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${label} has an unexpected field "${key}"`)
  }
}

function safeNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${label} must be a non-negative integer`)
  return value
}

function finiteNonNegativeNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`${label} must be a non-negative finite number`)
  return value
}

function parseSessionId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    fail('sessionId must be a non-empty string')
  }
  return value
}

function parseSearchRequest(value) {
  const request = record(value, 'request')
  onlyKeys(request, 'request', ['query'])
  if (typeof request.query !== 'string') fail('query must be a string')
  const query = request.query.trim()
  if (query.length === 0 || query.length > MAX_QUERY_CHARS || query.includes('\u0000')) {
    fail(`query must be non-empty text of at most ${MAX_QUERY_CHARS} characters`)
  }
  return { query }
}

function parseHighlights(value, label, snippetLength) {
  if (!Array.isArray(value)) fail(`${label} must be an array`)
  return value.map((raw, index) => {
    const span = record(raw, `${label}[${index}]`)
    onlyKeys(span, `${label}[${index}]`, ['start', 'end'])
    if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end)) {
      fail(`${label}[${index}] must carry integer start and end`)
    }
    if (span.start < 0 || span.end <= span.start || span.end > snippetLength) {
      fail(`${label}[${index}] is outside its snippet`)
    }
    return { start: span.start, end: span.end }
  })
}

function parseMatch(raw, label) {
  const match = record(raw, label)
  onlyKeys(match, label, ['field', 'seq', 'time', 'snippet', 'highlights', 'group'])
  if (!ALL_FIELDS.includes(match.field)) fail(`${label}.field is not a session search field`)
  if (match.seq !== null) safeNonNegativeInteger(match.seq, `${label}.seq`)
  finiteNonNegativeNumber(match.time, `${label}.time`)
  if (typeof match.snippet !== 'string') fail(`${label}.snippet must be a string`)
  if (typeof match.group !== 'string' || match.group.length === 0) fail(`${label}.group must be a non-empty string`)
  return {
    field: match.field,
    seq: match.seq,
    time: match.time,
    snippet: match.snippet,
    highlights: parseHighlights(match.highlights, `${label}.highlights`, match.snippet.length),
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
    items: result.items.map((item, index) => parseMatch(item, `items[${index}]`)),
    hasMore: result.hasMore,
    complete: result.complete,
  }
}

function parseLocateResult(value) {
  const result = record(value, 'result')
  onlyKeys(result, 'result', ['eventType', 'turn', 'step', 'callId', 'messageId'])
  if (typeof result.eventType !== 'string' || result.eventType.length === 0) {
    fail('result.eventType must be a non-empty string')
  }
  const parsed = { eventType: result.eventType }
  if (result.turn !== undefined) parsed.turn = safeNonNegativeInteger(result.turn, 'result.turn')
  if (result.step !== undefined) parsed.step = safeNonNegativeInteger(result.step, 'result.step')
  if (result.callId !== undefined) {
    if (typeof result.callId !== 'string' || result.callId.length === 0) fail('result.callId must be a non-empty string')
    parsed.callId = result.callId
  }
  if (result.messageId !== undefined) {
    if (typeof result.messageId !== 'string' || result.messageId.length === 0) fail('result.messageId must be a non-empty string')
    parsed.messageId = result.messageId
  }
  return parsed
}

function strictCodec(typeSymbol, parse) {
  return {
    mode: 'strict',
    typeSymbol: `dsh-session-find-bar#${typeSymbol}`,
    create: () => ({ parse }),
  }
}

function jsonParameter(name, typeSymbol, parse) {
  return {
    name,
    wire: name,
    source: 'json',
    codec: strictCodec(typeSymbol, parse),
  }
}

/** Invocation descriptors shared verbatim by the Host manifest and the Client contribution. */
export const SESSION_FIND_INVOCATIONS = [
  {
    id: 'dsh-session-find-bar#sessionFind/search',
    service: 'sessionFind',
    namespace: 'sessionFind',
    method: 'search',
    invocation: { kind: 'direct' },
    description: 'Search one session through the local full-text index.',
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
    description: 'Read event placement metadata for one indexed event seq.',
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
]

const TYPERT_MANIFEST = {
  package: 'dsh-session-find-bar',
  face: 'host',
  schemas: [],
  model: {
    services: [
      {
        key: 'sessionFind',
        exportName: 'SessionFindService',
        description: 'Local full-text search within one session for the Ctrl+F find bar.',
        tags: [],
        members: [
          {
            kind: 'method',
            name: 'search',
            signature: 'search(sessionId: SessionId, request: SearchRequest, signal?: AbortSignal): Promise<SearchResult>',
          },
          {
            kind: 'method',
            name: 'locate',
            signature: 'locate(sessionId: SessionId, seq: number, signal?: AbortSignal): Promise<LocateResult>',
          },
        ],
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
  invocations: SESSION_FIND_INVOCATIONS,
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** The `sessionFind` Remote service, registered on the Host as `ctx.sessionFind`. */
export class SessionFindService extends TypertRemoteService {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx - owning Host context.
   */
  constructor(ctx) {
    super(ctx, 'sessionFind')
    this.hostContext = ctx
  }

  /**
   * Full-text search inside one session through the local index. Never calls a model.
   * @param {string} sessionId - target session.
   * @param {{ query: string }} request - trimmed search text.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} matches in document order (ascending event seq).
   */
  async search(sessionId, request, signal) {
    const id = parseSessionId(sessionId)
    const { query } = parseSearchRequest(request)
    const search = this.hostContext.get('sessionSearch')
    const unavailable = { sessionId: id, available: false, items: [], hasMore: false, complete: true }
    if (search === undefined || typeof search.searchSession !== 'function') return unavailable
    const capabilities = search.capabilities()
    if (!capabilities.enabled) return unavailable
    const indexed = capabilities.indexedFields ?? []
    const fields = CONTENT_FIELDS.filter(field => indexed.includes(field))
    if (fields.length === 0) {
      return { sessionId: id, available: true, items: [], hasMore: false, complete: true }
    }
    const limit = Math.max(1, capabilities.maxLimit)
    const options = signal === undefined ? undefined : { signal }
    const allowed = new Set(CONTENT_FIELDS)
    const matches = new Map()
    let capped = false
    let complete = true
    let calls = 0
    const add = (items) => {
      for (const match of items) {
        if (match.seq === null || match.seq === undefined || !allowed.has(match.field)) continue
        const key = `${match.seq}:${match.field}`
        if (matches.has(key)) continue
        if (matches.size >= MAX_MATCHES) {
          capped = true
          return
        }
        matches.set(key, {
          field: match.field,
          seq: match.seq,
          time: match.time,
          snippet: match.snippet,
          highlights: match.highlights.map(span => ({ start: span.start, end: span.end })),
        })
      }
    }

    // The local index caps one page at its configured `maxLimit` (100 by default). To report and
    // navigate EVERY match, split the event-seq range in halves wherever a page says `hasMore`,
    // until each leaf fits in one page. A single event has at most a handful of field matches, so
    // the split always terminates. This stays index-only: no model call, no separate full scan.
    const events = await this.hostContext.sessionQuery.listEvents(id)
    let maxSeq = -1
    for (const event of events) if (event.seq > maxSeq) maxSeq = event.seq
    if (maxSeq < 0) {
      return { sessionId: id, available: true, items: [], hasMore: false, complete: true }
    }
    const collect = async (from, to) => {
      if (capped || from > to) return
      calls += 1
      if (calls > MAX_PAGES) { capped = true; return }
      const page = await search.searchSession({ sessionId: id, query, fields, limit, seq: { from, to } }, options)
      if (page.complete !== true) complete = false
      if (!page.hasMore) {
        add(page.items)
        return
      }
      if (from === to) {
        // More field matches than one page on a single event: keep the page and flag truncation.
        add(page.items)
        capped = true
        return
      }
      const mid = from + Math.floor((to - from) / 2)
      await collect(from, mid)
      await collect(mid + 1, to)
    }
    await collect(0, maxSeq)
    const items = [...matches.values()].sort((left, right) => left.seq - right.seq)

    // One "hit" is one visible place, not one internal event:
    //   - each user prompt is its own place;
    //   - all assistant reply texts inside the same turn (intermediate narration, tool-step
    //     text, and the final answer) are one place, because the Chat renders them as one
    //     continuous answer stream.
    // The lightweight event list already fetched above gives the turn boundaries by seq.
    const turnStarts = []
    for (const event of events) if (event.type === 'turn/start') turnStarts.push(event.seq)
    for (const item of items) {
      if (item.field === 'prompt') {
        item.group = `p:${item.seq}`
        continue
      }
      let low = 0
      let high = turnStarts.length - 1
      let found = -1
      while (low <= high) {
        const mid = (low + high) >> 1
        if (turnStarts[mid] <= item.seq) {
          found = turnStarts[mid]
          low = mid + 1
        } else {
          high = mid - 1
        }
      }
      item.group = found >= 0 ? `r:${found}` : `s:${item.seq}`
    }
    return { sessionId: id, available: true, items, hasMore: capped, complete }
  }

  /**
   * Map one indexed event seq to Chat placement hints (turn, step, tool call id).
   * @param {string} sessionId - target session.
   * @param {number} seq - event sequence returned by `search`.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} placement hints; fields unknown to the event are omitted.
   */
  async locate(sessionId, seq, signal) {
    const id = parseSessionId(sessionId)
    const targetSeq = safeNonNegativeInteger(seq, 'seq')
    const query = this.hostContext.get('sessionQuery')
    if (query === undefined || typeof query.readEvent !== 'function') {
      return { eventType: 'unknown' }
    }
    const window = await query.readEvent({ sessionId: id, seq: targetSeq, before: EVENT_WINDOW_BEFORE, after: 0 }, signal)
    const event = window.target
    const data = event !== null && typeof event.data === 'object' && event.data !== null ? event.data : {}
    let turn = typeof data.turn === 'number' && Number.isSafeInteger(data.turn) ? data.turn : undefined
    const step = typeof data.step === 'number' && Number.isSafeInteger(data.step) ? data.step : undefined
    let callId
    let messageId
    if (event.type === 'user/message' && typeof data.id === 'string' && data.id.length > 0) {
      messageId = data.id
    }
    if (event.type === 'tool/call' && typeof data.callId === 'string' && data.callId.length > 0) {
      callId = data.callId
    } else if (event.type === 'tool/result') {
      const source = data.message !== null && typeof data.message === 'object' ? data.message.source : undefined
      if (source !== null && typeof source === 'object' && typeof source.callId === 'string' && source.callId.length > 0) {
        callId = source.callId
      }
    }
    if (turn === undefined) {
      // A human prompt carries no turn on its payload; the opened turn precedes it in the log window.
      for (const candidate of window.events) {
        if (candidate.seq > targetSeq) break
        if (candidate.type === 'turn/start' && candidate.data !== null && typeof candidate.data === 'object'
          && typeof candidate.data.turn === 'number' && Number.isSafeInteger(candidate.data.turn)) {
          turn = candidate.data.turn
        }
      }
    }
    const locate = { eventType: String(event.type) }
    if (turn !== undefined) locate.turn = turn
    if (step !== undefined) locate.step = step
    if (callId !== undefined) locate.callId = callId
    if (messageId !== undefined) locate.messageId = messageId
    return locate
  }
}

/**
 * Mount the `sessionFind` Remote service and register its strict Typert manifest.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  new SessionFindService(ctx)
  ctx.effect(() => {
    const dispose = ctx.typert.register(TYPERT_MANIFEST)
    return () => { void dispose() }
  }, 'dsh-session-find-bar: typert manifest')
}
