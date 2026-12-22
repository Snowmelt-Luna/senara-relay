// ============================================================
// 协议转换层：
//  - Anthropic Messages  (/v1/messages)
//  - OpenAI Responses API (/v1/responses)
// 做法：把外部协议请求翻译成内部 OpenAI Chat 请求交给 handleChat；
// 再用一个「res 兼容接收器」把 handleChat 写出的 OpenAI JSON / SSE 转回目标协议。
// ============================================================
import crypto from 'node:crypto';

function randomHex(n) {
  return crypto.randomBytes(n).toString('hex');
}

function statusToAnthropicType(status) {
  if (status === 400 || status === 422) return 'invalid_request_error';
  if (status === 401) return 'authentication_error';
  if (status === 403) return 'permission_error';
  if (status === 404) return 'not_found_error';
  if (status === 413) return 'request_too_large';
  if (status === 429) return 'rate_limit_error';
  if (status >= 500) return 'api_error';
  return 'invalid_request_error';
}

// ============================================================
// Anthropic Messages -> OpenAI Chat
// ============================================================
export function anthropicToOpenAI(body) {
  const out = { model: body.model, messages: [], stream: !!body.stream };
  if (body.system != null) {
    const sys = typeof body.system === 'string'
      ? body.system
      : (Array.isArray(body.system) ? body.system.map((b) => (b && (typeof b === 'string' ? b : b.text)) || '').join('\n') : '');
    if (String(sys).trim()) out.messages.push({ role: 'system', content: String(sys) });
  }
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role;
    if (role === 'assistant') {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content ?? '') }];
      const texts = [];
      const tcs = [];
      for (const b of blocks) {
        if (!b) continue;
        if (typeof b === 'string') { texts.push(b); continue; }
        if (b.type === 'text') texts.push(b.text || '');
        else if (b.type === 'tool_use') {
          tcs.push({
            id: b.id || ('call_' + randomHex(8)),
            type: 'function',
            function: { name: b.name || '', arguments: JSON.stringify(b.input || {}) },
          });
        }
      }
      const msg = { role: 'assistant', content: texts.join('') || null };
      if (tcs.length) msg.tool_calls = tcs;
      if (msg.content == null && !tcs.length) msg.content = '';
      out.messages.push(msg);
    } else {
      const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content ?? '') }];
      const texts = [];
      let hadTool = false;
      for (const b of blocks) {
        if (!b) continue;
        if (typeof b === 'string') { texts.push(b); continue; }
        if (b.type === 'tool_result') {
          hadTool = true;
          let c = b.content;
          if (Array.isArray(c)) c = c.map((x) => (typeof x === 'string' ? x : (x && x.text) || '')).join('\n');
          out.messages.push({ role: 'tool', tool_call_id: b.tool_use_id || '', content: typeof c === 'string' ? c : JSON.stringify(c ?? '') });
        } else if (b.type === 'text') {
          texts.push(b.text || '');
        }
      }
      if (texts.length || !hadTool) out.messages.push({ role: 'user', content: texts.join('\n') });
    }
  }
  if (Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (Number.isFinite(body.max_tokens)) out.max_tokens = body.max_tokens;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) out.stop = body.stop_sequences;
  if (out.stream) out.stream_options = { include_usage: true };
  if (Array.isArray(body.tools)) {
    out.tools = body.tools.map((t) => {
      if (!t) return null;
      if (t.type === 'function' && t.function && t.function.name) return t;
      if (!t.name) return null;
      return {
        type: 'function',
        function: {
          name: t.name,
          description: t.description || '',
          parameters: t.input_schema || { type: 'object', properties: {} },
        },
      };
    }).filter(Boolean);
  }
  if (body.tool_choice && typeof body.tool_choice === 'object') {
    const tc = body.tool_choice;
    if (tc.type === 'auto') out.tool_choice = 'auto';
    else if (tc.type === 'any') out.tool_choice = 'required';
    else if (tc.type === 'none') out.tool_choice = 'none';
    else if (tc.type === 'tool' && tc.name) out.tool_choice = { type: 'function', function: { name: tc.name } };
  }
  return out;
}

