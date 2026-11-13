import { prepareDownload } from './agent-download.mjs';

const key = id => `${typeof id}:${String(id)}`;
export class DownloadRelay {
  contexts = new Map(); tasks = new Set();
  constructor(send, finish) { this.send = send; this.finish = finish; }
  async prepare(message) {
    if (message.method !== 'tools/call') return message;
    const prepared = await prepareDownload(message.params?.name, message.params?.arguments || {});
    if (!prepared) return message;
    if (message.id === undefined) throw new Error('下载工具调用需要请求编号');
    if (this.contexts.has(key(message.id))) throw new Error('下载请求编号正在使用');
    this.contexts.set(key(message.id), { prepared, controller: new AbortController() });
    return { ...message, params: { ...message.params, arguments: prepared.backendInput } };
  }
  receive(message) {
    const context = this.contexts.get(key(message.id));
    if (!context || message.id === undefined) { this.send(message); return; }
    if (message.error || message.result?.isError) { this.contexts.delete(key(message.id)); this.send(message); return; }
    const task = (async () => {
      try {
        const content = message.result?.content?.find(item => item.type === 'text');
        if (!content) throw new Error('下载工具没有返回有效描述');
        const result = await this.finish(context.prepared, JSON.parse(content.text), context.controller.signal);
        this.send({ ...message, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
      } catch (error) { this.send({ ...message, result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
      finally { if (this.contexts.get(key(message.id)) === context) this.contexts.delete(key(message.id)); }
    })();
    this.tasks.add(task); void task.then(() => this.tasks.delete(task), () => this.tasks.delete(task));
  }
  cancel(id) { this.contexts.get(key(id))?.controller.abort(); }
  abortAll() { for (const context of this.contexts.values()) context.controller.abort(); }
  async settle() { await Promise.allSettled(this.tasks); }
}
