import { SseParser, type SseMessage } from './sse';

function collect(chunks: string[]): SseMessage[] {
  const messages: SseMessage[] = [];
  const parser = new SseParser((message) => messages.push(message));
  for (const chunk of chunks) {
    parser.push(chunk);
  }
  return messages;
}

describe('SseParser', () => {
  it('dispatches a message at each blank line', () => {
    expect(collect(['id: 7\nevent: card\ndata: {"seq":7}\n\n'])).toEqual([
      { id: '7', event: 'card', data: '{"seq":7}' },
    ]);
  });

  it('joins data split across chunks and lines', () => {
    expect(collect(['event: progress\nda', 'ta: {"stage":\ndata: "writing"}\r\n', '\r\n'])).toEqual([
      { id: undefined, event: 'progress', data: '{"stage":\n"writing"}' },
    ]);
  });

  it('ignores comments and messages without data', () => {
    expect(collect([': keepalive\n\nevent: heartbeat\n\n'])).toEqual([]);
  });

  it('keeps the last event id for messages that omit one', () => {
    const messages = collect(['id: 3\ndata: a\n\ndata: b\n\n']);
    expect(messages.map((m) => m.id)).toEqual(['3', '3']);
  });

  it('defaults the event name to message and strips one leading space', () => {
    expect(collect(['data:  two spaces\n\n'])).toEqual([{ id: undefined, event: 'message', data: ' two spaces' }]);
  });
});