export function openaiToAnthropic(json, modelHint = '') {
  const choice = (json.choices && json.choices[0]) || {};
  const msg = choice.message || {};
  const content = [];
  if (msg.content) content.push({ type: 'text', text: String(msg.content) });
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      let input = {};
      try { input = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch { input = { _raw: (tc.function && tc.function.arguments) || '' }; }
      content.push({
        type: 'tool_use',
        id: tc.id || ('toolu_' + randomHex(12)),
        name: (tc.function && tc.function.name) || '',
        input,
      });
    }
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const fr = choice.finish_reason;
  const stop_reason = fr === 'tool_calls' ? 'tool_use' : (fr === 'length' ? 'max_tokens' : 'end_turn');
  const u = json.usage || {};
  return {
    id: 'msg_' + randomHex(12),
    type: 'message',
    role: 'assistant',
    model: json.model || modelHint || '',
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: Number(u.prompt_tokens) || 0, output_tokens: Number(u.completion_tokens) || 0 },
  };
}

function anthropicErrorBody(status, message) {
  return { type: 'error', error: { type: statusToAnthropicType(status), message: String(message || 'error') } };
}

// Anthropic 流式接收器（实现 handleChat 需要的 res 子集）
export function createAnthropicSink(realRes, meta = {}) {
  const state = {
    status: 200,
    mode: null,
    buf: '',
    sseBuf: '',
    started: false,
    ended: false,
    headersSentFlag: false,
    blockIndex: -1,
    curBlock: null, // { index, type }
    toolMap: new Map(), // openai tool index -> anthropic block index
    finishReason: null,
    usage: null,
    model: meta.model || '',
    id: 'msg_' + randomHex(12),
  };

  function realHeaders(extra) {
    if (state.headersSentFlag) return;
    state.headersSentFlag = true;
    realRes.writeHead(state.status, extra);
  }
  function emit(event, data) {
    if (realRes.writableEnded) return;
    realRes.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function ensureStarted() {
    if (state.started) return;
    state.started = true;
    realHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    emit('message_start', {
      type: 'message_start',
      message: {
        id: state.id, type: 'message', role: 'assistant', model: state.model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }
  function closeBlock() {
    if (!state.curBlock) return;
    emit('content_block_stop', { type: 'content_block_stop', index: state.curBlock.index });
    state.curBlock = null;
  }
  function openTextBlock() {
    ensureStarted();
    if (state.curBlock && state.curBlock.type === 'text') return state.curBlock;
    closeBlock();
    state.blockIndex++;
    state.curBlock = { index: state.blockIndex, type: 'text' };
    emit('content_block_start', {
      type: 'content_block_start', index: state.curBlock.index,
      content_block: { type: 'text', text: '' },
    });
    return state.curBlock;
  }
  function feedSSE(chunk) {
    state.sseBuf += chunk;
    let idx;
    while ((idx = state.sseBuf.indexOf('\n')) >= 0) {
      let line = state.sseBuf.slice(0, idx);
      state.sseBuf = state.sseBuf.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const raw = t.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let obj;
      try { obj = JSON.parse(raw); } catch { continue; }
      handleChunk(obj);
    }
  }
  function handleChunk(obj) {
    if (obj.error) {
      ensureStarted();
      closeBlock();
      emit('error', { type: 'error', error: { type: 'api_error', message: String(obj.error.message || obj.error || 'upstream error') } });
      return;
    }
    if (obj.usage) state.usage = obj.usage;
    const choice = obj.choices && obj.choices[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (delta.role || (typeof delta.content === 'string' && delta.content !== '')) ensureStarted();
    if (typeof delta.content === 'string' && delta.content !== '') {
      const blk = openTextBlock();
      emit('content_block_delta', {
        type: 'content_block_delta', index: blk.index,
        delta: { type: 'text_delta', text: delta.content },
      });
    }
    if (Array.isArray(delta.tool_calls)) {
      ensureStarted();
      for (const tc of delta.tool_calls) {
        const tIdx = typeof tc.index === 'number' ? tc.index : 0;
        let blkIdx = state.toolMap.get(tIdx);
        if (blkIdx === undefined) {
          closeBlock();
          state.blockIndex++;
          blkIdx = state.blockIndex;
          state.toolMap.set(tIdx, blkIdx);
          state.curBlock = { index: blkIdx, type: 'tool_use' };
          emit('content_block_start', {
            type: 'content_block_start', index: blkIdx,
            content_block: {
              type: 'tool_use',
              id: tc.id || ('toolu_' + randomHex(12)),
              name: (tc.function && tc.function.name) || '',
              input: {},
            },
          });
        }
        const args = tc.function && typeof tc.function.arguments === 'string' ? tc.function.arguments : '';
        if (args) {
          emit('content_block_delta', {
            type: 'content_block_delta', index: blkIdx,
            delta: { type: 'input_json_delta', partial_json: args },
          });
        }
      }
    }
    if (choice.finish_reason) state.finishReason = choice.finish_reason;
  }
  function finishSSE() {
    if (!state.started) ensureStarted();
    // flush remaining buffered line
    if (state.sseBuf.trim().startsWith('data:')) {
      const raw = state.sseBuf.trim().slice(5).trim();
      state.sseBuf = '';
      if (raw && raw !== '[DONE]') { try { handleChunk(JSON.parse(raw)); } catch {} }
    }
    ensureStarted();
    closeBlock();
    const fr = state.finishReason;
    const stopReason = fr === 'tool_calls' ? 'tool_use' : (fr === 'length' ? 'max_tokens' : 'end_turn');
    const u = state.usage || {};
    emit('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { input_tokens: Number(u.prompt_tokens) || 0, output_tokens: Number(u.completion_tokens) || 0 },
    });
    emit('message_stop', { type: 'message_stop' });
    try { realRes.end(); } catch {}
  }
  function sendConvertedJson() {
    let payload;
    try {
      const json = JSON.parse(state.buf || '{}');
      payload = openaiToAnthropic(json, state.model);
    } catch {
      state.status = 502;
      realHeaders({ 'Content-Type': 'application/json; charset=utf-8' });
      realRes.end(JSON.stringify(anthropicErrorBody(502, '上游返回无法解析的响应')));
      return;
    }
    const s = JSON.stringify(payload);
    realHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    realRes.end(s);
  }
  function sendError() {
    let message = 'error';
    try {
      const j = JSON.parse(state.buf || '{}');
      message = (j.error && (j.error.message || j.error)) || j.message || message;
    } catch { message = state.buf.slice(0, 300) || message; }
    const s = JSON.stringify(anthropicErrorBody(state.status, message));
    realHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    realRes.end(s);
  }

  const res = {
    get headersSent() { return state.headersSentFlag || realRes.headersSent; },
    get writableEnded() { return state.ended; },
    setHeader(k, v) { try { realRes.setHeader(k, v); } catch {} },
    on(ev, cb) { realRes.on(ev, cb); return res; },
    off(ev, cb) { realRes.off(ev, cb); return res; },
    writeHead(status, hdrs) {
      state.status = status;
      const ct = String((hdrs && (hdrs['Content-Type'] || hdrs['content-type'])) || '').toLowerCase();
      if (status >= 400) state.mode = 'error';
      else if (ct.includes('text/event-stream')) state.mode = 'sse';
      else state.mode = 'json';
      return res;
    },
    write(chunk) {
      if (state.ended) return true;
      const s = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (state.mode === 'sse') feedSSE(s);
      else state.buf += s;
      return true;
    },
    end(chunk) {
      if (state.ended) return;
      state.ended = true;
      if (chunk) {
        const s = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        if (state.mode === 'sse') feedSSE(s);
        else state.buf += s;
      }
      if (state.mode === 'sse') finishSSE();
      else if (state.mode === 'error') sendError();
      else sendConvertedJson();
    },
  };
  return res;
}

// ============================================================
// OpenAI Responses API -> OpenAI Chat
// ============================================================
export function responsesToOpenAI(body) {
  const out = { model: body.model, messages: [], stream: !!body.stream };
  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    out.messages.push({ role: 'system', content: body.instructions });
  }
  const input = body.input;
  if (typeof input === 'string') {
    out.messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item) continue;
      if (typeof item === 'string') { out.messages.push({ role: 'user', content: item }); continue; }
      const type = item.type || 'message';
      if (type === 'message' || item.role) {
        const role = item.role === 'developer' ? 'system' : (item.role || 'user');
        let text = '';
        if (typeof item.content === 'string') text = item.content;
        else if (Array.isArray(item.content)) {
          text = item.content.map((p) => {
            if (!p) return '';
            if (typeof p === 'string') return p;
            if (p.type === 'input_text' || p.type === 'output_text' || p.type === 'text') return p.text || '';
            if (p.type === 'refusal') return p.refusal || '';
            return '';
          }).join('');
        }
        out.messages.push({ role, content: text });
      } else if (type === 'function_call') {
        const tc = {
          id: item.call_id || item.id || ('call_' + randomHex(8)),
          type: 'function',
          function: {
            name: item.name || '',
            arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}),
          },
        };
        const last = out.messages[out.messages.length - 1];
        if (last && last.role === 'assistant' && Array.isArray(last.tool_calls) && last.content == null) last.tool_calls.push(tc);
        else out.messages.push({ role: 'assistant', content: null, tool_calls: [tc] });
      } else if (type === 'function_call_output') {
        let output = item.output;
        if (output != null && typeof output !== 'string') output = JSON.stringify(output);
        out.messages.push({ role: 'tool', tool_call_id: item.call_id || '', content: String(output ?? '') });
      }
    }
  }
  if (Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (Number.isFinite(body.max_output_tokens)) out.max_tokens = body.max_output_tokens;
  if (out.stream) out.stream_options = { include_usage: true };
  if (Array.isArray(body.tools)) {
    out.tools = body.tools.map((t) => {
      if (!t) return null;
      if (t.type === 'function' && t.function && t.function.name) return t;
      if (t.type === 'function' && t.name) {
        return { type: 'function', function: { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } };
      }
      return null;
    }).filter(Boolean);
  }
  if (body.tool_choice) {
    const tc = body.tool_choice;
    if (tc === 'auto' || tc === 'none' || tc === 'required') out.tool_choice = tc;
    else if (typeof tc === 'object') {
      const name = tc.name || (tc.function && tc.function.name);
      if (name) out.tool_choice = { type: 'function', function: { name } };
    }
  }
  return out;
}

export function openaiToResponses(json, meta = {}) {
  const choice = (json.choices && json.choices[0]) || {};
  const msg = choice.message || {};
  const output = [];
  if (msg.content) {
    output.push({
      id: 'msg_' + randomHex(12), type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: String(msg.content), annotations: [] }],
    });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      output.push({
        id: 'fc_' + randomHex(12), type: 'function_call', status: 'completed',
        call_id: tc.id || ('call_' + randomHex(8)),
        name: (tc.function && tc.function.name) || '',
        arguments: (tc.function && tc.function.arguments) || '{}',
      });
    }
  }
  if (!output.length) {
    output.push({ id: 'msg_' + randomHex(12), type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '', annotations: [] }] });
  }
  const u = json.usage || {};
  const input = Number(u.prompt_tokens) || 0;
  const outputTok = Number(u.completion_tokens) || 0;
  return {
    id: 'resp_' + randomHex(12),
    object: 'response',
    created_at: json.created || Math.floor(Date.now() / 1000),
    status: 'completed',
    error: null,
    incomplete_details: null,
    instructions: meta.instructions ?? null,
    model: json.model || meta.model || '',
    output,
    parallel_tool_calls: true,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: meta.temperature ?? 1,
    text: { format: { type: 'text' } },
    tool_choice: meta.tool_choice || 'auto',
    tools: meta.tools || [],
    top_p: 1,
    truncation: 'disabled',
    usage: {
      input_tokens: input,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: outputTok,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: input + outputTok,
    },
    metadata: {},
  };
}

export function createResponsesSink(realRes, meta = {}) {
  const state = {
    status: 200,
    mode: null,
    buf: '',
    sseBuf: '',
    started: false,
    ended: false,
    headersSentFlag: false,
    usage: null,
    finishReason: null,
    model: meta.model || '',
    responseId: 'resp_' + randomHex(12),
    created: Math.floor(Date.now() / 1000),
    nextOutputIndex: 0,
    output: [], // finalized items in index order
    textItem: null, // { id, outputIndex, text }
    toolItems: new Map(), // openai tool idx -> { outputIndex, item, args }
  };

  function realHeaders(extra) {
    if (state.headersSentFlag) return;
    state.headersSentFlag = true;
    realRes.writeHead(state.status, extra);
  }
  function emit(type, data) {
    if (realRes.writableEnded) return;
    realRes.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function baseResponse(status, output, usage) {
    return {
      id: state.responseId, object: 'response', created_at: state.created, status,
      error: null, incomplete_details: null, instructions: meta.instructions ?? null,
      model: state.model, output: output || [], parallel_tool_calls: true,
      previous_response_id: null, reasoning: { effort: null, summary: null },
      store: false, temperature: meta.temperature ?? 1,
      text: { format: { type: 'text' } }, tool_choice: meta.tool_choice || 'auto',
      tools: meta.tools || [], top_p: 1, truncation: 'disabled',
      usage: usage || {
        input_tokens: 0, input_tokens_details: { cached_tokens: 0 },
        output_tokens: 0, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 0,
      },
      metadata: {},
    };
  }
  function ensureStarted() {
    if (state.started) return;
    state.started = true;
    realHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    emit('response.created', { type: 'response.created', response: baseResponse('in_progress', []) });
    emit('response.in_progress', { type: 'response.in_progress', response: baseResponse('in_progress', []) });
  }
  function feedSSE(chunk) {
    state.sseBuf += chunk;
    let idx;
    while ((idx = state.sseBuf.indexOf('\n')) >= 0) {
      let line = state.sseBuf.slice(0, idx);
      state.sseBuf = state.sseBuf.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const raw = t.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let obj;
      try { obj = JSON.parse(raw); } catch { continue; }
      handleChunk(obj);
    }
  }
  function handleChunk(obj) {
    if (obj.error) {
      ensureStarted();
      emit('response.failed', {
        type: 'response.failed',
        response: Object.assign(baseResponse('failed', state.output), { error: { code: 'server_error', message: String(obj.error.message || obj.error || 'upstream error') } }),
      });
      return;
    }
    if (obj.usage) state.usage = obj.usage;
    const choice = obj.choices && obj.choices[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (delta.role) { state.model = state.model || obj.model || ''; ensureStarted(); }
    if (typeof delta.content === 'string' && delta.content !== '') {
      ensureStarted();
      if (!state.textItem) {
        const outputIndex = state.nextOutputIndex++;
        const item = { id: 'msg_' + randomHex(12), type: 'message', status: 'in_progress', role: 'assistant', content: [] };
        state.textItem = { id: item.id, outputIndex, item, text: '' };
        emit('response.output_item.added', { type: 'response.output_item.added', output_index: outputIndex, item });
        emit('response.content_part.added', {
          type: 'response.content_part.added', item_id: item.id, output_index: outputIndex, content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        });
      }
      state.textItem.text += delta.content;
      emit('response.output_text.delta', {
        type: 'response.output_text.delta', item_id: state.textItem.id, output_index: state.textItem.outputIndex,
        content_index: 0, delta: delta.content, logprobs: [],
      });
    }
    if (Array.isArray(delta.tool_calls)) {
      ensureStarted();
      for (const tc of delta.tool_calls) {
        const tIdx = typeof tc.index === 'number' ? tc.index : 0;
        let rec = state.toolItems.get(tIdx);
        const fnName = (tc.function && tc.function.name) || '';
        const fnArgs = tc.function && typeof tc.function.arguments === 'string' ? tc.function.arguments : '';
        if (!rec) {
          const outputIndex = state.nextOutputIndex++;
          const item = {
            id: 'fc_' + randomHex(12), type: 'function_call', status: 'in_progress',
            call_id: tc.id || ('call_' + randomHex(8)), name: fnName, arguments: '',
          };
          rec = { outputIndex, item, args: '' };
          state.toolItems.set(tIdx, rec);
          emit('response.output_item.added', { type: 'response.output_item.added', output_index: outputIndex, item });
        } else if (fnName && !rec.item.name) {
          rec.item.name = fnName;
        }
        if (fnArgs) {
          rec.args += fnArgs;
          emit('response.function_call_arguments.delta', {
            type: 'response.function_call_arguments.delta', item_id: rec.item.id, output_index: rec.outputIndex, delta: fnArgs,
          });
        }
      }
    }
    if (choice.finish_reason) state.finishReason = choice.finish_reason;
  }
  function finalizeItems() {
    const items = new Array(state.nextOutputIndex);
    if (state.textItem) {
      const t = state.textItem;
      emit('response.output_text.done', {
        type: 'response.output_text.done', item_id: t.id, output_index: t.outputIndex, content_index: 0, text: t.text, logprobs: [],
      });
      const part = { type: 'output_text', text: t.text, annotations: [] };
      emit('response.content_part.done', {
        type: 'response.content_part.done', item_id: t.id, output_index: t.outputIndex, content_index: 0, part,
      });
      t.item.status = 'completed';
      t.item.content = [part];
      emit('response.output_item.done', { type: 'response.output_item.done', output_index: t.outputIndex, item: t.item });
      items[t.outputIndex] = t.item;
    }
    for (const rec of state.toolItems.values()) {
      emit('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done', item_id: rec.item.id, output_index: rec.outputIndex, arguments: rec.args,
      });
      rec.item.status = 'completed';
      rec.item.arguments = rec.args || '{}';
      emit('response.output_item.done', { type: 'response.output_item.done', output_index: rec.outputIndex, item: rec.item });
      items[rec.outputIndex] = rec.item;
    }
    return items.filter(Boolean);
  }
  function finishSSE() {
    if (!state.started) ensureStarted();
    if (state.sseBuf.trim().startsWith('data:')) {
      const raw = state.sseBuf.trim().slice(5).trim();
      state.sseBuf = '';
      if (raw && raw !== '[DONE]') { try { handleChunk(JSON.parse(raw)); } catch {} }
    }
    const items = finalizeItems();
    const u = state.usage || {};
    const input = Number(u.prompt_tokens) || 0;
    const outputTok = Number(u.completion_tokens) || 0;
    const usage = {
      input_tokens: input, input_tokens_details: { cached_tokens: 0 },
      output_tokens: outputTok, output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: input + outputTok,
    };
    const finalResp = baseResponse('completed', items, usage);
    emit('response.completed', { type: 'response.completed', response: finalResp });
    try { realRes.end(); } catch {}
  }
  function sendConvertedJson() {
    let payload;
    try {
      const json = JSON.parse(state.buf || '{}');
      payload = openaiToResponses(json, meta);
    } catch {
      state.status = 502;
      const s = JSON.stringify({ error: { message: '上游返回无法解析的响应', type: 'server_error', code: null } });
      realHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
      realRes.end(s);
      return;
    }
    const s = JSON.stringify(payload);
    realHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
    realRes.end(s);
  }

  const res = {
    get headersSent() { return state.headersSentFlag || realRes.headersSent; },
    get writableEnded() { return state.ended; },
    setHeader(k, v) { try { realRes.setHeader(k, v); } catch {} },
    on(ev, cb) { realRes.on(ev, cb); return res; },
    off(ev, cb) { realRes.off(ev, cb); return res; },
    writeHead(status, hdrs) {
      state.status = status;
      const ct = String((hdrs && (hdrs['Content-Type'] || hdrs['content-type'])) || '').toLowerCase();
      if (status >= 400) state.mode = 'error';
      else if (ct.includes('text/event-stream')) state.mode = 'sse';
      else state.mode = 'json';
      return res;
    },
    write(chunk) {
      if (state.ended) return true;
      const s = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (state.mode === 'sse') feedSSE(s);
      else state.buf += s;
      return true;
    },
    end(chunk) {
      if (state.ended) return;
      state.ended = true;
      if (chunk) {
        const s = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        if (state.mode === 'sse') feedSSE(s);
        else state.buf += s;
      }
      if (state.mode === 'sse') finishSSE();
      else if (state.mode === 'error') {
        const s = state.buf || JSON.stringify({ error: { message: 'error', type: 'server_error' } });
        realHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) });
        realRes.end(s);
      } else sendConvertedJson();
    },
  };
  return res;
}

export function estimateTokensFromText(text) {
  const s = String(text || '');
  if (!s) return 0;
  // 中英混合粗估：中文约 1 字 ≈ 1 token，英文约 4 字符 ≈ 1 token
  let cjk = 0;
  for (const ch of s) { const c = ch.codePointAt(0); if (c >= 0x4e00 && c <= 0x9fff) cjk++; }
  return Math.max(1, Math.round(cjk + (s.length - cjk) / 4));
}
